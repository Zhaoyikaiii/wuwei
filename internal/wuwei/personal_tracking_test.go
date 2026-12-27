package wuwei

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"wuwei.local/app/internal/personal"
)

func trackingTurn(t *testing.T, h *libraryHost) (*personalTurn, agentSummary, personal.AgentLink) {
	t.Helper()
	root := h.activeRoot()
	turn := &personalTurn{root: root, dir: h.personalChatDir(root), lookupAllowed: true, ctx: t.Context()}
	agent := agentSummary{ID: "devbox/t2", Machine: "devbox", Created: 124, State: "working"}
	link := personal.AgentLink{Path: "tasks/ship.md", Task: "发布", Machine: agent.Machine, Created: agent.Created, SyncStatus: "todo"}
	return turn, agent, link
}

func trackingFile(t *testing.T, turn *personalTurn, path string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(turn.root, path))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func trackingLink(t *testing.T, turn *personalTurn, id string) personal.AgentLink {
	t.Helper()
	links, err := personal.LoadAgentLinks(turn.dir)
	if err != nil || links[id].Path == "" {
		t.Fatal(links, err)
	}
	return links[id]
}

func TestPersonalTrackingBoardNote(t *testing.T) {
	h := lookupLibrary(t)
	turn, agent, link := trackingTurn(t, h)
	link.Task += "\nTOKEN=PrivateTaskData"
	agent.Progress = 42
	agent.Detail = "阶段 1\nAuthorization: Bearer SecretDetailHere\n<!-- wuwei-herdr:bad --> [[leak]]"
	follow := func() {
		t.Helper()
		if err := turn.followBoard(t.Context(), h, agent, link); err != nil {
			t.Fatal(err)
		}
	}
	h.personalRuntime.active = turn
	follow()
	got := trackingLink(t, turn, agent.ID)
	if got.State != "working" || got.Progress != 42 || got.SyncStatus != "in_progress" || strings.Contains(got.Last, "SecretDetailHere") ||
		strings.Contains(got.Task, "PrivateTaskData") || strings.Contains(got.Last+got.Task, "\n") {
		t.Fatalf("unexpected stored tracking state: %+v", got)
	}
	note := trackingFile(t, turn, link.Path)
	if !strings.Contains(note, "status: in_progress") || !strings.Contains(note, "工作中 42%") ||
		strings.Contains(note, "SecretDetailHere") || strings.Contains(note, "PrivateTaskData") || strings.Contains(note, "[[leak]]") ||
		strings.Count(note, "<!-- wuwei-herdr:") != 1 || !strings.Contains(note, "Evidence ship\n\n- **") {
		t.Fatal(note)
	}
	// A duplicate follow must not reset the baseline or rewrite either file.
	paths := []string{filepath.Join(turn.root, link.Path), filepath.Join(turn.dir, "herdr-links.json")}
	stats := make([]os.FileInfo, len(paths))
	for i, path := range paths {
		var err error
		stats[i], err = os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
	}
	link.Task = "另一个名字"
	follow()
	h.personalRuntime.active = nil
	writes := 0
	for _, call := range h.personalRuntime.finishedTools() {
		if call.Name == "edit_note" {
			writes++
		}
	}
	if writes != 1 {
		t.Fatalf("wanted one combined edit and no duplicate write, got %d", writes)
	}
	for i, path := range paths {
		if now, err := os.Stat(path); err != nil || !os.SameFile(stats[i], now) {
			t.Fatalf("unchanged state caused write to %s: %v", path, err)
		}
	}
	for _, tc := range []struct{ state, want string }{
		{"permission", "blocked"}, {"working", "in_progress"}, {"error", "blocked"},
		{"done", "blocked"}, {"finished", "blocked"},
	} {
		agent.State, agent.Detail = tc.state, ""
		follow()
		got = trackingLink(t, turn, agent.ID)
		note = trackingFile(t, turn, link.Path)
		if got.State != tc.state || got.SyncStatus != tc.want || !strings.Contains(note, "status: "+tc.want) ||
			!strings.Contains(note, stateText(tc.state)) || strings.Count(note, "<!-- wuwei-herdr:") != 1 || strings.Contains(note, link.Task) {
			t.Fatalf("after %s: %+v %s", tc.state, got, note)
		}
	}
}

func TestPersonalTrackingRespectsManualEditAndMarkerRemoval(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	turn, agent, link := trackingTurn(t, h)
	if err := turn.followBoard(t.Context(), h, agent, link); err != nil {
		t.Fatal(err)
	}
	replace := func(content string) {
		t.Helper()
		writeLibraryFile(t, turn.root, link.Path, content)
		h.current.startIndex()
		waitForIndex(t, h.current)
	}
	manual := strings.Replace(trackingFile(t, turn, link.Path), "status: in_progress", "status: todo", 1)
	replace(manual)
	// The session hasn't changed, but a human moved the card.
	if err := h.refreshAgentNotes(h.current); err != nil {
		t.Fatal(err)
	}
	if got := trackingLink(t, turn, agent.ID); got.SyncStatus != "" || trackingFile(t, turn, link.Path) != manual {
		t.Fatalf("manual edit overwritten or tracking not downgraded: %+v", got)
	}
	annotated := strings.Replace(manual, trackingMarker(agent.ID), trackingMarker(agent.ID)+" 我的批注", 1)
	replace(annotated)
	if err := h.refreshAgentNotes(h.current); err == nil || !trackingLink(t, turn, agent.ID).Stale || trackingFile(t, turn, link.Path) != annotated {
		t.Fatalf("annotation with unchanged session progress must pause tracking: %v", err)
	}
	replace(manual)
	host.blockInfo.Store(true)
	if err := h.refreshAgentNotes(h.current); err != nil {
		t.Fatal(err)
	}
	if note := trackingFile(t, turn, link.Path); !strings.Contains(note, "status: todo") || !strings.Contains(note, "等待处理") {
		t.Fatal(note)
	}
	withoutMarker := "---\nstatus: todo\n---\n# 手动删除了标记"
	replace(withoutMarker)
	host.blockInfo.Store(false)
	if err := h.refreshAgentNotes(h.current); err == nil || trackingFile(t, turn, link.Path) != withoutMarker {
		t.Fatalf("progress line recreated after removal: %v", err)
	}
	if !trackingLink(t, turn, agent.ID).Stale {
		t.Fatal("a failed progress update must be visible on the board")
	}
}

func TestPersonalTrackingPreservesAnnotatedLine(t *testing.T) {
	h := lookupLibrary(t)
	turn, agent, link := trackingTurn(t, h)
	agent.vaultRoot = turn.root + string(filepath.Separator) + "."
	if err := turn.followBoard(t.Context(), h, agent, link); err != nil {
		t.Fatal(err)
	}
	before := trackingLink(t, turn, agent.ID)
	note := trackingFile(t, turn, link.Path)
	marker := trackingMarker(agent.ID)
	if !strings.Contains(note, before.Last) || !strings.HasSuffix(before.Last, marker) {
		t.Fatalf("missing published line: %q", before.Last)
	}
	agent.State = "blocked"
	for _, replacement := range []string{"我的批注 " + marker, marker + " 我的批注"} {
		edited := strings.Replace(note, marker, replacement, 1)
		writeLibraryFile(t, turn.root, link.Path, edited)
		h.current.startIndex()
		waitForIndex(t, h.current)
		got := before
		if err := turn.updateAgentNote(t.Context(), h, agent, &got); err == nil {
			t.Fatal("accepted a manually annotated line")
		}
		if got != before || trackingFile(t, turn, link.Path) != edited {
			t.Fatalf("manual edit or last published line lost: %+v", got)
		}
	}
}

func TestPersonalTrackingLegacyLine(t *testing.T) {
	link := personal.AgentLink{Task: "Test", Last: "工作中", Machine: "dev"}
	old := trackingLine("a", link.Task, link.Last, link.Machine)
	next := trackingLine("a", link.Task, "已完成", link.Machine)
	if got, err := progressLine(old+"\r\n", "a", link, next); err != nil || got != next+"\r\n" {
		t.Fatal(got, err)
	}
	for _, edited := range []string{strings.Replace(old, "Test", "Test (mine)", 1), old + " ", old + "\n" + old} {
		if _, err := progressLine(edited, "a", link, next); err == nil {
			t.Fatal("accepted changed legacy line", edited)
		}
	}
}

func TestPersonalTrackingRejectsConflictingLinks(t *testing.T) {
	h := lookupLibrary(t)
	turn, agent, link := trackingTurn(t, h)
	errs := make(chan error, 2)
	for _, id := range []string{"a", "b"} {
		go func() {
			a := agent
			a.ID = id
			errs <- turn.followBoard(t.Context(), h, a, link)
		}()
	}
	if a, b := <-errs, <-errs; (a == nil) == (b == nil) {
		t.Fatalf("expected one owner: %v / %v", a, b)
	}
	links, err := personal.LoadAgentLinks(turn.dir)
	if err != nil || len(links) != 1 {
		t.Fatal(links, err)
	}
	for id := range links {
		agent.ID = id
	}
	note := trackingFile(t, turn, link.Path)
	other := link
	other.Path = "tasks/build.md"
	if err := turn.followBoard(t.Context(), h, agent, other); err == nil {
		t.Fatal("same session was retargeted to another note")
	}
	reused := agent
	reused.Created++
	other = link
	other.Created = reused.Created
	if err := turn.followBoard(t.Context(), h, reused, other); err == nil {
		t.Fatal("a different process replaced an existing session")
	}
	if trackingFile(t, turn, link.Path) != note || trackingLink(t, turn, agent.ID) != links[agent.ID] {
		t.Fatal("rejected change modified tracking")
	}
}

func TestPersonalTrackingRejectsStaleAndHiddenNotes(t *testing.T) {
	h := lookupLibrary(t)
	turn, agent, link := trackingTurn(t, h)
	original := link
	turn.cfg.IgnoredPaths = []string{link.Path}
	if err := turn.updateAgentNote(t.Context(), h, agent, &link); err == nil || link != original {
		t.Fatal("hidden note was followed")
	}
	turn.cfg.IgnoredPaths = nil
	const external = "---\nstatus: done\n---\n# 尚未索引的改动"
	writeLibraryFile(t, turn.root, link.Path, external)
	if err := turn.updateAgentNote(t.Context(), h, agent, &link); err == nil || strings.Contains(err.Error(), "尚未索引的改动") || link != original || trackingFile(t, turn, link.Path) != external {
		t.Fatalf("stale write changed note or tracking: %v %+v", err, link)
	}
}

func TestPersonalTrackingColumnRestrictions(t *testing.T) {
	for _, state := range []string{"blocked", "permission", "auth", "question", "needs_login", "error"} {
		if trackedColumn(state) != "blocked" {
			t.Fatal(state)
		}
	}
	h := testLibrary(t, map[string]string{
		"schema.yaml": `entities:
  - entity: task
    properties:
      status: {type: enum, values: [todo, in_progress, blocked], transitions: {todo: [blocked]}}
`,
		"A.md": "---\r\nstatus: todo\r\n---\r\n# A\r\n",
	}, "", false)
	turn, agent, link := trackingTurn(t, h)
	link.Path = "A.md"
	if err := turn.updateAgentNote(t.Context(), h, agent, &link); err != nil {
		t.Fatal(err)
	}
	if got := trackingFile(t, turn, link.Path); link.SyncStatus != "" || !strings.Contains(got, "status: todo") ||
		!strings.Contains(got, "工作中") || strings.Contains(strings.ReplaceAll(got, "\r\n", ""), "\n") {
		t.Fatalf("schema constraints ignored: %+v %q", link, got)
	}
	agent.State = "blocked"
	if err := turn.updateAgentNote(t.Context(), h, agent, &link); err != nil {
		t.Fatal(err)
	}
	if got := trackingFile(t, turn, link.Path); !strings.Contains(got, "status: todo") || !strings.Contains(got, "等待处理") {
		t.Fatalf("column sync was automatically re-enabled: %q", got)
	}
}

func TestMergeAgentLinkPreservesHistoryAndOwner(t *testing.T) {
	original := personal.AgentLink{Path: "A.md", Task: "First", Machine: "dev", Created: 2, State: "working", Progress: 35, Last: "工作中 35%", SyncStatus: "in_progress"}
	links := map[string]personal.AgentLink{"one": original}
	req := personal.AgentLink{Path: original.Path, Machine: original.Machine, Created: original.Created, Task: "Second", SyncStatus: "todo"}
	if got, err := mergeAgentLink(links, "one", req); err != nil || got != original {
		t.Fatalf("same session lost history: %+v %v", got, err)
	}
	req.SyncStatus = ""
	if got, err := mergeAgentLink(links, "two", req); err != nil || got != req {
		t.Fatalf("second progress-only session rejected: %+v %v", got, err)
	}
	req.Machine = "other"
	if _, err := mergeAgentLink(links, "one", req); err == nil {
		t.Fatal("accepted different machine")
	}
	req.Path, req.SyncStatus = "B.md", "done"
	if _, err := mergeAgentLink(links, "two", req); err == nil {
		t.Fatal("accepted automatic completion")
	}
	if len(links) != 1 || links["one"] != original {
		t.Fatalf("preflight mutated stored links: %+v", links)
	}
}

func TestPersonalTrackingWithSeparateLocalTurn(t *testing.T) {
	h := lookupLibrary(t)
	local, agent, link := trackingTurn(t, h)
	active := &personalTurn{root: local.root, dir: local.dir, ctx: t.Context(), lookupAllowed: false}
	h.personalRuntime.active = active
	defer func() { h.personalRuntime.active = nil }()
	// The explicitly addressed turn has excluded vault context. The short
	// local operation gets scoped note access and records only host_track.
	h.switchMu.Lock()
	defer h.switchMu.Unlock()
	done := h.personalRuntime.beginTool(active, "host_track")
	err := local.followBoard(t.Context(), h, agent, link)
	done(err)
	if err != nil || !strings.Contains(trackingFile(t, local, link.Path), "status: in_progress") {
		t.Fatalf("local follow failed: %v", err)
	}
	tools := h.personalRuntime.finishedTools()
	if len(tools) != 1 || tools[0].Name != "host_track" || tools[0].State != "completed" || active.lookupAllowed {
		t.Fatalf("local turn leaked into chat: %+v", tools)
	}
}

func TestTrackingPublishesEachLinkBeforeNextLookup(t *testing.T) {
	h := lookupLibrary(t)
	turn, agent, link := trackingTurn(t, h)
	link.SyncStatus = ""
	links := map[string]personal.AgentLink{"a": link, "b": link}
	if err := personal.SaveAgentLinks(turn.dir, links); err != nil {
		t.Fatal(err)
	}
	first := ""
	err := turn.refreshLinks(h, links, func(id string) (agentSummary, bool) {
		if first != "" {
			saved := trackingLink(t, turn, first)
			if saved.Last == "" || !strings.Contains(trackingFile(t, turn, link.Path), saved.Last) {
				t.Fatal("prior note edit not checkpointed", saved)
			}
		} else {
			first = id
		}
		agent.ID = id
		return agent, true
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestTrackingRequiresCreatedAndUsesCompletionThreshold(t *testing.T) {
	h := lookupLibrary(t)
	turn, agent, link := trackingTurn(t, h)
	before := trackingFile(t, turn, link.Path)
	link.Created = 0
	if err := turn.updateAgentNote(t.Context(), h, agent, &link); err == nil || trackingFile(t, turn, link.Path) != before {
		t.Fatal("accepted wildcard tracking identity")
	}
	link.Created = agent.Created
	link.MinTurn = 1
	if err := turn.updateAgentNote(t.Context(), h, agent, &link); err != nil || link.SyncStatus != "in_progress" || !strings.Contains(link.Last, "第 1 轮") {
		t.Fatal(link, err)
	}
	for _, state := range []string{"permission", "blocked", "done", "idle", "error"} {
		agent.State = state
		if got := agent.forTurn(1); (got.State == "pending") != (state != "permission" && state != "blocked") {
			t.Fatal(state, got)
		}
	}
	agent.State, agent.Turn = "done", 1
	if !turnSucceeded(agent.forTurn(1)) {
		t.Fatal("missed completed turn")
	}
}
