#!/usr/bin/env python3
"""Read-only hostd soak check against one local Wuwei server.

Start with the expected clients already reporting. Runs below 72h are trials.
Each device needs 99% fresh coverage and at least three distinct samples.
Disconnections, resets, new drops, queue failure, a peak of 6144 events,
an undrained queue on the final poll or exceeding the resource limits fail.
Only aggregate numbers and predefined failure codes appear in the JSON report.
"""

import argparse
import http.client
import json
import math
import os
import re
import sys
import time
from collections import deque

STALE_MS = 35_000
QUEUE_LIMIT = 6144
MIN_COVERAGE = 0.99
FULL_DURATION = 72 * 3600
BODY_LIMIT = 8 * 1024 * 1024


class InvalidStatus(ValueError):
    """A missing or malformed value cannot stand in for a measured zero."""


def duration(text):
    match = re.fullmatch(r"([1-9][0-9]{0,7})([smh])", text)
    if not match:
        raise argparse.ArgumentTypeError(
            "expected positive seconds, minutes or hours (30s, 5m, 72h)"
        )
    return int(match[1]) * {"s": 1, "m": 60, "h": 3600}[match[2]]


def arguments(argv):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument(
        "--port", type=int, required=True, help="Wuwei HTTP port on 127.0.0.1"
    )
    parser.add_argument("--duration", type=duration, required=True, help="e.g. 72h")
    parser.add_argument(
        "--interval", type=duration, default=30, help="poll interval (default 30s)"
    )
    targets = parser.add_mutually_exclusive_group(required=True)
    targets.add_argument("--expect", type=int, help="exact number of connected devices")
    targets.add_argument(
        "--device", action="append", help="routing name to track, repeat for several"
    )
    parser.add_argument(
        "--max-cpu", type=float, default=5, help="maximum mean hostd CPU percent"
    )
    parser.add_argument(
        "--max-growth-mib", type=float, default=64, help="maximum RSS growth in MiB"
    )
    parser.add_argument(
        "--output", required=True, help="new JSON file, never overwritten"
    )
    args = parser.parse_args(argv)
    if not 1 <= args.port <= 65535 or args.interval > args.duration:
        parser.error("invalid port or interval exceeds duration")
    if args.expect is not None and not 1 <= args.expect <= 10000:
        parser.error("expected device count must be 1 to 10000")
    if args.device and (
        len(set(args.device)) != len(args.device)
        or any(
            not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}", n)
            for n in args.device
        )
    ):
        parser.error("device names must be valid and distinct")
    if not 0 <= args.max_cpu <= 100 or not 0 <= args.max_growth_mib <= 2**32:
        parser.error("invalid resource threshold")
    return args


def fetch(port):
    # HTTPConnection does not read proxy settings or follow Location headers.
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        conn.request("GET", "/api/mcp/status", headers={"Cache-Control": "no-cache"})
        response = conn.getresponse()
        if response.status != 200:
            raise InvalidStatus
        raw = response.read(BODY_LIMIT + 1)
        if len(raw) > BODY_LIMIT:
            raise InvalidStatus
        status = json.loads(raw)
    finally:
        conn.close()
    if not isinstance(status, dict) or not isinstance(status.get("clients"), list):
        raise InvalidStatus
    clients, identities = {}, set()
    for client in status["clients"]:
        if not isinstance(client, dict):
            raise InvalidStatus
        name, identity = client.get("name"), client.get("device_id")
        if (
            not isinstance(name, str)
            or not name
            or name in clients
            or not isinstance(identity, str)
            or not identity
            or identity in identities
        ):
            raise InvalidStatus
        clients[name] = client
        identities.add(identity)
    return clients


def counter(obj, key, minimum=0):
    value = obj.get(key) if isinstance(obj, dict) else None
    if type(value) is not int or not minimum <= value < 2**64:
        raise InvalidStatus
    return value


def mean(items):
    return sum(items) / len(items) if items else None


class Resource:
    """Keep two bounded windows and streaming totals, even for a multi-day run."""

    def __init__(self, window):
        self.first = []
        self.last = deque(maxlen=window)
        self.total = self.count = 0
        self.peak = None

    def add(self, value):
        if len(self.first) < self.last.maxlen:
            self.first.append(value)
        self.last.append(value)
        self.total += value
        self.count += 1
        self.peak = value if self.peak is None else max(self.peak, value)

    def summary(self):
        first, last = mean(self.first), mean(self.last)
        return {
            "mean": self.total / self.count if self.count else None,
            "peak": self.peak,
            "first_mean": first,
            "last_mean": last,
            "change": last - first if self.count >= 2 * self.last.maxlen else None,
        }


class Device:
    def __init__(self, window):
        self.cpu, self.memory = Resource(window), Resource(window)
        self.identity = self.connection = self.previous = None
        self.fresh = self.offline = self.stale = self.invalid = 0
        self.restarts = self.reconnects = self.disconnects = self.dropped = 0
        self.peak_pending = self.pending = None
        self.queue_unavailable = False
        self.last_fresh_poll = -1

    def observe(self, client, poll, wall_ms, elapsed):
        if not client or client.get("state") != "connected":
            self.offline += 1
            return
        # Pin the pairing, so replacing a client under the same name cannot
        # silently restore coverage or reset the resource baseline.
        if self.identity is None:
            self.identity = client["device_id"]
        if self.identity != client["device_id"]:
            self.offline += 1
            return
        try:
            connection = counter(client, "connected_ms", 1)
            if self.connection is not None and connection != self.connection:
                self.reconnects += 1
            self.connection = connection
            data = client.get("metrics")
            age = wall_ms - counter(data, "sample_ms", 1)
            collector = data.get("collector")
            success = counter(collector, "last_success_ms", 1)
            pending = counter(collector, "pending")
            dropped = counter(collector, "dropped")
            disconnects = counter(data, "disconnects")
            uptime = counter(data, "uptime")
            memory = counter(data, "hostd_memory", 1)
            cpu = data.get("hostd_cpu")
            if type(cpu) not in (int, float) or not 0 <= cpu <= 100:
                raise InvalidStatus
            if type(collector.get("outbox")) is not bool:
                raise InvalidStatus
        except InvalidStatus:
            self.invalid += 1
            return
        # sample_ms uses the server clock. Only compare the remote clock to
        # itself, as a fresh socket can keep forwarding the same old sample.
        duplicate = self.previous is not None and self.previous[0] == success
        if (
            not 0 <= age <= STALE_MS
            or (self.previous is not None and success < self.previous[0])
            or (duplicate and elapsed - self.previous[1] > STALE_MS / 1000)
        ):
            self.stale += 1
            return
        self.last_fresh_poll = poll
        self.fresh += 1
        self.queue_unavailable |= not collector["outbox"]
        self.pending = pending
        self.peak_pending = max(self.peak_pending or 0, pending)
        observed = elapsed - age / 1000
        if self.previous is not None:
            _, prior_time, old_uptime, old_drops, old_disconnects = self.previous
            reset = (
                uptime < old_uptime
                or dropped < old_drops
                or disconnects < old_disconnects
            )
            self.restarts += int(reset)
            self.dropped += dropped if reset else dropped - old_drops
            self.disconnects += disconnects if reset else disconnects - old_disconnects
            if duplicate:
                observed = prior_time
        self.previous = success, observed, uptime, dropped, disconnects
        if not duplicate:
            self.cpu.add(cpu)
            self.memory.add(memory)

    def summary(self, polls, limits):
        cpu, memory = self.cpu.summary(), self.memory.summary()
        checks = {
            "coverage": self.fresh / polls >= MIN_COVERAGE,
            "insufficient_samples": self.cpu.count >= limits["minimum_samples"],
            "offline": not self.offline,
            "connection_changed": not self.reconnects and not self.disconnects,
            "worker_reset": not self.restarts,
            "outbox_unavailable": not self.queue_unavailable,
            "new_drops": not self.dropped,
            "queue_pressure": self.peak_pending is not None
            and self.peak_pending < QUEUE_LIMIT,
            "queue_not_drained": self.last_fresh_poll == polls - 1
            and self.pending == 0,
            "cpu": cpu["mean"] is not None
            and cpu["mean"] <= limits["max_mean_cpu_pct"],
            "memory_growth": memory["change"] is not None
            and memory["change"] <= limits["max_growth_bytes"],
        }
        return {
            "failed_checks": [key for key, passed in checks.items() if not passed],
            "coverage": self.fresh / polls,
            "fresh_polls": self.fresh,
            "offline_polls": self.offline,
            "stale_polls": self.stale,
            "invalid_polls": self.invalid,
            "distinct_samples": self.cpu.count,
            "connection_changes": self.reconnects,
            "worker_resets": self.restarts,
            "new_disconnects": self.disconnects if self.fresh > 1 else None,
            "new_drops": self.dropped if self.fresh > 1 else None,
            "peak_pending": self.peak_pending,
            "final_pending": self.pending
            if self.last_fresh_poll == polls - 1
            else None,
            "hostd_cpu_pct": cpu,
            "hostd_memory_bytes": memory,
        }


def run(args):
    # Include a final poll at the deadline. Count missed slots against coverage
    # instead of compressing the schedule after the machine sleeps or HTTP stalls.
    polls = math.ceil(args.duration / args.interval) + 1
    window = min(30, max(1, args.duration // max(10, args.interval) // 4))
    limits = {
        "minimum_coverage": MIN_COVERAGE,
        "max_age_sec": STALE_MS // 1000,
        "minimum_samples": max(3, 2 * window),
        "window_samples": window,
        "max_mean_cpu_pct": args.max_cpu,
        "max_growth_bytes": int(args.max_growth_mib * 2**20),
        "max_pending": QUEUE_LIMIT - 1,
        "required_final_pending": 0,
    }
    devices = {name: Device(window) for name in args.device or []}
    errors = skipped = mismatches = 0
    start = time.monotonic()
    completed = False
    try:
        for i in range(polls):
            due = start + min(i * args.interval, args.duration)
            remaining = due - time.monotonic()
            if 0 < i < polls - 1 and remaining < 0:
                skipped += 1
                continue
            if remaining > 0:
                time.sleep(remaining)
            if i < polls - 1 and time.monotonic() >= min(
                due + args.interval, start + args.duration
            ):
                skipped += 1
                continue
            try:
                clients = fetch(args.port)
            except (OSError, http.client.HTTPException, ValueError, RecursionError):
                errors += 1
                continue
            if args.expect and len(clients) != args.expect:
                mismatches += 1
                if not devices:
                    break
            if not devices:
                devices = {name: Device(window) for name in clients}
            wall_ms, elapsed = int(time.time() * 1000), time.monotonic() - start
            for name, device in devices.items():
                device.observe(clients.get(name), i, wall_ms, elapsed)
            del clients
        else:
            completed = True
    except KeyboardInterrupt:
        pass
    elapsed = time.monotonic() - start
    summaries = [device.summary(polls, limits) for device in devices.values()]
    expected = args.expect or len(args.device)
    failures = []
    if mismatches:
        failures.append("count_mismatch")
    if not completed or elapsed < args.duration:
        failures.append("incomplete")
    if not summaries:
        failures.append("no_devices")
    if any(item["failed_checks"] for item in summaries):
        failures.append("device_checks")
    passed = not failures
    return {
        "passed": passed,
        "failed_checks": failures,
        "accepted_72h": passed and args.duration >= FULL_DURATION,
        "trial": args.duration < FULL_DURATION,
        "completed": completed,
        "duration_sec": args.duration,
        "elapsed_sec": round(elapsed, 3),
        "interval_sec": args.interval,
        "expected_devices": expected,
        "coverage": sum(item["fresh_polls"] for item in summaries) / (expected * polls),
        "scheduled_polls": polls,
        "failed_polls": errors,
        "missed_polls": skipped,
        "count_mismatches": mismatches,
        "limits": limits,
        "devices": summaries,
    }


def main(argv=None):
    args = arguments(argv)
    try:
        fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            summary = run(args)
            json.dump(summary, output, indent=2, allow_nan=False)
            output.write("\n")
    except OSError:
        print(
            "Cannot create or write report. Select a new writable file.",
            file=sys.stderr,
        )
        return 2
    print(
        "Trial" if summary["trial"] else "Soak",
        "passed" if summary["passed"] else "failed",
    )
    return 0 if summary["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
