package wuwei

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"google.golang.org/protobuf/encoding/protojson"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

func collectorBinary(t *testing.T) string {
	t.Helper()
	bin := os.Getenv("WUWEI_WS_TEST_HOSTD")
	if bin == "" {
		t.Skip("set WUWEI_WS_TEST_HOSTD to the built wuwei-hostd executable")
	}
	t.Setenv("WUWEI_HOSTD_DISABLE", "1")
	return bin
}

func collectorEnv(home string) []string {
	return append(os.Environ(), "HOME="+home, "USERPROFILE="+home, "LOCALAPPDATA="+home,
		"CODEX_HOME="+filepath.Join(home, ".codex"), "CLAUDE_CONFIG_DIR="+filepath.Join(home, ".claude"),
		"WUWEI_TEST_HERDR_STATE="+home, "WUWEI_TEST_HERDR_VAULT="+home)
}

// Stop only the foreground supervisor we started. The worker watches its
// parent pipe, as it would after a crash, and releases its listeners.
func runCollector(t *testing.T, bin, home string, args ...string) func() {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	cmd := exec.CommandContext(ctx, bin, append([]string{"connect-ws"}, args...)...)
	cmd.Env = collectorEnv(home)
	var log bytes.Buffer
	cmd.Stderr = &log
	cmd.WaitDelay = 3 * time.Second
	if err := cmd.Start(); err != nil {
		cancel()
		t.Fatal(err)
	}
	stop := sync.OnceFunc(func() {
		cancel()
		_ = cmd.Wait()
		if t.Failed() {
			t.Log(log.String())
		}
	})
	t.Cleanup(stop)
	return stop
}

func awaitCollector(t *testing.T, what string, ready func() bool) {
	t.Helper()
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(30 * time.Millisecond) {
		if ready() {
			return
		}
	}
	t.Fatal("timed out waiting for " + what)
}

func TestHostdWSCollectorReplay(t *testing.T) {
	bin := collectorBinary(t)
	h := testLibrary(t, nil, "", false)
	home, hc := t.TempDir(), buildWuweiHerdrPeer(t)
	ctx := t.Context()
	// Drop the authenticated socket and reject reconnects until both the
	// offline write and the worker restart have taken place.
	first, disconnect := context.WithCancel(ctx)
	defer disconnect()
	var restored atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		parent := first
		if restored.Load() {
			parent = ctx
		} else if first.Err() != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		h.hostdHub.ServeWS(parent, w, r, nil, nil, nil)
	}))
	defer srv.Close()
	stop := runCollector(t, bin, home, "--hc", hc, "--mcp-port", "0",
		"--server", "ws"+strings.TrimPrefix(srv.URL, "http"), "--pair", testPairCode(t, h, "lab"))
	waitForDevice(t, h, true)
	live := h.hostdHub.Subscribe(ctx, 0)
	if _, err := h.hostdHub.Call(ctx, "lab", "herdr.spawn", struct{}{}); err != nil {
		t.Fatal(err)
	}
	// Get the original terminal's environment from the isolated Herdr peer.
	log, err := os.ReadFile(filepath.Join(home, "calls.log"))
	if err != nil {
		t.Fatal(err)
	}
	var run struct{ Env map[string]string }
	for line := range strings.SplitSeq(string(log), "\n") {
		if raw, ok := strings.CutPrefix(line, "rpc terminal.run "); ok {
			if err := json.Unmarshal([]byte(raw), &run); err != nil {
				t.Fatal(err)
			}
		}
	}
	url, token := run.Env["WUWEI_HOSTD_HOOK_URL"], run.Env["WUWEI_HOSTD_HOOK_TOKEN"]
	if !strings.HasPrefix(url, "http://127.0.0.1:") || token == "" {
		t.Fatal("missing private hook binding")
	}
	client := &http.Client{Timeout: time.Second}
	unauthorized := func() bool {
		res, err := client.Post(url, "application/json", strings.NewReader(`{"agent_id":"t9","hook_name":"PreToolUse"}`))
		if err != nil {
			return false
		}
		res.Body.Close()
		if res.StatusCode != http.StatusUnauthorized && res.StatusCode != http.StatusForbidden {
			t.Fatal("unauthenticated hook", res.StatusCode)
		}
		return true
	}
	if !unauthorized() {
		t.Fatal("hook listener unavailable")
	}
	hook := func(phase string) {
		t.Helper()
		cmd := exec.CommandContext(ctx, bin, "hook", phase, "--agent-kind", "codex", "--tool-name", "Read")
		cmd.Env = append(os.Environ(), "HOME="+home, "WUWEI_HOSTD_HOOK_URL="+url, "WUWEI_HOSTD_HOOK_TOKEN="+token, "HC_TERMINAL_ID=t9")
		cmd.Stdin = strings.NewReader(`{"tool_use_id":"call-1","tool_input":{"path":"private-marker"},"tool_output":"private-marker"}`)
		if err := cmd.Run(); err != nil {
			t.Fatal("hook rejected", phase, err)
		}
	}
	expect := func(phase string) {
		t.Helper()
		deadline := time.After(8 * time.Second)
		for {
			select {
			case ev, ok := <-live:
				if !ok {
					t.Fatal("event subscription closed")
				}
				if tool := ev.GetTool(); tool != nil {
					if ev.AgentId != "lab/t9" || tool.Phase != phase {
						t.Fatalf("unexpected tool event for %q, phase %q", ev.AgentId, tool.Phase)
					}
					if phase == "completed" && (tool.InputJson != "" || tool.OutputJson != "") {
						t.Fatal("offline replay leaked raw input or output")
					}
					return
				}
			case <-deadline:
				t.Fatal("missing hook event", phase)
			}
		}
	}
	hook("PreToolUse")
	expect("started")
	disconnect()
	waitForDevice(t, h, false)
	hook("PostToolUse")
	stop()
	awaitCollector(t, "worker exit", func() bool { return !unauthorized() })
	stopAgain := runCollector(t, bin, home)
	awaitCollector(t, "the same hook listener while offline", unauthorized)
	hook("PostToolUseFailure")
	restored.Store(true)
	expect("completed")
	expect("failed")
	stopAgain()
	waitForDevice(t, h, false)
	h.hostdHub.CloseEvents()

	// No execution peers or local daemon. The server can still show the
	// persisted event summaries exactly once after its own restart.
	reloaded := &libraryHost{data: h.data, ctx: ctx}
	t.Cleanup(reloaded.close)
	reloaded.hostdHub.TrackDevices(h.data)
	rec := httptest.NewRecorder()
	reloaded.hostEvents(rec, httptest.NewRequest("GET", "/api/host/events?machine=lab&agent_id=lab/t9", nil))
	var history hostv2.ListRecentEventsResponse
	if rec.Code != 200 || protojson.Unmarshal(rec.Body.Bytes(), &history) != nil || strings.Contains(rec.Body.String(), "private-marker") {
		t.Fatal("offline history missing or contained private fields", rec.Code)
	}
	var phases []string
	for _, ev := range history.Events {
		if tool := ev.GetTool(); tool != nil {
			phases = append(phases, tool.Phase)
		}
	}
	if !slices.Equal(phases, []string{"started", "completed", "failed"}) {
		t.Fatal("persisted phases", phases)
	}
}

// A broken terminal backend must not hide the machine itself. Check both
// recovery and the local read-only policy across an ordinary reconnect.
func TestHostdWSCollectorDegraded(t *testing.T) {
	bin := collectorBinary(t)
	if runtime.GOOS == "windows" {
		t.Skip("test uses a shell wrapper around the Herdr fixture")
	}
	h := testLibrary(t, nil, "", false)
	home, hc := t.TempDir(), buildWuweiHerdrPeer(t)
	t.Setenv("TEST_CORE", hc)
	wrapper := filepath.Join(home, "hc")
	if err := os.WriteFile(wrapper, []byte("#!/bin/sh\ntest -f \"$HOME/ready\" || exit 1\nexec \"$TEST_CORE\" \"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h.hostdWS())
	defer srv.Close()
	stop := runCollector(t, bin, home, "--collect-only", "--hc", wrapper, "--mcp-port", "0",
		"--server", "ws"+strings.TrimPrefix(srv.URL, "http"), "--pair", testPairCode(t, h, "probe"))
	first := waitForDevice(t, h, true)
	awaitCollector(t, "metrics without Herdr", func() bool {
		peers := h.hostdHub.Machines()
		if len(peers) != 1 || peers[0].Metrics == nil {
			return false
		}
		c := peers[0].Metrics.Collector
		return c != nil && c.LastSuccessMS > 0 && c.CollectOnly && !c.Herdr && !c.MCP && c.Hook && c.Outbox
	})
	if !first.CollectOnly || first.CanUpgrade || first.MCPPort != 0 || !first.CanManage {
		t.Fatal("incorrect collector capabilities")
	}
	req := ServiceRequest{Name: first.Name, ConnectedMS: first.ConnectedMS, Action: "doctor"}
	if health, err := h.service(t.Context(), req); err != nil || !health.WS || health.Herdr || health.MCP ||
		health.Collector == nil || !health.Collector.Outbox || !health.Collector.Hook {
		t.Fatal("degraded health", health, err)
	}
	req.Action = "restart"
	if _, err := h.service(t.Context(), req); err == nil {
		t.Fatal("remote restart allowed")
	}
	// Collectors cannot use a remote launch to obtain the Hook environment.
	// Local integrations can explicitly select the paired collector.
	stream := h.hostdHub.Subscribe(t.Context(), 0)
	cmd := exec.CommandContext(t.Context(), bin, "hook", "PreToolUse", "--collector", "--agent-id", "t9")
	cmd.Env = append(collectorEnv(home), "WUWEI_HOSTD_HOOK_URL=http://127.0.0.1:1/", "WUWEI_HOSTD_HOOK_TOKEN=wrong")
	cmd.Stdin = strings.NewReader(`{"tool_name":"Read","tool_input":"private-marker"}`)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("local hook: %v %s", err, out)
	}
	select {
	case event := <-stream:
		if tool := event.GetTool(); tool == nil || tool.ToolName != "Read" || tool.InputJson != "" || event.AgentId != "probe/t9" {
			t.Fatal("missing or unredacted local event")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no local hook event")
	}
	writeLibraryFile(t, home, "ready", "ok")
	awaitCollector(t, "Herdr recovery on the same socket", func() bool {
		peers := h.hostdHub.Machines()
		return len(peers) == 1 && peers[0].ConnectedMS == first.ConnectedMS && peers[0].Metrics != nil && peers[0].Metrics.Collector != nil && peers[0].Metrics.Collector.Herdr
	})
	if _, err := h.hostdHub.Call(t.Context(), "probe", "herdr.spawn", struct{}{}); err == nil {
		t.Fatal("remote task allowed")
	}
	if _, _, err := h.hostdHub.Files("probe"); err == nil {
		t.Fatal("remote configuration allowed")
	}
	if _, ok := h.mcpStatus().Upgrades["probe"]; ok {
		t.Fatal("offered a remote upgrade")
	}
	stop()
	waitForDevice(t, h, false)
	runCollector(t, bin, home)
	if !waitForDevice(t, h, true).CollectOnly {
		t.Fatal("lost read-only mode on restart")
	}
}

func TestHostdWSCollectorPortAndStorage(t *testing.T) {
	bin := collectorBinary(t)
	h := testLibrary(t, nil, "", false)
	home := t.TempDir()
	srv := httptest.NewServer(h.hostdWS())
	defer srv.Close()
	occupied, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer occupied.Close()
	port := occupied.Addr().(*net.TCPAddr).Port
	stop := runCollector(t, bin, home, "--hc", buildWuweiHerdrPeer(t), "--mcp-port", strconv.Itoa(port),
		"--server", "ws"+strings.TrimPrefix(srv.URL, "http"), "--pair", testPairCode(t, h, "lab"))
	first := waitForDevice(t, h, true)
	if first.MCPPort != 0 {
		t.Fatal("reported occupied port")
	}
	doctor := ServiceRequest{Name: first.Name, ConnectedMS: first.ConnectedMS, Action: "doctor"}
	if report, err := h.service(t.Context(), doctor); err != nil || report.MCP || !report.WS || !report.Herdr {
		t.Fatal("unavailable MCP should not disable WS or Herdr", report, err)
	}
	occupied.Close()
	awaitCollector(t, "MCP recovery without reconnecting", func() bool {
		peers := h.hostdHub.Machines()
		return len(peers) == 1 && peers[0].ConnectedMS == first.ConnectedMS && int(peers[0].MCPPort) == port
	})
	stop()
	waitForDevice(t, h, false)

	dir := filepath.Join(home, ".config", "wuwei")
	if runtime.GOOS == "windows" {
		dir = filepath.Join(home, "Wuwei")
	}
	path := filepath.Join(dir, "hostd-outbox-"+first.DeviceID+".sqlite3")
	if err := os.Rename(path, path+".saved"); err != nil {
		t.Fatal(err)
	}
	const corrupt = "unreadable database"
	if err := os.WriteFile(path, []byte(corrupt), 0600); err != nil {
		t.Fatal(err)
	}
	stop = runCollector(t, bin, home)
	doctor.ConnectedMS = waitForDevice(t, h, true).ConnectedMS
	if report, err := h.service(t.Context(), doctor); err != nil || !report.WS || report.Collector == nil ||
		report.Collector.Outbox || report.Collector.Failures == 0 {
		t.Fatal("queue failure hidden from diagnostics", report, err)
	}
	cmd := exec.CommandContext(t.Context(), bin, "hook", "Stop", "--collector", "--agent-id", "t9")
	cmd.Env = collectorEnv(home)
	if out, err := cmd.CombinedOutput(); err == nil || !bytes.Contains(out, []byte("503")) {
		t.Fatalf("expected 503 on failed storage, got %v %s", err, out)
	}
	stop()
	if raw, err := os.ReadFile(path); err != nil || string(raw) != corrupt {
		t.Fatal("replaced an unreadable queue", err)
	}
}
