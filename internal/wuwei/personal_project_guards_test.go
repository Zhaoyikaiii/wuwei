package wuwei

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"google.golang.org/grpc"
	hostv1 "wuwei.local/app/internal/hostpb/wuwei/host/v1"
	"wuwei.local/app/internal/index"
)

// The destination and prerequisite change independently of the last index update.
func TestProjectAssignmentChecksDiskAndAvailability(t *testing.T) {
	for _, scenario := range []string{"reopened prerequisite", "edited task", "deleted prerequisite", "unreported state", "idle control"} {
		t.Run(scenario, func(t *testing.T) {
			h := testLibrary(t, map[string]string{
				"schema.yaml": "properties:\n  status: {type: enum, values: [todo, in_progress, blocked, done]}\nentities:\n  - entity: task\nrelations:\n  - {name: depends_on}\n",
				"first.md":    "---\nkind: task\nstatus: done\n---\n# First",
				"second.md":   "---\nkind: task\nstatus: todo\ndepends_on: '[[/first.md]]'\n---\n# Second",
			}, "", false)
			call := personalTestAPI(t, h)
			var sends atomic.Int32
			installMockHost(t, grpc.UnaryInterceptor(func(ctx context.Context, in any, _ *grpc.UnaryServerInfo, next grpc.UnaryHandler) (any, error) {
				switch r := in.(type) {
				case *hostv1.GetAgentRequest:
					a := &hostv1.AgentInstance{AgentId: r.AgentId, Machine: "devbox", CreatedMs: 124, Source: hostv1.AgentSource_AGENT_SOURCE_MANAGED_HERDR, State: "live", Controllable: true, Kind: "shell"}
					if scenario != "unreported state" {
						a.Kind = "codex"
						a.Status = &hostv1.AgentStatus{State: "idle"}
					}
					return &hostv1.GetAgentResponse{Agent: a}, nil
				case *hostv1.SendPromptRequest:
					sends.Add(1)
				}
				return next(ctx, in)
			}))
			req := boardChat(h.activeRoot())
			req.RequestID = strings.Repeat("a", 32)
			b := req.BoardFollow
			b.Path = "second.md"
			note, err := h.current.store.Note(t.Context(), b.Path)
			if err != nil {
				t.Fatal(err)
			}
			b.ProjectVersion = note.ContentHash
			switch scenario {
			case "reopened prerequisite":
				writeLibraryFile(t, h.activeRoot(), "first.md", "---\nkind: task\nstatus: todo\n---\n# First")
			case "deleted prerequisite":
				if err := os.Remove(h.activeRoot() + "/first.md"); err != nil {
					t.Fatal(err)
				}
			case "edited task":
				writeLibraryFile(t, h.activeRoot(), "second.md", "---\nkind: task\nstatus: done\n---\n# Changed")
			}
			var out chatResult
			awaitChat(t, call, req, &out)
			if scenario == "idle control" && sends.Load() != 1 {
				t.Error("expected one prompt when idle")
			}
			if scenario != "idle control" && sends.Load() != 0 {
				t.Error("unexpected dispatch", out.Assistant.Content)
			}
		})
	}
}

func TestProjectTurnFenceAndRebind(t *testing.T) {
	for _, receipt := range []uint64{0, 8, 10} {
		t.Run(fmt.Sprintf("receipt_%d", receipt), func(t *testing.T) {
			h := lookupLibrary(t)
			call := personalTestAPI(t, h)
			req := boardChat(h.activeRoot())
			req.RequestID = strings.Repeat("d", 32)
			b := req.BoardFollow
			old, err := h.current.store.Note(t.Context(), b.Path)
			if err != nil {
				t.Fatal(err)
			}
			b.ProjectVersion = old.ContentHash
			turn, _, _ := trackingTurn(t, h)
			var stage atomic.Int32
			expected := max(receipt, 8)
			installMockHost(t, grpc.UnaryInterceptor(func(ctx context.Context, in any, _ *grpc.UnaryServerInfo, next grpc.UnaryHandler) (any, error) {
				switch r := in.(type) {
				case *hostv1.GetAgentRequest:
					a := &hostv1.AgentInstance{AgentId: r.AgentId, Machine: b.Machine, CreatedMs: b.Created, VaultRoot: b.Root, Source: hostv1.AgentSource_AGENT_SOURCE_MANAGED_HERDR,
						State: "live", Turn: 7, Status: &hostv1.AgentStatus{State: "done", Message: "previous result"}}
					switch stage.Load() {
					case 1:
						a.Turn = expected - 1
					case 2:
						a.Turn = expected - 1
						a.Status = &hostv1.AgentStatus{State: "working"}
					case 3:
						a.Turn = expected
						a.Status.Message = "new result"
					case 4:
						a.VaultRoot = b.Root + "-other"
						a.Turn = expected + 1
						a.Status = &hostv1.AgentStatus{State: "blocked", Message: "other vault"}
					}
					return &hostv1.GetAgentResponse{Agent: a}, nil
				case *hostv1.SendPromptRequest:
					return &hostv1.SendPromptResponse{Accepted: true, Turn: receipt}, nil
				case *hostv1.ListRecentEventsRequest:
					return &hostv1.ListRecentEventsResponse{}, nil
				}
				return next(ctx, in)
			}))
			var out chatResult
			awaitChat(t, call, req, &out)
			if out.Assistant.Status != "done" {
				t.Fatal(out.Assistant.Content)
			}
			if link := trackingLink(t, turn, req.AgentID); link.MinTurn != expected || link.State != "pending" || strings.Contains(trackingFile(t, turn, b.Path), "previous result") {
				t.Fatal(link)
			}
			verify := boardExecutionRequest{
				boardTrackRequest: boardTrackRequest{ID: req.AgentID, boardFollowRequest: *b},
				Review:            []reviewSession{{req.AgentID, b.Machine, b.Created}},
			}
			for i, want := range []string{"pending", "pending", "working", "done"} {
				stage.Store(int32(i))
				var execution boardExecution
				raw := call("tracking/execution", verify, 200, &execution)
				if execution.Verified != (want == "done") || execution.Agent.State != want || strings.Contains(raw, "previous result") {
					t.Fatal(i, raw)
				}
			}
			if err := h.refreshAgentNotes(h.current); err != nil {
				t.Fatal(err)
			}
			before := trackingFile(t, turn, b.Path)
			saved := trackingLink(t, turn, req.AgentID)
			if !strings.Contains(before, "new result") || saved.Stale {
				t.Fatal(before)
			}
			stage.Store(4)
			if err := h.refreshAgentNotes(h.current); err == nil {
				t.Fatal("expected rebind to end progress updates")
			}
			saved.Stale = true
			if trackingFile(t, turn, b.Path) != before || trackingLink(t, turn, req.AgentID) != saved {
				t.Fatal("rebound session modified previous vault")
			}
			call("tracking/execution", verify, 409, nil)
		})
	}
}

func TestProjectReassignmentRetainsTurnAfterWriteConflict(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	req := boardChat(h.activeRoot())
	req.RequestID = strings.Repeat("b", 32)
	// The previous link survives but its progress marker has been deleted.
	tracked := trackedBoardRequest(t, h, req.AgentID)
	turn, _, _ := trackingTurn(t, h)
	before := trackingFile(t, turn, tracked.Path)
	note, err := h.current.store.Note(t.Context(), tracked.Path)
	if err != nil {
		t.Fatal(err)
	}
	req.BoardFollow.ProjectVersion = note.ContentHash
	installMockHost(t, grpc.UnaryInterceptor(func(ctx context.Context, in any, _ *grpc.UnaryServerInfo, next grpc.UnaryHandler) (any, error) {
		if r, ok := in.(*hostv1.GetAgentRequest); ok {
			return &hostv1.GetAgentResponse{Agent: &hostv1.AgentInstance{
				AgentId: r.AgentId, Machine: tracked.Machine, CreatedMs: tracked.Created,
				Source: hostv1.AgentSource_AGENT_SOURCE_MANAGED_HERDR, State: "live", Turn: 7,
				Status: &hostv1.AgentStatus{State: "done"},
			}}, nil
		}
		return next(ctx, in)
	}))
	var out chatResult
	awaitChat(t, call, req, &out)
	link := trackingLink(t, turn, req.AgentID)
	if !strings.Contains(out.Assistant.Content, "消息已送达，无需重发") || !link.Stale || link.MinTurn != 13 ||
		trackingFile(t, turn, tracked.Path) != before {
		t.Fatalf("lost delivery or credited previous turn: %+v %s", link, out.Assistant.Content)
	}
	call("tracking/execution", boardExecutionRequest{
		boardTrackRequest: tracked, Review: []reviewSession{{req.AgentID, tracked.Machine, tracked.Created}},
	}, 409, nil)
}

func TestProjectPrerequisitesAtBriefingAndWrite(t *testing.T) {
	h := testLibrary(t, map[string]string{
		"schema.yaml": "entities:\n  - entity: task\n    properties:\n      status: {type: enum, values: [todo, in_progress, done]}\nrelations:\n  - {name: depends_on}\n",
		"first.md":    "---\nkind: task\nstatus: todo\n---\n# First",
		"second.md":   "---\nkind: task\nstatus: in_progress\ndepends_on: '[[/first.md]]'\n---\n# Second",
	}, "", false)
	call := personalTestAPI(t, h)
	root := h.activeRoot()
	var brief struct {
		Tasks []struct {
			Path    string
			Waiting bool
		}
	}
	read := func(wait bool) {
		t.Helper()
		brief.Tasks = nil
		raw := call("tracking", map[string]any{"root": root, "briefing": true}, 200, &brief)
		if len(brief.Tasks) != 1 || brief.Tasks[0].Path != "second.md" || brief.Tasks[0].Waiting != wait || strings.Contains(raw, "first.md") {
			t.Fatal(raw)
		}
	}
	read(true)
	note, err := h.current.store.Note(t.Context(), "second.md")
	if err != nil {
		t.Fatal(err)
	}
	move := index.BoardMoveRequest{Field: "status", Review: true, Moves: []index.BoardMove{{Path: note.Path, Entity: "task", ExpectedHash: note.ContentHash, From: "in_progress", To: "done"}}}
	blocked := func() {
		t.Helper()
		if _, err := h.moveBoardCards(h.current, t.Context(), move); !errors.Is(err, errProjectChanged) {
			t.Fatalf("expected prerequisite conflict: %v", err)
		}
	}
	blocked()
	done := "---\nkind: task\nstatus: done\n---\n# First"
	writeLibraryFile(t, root, "first.md", done)
	h.current.startIndex()
	waitForIndex(t, h.current)
	read(false)
	call("config", map[string]any{"ignored_paths": []string{"first.md"}}, 200, nil)
	read(true)
	blocked()
	call("config", map[string]any{"ignored_paths": []string{}}, 200, nil)
	writeLibraryFile(t, root, "first.md", "---\nkind: task\nstatus: todo\n---\n# Reopened")
	blocked()
	writeLibraryFile(t, root, "first.md", done)
	if _, err := h.moveBoardCards(h.current, t.Context(), move); !errors.Is(err, errTrackingChanged) {
		t.Fatalf("review without session versions: %v", err)
	}
	move.Review = false
	if _, err := h.moveBoardCards(h.current, t.Context(), move); err != nil {
		t.Fatal(err)
	}
}

func TestProjectPlanValidatesAllEntitiesBeforeCreate(t *testing.T) {
	raw, err := os.ReadFile("../../examples/Personal/schema.yaml")
	if err != nil {
		t.Fatal(err)
	}
	h := testLibrary(t, map[string]string{"schema.yaml": string(raw)}, "", false)
	call := personalTestAPI(t, h)
	root := h.activeRoot()
	content := "---\nkind: task\nstatus: todo\n---\n# Step\n"
	for _, p := range []string{"tasks/next.md", "notes/next.md", "custom/next.md"} {
		var result struct {
			Invalid string `json:"invalid_path"`
		}
		call("plan/validate", map[string]any{"root": root, "notes": []index.CreateRequest{
			{Path: "tasks/first.md", Content: &content}, {Path: p, Content: &content},
		}}, 200, &result)
		if p == "tasks/next.md" && result.Invalid != "" || p != "tasks/next.md" && result.Invalid != p {
			t.Fatal(p, result)
		}
		if _, err := os.Stat(root + "/tasks"); !os.IsNotExist(err) {
			t.Fatal("validation changed the vault")
		}
	}
	call("plan/validate", map[string]string{"root": "other"}, 409, nil)
}
