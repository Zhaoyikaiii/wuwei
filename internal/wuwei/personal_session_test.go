package wuwei

import (
	"context"
	"testing"

	"google.golang.org/grpc"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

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
