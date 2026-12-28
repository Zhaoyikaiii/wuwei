package wuwei

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
	"wuwei.local/app/internal/personal"
)

func TestConversationCommandsAreLiteral(t *testing.T) {
	for text, want := range map[string]string{
		"/workspaces": "workspaces", "查看 Herdr 工作区状态": "workspaces", "Herdr 现在在做什么？": "workspaces", "当前工作区状态": "workspaces",
		"有哪些待处理草稿？": "drafts", "待处理的草稿": "drafts", "/memory": "drafts", "/drafts 2": "drafts",
		"把第二条存为事实": "fact", "第 1 条存为决定": "decision", "忽略第 3 条": "dismiss", "/approve 2": "fact", "第 1 条不采纳": "dismiss",
	} {
		if a, ok := directCommand(text); !ok || a.Kind != want {
			t.Errorf("%q got %v", text, a)
		}
	}
	for _, text := range []string{"确定", "不要把第 1 条存为事实", "第 1 条存为事实？", "举一个例子：忽略第1条", "/approve-me", "把第一条存为事实之后呢", "如果忽略第二条会怎样", "跳过这条", "草稿内容如下\n第 1 条存为决定"} {
		if a, ok := directCommand(text); ok {
			t.Errorf("ambiguous request %q matched %v", text, a)
		}
	}
	var r chatReply
	_ = json.Unmarshal([]byte(`{"reply":"x","review":{"for":"id","index":1,"action":"fact"}}`), &r)
	if r.review != nil {
		t.Fatal("model supplied a review")
	}
}

func TestConversationDraftReviewIsBoundToListAndVersion(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	root := t.TempDir()
	call("init", map[string]any{"dir": root, "bind": true}, 200, nil)
	write := func() string {
		name, err := personal.WriteInboxDraft(root, "personal-memory", "Test", "private draft text")
		if err != nil {
			t.Fatal(err)
		}
		return name
	}
	_ = write()
	_ = write()
	ask := func(text, id string) personal.ChatMessage {
		t.Helper()
		var result chatResult
		awaitChat(t, call, map[string]string{"message": text, "review_for": id}, &result)
		raw, _ := json.Marshal(result.Messages)
		if strings.Contains(string(raw), "private draft text") {
			t.Fatal("preview leaked into transcript")
		}
		return result.Assistant
	}
	list := ask("有哪些待处理草稿", "")
	if len(list.Drafts) != 2 || !list.DraftList {
		t.Fatal(list)
	}
	if ask("这条存为决定", list.ID).Review != nil || ask("第 1 条存为决定", "").Review != nil {
		t.Fatal("ambiguous or unbound review")
	}
	_ = write()
	result := ask("第 1 条存为决定", list.ID)
	if result.Review == nil || result.Review.Index != 1 || result.Review.Action != "decision" {
		t.Fatal(result)
	}
	if _, err := os.Stat(filepath.Join(root, "memory", "decisions", filepath.Base(list.Drafts[0].Path))); err != nil {
		t.Fatal(err)
	}
	if ask("/approve 1", list.ID).Review != nil {
		t.Fatal("duplicate review")
	}
	if got := ask("把第二条存为事实", list.ID); got.Review == nil || got.Review.Action != "fact" {
		t.Fatal(got)
	}
	if _, err := os.Stat(filepath.Join(root, "memory", "facts", filepath.Base(list.Drafts[1].Path))); err != nil {
		t.Fatal(err)
	}
	list = ask("/drafts", "")
	if len(list.Drafts) != 1 {
		t.Fatal(list)
	}
	file := filepath.Join(root, list.Drafts[0].Path)
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(file, append(raw, []byte("changed")...), 0600); err != nil {
		t.Fatal(err)
	}
	if ask("忽略这条", list.ID).Review != nil {
		t.Fatal("accepted stale draft")
	}
	next := ask("/memory", "")
	if ask("/dismiss 1", list.ID).Review != nil {
		t.Fatal("accepted stale batch")
	}
	if got := ask("忽略这条", next.ID); got.Review == nil || got.Review.Action != "dismiss" {
		t.Fatal(got)
	}
	if empty := ask("/drafts", ""); !empty.DraftList || len(empty.Drafts) != 0 {
		t.Fatal(empty)
	}
}

func TestConversationWorkspaceMetadata(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	root := h.activeRoot()
	dir := t.TempDir()
	turn := personalTurn{root: root, dir: dir, lookupAllowed: true}
	a, ok := personalAgent(&hostv2.AgentInstance{AgentId: "one", Cwd: "/private/project/src", Machine: "local", CreatedMs: 42, GroupId: "g", VaultRoot: "/another", Labels: map[string]string{"workspace": "C:\\private\\project"}})
	if !ok || a.Directory != "src" || a.Workspace != "project" {
		t.Fatal(a)
	}
	link := personal.AgentLink{Path: "Note.md", Machine: "local", Created: 42}
	for _, tc := range []struct {
		created                 uint64
		hidden, allowed, expect bool
	}{
		{42, false, true, true}, {43, false, true, false}, {42, true, true, false}, {42, false, false, false},
	} {
		link.Created = tc.created
		if err := personal.SaveAgentLinks(dir, map[string]personal.AgentLink{"one": link}); err != nil {
			t.Fatal(err)
		}
		turn.lookupAllowed = tc.allowed
		turn.cfg.IgnoredPaths = nil
		if tc.hidden {
			turn.cfg.IgnoredPaths = []string{"Note.md"}
		}
		info := &hostSummary{Agents: []agentSummary{a}}
		turn.attachWorkspaces(h, info)
		got := info.Agents[0].chat()
		if got.GroupName != "" || (got.LinkedNote != "") != tc.expect || got.GroupID != "g" {
			t.Fatal(got)
		}
		raw, _ := json.Marshal(info)
		if strings.Contains(string(raw), "/another") || strings.Contains(string(raw), "private") {
			t.Fatal(string(raw))
		}
	}
}

func TestWorkspaceConversationWithoutModel(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	ask := askPersonal(t, call, "查看 Herdr 工作区状态")
	if !ask.HostSnapshot || len(ask.Agents) != 1 || ask.Agents[0].ID != "term" || !strings.Contains(ask.Content, "Herdr") {
		t.Fatal(ask)
	}
	host.check(t, &hostv2.ListMachinesRequest{})
	host.check(t, &hostv2.ListAgentsRequest{Machine: "local"})
	var overview personalOverview
	call("overview", nil, 200, &overview)
	if !overview.Herdr || overview.Sessions != 1 || overview.Pending != nil {
		t.Fatal(overview)
	}
	host.check(t, &hostv2.ListMachinesRequest{})
	host.check(t, &hostv2.ListAgentsRequest{Machine: "local"})
	var result struct{ Agents []personal.ChatAgent }
	call("agents?id=one&id=term&id=three", nil, 200, &result)
	host.check(t, &hostv2.ListAgentsRequest{IncludeUnmanaged: true, IncludeFinished: true})
	if len(result.Agents) != 3 || result.Agents[1].ID != "term" || result.Agents[2].State != "removed" {
		t.Fatal(result)
	}
}

func TestWorkspaceConversationDispatchCurrentGroup(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	if err := SaveWorkspaceState(h.data, WorkspaceStateSnapshot{Root: h.activeRoot(), Groups: []WorkspaceGroupSnapshot{{ID: "group1", Selected: true, Name: "Research"}}}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		group   string
		exclude bool
		want    string
	}{{"group1", false, "group1"}, {"other", false, ""}, {"group1", true, ""}} {
		var result chatResult
		awaitChat(t, call, map[string]any{"message": "/dispatch codex@local 测试", "group_id": tc.group, "vault_only": true, "exclude_context": tc.exclude}, &result)
		host.check(t, &hostv2.SpawnAgentRequest{Kind: "codex", Command: "codex", Prompt: "测试", Labels: map[string]string{"wuwei_task": "测试"}, Machine: "local", VaultRoot: h.activeRoot(), GroupId: tc.want, StandaloneCliMode: true})
		if len(result.Assistant.Agents) != 1 || result.Assistant.Agents[0].ID != "term" {
			t.Fatal(result.Assistant)
		}
	}
	info := &hostSummary{Agents: []agentSummary{{ID: "term", Group: "group1", vaultRoot: h.activeRoot()}}}
	turn := personalTurn{root: h.activeRoot(), lookupAllowed: true}
	turn.attachWorkspaces(h, info)
	if info.Agents[0].chat().GroupName != "Research" {
		t.Fatal(info)
	}
}

func TestDraftReviewDoesNotCrossAnotherAnswer(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	root := t.TempDir()
	call("init", map[string]any{"dir": root, "bind": true}, 200, nil)
	name, err := personal.WriteInboxDraft(root, "personal-memory", "Test", "Draft body")
	if err != nil {
		t.Fatal(err)
	}
	list := askPersonal(t, call, "查看待处理草稿")
	chatModel(t, h, func(text string) string {
		if strings.Contains(text, "有 1 条待处理草稿。") || strings.Contains(text, "Draft body") {
			t.Error("local draft conversation leaked into prompt")
		}
		return `{"reply":"1. First task"}`
	})
	askPersonal(t, call, "List tasks")
	var result chatResult
	awaitChat(t, call, map[string]string{"message": "忽略第 1 条", "review_for": list.ID}, &result)
	if result.Assistant.Review != nil {
		t.Fatal(result.Assistant)
	}
	if _, err = personal.PreviewDraft(personal.Config{MemoryRoot: root}, name); err != nil {
		t.Fatal(err)
	}
}
