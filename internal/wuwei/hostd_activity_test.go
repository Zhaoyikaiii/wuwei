package wuwei

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"wuwei.local/app/internal/acp"
)

// Run the fixture under real CLI executable names. It waits for a handshake
// on stdin without executing any commands or opening the user's sessions.
func fixtureAgent(t *testing.T, hc, home, dir, name string) uint32 {
	t.Helper()
	raw, err := os.ReadFile(hc)
	if err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(home, name+filepath.Ext(hc))
	if err := os.WriteFile(bin, raw, 0700); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), bin, "connect", "private-marker")
	cmd.Dir, cmd.Env = dir, collectorEnv(home)
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = input.Close(); _ = cmd.Wait() })
	return uint32(cmd.Process.Pid)
}

func TestHostdWSAgentActivity(t *testing.T) {
	bin := collectorBinary(t)
	h := testLibrary(t, nil, "", false)
	srv := httptest.NewServer(h.hostdWS())
	defer srv.Close()
	hc := buildWuweiHerdrPeer(t)
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	repo := filepath.Join(home, "private-marker", "alpha")
	web := filepath.Join(repo, "web")
	logs := filepath.Join(home, ".codex", "sessions", "2026", "12", "28")
	for _, dir := range []string{web, filepath.Join(repo, ".git"), logs} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	const sid = "11111111-2222-4333-8444-555555555555"
	writeLibraryFile(t, logs, "rollout-date-"+sid+".jsonl", `{"type":"session_meta","payload":{"id":"11111111-2222-4333-8444-555555555555"}}
{"type":"turn_context","payload":{"model":"gpt-5.1"}}
{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":345,"input_tokens":300,"cached_input_tokens":125,"output_tokens":45,"reasoning_output_tokens":5}}}}
{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":345,"input_tokens":300,"cached_input_tokens":125,"output_tokens":45,"reasoning_output_tokens":5}}}}
{"type":"event_msg","payload":{"type":"task_complete","duration_ms":3200,"last_agent_message":"private-marker"}}
`)
	linked := fixtureAgent(t, hc, home, web, "codex")
	free := fixtureAgent(t, hc, home, web, "gemini")
	labels := map[string]string{"wuwei_group": "g-linked", "alma.session": "codex:id:" + sid, "untrusted": "private-marker"}
	terminals := []map[string]any{
		{"address": "t7", "agent": "codex", "state": "live", "pid": linked, "created_ms": time.Now().UnixMilli(), "labels": labels, "cwd": web},
		{"address": "t8", "agent": "codex", "state": "live", "labels": labels},
	}
	observe := func(details bool, flags ...string) {
		t.Helper()
		raw, err := json.Marshal(terminals)
		if err != nil {
			t.Fatal(err)
		}
		t.Setenv("WUWEI_TEST_HERDR_ACTIVITY", string(raw))
		stop := runCollector(t, bin, home, flags...)
		m := waitForDevice(t, h, true)
		if !m.CollectOnly {
			t.Fatal("lost read-only mode")
		}
		if details && labels["alma.session"] == "" {
			awaitCollector(t, "authenticated sampler without labels", func() bool {
				peers := h.hostdHub.Machines()
				if len(peers) != 1 || peers[0].Metrics == nil || peers[0].Metrics.Activity == nil {
					return false
				}
				a := peers[0].Metrics.Activity
				if len(a.Usage) > 0 {
					t.Fatal("read session logs without explicit binding")
				}
				for _, p := range a.Processes {
					if p.PID == linked && p.Terminal == "t7" && p.Project == "web" {
						return a.Details
					}
				}
				return false
			})
			cmd := exec.CommandContext(t.Context(), bin, "hook", "PreToolUse", "--collector", "--agent-id", "t7", "--agent-kind", "codex")
			cmd.Env = collectorEnv(home)
			cmd.Stdin = strings.NewReader(`{"session_id":"` + sid + `","tool_name":"Read","tool_input":{"path":"private-marker"}}`)
			if err := cmd.Run(); err != nil {
				t.Fatal("hook failed", err)
			}
		}
		awaitCollector(t, "agent process and privacy settings", func() bool {
			peers := h.hostdHub.Machines()
			if len(peers) != 1 || peers[0].Metrics == nil || peers[0].Metrics.Activity == nil {
				return false
			}
			a := peers[0].Metrics.Activity
			var codex, gemini acp.AgentProcess
			for _, p := range a.Processes {
				switch p.PID {
				case linked:
					codex = p
				case free:
					gemini = p
				}
				if !details && (p.Project != "" || p.Repo != "" || p.GroupID != "") {
					t.Fatal("unexpected project metadata")
				}
			}
			if a.Details != details || codex.Terminal != "t7" || gemini.Kind != "gemini" {
				return false
			}
			if codex.Kind != "codex" || codex.Memory == 0 || gemini.Terminal != "" || gemini.GroupID != "" {
				t.Fatal("invalid process association")
			}
			if !details {
				if len(a.Usage) != 0 {
					t.Fatal("unexpected session metrics")
				}
				return true
			}
			if len(a.Usage) == 0 || codex.Project == "" {
				return false
			}
			u := a.Usage[0]
			if codex.Project != "web" || codex.Repo != "alpha" || codex.GroupID != "g-linked" || len(a.Usage) != 1 || u.Terminal != "t7" || u.Kind != "codex" || u.Model != "gpt-5.1" || u.Tokens == nil || *u.Tokens != 345 || u.LastTaskMS == nil || *u.LastTaskMS != 3200 {
				t.Fatal("incorrect project or duplicated session statistics")
			}
			if u.Breakdown == nil || *u.Breakdown != (acp.TokenBreakdown{Input: 175, CachedInput: 125, Output: 45}) {
				t.Fatal("invalid input, cache or output token breakdown")
			}
			raw, err := json.Marshal(a)
			if err != nil || strings.Contains(string(raw), "private-marker") || strings.Contains(string(raw), sid) || strings.Contains(string(raw), home) {
				t.Fatal("private metadata disclosed")
			}
			return true
		})
		stop()
		waitForDevice(t, h, false)
		history, err := h.deviceMetrics(t.Context(), m.DeviceID)
		if err != nil || len(history.Points) == 0 || history.Points[len(history.Points)-1].Agents < 2 {
			t.Fatal("missing aggregate history", err)
		}
		raw, err = json.Marshal(history)
		if err != nil || strings.Contains(string(raw), "alpha") || strings.Contains(string(raw), "gpt-5.1") || strings.Contains(string(raw), "pid") {
			t.Fatal("history retained live agent metadata")
		}
	}
	observe(false, "--collect-only", "--hc", hc, "--mcp-port", "0", "--server", "ws"+strings.TrimPrefix(srv.URL, "http"), "--pair", testPairCode(t, h, "probe"))
	observe(true, "--agent-details")
	delete(labels, "alma.session")
	observe(true) // Saved local consent, binding from an authenticated Hook.
	observe(false, "--agent-details=false")
}
