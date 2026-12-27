package wuwei

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	hostv1 "wuwei.local/app/internal/hostpb/wuwei/host/v1"
	"wuwei.local/app/internal/index"
	"wuwei.local/app/internal/personal"
)

func trackedBoardRequest(t *testing.T, h *libraryHost, id string) boardTrackRequest {
	t.Helper()
	b := *boardChat(h.activeRoot()).BoardFollow
	link := personal.AgentLink{Machine: b.Machine, Created: b.Created, Path: b.Path, Task: "private task", Last: "private progress"}
	if err := personal.SaveAgentLinks(h.personalChatDir(b.Root), map[string]personal.AgentLink{id: link}); err != nil {
		t.Fatal(err)
	}
	return boardTrackRequest{boardFollowRequest: b, ID: id}
}

func TestBoardTrackingExecution(t *testing.T) {
	h := lookupLibrary(t)
	req := trackedBoardRequest(t, h, "board/example")
	call := personalTestAPI(t, h)
	turn := &personalTurn{root: req.Root, dir: h.personalChatDir(req.Root)}
	before, link := trackingFile(t, turn, req.Path), trackingLink(t, turn, req.ID)
	installMockHost(t, grpc.UnaryInterceptor(func(ctx context.Context, in any, _ *grpc.UnaryServerInfo, next grpc.UnaryHandler) (any, error) {
		switch r := in.(type) {
		case *hostv1.GetAgentRequest:
			exit := &hostv1.AgentInstance{
				AgentId: r.AgentId, Machine: req.Machine, CreatedMs: req.Created, Source: hostv1.AgentSource_AGENT_SOURCE_MANAGED_HERDR,
				VaultRoot: req.Root, Kind: "codex", State: "finished", Turn: 9, HasExitCode: true, ExitCode: 1,
				Title: "private title", Cwd: "/private", Labels: map[string]string{"wuwei_task": "private prompt"},
				Status: &hostv1.AgentStatus{State: "working", Message: "Stopped\nTOKEN=privateValue", Title: "private spinner"},
			}
			return &hostv1.GetAgentResponse{Agent: exit}, nil
		case *hostv1.ListRecentEventsRequest:
			if r.Machine != req.Machine || r.AgentId != req.ID || r.Limit != 160 {
				return nil, status.Error(codes.InvalidArgument, "unscoped events")
			}
			tool := func(machine, id string, at uint64, name string) *hostv1.HostEvent {
				return &hostv1.HostEvent{AgentId: id, Machine: machine, TimestampMs: at, Payload: &hostv1.HostEvent_Tool{Tool: &hostv1.ToolActivityEvent{
					ToolName: name, Phase: "started", ToolCallId: "private call", InputJson: "private args", OutputJson: "private output",
				}}}
			}
			return &hostv1.ListRecentEventsResponse{Events: []*hostv1.HostEvent{
				tool("another", req.ID, 150, "private machine"), tool(req.Machine, "other", 150, "private session"),
				tool(req.Machine, req.ID, req.Created-1, "private old instance"), tool(req.Machine, req.ID, 150, "Read"),
				{Machine: req.Machine, AgentId: req.ID, TimestampMs: 151, Payload: &hostv1.HostEvent_Message{Message: &hostv1.MessageEvent{Text: "private chat"}}},
				{Machine: req.Machine, AgentId: req.ID, TimestampMs: 152, Payload: &hostv1.HostEvent_Permission{Permission: &hostv1.PermissionPromptEvent{
					Title: "private approval", ToolName: "Write", InputJson: "private arguments",
				}}},
			}}, nil
		}
		return next(ctx, in)
	}))
	var got executionSnapshot
	raw := call("tracking/execution", req, 200, &got)
	if got.Agent.ID != req.ID || got.Agent.Machine != req.Machine || !got.Agent.Herdr || got.Agent.State != "finished" ||
		got.CreatedMS != req.Created || got.Turn != 9 || got.ObservedMS == 0 || got.Detail != "Stopped •••" ||
		got.ExitCode == nil || *got.ExitCode != 1 || got.EventsUnavailable || len(got.Events) != 2 ||
		got.Events[0].Title != "Read" || got.Events[1].Title != "Write" || !strings.Contains(raw, `"progress":0`) ||
		strings.Contains(raw, "private") || strings.Contains(raw, "controls") || strings.Contains(raw, "tools") {
		t.Fatal(raw)
	}
	if trackingFile(t, turn, req.Path) != before || trackingLink(t, turn, req.ID) != link {
		t.Fatal("execution lookup changed tracking data")
	}
}

func TestBoardTrackingExecutionGuards(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	req := trackedBoardRequest(t, h, "board/example")
	for _, change := range []func(*boardTrackRequest){
		func(b *boardTrackRequest) { b.Root += "-other" },
		func(b *boardTrackRequest) { b.Machine = "" },
		func(b *boardTrackRequest) { b.Machine = "other" },
		func(b *boardTrackRequest) { b.ID = "" },
		func(b *boardTrackRequest) { b.ID = "unknown" },
		func(b *boardTrackRequest) { b.Created = 0 },
		func(b *boardTrackRequest) { b.Created++ },
		func(b *boardTrackRequest) { b.Path = "Plan.md" },
	} {
		bad := req
		change(&bad)
		call("tracking/execution", bad, 409, nil)
	}
	call("config", map[string]any{"ignored_paths": []string{req.Path}}, 200, nil)
	call("tracking/execution", req, 409, nil)
	if len(host.requests) != 0 {
		t.Fatal("invalid or hidden tracking reached host")
	}
	call("config", map[string]any{"ignored_paths": []string{"tasks/HIDDEN.md"}}, 200, nil)
	for id, code := range map[string]int{"missing": 409, "offline": 503} {
		call("tracking/execution", trackedBoardRequest(t, h, id), code, nil)
		host.check(t, &hostv1.GetAgentRequest{AgentId: id})
	}
}

func TestBoardTrackingExecutionRechecksIdentity(t *testing.T) {
	for _, scenario := range []string{"replaced", "untracked", "ignored", "removed", "other vault", "events unavailable"} {
		t.Run(scenario, func(t *testing.T) {
			h := lookupLibrary(t)
			req := trackedBoardRequest(t, h, "board/example")
			call := personalTestAPI(t, h)
			var reads atomic.Int32
			installMockHost(t, grpc.UnaryInterceptor(func(ctx context.Context, in any, _ *grpc.UnaryServerInfo, next grpc.UnaryHandler) (any, error) {
				switch in.(type) {
				case *hostv1.GetAgentRequest:
					res, err := next(ctx, in)
					a := res.(*hostv1.GetAgentResponse).Agent
					if reads.Add(1) == 2 && scenario == "replaced" {
						a.CreatedMs++
					}
					switch scenario {
					case "removed":
						a.Status = &hostv1.AgentStatus{State: "removed"}
					case "other vault":
						a.VaultRoot = req.Root + "-other"
					}
					return res, err
				case *hostv1.ListRecentEventsRequest:
					switch scenario {
					case "untracked":
						h.linksMu.Lock()
						defer h.linksMu.Unlock()
						if err := personal.SaveAgentLinks(h.personalChatDir(req.Root), map[string]personal.AgentLink{}); err != nil {
							return nil, err
						}
					case "ignored":
						if err := personal.SaveConfig(h.workspaceStateDir(), personal.Config{IgnoredPaths: []string{req.Path}}); err != nil {
							return nil, err
						}
					case "events unavailable":
						return nil, status.Error(codes.Unavailable, "unavailable")
					}
				}
				return next(ctx, in)
			}))
			if scenario == "events unavailable" {
				var got executionSnapshot
				raw := call("tracking/execution", req, 200, &got)
				if !got.EventsUnavailable || got.Events == nil || got.Agent.Progress != 40 {
					t.Fatal(raw)
				}
			} else if raw := call("tracking/execution", req, 409, nil); strings.Contains(raw, "agent") {
				t.Fatal(raw)
			}
		})
	}
}

func TestBoardReviewChecksEveryTrackedSession(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	req := trackedBoardRequest(t, h, "board/selected")
	dir := h.personalChatDir(req.Root)
	selected := personal.AgentLink{Machine: req.Machine, Created: req.Created, Path: req.Path, State: "done"}
	peer := selected
	peer.Created++
	peer.MinTurn = 8
	links := map[string]personal.AgentLink{
		req.ID: selected, "board/peer": peer, "board/unrelated": {Path: "Plan.md", State: "working"},
	}
	save := func() {
		t.Helper()
		if err := personal.SaveAgentLinks(dir, links); err != nil {
			t.Fatal(err)
		}
	}
	save()
	var scenario atomic.Value
	scenario.Store("done")
	var reads atomic.Int32
	installMockHost(t, grpc.UnaryInterceptor(func(ctx context.Context, in any, _ *grpc.UnaryServerInfo, next grpc.UnaryHandler) (any, error) {
		if _, ok := in.(*hostv1.GetHostInfoRequest); ok {
			return next(ctx, in)
		}
		reads.Add(1)
		switch r := in.(type) {
		case *hostv1.GetAgentRequest:
			a := &hostv1.AgentInstance{AgentId: r.AgentId, Machine: req.Machine, CreatedMs: req.Created, State: "done",
				Source: hostv1.AgentSource_AGENT_SOURCE_MANAGED_HERDR}
			switch r.AgentId {
			case req.ID:
				a.Turn = 5
			case "board/peer":
				a.CreatedMs = peer.Created
				a.Turn = peer.MinTurn
				a.Status = &hostv1.AgentStatus{Message: "private peer summary", State: "done"}
				switch mode := scenario.Load().(string); mode {
				case "previous":
					a.Turn--
				case "advanced":
					a.Turn++
				case "working", "permission", "error":
					a.Status.State = mode
				case "exit":
					a.HasExitCode, a.ExitCode = true, 1
				case "restarted":
					a.CreatedMs++
				case "offline":
					return nil, status.Error(codes.Unavailable, "private failure")
				case "added":
					if err := personal.SaveAgentLinks(dir, map[string]personal.AgentLink{req.ID: selected, "board/peer": peer, "board/new": selected}); err != nil {
						return nil, err
					}
				}
			default:
				t.Errorf("inspected unrelated session %q", r.AgentId)
			}
			return &hostv1.GetAgentResponse{Agent: a}, nil
		case *hostv1.ListRecentEventsRequest:
			if r.AgentId != req.ID {
				t.Error("read peer history")
			}
			return &hostv1.ListRecentEventsResponse{}, nil
		}
		t.Errorf("unexpected host call %T", in)
		return next(ctx, in)
	}))
	identities := []map[string]any{
		{"agent_id": req.ID, "machine": req.Machine, "created_ms": req.Created},
		{"agent_id": "board/peer", "machine": peer.Machine, "created_ms": peer.Created},
	}
	body := map[string]any{"root": req.Root, "path": req.Path, "agent_id": req.ID, "machine": req.Machine, "created_ms": req.Created}
	for _, bad := range [][]map[string]any{{}, identities[:1], {identities[0], identities[0]}} {
		body["review"] = bad
		call("tracking/execution", body, 409, nil)
	}
	body["review"] = identities
	stale := peer
	stale.Stale = true
	links["board/peer"] = stale
	save()
	call("tracking/execution", body, 409, nil)
	if reads.Load() != 0 {
		t.Fatal("invalid membership reached host")
	}
	links["board/peer"] = peer
	save()
	var verified []index.BoardReviewSession
	for _, mode := range []string{"previous", "working", "permission", "error", "exit", "offline", "restarted", "done", "added"} {
		scenario.Store(mode)
		code := 200
		switch mode {
		case "offline":
			code = 503
		case "restarted", "added":
			code = 409
		}
		var got boardExecution
		raw := call("tracking/execution", body, code, &got)
		if got.Verified && (len(got.ReviewSessions) != 2 || got.ReviewSessions[0].Turn != peer.MinTurn || got.ReviewSessions[1].Turn != 5) {
			t.Fatal("missing reviewed turn versions", raw)
		}
		if got.Verified {
			verified = got.ReviewSessions
		}
		if strings.Contains(raw, "private") || got.Verified != (mode == "done") ||
			code == 200 && !got.Verified && got.Pending != "board/peer" {
			t.Fatalf("%s: %s", mode, raw)
		}
	}

	// Acceptance must re-read every current turn, even for a task whose
	// note and session identities have stayed exactly the same.
	save()
	note, err := h.current.store.Note(t.Context(), req.Path)
	if err != nil {
		t.Fatal(err)
	}
	move := index.BoardMoveRequest{Field: "status", Review: true, ReviewSessions: verified, Moves: []index.BoardMove{
		{Path: req.Path, Entity: "task", ExpectedHash: note.ContentHash, From: "todo", To: "done"},
	}}
	for _, mode := range []string{"advanced", "working", "restarted", "added", "done"} {
		save()
		scenario.Store(mode)
		_, err := h.moveBoardCards(h.current, t.Context(), move)
		if (err == nil) != (mode == "done") {
			t.Fatalf("move after %s: %v", mode, err)
		}
	}
}

func TestVerifyBoardReviewRejectsStalePeers(t *testing.T) {
	const path = "task.md"
	links := map[string]personal.AgentLink{"a": {Path: path, Machine: "box", Created: 10}, "b": {Path: path, Machine: "box", Created: 20, MinTurn: 2}}
	versions := []index.BoardReviewSession{{ID: "a", Machine: "box", Created: 10, Turn: 1}, {ID: "b", Machine: "box", Created: 20, Turn: 2}}
	for _, change := range []string{"same", "turn", "working", "failure", "identity", "machine", "missing", "extra", "stale", "pending", "untracked", "duplicate"} {
		copyLinks := map[string]personal.AgentLink{"a": links["a"], "b": links["b"]}
		v := append([]index.BoardReviewSession(nil), versions...)
		b := copyLinks["b"]
		switch change {
		case "extra":
			copyLinks["c"] = b
		case "missing":
			v = v[:1]
		case "duplicate":
			v[1] = v[0]
		case "stale":
			b.Stale = true
			copyLinks["b"] = b
		case "pending":
			b.MinTurn++
			copyLinks["b"] = b
		case "untracked":
			delete(copyLinks, "b")
		}
		err := verifyBoardReview("/vault", path, v, copyLinks, func(id string) (*hostv1.AgentInstance, error) {
			a := &hostv1.AgentInstance{AgentId: id, Machine: "box", CreatedMs: links[id].Created, State: "done", Turn: 1, Source: hostv1.AgentSource_AGENT_SOURCE_MANAGED_HERDR}
			if id == "b" {
				a.Turn = 2
				switch change {
				case "turn":
					a.Turn++
				case "working":
					a.State = "working"
				case "failure":
					a.HasExitCode = true
					a.ExitCode = 1
				case "identity":
					a.CreatedMs++
				case "machine":
					a.Machine = "other"
				}
			}
			return a, nil
		})
		if (err == nil) != (change == "same") {
			t.Fatal(change, err)
		}
	}
}
