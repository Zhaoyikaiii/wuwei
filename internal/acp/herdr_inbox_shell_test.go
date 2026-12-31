package acp

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"testing"
	"time"
)

func TestInboxShellInteractiveAttach(t *testing.T) {
	setupHerdrTestEnv(t, t.TempDir())
	t.Setenv("WUWEI_TEST_HERDR_ACTIVITY", `[
		{"address":"t7","pid":313,"created_ms":1234,"program":"zsh","state":"live"},
		{"address":"t8","pid":314,"created_ms":1234,"program":"zsh","state":"live"},
		{"address":"t9","pid":313,"created_ms":1234,"state":"live","status":{"state":"blocked","kind":"permission"}}
	]`)
	m := NewManager(Options{})
	defer m.CloseAll()
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	expected := HerdrInboxInput{HerdrInstance: HerdrInstance{PID: 313, CreatedMS: 1234}}
	req := HerdrWatchRequest{WatchID: "phone", Action: "open", Cols: 42, Rows: 20}
	call := func(action string) HerdrFrame {
		t.Helper()
		req.Action = action
		frame, err := m.WatchInboxShell(ctx, "t7", expected, req)
		if err != nil || frame.Ended != (action == "close") {
			t.Fatalf("%s: %+v %v", action, frame, err)
		}
		return frame
	}
	// A slow peer can send empty polling responses before the initial size.
	frame := call("open")
	for frame == (HerdrFrame{}) {
		frame = call("read")
	}
	if !frame.CanControl || frame.Cols != 42 || frame.Rows != 20 {
		t.Fatal(frame)
	}
	call("read") // initial screen
	req.Data = base64.StdEncoding.EncodeToString([]byte("中\x7f\t\x1b[A"))
	req.Action = "input"
	other := expected
	other.CreatedMS++
	if _, err := m.WatchInboxShell(ctx, "t7", other, req); err == nil {
		t.Fatal("accepted a different process on the same watch")
	}
	call("input")
	raw, err := base64.StdEncoding.DecodeString(call("read").Data)
	if err != nil || string(raw) != "received <中\x7f\t\x1b[A>\n" {
		t.Fatalf("unexpected input %q, %v", raw, err)
	}
	call("close")
	req.Action = "input"
	if _, err := m.WatchInboxShell(ctx, "t7", expected, req); err == nil {
		t.Fatal("accepted input after detach")
	}

	for _, addr := range []string{"t8", "t9", "t13"} {
		req.Action, req.WatchID = "open", addr
		bad := expected
		switch addr {
		case "t8":
			bad.PID++ // the actual attachment belongs to another process
		case "t13":
			bad.Turn = 1 // an Agent
		}
		if _, err := m.WatchInboxShell(ctx, addr, bad, req); err == nil {
			t.Fatalf("unexpectedly attached to %s", addr)
		}
	}
}

func TestInboxShellStopsAtForegroundAgent(t *testing.T) {
	bin, _ := setupHerdrTestEnv(t, t.TempDir())
	m := NewManager(Options{})
	defer m.CloseAll()
	current := herdrTermSnap{Address: "t1", PID: 77, CreatedMS: 80, State: "live", Program: "zsh"}
	installHerdrTestResponder(m, bin, func(method string, _ json.RawMessage) (any, error) {
		if method == "events.subscribe" {
			return map[string]any{"channel": 1, "terminals": []herdrTermSnap{current}}, nil
		}
		return map[string]any{"channel": 2, "terminal": current}, nil
	})
	instance := HerdrInboxInput{HerdrInstance: HerdrInstance{PID: current.PID, CreatedMS: current.CreatedMS}}
	req := HerdrWatchRequest{Action: "open", WatchID: "phone", Cols: 35, Rows: 16}
	if f, err := m.WatchInboxShell(t.Context(), "t1", instance, req); err != nil || !f.CanControl {
		t.Fatal(f, err)
	}
	// The shell PID did not change, but a key in flight must not answer the CLI.
	current.Foreground = &herdrForeground{PID: 91, Name: "codex"}
	req.Action, req.Data = "input", base64.StdEncoding.EncodeToString([]byte("y\r"))
	if _, err := m.WatchInboxShell(t.Context(), "t1", instance, req); !errors.Is(err, errInboxChanged) {
		t.Fatalf("input after Agent took foreground: %v", err)
	}
}

func TestInboxForegroundCLI(t *testing.T) {
	fg := &herdrForeground{PID: 123, Name: "node"}
	shell := herdrTermSnap{Address: "t1", Program: "zsh", State: "live", Foreground: fg}
	for _, tt := range []struct {
		argv []string
		want string
	}{
		{[]string{"node", "/opt/bin/codex.js"}, "codex"},
		{[]string{"node", "/lib/@anthropic-ai/claude-code/cli.js"}, "claude"},
		{[]string{"node", "/lib/@google/gemini-cli/dist/index.js"}, "gemini"},
		{[]string{"node", "server.js", "codex"}, "zsh"},
		{[]string{"node", "-e", "claude"}, "zsh"},
	} {
		fg.Argv = tt.argv
		items := inboxItems("", herdrListResult{Terminals: []herdrTermSnap{shell}})
		if got := items[0].Terminal.Program; got != tt.want {
			t.Errorf("program %q, want %q for %v", got, tt.want, tt.argv)
		}
	}
}

func TestSendInboxInputShellKeysAllowedOnlyOnUnguardedShell(t *testing.T) {
	bin, _ := setupHerdrTestEnv(t, t.TempDir())
	m := NewManager(Options{})
	defer m.CloseAll()
	current := herdrTermSnap{Address: "t1", PID: 77, CreatedMS: 80, State: "live", Program: "pwsh.exe"}
	var sent [][]string
	installHerdrTestResponder(m, bin, func(method string, params json.RawMessage) (any, error) {
		switch method {
		case "events.subscribe":
			return map[string]any{"channel": 1, "terminals": []herdrTermSnap{current}}, nil
		case "terminal.keys":
			var req struct {
				Keys []string `json:"keys"`
			}
			_ = json.Unmarshal(params, &req)
			sent = append(sent, req.Keys)
			return map[string]any{"ok": true}, nil
		default:
			return map[string]any{"ok": true}, nil
		}
	})
	expected := HerdrInboxInput{HerdrInstance: HerdrInstance{PID: 77, CreatedMS: 80}}
	for _, key := range []string{"tab", "up", "down", "left", "right", "ctrl+d", "ctrl+z"} {
		if err := m.SendInboxInput(t.Context(), "t1", expected, "", []string{key}); err != nil {
			t.Fatalf("shell key %q rejected: %v", key, err)
		}
	}
	if len(sent) != 7 {
		t.Fatalf("expected 7 shell key sends, got %d", len(sent))
	}
	// Agent foreground or guarded permission prompt must still reject shell-only keys.
	current.Foreground = &herdrForeground{PID: 91, Name: "codex"}
	if err := m.SendInboxInput(t.Context(), "t1", expected, "", []string{"tab"}); err == nil {
		t.Fatal("expected foreground agent to reject shell-only key")
	}
	current.Foreground = nil
	current.Status = json.RawMessage(`{"state":"permission","kind":"permission","msg":"allow?"}`)
	expected.Status, expected.Kind, expected.Message = "permission", "permission", "allow?"
	if err := m.SendInboxInput(t.Context(), "t1", expected, "", []string{"up"}); err == nil {
		t.Fatal("expected permission prompt to reject shell-only key")
	}
}
