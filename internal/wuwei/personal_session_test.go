package wuwei

import (
	"context"
	"sync/atomic"
	"testing"

	"google.golang.org/grpc"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

func TestResumeRequiresAnInterruptedTurn(t *testing.T) {
	h := lookupLibrary(t)
	var state atomic.Value
	state.Store("idle")
	current := func(id string) *hostv2.AgentInstance {
		a := permissionAgent("gemini")
		a.AgentId, a.Pid = id, 15
		a.Status = &hostv2.AgentStatus{State: state.Load().(string)}
		return a
	}
	host := installMockHost(t, grpc.UnaryInterceptor(func(ctx context.Context, req any, _ *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		if get, ok := req.(*hostv2.GetAgentRequest); ok {
			return &hostv2.GetAgentResponse{Agent: current(get.AgentId)}, nil
		}
		return handler(ctx, req)
	}))
	call := personalTestAPI(t, h)
	read := func(status string) *sessionControls {
		t.Helper()
		state.Store(status)
		var snap executionSnapshot
		call("execution?id=t1&replies=1", nil, 200, &snap)
		host.check(t, &hostv2.ListRecentEventsRequest{AgentId: "t1", Limit: 160})
		return snap.Controls
	}
	for _, status := range []string{"idle", "done"} {
		c := read(status)
		if c == nil || !c.CanReceive || c.Pause || c.Resume {
			t.Fatalf("unexpected %s controls: %+v", status, c)
		}
		call("session", sessionAction{ID: "t1", Action: "resume", Version: c.Version}, 409, nil)
		call("session", sessionAction{ID: "t2", Action: "handoff", Version: h.sessionControls(t.Context(), current("t2")).Version,
			Target: "t1", TargetVersion: c.Version, Text: "检查变更"}, 200, nil)
		host.check(t, &hostv2.SendPromptRequest{AgentId: "t1", Text: "检查变更"})
	}
	start := read("working")
	call("session", sessionAction{ID: "t1", Action: "pause", Version: start.Version}, 200, nil)
	host.check(t, &hostv2.InterruptAgentRequest{AgentId: "t1"})
	if read("working").Resume {
		t.Fatal("interrupt is still pending")
	}
	paused := read("idle")
	if !paused.Resume || paused.Pause || !paused.CanReceive || read("idle").Version != paused.Version {
		t.Fatalf("missing or unstable resume: %+v", paused)
	}
	request := sessionAction{ID: "t1", Action: "resume", Version: paused.Version}
	call("session", request, 200, nil)
	host.check(t, &hostv2.SendPromptRequest{AgentId: "t1", Text: "请从上次中断的地方继续。"})
	call("session", request, 409, nil)
	if read("idle").Resume || len(host.requests) != 0 {
		t.Fatal("resume was offered twice")
	}
}

func TestPauseExpiresOnResultOrNewInput(t *testing.T) {
	for _, change := range []string{"done", "new turn", "new process", "message", "second pause", "resumed elsewhere"} {
		t.Run(change, func(t *testing.T) {
			h := &libraryHost{}
			a := permissionAgent("gemini")
			a.Pid = 15
			h.recordedInputs.markPaused(a)
			a.Status = &hostv2.AgentStatus{State: "idle"}
			before := h.sessionControls(t.Context(), a)
			switch change {
			case "done", "resumed elsewhere":
				a.Status.State = "done"
				if change == "resumed elsewhere" {
					a.Status.State = "working"
				}
				if h.sessionControls(t.Context(), a).Resume {
					t.Fatal("non-idle resume")
				}
				a.Status.State = "idle"
			case "new turn":
				a.Turn++
			case "new process":
				a.CreatedMs++
			case "message":
				h.recordedInputs.record(a.AgentId, int(a.Pid), a.CreatedMs, "new input", int(a.Turn), "idle")
			case "second pause":
				h.recordedInputs.markPaused(a)
			}
			after := h.sessionControls(t.Context(), a)
			if !before.Resume || after.Resume != (change == "second pause") || before.Version == after.Version {
				t.Fatalf("stale interruption: %+v -> %+v", before, after)
			}
		})
	}
}

func permissionAgent(provider string) *hostv2.AgentInstance {
	return &hostv2.AgentInstance{
		AgentId: "t1", Machine: "local", Kind: provider, State: "live", Controllable: true,
		Source: hostv2.AgentSource_AGENT_SOURCE_MANAGED_HERDR, CreatedMs: 100, Turn: 2,
		Status: &hostv2.AgentStatus{State: "blocked", Kind: "permission", Message: "Run tests?"},
	}
}

func TestSessionPauseAwaitingPermission(t *testing.T) {
	for _, provider := range []string{"codex", "agy", "claude", "claude-code", "gemini"} {
		t.Run(provider, func(t *testing.T) {
			h := lookupLibrary(t)
			host := installMockHost(t, grpc.UnaryInterceptor(func(ctx context.Context, req any, _ *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
				if get, ok := req.(*hostv2.GetAgentRequest); ok && get.AgentId == "t1" {
					return &hostv2.GetAgentResponse{Agent: permissionAgent(provider)}, nil
				}
				return handler(ctx, req)
			}))
			call := personalTestAPI(t, h)
			var snap executionSnapshot
			call("execution?id=t1&replies=1", nil, 200, &snap)
			host.check(t, &hostv2.ListRecentEventsRequest{AgentId: "t1", Limit: 160})
			if snap.Agent.State != "permission" || snap.Controls == nil || !snap.Controls.Pause || snap.Controls.Resume || snap.Controls.Version == "" {
				t.Fatalf("unexpected permission controls: %+v", snap.Controls)
			}
			action := sessionAction{ID: "t1", Action: "pause", Version: snap.Controls.Version}
			for _, state := range []string{"working", "permission"} {
				stale := permissionAgent(provider)
				stale.Status = &hostv2.AgentStatus{State: state, Message: "Different request"}
				previous := action
				previous.Version = availableControls(t.Context(), stale).Version
				call("session", previous, 409, nil)
			}
			call("session", sessionAction{ID: action.ID, Version: action.Version, Action: "resume"}, 409, nil)
			if len(host.requests) != 0 {
				t.Fatal("stale or unsupported action reached the terminal")
			}
			var result sessionAction
			call("session", action, 200, &result)
			if result.ID != action.ID || result.Action != "pause" {
				t.Fatalf("unexpected response: %+v", result)
			}
			host.check(t, &hostv2.InterruptAgentRequest{AgentId: action.ID})
			if len(host.requests) != 0 {
				t.Fatal("pause sent more than the interrupt")
			}
		})
	}
}

func TestPauseOnlyForLiveInterruptibleSessions(t *testing.T) {
	a := permissionAgent("agy")
	for _, status := range []*hostv2.AgentStatus{
		{State: "blocked", Kind: "auth"}, {State: "blocked", Kind: "question"}, {State: "blocked"},
		{State: "idle"}, {State: "done"}, {State: "error"},
	} {
		a.Status = status
		if c := availableControls(t.Context(), a); c != nil && c.Pause {
			t.Fatalf("unexpected pause for %v", status)
		}
	}
	a.Status = &hostv2.AgentStatus{State: "permission"}
	if c := availableControls(t.Context(), a); c == nil || !c.Pause {
		t.Fatal("a missing prompt must not prevent interruption")
	}
	for _, change := range []func(*hostv2.AgentInstance){
		func(a *hostv2.AgentInstance) { a.Controllable = false },
		func(a *hostv2.AgentInstance) { a.HasExitCode = true },
		func(a *hostv2.AgentInstance) { a.State = "finished" },
		func(a *hostv2.AgentInstance) { a.CreatedMs = 0 },
		func(a *hostv2.AgentInstance) { a.Kind = "zsh" },
	} {
		a := permissionAgent("agy")
		change(a)
		if c := availableControls(t.Context(), a); c != nil {
			t.Fatalf("unexpected controls: %+v", c)
		}
	}
}
