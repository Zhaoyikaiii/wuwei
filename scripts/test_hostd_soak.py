"""Synthetic-only checks. No live status endpoints or real wall-clock waits."""

import contextlib
import importlib.util
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location(
    "hostd_soak", Path(__file__).with_name("hostd-soak.py")
)
soak = importlib.util.module_from_spec(spec)
spec.loader.exec_module(soak)


class Clock:
    elapsed = 0

    def monotonic(self):
        return self.elapsed

    def time(self):
        return 1700000000 + self.elapsed

    def sleep(self, seconds):
        self.elapsed += seconds

    def client(self, name="SECRET_NAME"):
        # The worker and server clocks are deliberately an hour apart. Each
        # machine sample is normally returned by several consecutive polls.
        sample = int(self.time() // 10 * 10000)
        return {
            "name": name,
            "device_id": "SECRET_ID_" + name,
            "host": "SECRET_HOST",
            "state": "connected",
            "connected_ms": 12345,
            "metrics": {
                "sample_ms": sample,
                "uptime": 60 + self.elapsed,
                "disconnects": 4,
                "hostd_cpu": 0.1,
                "hostd_memory": 10 << 20,
                "collector": {
                    "last_success_ms": sample - 3600000,
                    "dropped": 10,
                    "pending": 0,
                    "outbox": True,
                },
                "activity": {"processes": [{"project": "SECRET_PROJECT"}]},
            },
        }


class TestSoak(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.clock_patch = patch.object(soak, "time", self.clock)
        self.clock_patch.start()
        self.addCleanup(self.clock_patch.stop)
        self.base = ["--port", "1234", "--duration", "30s", "--interval", "2s"]

    def synthetic(self, read, *args):
        opts = soak.arguments([*self.base, "--output", "unused", *args])
        with patch.object(soak, "fetch", side_effect=lambda _: read()):
            return soak.run(opts)

    def test_loopback_get_without_proxy_and_private_anonymous_report(self):
        def response(*_args, **_kwargs):
            body = json.dumps(
                {
                    "clients": [self.clock.client(), self.clock.client("SECRET_OTHER")],
                    "token": "SECRET_CREDENTIAL",
                    "url": "http://SECRET_ENDPOINT",
                }
            ).encode()
            return io.BytesIO(b"HTTP/1.1 200 OK\r\n\r\n" + body)

        sock = Mock()
        sock.makefile.side_effect = response
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "SECRET_PATH")
            args = [*self.base, "--expect", "2", "--output", str(path)]
            output = io.StringIO()
            with (
                patch.dict(
                    os.environ, {"HTTP_PROXY": "http://SECRET_PROXY", "NO_PROXY": ""}
                ),
                patch("socket.create_connection", return_value=sock) as connect,
                contextlib.redirect_stdout(output),
                contextlib.redirect_stderr(output),
            ):
                self.assertEqual(soak.main(args), 0)
                original = path.read_text()
                self.assertEqual(soak.main(args), 2)
                self.assertEqual(original, path.read_text())
            self.assertEqual(connect.call_count, 16)
            for call in connect.call_args_list:
                self.assertEqual(call.args[0], ("127.0.0.1", 1234))
            for call in sock.sendall.call_args_list:
                self.assertTrue(call.args[0].startswith(b"GET /api/mcp/status HTTP/"))
                self.assertNotIn(b"SECRET", call.args[0])
            if os.name != "nt":
                self.assertEqual(path.stat().st_mode & 0o077, 0)
            self.assertNotIn("SECRET", original + output.getvalue())
            summary = json.loads(original)
            self.assertTrue(summary["trial"] and summary["passed"])
            self.assertFalse(summary["accepted_72h"])
            self.assertEqual(summary["coverage"], 1)
            for device in summary["devices"]:
                self.assertEqual(device["distinct_samples"], 4)
                self.assertEqual(device["new_drops"], 0)
                self.assertEqual(device["new_disconnects"], 0)

    def test_redirect_and_bad_status_are_rejected_without_following(self):
        for raw in [
            b"302 Found\r\nLocation: http://SECRET/\r\n\r\n",
            b"403 Forbidden\r\n\r\nSECRET",
            b"200 OK\r\n\r\nnot json",
            b'200 OK\r\n\r\n{"clients":{}}',
            b'200 OK\r\n\r\n{"clients":[{},{}]}',
        ]:
            sock = Mock()
            sock.makefile.return_value = io.BytesIO(b"HTTP/1.1 " + raw)
            with patch("socket.create_connection", return_value=sock) as connect:
                with self.assertRaises(ValueError):
                    soak.fetch(1234)
                connect.assert_called_once()

    def test_frozen_sample_is_stale_even_when_resent(self):
        frozen = self.clock.client()["metrics"]["collector"]["last_success_ms"]

        def read():
            client = self.clock.client()
            client["metrics"]["collector"]["last_success_ms"] = frozen
            return {"a": client}

        result = self.synthetic(read, "--device", "a", "--duration", "1m")
        self.assertFalse(result["passed"])
        device = result["devices"][0]
        self.assertGreater(device["stale_polls"], 0)
        self.assertEqual(device["distinct_samples"], 1)
        self.assertIn("insufficient_samples", device["failed_checks"])
        self.assertIsNone(device["hostd_memory_bytes"]["change"])
        self.assertIsNone(device["final_pending"])

    def test_incomplete_metrics_are_never_sampled_as_zero(self):
        def read():
            client = self.clock.client()
            client["metrics"].pop("hostd_cpu")
            return {"a": client}

        result = self.synthetic(read, "--expect", "1")
        self.assertEqual(result["coverage"], 0)
        self.assertFalse(result["passed"])
        device = result["devices"][0]
        self.assertEqual(device["invalid_polls"], result["scheduled_polls"])
        self.assertIsNone(device["hostd_cpu_pct"]["mean"])
        self.assertIsNone(device["new_drops"])

    def test_disappearance_and_replacement_cannot_restore_another_devices_coverage(
        self,
    ):
        def read():
            second = self.clock.elapsed
            if second == 4:
                return {}
            client = self.clock.client()
            if second >= 10:
                client["device_id"] = "different"
            return {"a": client, "ignored": self.clock.client("ignore")}

        result = self.synthetic(read, "--device", "a")
        self.assertFalse(result["passed"])
        self.assertEqual(len(result["devices"]), 1)
        self.assertEqual(result["devices"][0]["offline_polls"], 12)
        result = self.synthetic(dict, "--expect", "3")
        self.assertIn("count_mismatch", result["failed_checks"])
        self.assertFalse(result["completed"])

    def test_growth_and_counter_changes_are_gated_across_restarts(self):
        def read():
            client = self.clock.client()
            if self.clock.elapsed >= 10:
                client["connected_ms"] = 24680
                metrics = client["metrics"]
                metrics.update(
                    {
                        "uptime": 1,
                        "disconnects": 1,
                        "hostd_cpu": 10,
                        "hostd_memory": 80 << 20,
                    }
                )
                metrics["collector"].update({"pending": 6144, "dropped": 3})
            return {"a": client}

        device = self.synthetic(read, "--expect", "1")["devices"][0]
        self.assertEqual(device["new_drops"], 3)
        self.assertEqual(device["new_disconnects"], 1)
        self.assertEqual(device["hostd_memory_bytes"]["change"], 70 << 20)
        self.assertEqual(
            set(device["failed_checks"]),
            {
                "cpu",
                "memory_growth",
                "connection_changed",
                "worker_reset",
                "new_drops",
                "queue_pressure",
                "queue_not_drained",
            },
        )

    def test_slow_or_failed_polls_reduce_coverage(self):
        def read():
            if self.clock.elapsed == 0:
                self.clock.sleep(7)
            if self.clock.elapsed == 8:
                raise OSError("SECRET")
            return {"a": self.clock.client()}

        result = self.synthetic(read, "--expect", "1")
        self.assertFalse(result["passed"])
        self.assertEqual(result["missed_polls"], 3)
        self.assertEqual(result["failed_polls"], 1)
        self.assertEqual(result["coverage"], 12 / 16)
        self.assertNotIn("SECRET", json.dumps(result))

    def test_short_trial_needs_distinct_samples_and_uses_failure_exit(self):
        self.assertEqual(soak.duration("72h"), 72 * 3600)
        with (
            tempfile.TemporaryDirectory() as tmp,
            contextlib.redirect_stdout(io.StringIO()),
            patch.object(
                soak, "fetch", side_effect=lambda _: {"a": self.clock.client()}
            ),
        ):
            path = Path(tmp, "report")
            code = soak.main(
                [*self.base, "--duration", "4s", "--expect", "1", "--output", str(path)]
            )
            self.assertEqual(code, 1)
            report = json.loads(path.read_text())
            self.assertFalse(report["accepted_72h"])
            self.assertIn("insufficient_samples", report["devices"][0]["failed_checks"])


if __name__ == "__main__":
    unittest.main()
