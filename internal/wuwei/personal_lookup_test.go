package wuwei

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"wuwei.local/app/internal/personal"
)

func lookupLibrary(t *testing.T) *libraryHost {
	t.Helper()
	h := testLibrary(t, map[string]string{
		"schema.yaml": `entities:
  - entity: task
    match: {path: "tasks/**"}
    properties:
      status: {type: enum, values: [todo, in_progress, blocked, done]}
`,
		"Plan.md": "# Roadmap\nRoadmap highlights",
	}, "", false)
	for _, dir := range []string{"tasks", ".wuwei"} {
		if err := os.MkdirAll(filepath.Join(h.activeRoot(), dir), 0700); err != nil {
			t.Fatal(err)
		}
	}
	writeLibraryFile(t, h.activeRoot(), ".wuwei/views.yaml", `views:
  - {name: 正在做, entity: task, where: {status: in_progress}}
  - {name: 待办, entity: task, where: {status: todo}}
  - {name: 受阻, entity: task, where: {status: blocked}}
  - {name: 已完成, entity: task, where: {status: done}}
`)
	for name, status := range map[string]string{"ship": "todo", "build": "in_progress", "waiting": "blocked", "HIDDEN": "todo", "CLOSED": "done"} {
		writeLibraryFile(t, h.activeRoot(), "tasks/"+name+".md", "---\nstatus: "+status+"\n---\n# "+name+"\nEvidence "+name)
	}
	h.current.startIndex()
	waitForIndex(t, h.current)
	return h
}

func TestPersonalLookupTaskSummary(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	call("config", map[string]any{"ignored_paths": []string{"tasks/HIDDEN.md"}}, 200, nil)
	var prompts []string
	chatModel(t, h, func(prompt string) string {
		prompts = append(prompts, prompt)
		return `{"reply":"Task result","sources":[{"kind":"vault","path":"invented.md"}]}`
	})
	var res chatResult
	awaitChat(t, call, map[string]string{"message": "目前我还有哪些事情？"}, &res)
	if len(prompts) != 1 || len(res.Assistant.Sources) != 3 || len(res.Assistant.Tasks) != 3 || res.Assistant.LookupStatus != "found" {
		t.Fatalf("missing task sources: %+v / %s", res.Assistant, prompts)
	}
	for _, want := range []string{"Evidence ship", "in_progress", "Evidence waiting", "blocked", "Evidence build"} {
		if !strings.Contains(prompts[0], want) {
			t.Errorf("missing %q", want)
		}
	}
	for _, secret := range []string{"HIDDEN", "CLOSED", "Roadmap highlights", h.activeRoot()} {
		if strings.Contains(prompts[0], secret) {
			t.Errorf("disclosed %q", secret)
		}
	}
	if raw := call("chat", nil, 200, nil); strings.Contains(raw, "Evidence ship") || strings.Contains(raw, "invented.md") {
		t.Fatal(raw)
	}
	awaitChat(t, call, map[string]any{"message": "我有哪些待办", "exclude_context": true}, &res)
	if !strings.Contains(prompts[1], "lookup_disabled_for_turn") || len(res.Assistant.Sources) > 0 || res.Assistant.LookupStatus != "disabled" {
		t.Fatal("opt out bypassed")
	}
}

func TestPersonalLookupEmptyAndLimited(t *testing.T) {
	h := testLibrary(t, map[string]string{"Done.md": "- [x] done"}, "", false)
	call := personalTestAPI(t, h)
	chatModel(t, h, func(string) string { return `{"reply":"OK","lookup_status":"found"}` })
	var res chatResult
	awaitChat(t, call, map[string]string{"message": "目前我还有哪些事情？"}, &res)
	if res.Assistant.LookupStatus != "empty" || len(res.Assistant.Sources) != 0 {
		t.Fatalf("empty lookup: %+v", res.Assistant)
	}
	for i := range 17 {
		writeLibraryFile(t, h.activeRoot(), string(rune('a'+i))+".md", "- [ ] open")
	}
	h.current.startIndex()
	waitForIndex(t, h.current)
	awaitChat(t, call, map[string]string{"message": "目前我还有哪些事情？"}, &res)
	if res.Assistant.LookupStatus != "limited" || len(res.Assistant.Sources) != 16 {
		t.Fatalf("limited lookup: %+v", res.Assistant)
	}
}

func TestPersonalLookupMemoryAndNotes(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	mem := t.TempDir()
	call("init", map[string]any{"dir": mem, "bind": true}, 200, nil)
	writeLibraryFile(t, mem, "memory/decisions/style.md", "# Roadmap\nUse short paragraphs")
	writeLibraryFile(t, mem, "inbox/new.md", "Roadmap pending secret")
	writeLibraryFile(t, mem, "memory/facts/hidden.md", "Roadmap hidden secret")
	call("config", map[string]any{"ignored_paths": []string{"memory/facts"}}, 200, nil)
	var prompts []string
	chatModel(t, h, func(prompt string) string {
		prompts = append(prompts, prompt)
		switch len(prompts) {
		case 1:
			return `{"triggered_skills":["wuwei-skill"],"lookup":{"query":"Roadmap","memory":"Roadmap","tool":"edit_note"}}`
		case 2:
			return `{"reply":"Grounded answer"}`
		default:
			return `{"reply":"OK"}`
		}
	})
	var res chatResult
	awaitChat(t, call, map[string]string{"message": "Check my roadmap decisions"}, &res)
	if len(prompts) != 2 || len(res.Assistant.Sources) != 2 {
		t.Fatalf("%+v %#v", res, prompts)
	}
	if !strings.Contains(prompts[1], "Roadmap highlights") || !strings.Contains(prompts[1], "Use short paragraphs") ||
		strings.Contains(prompts[1], "pending secret") || strings.Contains(prompts[1], "hidden secret") || strings.Contains(prompts[0], "Use short paragraphs") {
		t.Fatalf("bad retrieval %s", prompts[1])
	}
}

func TestPersonalReadTools(t *testing.T) {
	h := lookupLibrary(t)
	ctx := t.Context()
	cfg, err := personal.LoadConfig(h.workspaceStateDir())
	if err != nil {
		t.Fatal(err)
	}
	turn := &personalTurn{ctx: ctx, root: h.activeRoot(), cfg: cfg, lookupAllowed: true}
	if schema, err := turn.taskViews(h.current); err != nil || len(schema.Views) != 3 {
		t.Fatal(err, schema)
	}
	if _, err := turn.readExcerpt(ctx, h.current, personalPath{Path: "private/a.md"}); err == nil {
		t.Fatal("read an ignored note")
	}
}

func TestPersonalLookupMarkdown(t *testing.T) {
	h := testLibrary(t, map[string]string{"Work.md": "# Work\n- [ ] Ship draft", "Other.md": "# Other\n- [x] Already done"}, "", false)
	call := personalTestAPI(t, h)
	chatModel(t, h, func(prompt string) string {
		if !strings.Contains(prompt, "Ship draft") || strings.Contains(prompt, "Already done") {
			t.Errorf("wrong checklist evidence: %s", prompt)
		}
		return `{"reply":"Ship draft"}`
	})
	awaitChat(t, call, map[string]string{"message": "/briefing"}, nil)
}

func TestPersonalReviewEndpoints(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	mem := t.TempDir()
	call("init", map[string]any{"dir": mem, "bind": true}, 200, nil)
	name, err := personal.WriteInboxDraft(mem, "memory", "Test", "Review this")
	if err != nil {
		t.Fatal(err)
	}
	var preview personal.DraftPreview
	call("draft?path="+name, nil, 200, &preview)
	if !strings.Contains(preview.Body, "Review this") {
		t.Fatal(preview)
	}
	req := personal.DraftReview{Path: name, Action: "fact"}
	call("review", req, 409, nil)
	req.Version = preview.Version
	if raw := call("review", req, 200, nil); !strings.Contains(raw, "memory/facts/") {
		t.Fatal(raw)
	}
	call("review", req, 409, nil)
	call("draft?path="+name, nil, 409, nil)
}

func TestPersonalLookupPartialViewsAndLongNotes(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	writeLibraryFile(t, h.activeRoot(), ".wuwei/views.yaml", "views:\n  - {name: In progress, entity: task, where: {status: in_progress}}\n")
	writeLibraryFile(t, h.activeRoot(), "Plan.md", "# Plan\n"+strings.Repeat("unrelated paragraph\n", 200)+"\nLateMatch evidence")
	h.current.startIndex()
	waitForIndex(t, h.current)
	chatModel(t, h, func(prompt string) string {
		if strings.Contains(prompt, `"evidence":`) {
			for _, v := range []string{"Evidence ship", "Evidence build", "LateMatch evidence"} {
				if !strings.Contains(prompt, v) {
					t.Errorf("missing %s", v)
				}
			}
			return `{"reply":"OK"}`
		}
		return `{"lookup":{"tasks":true,"query":"LateMatch"}}`
	})
	var res chatResult
	awaitChat(t, call, map[string]any{"message": "Find my open tasks and LateMatch", "vault_only": true, "active_note": "stale.md", "selection": "obsolete"}, &res)
	if len(res.Assistant.Sources) != 5 || res.User.ActiveNote != "" {
		t.Fatal(res)
	}
}
