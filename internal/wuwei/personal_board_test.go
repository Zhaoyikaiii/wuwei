package wuwei

import (
	"maps"
	"strings"
	"testing"

	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
	"wuwei.local/app/internal/index"
	"wuwei.local/app/internal/personal"
)

func boardChat(root string) personalChatRequest {
	return personalChatRequest{
		personalInput: personalInput{ExcludeContext: true},
		Message:       "执行回归", AgentID: "board-example",
		BoardFollow: &boardFollowRequest{Root: root, Path: "tasks/ship.md", Machine: "devbox", Created: 124, SyncStatus: "todo"},
	}
}

func TestBoardSendFollowAndStop(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	req := boardChat(h.activeRoot())
	req.RequestID = strings.Repeat("1", 32)
	b := req.BoardFollow
	var out chatResult
	awaitChat(t, call, req, &out)
	if out.User.ActiveNote != "" || out.Assistant.Status != "done" || !out.Assistant.HostSnapshot ||
		!strings.Contains(out.Assistant.Content, "已开启进度跟进") || len(out.Assistant.Tools) != 2 {
		t.Fatalf("unexpected board receipt: %+v", out.Assistant)
	}
	get := &hostv2.GetAgentRequest{AgentId: req.AgentID}
	host.check(t, get)
	host.check(t, &hostv2.SendPromptRequest{AgentId: req.AgentID, Text: req.Message})
	host.check(t, get)
	// A lost HTTP response can be retried even after the watched task moved.
	call("chat", req, 202, nil)
	waitChatIdle(t, call)
	changed := *b
	changed.Created++
	reused := req
	reused.BoardFollow = &changed
	call("chat", reused, 409, nil)
	if len(host.requests) != 0 {
		t.Fatal("retried a delivered task")
	}
	body := map[string]string{"root": b.Root}
	check := func(state, column string) {
		t.Helper()
		var snapshot struct{ Links []boardTrackSnapshot }
		raw := call("tracking", body, 200, &snapshot)
		if strings.Contains(raw, "last") || strings.Contains(raw, "Evidence") || strings.Contains(raw, "工作中") || strings.Contains(raw, `"task"`) {
			t.Fatal("unexpected note or terminal data in snapshot")
		}
		if len(snapshot.Links) != 1 || snapshot.Links[0] != (boardTrackSnapshot{ID: req.AgentID, Path: b.Path,
			Machine: b.Machine, Created: b.Created, State: state, Progress: 40, SyncStatus: column}) {
			t.Fatal(raw)
		}
	}
	check("working", "in_progress")
	host.blockInfo.Store(true)
	if err := h.refreshAgentNotes(h.current); err != nil {
		t.Fatal(err)
	}
	host.check(t, get)
	check("blocked", "blocked")
	turn := &personalTurn{root: b.Root}
	before := trackingFile(t, turn, b.Path)
	if !strings.Contains(before, "status: blocked") || strings.Count(before, "wuwei-herdr:") != 1 {
		t.Fatal(before)
	}
	stop := map[string]any{"root": b.Root, "agent_id": req.AgentID, "path": b.Path, "machine": b.Machine, "created_ms": 123}
	call("tracking/stop", stop, 409, nil)
	check("blocked", "blocked")
	stop["created_ms"] = b.Created
	call("tracking/stop", stop, 200, nil)
	if raw := call("tracking", body, 200, nil); !strings.Contains(raw, `"links":[]`) {
		t.Fatal(raw)
	}
	if err := h.refreshAgentNotes(h.current); err != nil || len(host.requests) != 0 || before != trackingFile(t, turn, b.Path) {
		t.Fatal("stop must not affect the note or session", err)
	}
}

func TestBoardFollowRejectsStaleOrPrivateTargets(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	root := h.activeRoot()
	call("config", map[string]any{"ignored_paths": []string{"tasks/HIDDEN.md"}}, 200, nil)
	for _, change := range []func(*personalChatRequest){
		func(q *personalChatRequest) { q.BoardFollow.Root += "-stale" },
		func(q *personalChatRequest) { q.BoardFollow.Path = "tasks/HIDDEN.md" },
		func(q *personalChatRequest) { q.BoardFollow.Path = "tasks/../Plan.md" },
		func(q *personalChatRequest) { q.BoardFollow.Path = "/Plan.md" },
		func(q *personalChatRequest) { q.BoardFollow.SyncStatus = "done" },
		func(q *personalChatRequest) { q.BoardFollow.Created = 0 },
		func(q *personalChatRequest) { q.Message = "/pause" },
		func(q *personalChatRequest) { q.Message = "/logs" },
		func(q *personalChatRequest) { q.Message = "/resume" },
		func(q *personalChatRequest) { q.AgentID = "" },
		func(q *personalChatRequest) { q.ExcludeContext = false },
		func(q *personalChatRequest) { q.Selection = "selection" },
	} {
		q := boardChat(root)
		change(&q)
		call("chat", q, 400, nil)
	}
	call("tracking", map[string]string{"root": root + "-stale"}, 409, nil)
	for _, path := range []string{"tasks/build.md", "tasks/missing.md", "Plan.md"} {
		q := boardChat(root)
		q.BoardFollow.Path = path
		var out chatResult
		awaitChat(t, call, q, &out)
		if out.Assistant.Status != "error" {
			t.Fatal("unexpected delivery", path)
		}
	}
	if len(host.requests) != 0 {
		t.Fatal("invalid target reached the host")
	}
	for _, id := range []string{"board-replaced", "unmanaged", "board-rejected"} {
		q := boardChat(root)
		q.AgentID = id
		if id == "board-replaced" {
			q.BoardFollow.Created++
		}
		var out chatResult
		awaitChat(t, call, q, &out)
		host.check(t, &hostv2.GetAgentRequest{AgentId: id})
		if id == "board-rejected" {
			host.check(t, &hostv2.SendPromptRequest{AgentId: id, Text: q.Message})
		}
		if len(host.requests) != 0 || out.Assistant.Status != "error" {
			t.Fatal("unexpected delivery", id)
		}
	}
	if links, err := personal.LoadAgentLinks(h.personalChatDir(root)); err != nil || len(links) != 0 {
		t.Fatal("created a watcher without confirmed delivery", err)
	}
	if note := trackingFile(t, &personalTurn{root: root}, "tasks/ship.md"); strings.Contains(note, "wuwei-herdr:") {
		t.Fatal("modified note without confirmed delivery")
	}
}

func TestBoardTrackingFiltersPrivateLinks(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	root := h.activeRoot()
	call("config", map[string]any{"ignored_paths": []string{"tasks/HIDDEN.md"}}, 200, nil)
	links := map[string]personal.AgentLink{
		"private": {Path: "tasks/HIDDEN.md", Last: "secret"},
		"open":    {Path: "Plan.md", Last: "secret", Task: "secret"},
	}
	if err := personal.SaveAgentLinks(h.personalChatDir(root), links); err != nil {
		t.Fatal(err)
	}
	raw := call("tracking", map[string]string{"root": root}, 200, nil)
	if strings.Contains(raw, "private") || strings.Contains(raw, "HIDDEN") || strings.Contains(raw, "secret") || !strings.Contains(raw, "Plan.md") {
		t.Fatal(raw)
	}
}

func TestBoardRecipientWithoutWritePermission(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	req := boardChat(h.activeRoot())
	b := req.BoardFollow
	req.BoardRecipient = &boardRecipient{Root: b.Root, Machine: b.Machine, Created: b.Created}
	call("chat", req, 400, nil)
	req.BoardFollow = nil
	var out chatResult
	awaitChat(t, call, req, &out)
	host.check(t, &hostv2.GetAgentRequest{AgentId: req.AgentID})
	host.check(t, &hostv2.SendPromptRequest{AgentId: req.AgentID, Text: req.Message})
	if out.Assistant.Status != "done" || out.User.BoardPath != "" || len(out.Assistant.Tools) != 1 {
		t.Fatalf("unexpected direct receipt: %+v", out.Assistant)
	}
	req.BoardRecipient.Created++
	awaitChat(t, call, req, &out)
	host.check(t, &hostv2.GetAgentRequest{AgentId: req.AgentID})
	if len(host.requests) != 0 || out.Assistant.Status != "error" {
		t.Fatal("delivered to a reused session id")
	}
	req.Message = "/logs"
	awaitChat(t, call, req, &out)
	host.check(t, &hostv2.GetAgentRequest{AgentId: req.AgentID})
	if len(host.requests) != 0 || out.Assistant.Status != "error" {
		t.Fatal("queried logs of a reused session id")
	}
	if links, err := personal.LoadAgentLinks(h.personalChatDir(b.Root)); err != nil || len(links) != 0 {
		t.Fatal("plain message registered a watcher", err)
	}
}

func TestBoardDeliverySurvivesLocalConflict(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	req := boardChat(h.activeRoot())
	req.RequestID = strings.Repeat("2", 32)
	b := req.BoardFollow
	// An ambiguous marker can only be diagnosed by the guarded editor.
	original := "---\nstatus: todo\n---\n# Ship\nUser line <!-- wuwei-herdr:626f6172642d6578616d706c65 -->\n"
	writeLibraryFile(t, b.Root, b.Path, original)
	h.current.startIndex()
	waitForIndex(t, h.current)
	var out chatResult
	awaitChat(t, call, req, &out)
	host.check(t, &hostv2.GetAgentRequest{AgentId: req.AgentID})
	host.check(t, &hostv2.SendPromptRequest{AgentId: req.AgentID, Text: req.Message})
	host.check(t, &hostv2.GetAgentRequest{AgentId: req.AgentID})
	if out.Assistant.Status != "error" || !strings.Contains(out.Assistant.Content, "消息已送达，无需重发") ||
		len(out.Assistant.Tools) != 2 || out.Assistant.Tools[0].State != "completed" || out.Assistant.Tools[1].State != "failed" {
		t.Fatalf("lost delivery receipt: %+v", out.Assistant)
	}
	awaitChat(t, call, req, &out)
	if len(host.requests) != 0 || trackingFile(t, &personalTurn{root: b.Root}, b.Path) != original {
		t.Fatal("replayed a delivery or overwrote the conflicting note")
	}
	if links, err := personal.LoadAgentLinks(h.personalChatDir(b.Root)); err != nil || len(links) != 0 {
		t.Fatal("registered an invalid link", err)
	}
}

func TestBoardProgressOnlyAndStaleRecovery(t *testing.T) {
	h := lookupLibrary(t)
	installMockHost(t)
	call := personalTestAPI(t, h)
	req := boardChat(h.activeRoot())
	req.BoardFollow.SyncStatus = ""
	var out chatResult
	awaitChat(t, call, req, &out)
	root := h.activeRoot()
	turn := &personalTurn{root: root, dir: h.personalChatDir(root)}
	before := trackingFile(t, turn, req.BoardFollow.Path)
	if out.Assistant.Status != "done" || !strings.Contains(before, "status: todo") || !strings.Contains(before, "工作中 40%") {
		t.Fatalf("progress-only tracking moved the task or failed: %+v", out.Assistant)
	}
	link := trackingLink(t, turn, req.AgentID)
	link.Stale = true
	if err := personal.SaveAgentLinks(turn.dir, map[string]personal.AgentLink{req.AgentID: link, "offline": link}); err != nil {
		t.Fatal(err)
	}
	if err := h.refreshAgentNotes(h.current); err != nil {
		t.Fatal(err)
	}
	if trackingLink(t, turn, req.AgentID).Stale || !trackingLink(t, turn, "offline").Stale || before != trackingFile(t, turn, link.Path) {
		t.Fatal("retry did not reconcile the status independently of note edits")
	}
}

func TestPersonalTaskBriefing(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	root := h.activeRoot()
	call("config", map[string]any{"ignored_paths": []string{"tasks/HIDDEN.md"}}, 200, nil)
	req := map[string]any{"root": root, "briefing": true}
	type briefing struct {
		Tasks []index.BoardItem    `json:"tasks"`
		Links []boardTrackSnapshot `json:"links"`
	}
	var initial briefing
	// A local briefing works without a model, running host or tracked sessions.
	call("tracking", req, 200, &initial)
	if len(initial.Tasks) != 2 || len(initial.Links) > 0 {
		t.Fatalf("expected only blocked and in-progress notes: %+v", initial)
	}
	dir := h.personalChatDir(root)
	link := personal.AgentLink{Path: "tasks/ship.md", Machine: "devbox", Created: 4, State: "done", Task: "private prompt", Last: "private detail"}
	other := link
	other.Created++
	other.State = "permission"
	exit := int32(1)
	link = agentProgress(agentSummary{State: "done", ExitCode: &exit, Detail: "private failure"}, link)
	links := map[string]personal.AgentLink{
		"board-a": link, "board-b": other, "hidden": {Path: "tasks/HIDDEN.md"}, "done": {Path: "tasks/CLOSED.md"}, "plan": {Path: "Plan.md"},
	}
	if err := personal.SaveAgentLinks(dir, links); err != nil {
		t.Fatal(err)
	}
	var got briefing
	raw := call("tracking", req, 200, &got)
	for _, secret := range []string{"private", "Evidence", "HIDDEN", "CLOSED", "Plan.md", "Roadmap", root} {
		if strings.Contains(raw, secret) {
			t.Fatalf("disclosed %q in %s", secret, raw)
		}
	}
	if len(got.Tasks) != 3 || len(got.Links) != 2 || !got.Links[0].Failed || got.Links[1].State != "permission" {
		t.Fatal(raw)
	}
	if agentProgress(agentSummary{State: "done"}, link).Failed {
		t.Fatal("a successful retry kept an old failure")
	}
	want := map[string]string{"tasks/build.md": "in_progress", "tasks/waiting.md": "blocked", "tasks/ship.md": "todo"}
	for _, item := range got.Tasks {
		if item.Entity != "task" || want[item.Path] != item.Value || item.Title == "" || item.ContentHash == "" {
			t.Fatal(raw)
		}
		delete(want, item.Path)
	}
	if len(want) > 0 {
		t.Fatal(want)
	}
	// Only confirm previously visible tasks that really moved to done.
	req["previous"] = []string{"tasks/CLOSED.md", "tasks/HIDDEN.md", "gone.md", "Plan.md", "tasks/CLOSED.md"}
	var delta struct {
		briefing
		Completed []index.BoardItem `json:"completed"`
	}
	raw = call("tracking", req, 200, &delta)
	if len(delta.Tasks) != 3 || len(delta.Links) != 2 || len(delta.Completed) != 1 ||
		delta.Completed[0].Path != "tasks/CLOSED.md" || delta.Completed[0].Value != "done" ||
		strings.Contains(raw, "HIDDEN") || strings.Contains(raw, "private") || strings.Contains(raw, "gone.md") {
		t.Fatal(raw)
	}
	call("config", map[string]any{"ignored_paths": []string{"tasks/HIDDEN.md", "tasks/CLOSED.md"}}, 200, nil)
	if raw := call("tracking", req, 200, nil); strings.Contains(raw, "CLOSED") {
		t.Fatal(raw)
	}
	if regular := call("tracking", map[string]string{"root": root}, 200, nil); strings.Contains(regular, "content_hash") || !strings.Contains(regular, "Plan.md") {
		t.Fatal(regular)
	}
	call("tracking", map[string]any{"root": root + "-other", "briefing": true}, 409, nil)
	if after, err := personal.LoadAgentLinks(dir); err != nil || !maps.Equal(links, after) {
		t.Fatal("briefing modified tracking", err)
	}
}
