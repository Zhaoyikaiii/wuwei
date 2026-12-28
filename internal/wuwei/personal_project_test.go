package wuwei

import (
	"context"
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"

	"google.golang.org/grpc"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
	"wuwei.local/app/internal/index"
	"wuwei.local/app/internal/personal"
)

func TestProjectFeedAndPrerequisites(t *testing.T) {
	h := testLibrary(t, map[string]string{
		"schema.yaml": "properties:\n  status: {type: enum, values: [todo, in_progress, blocked, done]}\nentities:\n  - entity: task\n  - entity: project\nrelations:\n  - {name: belongs_to}\n  - {name: depends_on}\n",
		"project.md":  "---\nkind: project\n---\n# Release",
		"first.md":    "---\nkind: task\nstatus: done\n---\n# First",
		"second.md":   "---\nkind: task\nstatus: todo\nbelongs_to: '[[/project.md]]'\ndepends_on: '[[/first.md]]'\n---\n# Second\nprivate body",
		"third.md":    "---\nkind: task\nstatus: todo\ndepends_on: '[[/second.md]]'\n---\n# Third",
		"missing.md":  "---\nkind: task\nstatus: todo\ndepends_on: '[[/gone.md]]'\n---\n# Missing",
		"private.md":  "---\nkind: task\nstatus: todo\ndepends_on: '[[/ignored.md]]'\n---\n# Hidden prerequisite",
		"ignored.md":  "---\nkind: task\nstatus: done\n---\n# Secret",
	}, "", false)
	call := personalTestAPI(t, h)
	call("config", map[string]any{"ignored_paths": []string{"ignored.md"}}, 200, nil)
	req := map[string]any{"root": h.activeRoot(), "projects": true}
	var list index.ProjectList
	raw := call("tracking", req, 200, &list)
	for _, secret := range []string{"ignored.md", "Secret", "private body", "modified", "gone.md"} {
		if strings.Contains(raw, secret) {
			t.Fatalf("unexpected %q in %s", secret, raw)
		}
	}
	if len(list.Tasks) != 5 || list.Projects["project.md"] != "Release" {
		t.Fatal(raw)
	}
	for _, item := range list.Tasks {
		if (item.Path == "second.md") != list.Ready(item.Path, item.ContentHash) || list.Ready(item.Path, "old") {
			t.Fatalf("readiness: %+v", item)
		}
		if item.Path == "second.md" && (item.Project != "project.md" || len(item.Dependencies) != 1 || item.Dependencies[0] != "first.md") {
			t.Fatal(raw)
		}
		if (item.Path == "missing.md" || item.Path == "private.md") != item.Unresolved {
			t.Fatal(raw)
		}
	}
	req["dates"] = true
	call("tracking", req, 200, &list)
	for _, task := range list.Tasks {
		if task.Modified == 0 {
			t.Error(task.Path)
		}
	}
	req["root"] = "other"
	call("tracking", req, 409, nil)
}

func TestProjectAssignmentUsesCurrentVersion(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	req := boardChat(h.activeRoot())
	req.BoardFollow.ProjectVersion = "obsolete"
	req.RequestID = strings.Repeat("9", 32)
	var out chatResult
	awaitChat(t, call, req, &out)
	if !strings.Contains(out.Assistant.Content, "任务版本") {
		t.Fatal(out.Assistant.Content)
	}
	if len(host.requests) > 0 {
		t.Fatalf("sent stale assignment: %v", <-host.requests)
	}
}

func TestProjectHandoffRechecksSourceAtDelivery(t *testing.T) {
	for _, scenario := range []string{"unchanged", "new turn", "new summary", "source unlinked", "new instance", "different vault"} {
		t.Run(scenario, func(t *testing.T) {
			h := lookupLibrary(t)
			call := personalTestAPI(t, h)
			source := trackedBoardRequest(t, h, "board-source")
			req := boardChat(h.activeRoot())
			req.RequestID = strings.Repeat("a", 32)
			var changed atomic.Bool
			var sends atomic.Int32
			installMockHost(t, grpc.UnaryInterceptor(func(ctx context.Context, in any, _ *grpc.UnaryServerInfo, next grpc.UnaryHandler) (any, error) {
				switch r := in.(type) {
				case *hostv2.GetAgentRequest:
					a := &hostv2.AgentInstance{AgentId: r.AgentId, Machine: source.Machine, CreatedMs: source.Created,
						Source: hostv2.AgentSource_AGENT_SOURCE_MANAGED_HERDR, Turn: 3, State: "live",
						Status: &hostv2.AgentStatus{State: "idle"}}
					if r.AgentId == source.ID {
						a.Status.State, a.Status.Message = "done", "Original outcome"
						if changed.Load() {
							switch scenario {
							case "new turn":
								a.Turn++
							case "new summary":
								a.Status.Message = "Updated outcome"
							case "new instance":
								a.CreatedMs++
							}
						}
					} else if scenario == "different vault" {
						a.VaultRoot = source.Root + "-other"
					}
					return &hostv2.GetAgentResponse{Agent: a}, nil
				case *hostv2.ListRecentEventsRequest:
					return &hostv2.ListRecentEventsResponse{}, nil
				case *hostv2.SendPromptRequest:
					sends.Add(1)
				}
				return next(ctx, in)
			}))
			var preview boardExecution
			call("tracking/execution", source, 200, &preview)
			if len(preview.HandoffVersion) != 64 {
				t.Fatalf("missing handoff version: %+v", preview)
			}
			note, err := h.current.store.Note(t.Context(), source.Path)
			if err != nil {
				t.Fatal(err)
			}
			b := req.BoardFollow
			b.ProjectVersion, b.HandoffFrom, b.HandoffVersion = note.ContentHash, source.ID, preview.HandoffVersion
			changed.Store(true)
			if scenario == "source unlinked" {
				if err := personal.SaveAgentLinks(h.personalChatDir(source.Root), map[string]personal.AgentLink{}); err != nil {
					t.Fatal(err)
				}
			}
			var got chatResult
			awaitChat(t, call, req, &got)
			if scenario == "unchanged" {
				if sends.Load() != 1 || got.Assistant.Status != "done" {
					t.Fatal(sends.Load(), got.Assistant)
				}
				// A retry returns the original turn even after its note changed.
				call("chat", req, 202, nil)
				b.HandoffVersion = strings.Repeat("0", 64)
				call("chat", req, 409, nil)
				b.HandoffVersion = preview.HandoffVersion
				b.ProjectVersion = "other"
				call("chat", req, 409, nil)
				if sends.Load() != 1 {
					t.Fatal("redelivered handoff")
				}
			} else if sends.Load() != 0 || got.Assistant.Status != "error" {
				t.Fatal(sends.Load(), got.Assistant)
			}
		})
	}
}

func TestDraftGoalAndDesktopBridge(t *testing.T) {
	valid := "[{\"title\":\" A  B \",\"task\":\" Check \",\"send\":true}]"
	got, err := parsePlannedSteps("\x60\x60\x60json\n" + valid + "\n\x60\x60\x60")
	if err != nil || len(got) != 1 || got[0].Title != "A B" || got[0].Task != "Check" {
		t.Fatal(got, err)
	}
	for _, bad := range []string{"", "[]", "null", "[{}]", valid + valid, "[" + strings.Repeat(valid[1:len(valid)-1]+",", 20) + valid[1:]} {
		if _, err := parsePlannedSteps(bad); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
	t.Setenv("HOME", t.TempDir())
	t.Setenv("WUWEI_HOSTD_DISABLE", "1")
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	lib := NewLibrary(ctx, t.TempDir(), "")
	defer CloseLibrary(lib)
	root, err := OpenFolder(lib, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	waitForIndex(t, lib.host.current)
	for _, uri := range []string{"https://example.invalid/api/personal/config", "/api/personal/events", "/api/agent/start", "/api/personal/../agent/start"} {
		if _, err = lib.Personal(ctx, "GET", uri, ""); err == nil {
			t.Errorf("accepted %s", uri)
		}
	}
	body, _ := json.Marshal(map[string]any{"root": root, "projects": true})
	res, err := lib.Personal(ctx, "POST", "/api/personal/tracking", string(body))
	if err != nil || res.Status != 200 || !strings.Contains(res.Body, "\"tasks\":[]") {
		t.Fatal(res, err)
	}
	res, err = lib.Personal(ctx, "GET", "/api/personal/chat", "")
	if err != nil || res.Status != 200 || !json.Valid([]byte(res.Body)) {
		t.Fatal(res, err)
	}
	res, err = lib.Personal(ctx, "POST", "/api/personal/plan", string(body))
	if err != nil || res.Status != 400 {
		t.Fatal(res, err)
	}
	var frames []string
	err = WatchPersonal(ctx, lib, "local", func(frame string) error {
		frames = append(frames, frame)
		if len(frames) == 1 {
			rt := &lib.host.personalRuntime
			rt.mu.Lock()
			rt.broadcastLocked("state", map[string]string{"state": "working"})
			rt.mu.Unlock()
		} else {
			cancel()
		}
		return nil
	})
	if err != nil || len(frames) != 2 || !strings.Contains(frames[0], "snapshot") || !strings.Contains(frames[1], "working") || len(lib.host.personalRuntime.subscribers) > 0 {
		t.Fatal(frames, err)
	}
}

func TestProjectModelDraftOnly(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	var prompt string
	chatModel(t, h, func(input string) string {
		prompt = input
		return `[{"title":"Step one","task":"Check","action":"send","path":"outside.md"},{"title":"Step two","task":"Review"}]`
	})
	req := map[string]any{"root": h.activeRoot(), "goal": "Release checklist"}
	raw := call("plan", req, 200, nil)
	if !strings.Contains(prompt, "Release checklist") || strings.Contains(prompt, "Roadmap") || strings.Contains(prompt, "Evidence") ||
		strings.Contains(raw, "action") || strings.Contains(raw, "outside.md") || !strings.Contains(raw, "Step two") {
		t.Fatal(prompt, raw)
	}
	req["root"] = "other"
	call("plan", req, 409, nil)
}
