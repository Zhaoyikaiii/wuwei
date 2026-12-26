package index

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
)

func TestQuickViewBoard(t *testing.T) {
	s, root := fixture(t)
	write(t, root, schemaFilename, `properties:
  priority: {type: enum, values: [p1, p2]}
entities:
  - entity: task
    match: {frontmatter: {key: kind, equals: task}}
    properties:
      status: {type: enum, values: [todo, done]}
`)
	for _, n := range []struct{ name, status, priority string }{{"A", "todo", "p1"}, {"B", "done", "p1"}, {"C", "todo", "p2"}} {
		write(t, root, n.name+".md", "---\nkind: task\nstatus: "+n.status+"\npriority: "+n.priority+"\n---\n# "+n.name+"\n")
	}
	syncNow(t, s, root)
	rule := ViewRule{Name: "任务", Layout: "kanban", Entity: "task", CardFields: []string{"priority"}, Where: map[string]any{"status": "todo", "priority": "p1"}}
	if _, err := s.SaveSharedView(root, rule); err != nil {
		t.Fatal(err)
	}
	views, err := loadViews(root)
	if err != nil || len(views) != 1 || views[0].Layout != "kanban" || views[0].GroupBy != "status" || !reflect.DeepEqual(views[0].CardFields, rule.CardFields) {
		t.Fatalf("roundtrip %+v: %v", views, err)
	}
	// 展开各列时只放宽当前分组字段，不能丢失优先级等其他条件。
	for _, tc := range []struct {
		name, field string
		all         bool
		want        int
	}{
		{"跟随原筛选", "status", false, 1}, {"展开状态", "status", true, 2}, {"展开优先级", "priority", true, 2}, {"非法分组", "unknown", true, -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rows, err := s.BoardItems(t.Context(), root, BoardRequest{View: ViewRequest{Name: "任务"}, Field: tc.field, AllValues: tc.all, Fields: []string{" Priority ", "STATUS"}})
			if tc.want < 0 {
				if err == nil {
					t.Fatal("unknown field accepted")
				}
				return
			}
			if err != nil || len(rows) != tc.want {
				t.Fatalf("%+v %v", rows, err)
			}
			for _, r := range rows {
				if r.Entity != "task" || r.Value == "" || tc.field == "status" && r.Fields["priority"] != "p1" {
					t.Fatalf("bad item %+v", r)
				}
			}
		})
	}
	for _, bad := range []ViewRule{{Name: "bad", Layout: "unknown"}, {Name: "bad", Layout: "kanban", GroupBy: "kind"}, {Name: "bad", Layout: "kanban", GroupBy: "missing"}} {
		if _, err := s.SaveSharedView(root, bad); err == nil {
			t.Fatal("invalid board saved")
		}
	}
}

func TestBoardFieldScopeAndDefaults(t *testing.T) {
	s, root := fixture(t)
	write(t, root, schemaFilename, `hierarchies: [{name: folders, source: filesystem_path}]
properties:
  priority: {type: enum, values: [p1, p2]}
entities:
  - entity: task
    match: {frontmatter: {key: kind, equals: task}}
    properties:
      status: {type: enum, values: [todo, done]}
  - entity: project
    match: {frontmatter: {key: kind, equals: project}}
    properties:
      stage: {type: enum, values: [planned, active]}
`)
	write(t, root, "work/docs/schema.yaml", "properties: {phase: {type: enum, values: [draft, final]}}\n")
	write(t, root, "work/docs/A.md", "---\nkind: task\nstatus: todo\nphase: draft\npriority: p1\n---\n# A")
	syncNow(t, s, root)
	view := ViewRule{Name: "任务", Entity: "task", Folder: "work", Layout: "kanban", GroupBy: "phase", CardFields: []string{"Priority"}}
	if _, err := s.SaveSharedView(root, view); err != nil {
		t.Fatal(err)
	}
	req := BoardRequest{View: ViewRequest{Name: view.Name}}
	rows, err := s.BoardItems(t.Context(), root, req)
	if err != nil || len(rows) != 1 || rows[0].Value != "draft" || rows[0].Fields["priority"] != "p1" {
		t.Fatalf("saved board defaults: %+v %v", rows, err)
	}
	req.Field = "stage"
	if _, err := s.BoardItems(t.Context(), root, req); !errors.Is(err, ErrInvalidQuery) {
		t.Fatalf("accepted enum scoped to another entity: %v", err)
	}
	for _, bad := range []ViewRule{
		{Name: view.Name, Layout: "kanban", Entity: "task", GroupBy: "stage"},
		{Name: view.Name, Layout: "kanban", Folder: "work/docs-old", GroupBy: "phase"},
	} {
		if _, err := s.SaveSharedView(root, bad); !errors.Is(err, ErrInvalidEdit) {
			t.Fatalf("saved out-of-scope view %+v: %v", bad, err)
		}
	}
	views, err := loadViews(root)
	if err != nil || len(views) != 1 || views[0].GroupBy != view.GroupBy || views[0].Folder != view.Folder {
		t.Fatalf("rejected edit changed the shared view: %+v %v", views, err)
	}
}

func TestBoardLegacyScalar(t *testing.T) {
	for _, tc := range []struct{ raw, want string }{{"false", "false"}, {"3", "3"}, {"old", "old"}, {"", ""}, {"[todo]", ""}} {
		d := docNode{content: "---\nStatus: " + tc.raw + "\n---\n# A"}
		prepDocText(&d)
		if got := boardValue(&d, "status"); got != tc.want {
			t.Errorf("%q: got %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestBoardScopedEnum(t *testing.T) {
	s, root := fixture(t)
	write(t, root, schemaFilename, "properties: {priority: {type: enum, values: [high, low]}}\n")
	write(t, root, "docs/schema.yaml", "properties: {phase: {type: enum, values: [draft, final]}}\n")
	write(t, root, "docs/A.md", "---\nPhase: draft\nPriority: high\n---\n# A")
	syncNow(t, s, root)
	view := ViewRule{Name: "文档", Layout: "kanban", GroupBy: "phase"}
	if _, err := s.SaveSharedView(root, view); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ field, want string }{{" PHASE ", "draft"}, {"Priority", "high"}} {
		rows, err := s.BoardItems(t.Context(), root, BoardRequest{View: ViewRequest{Name: view.Name}, Field: tc.field})
		if err != nil || len(rows) != 1 || rows[0].Value != tc.want {
			t.Fatalf("%s: %+v %v", tc.field, rows, err)
		}
	}
	write(t, root, "docs/schema.yaml", "properties: {}\n")
	syncNow(t, s, root)
	if _, err := loadViews(root); err != nil {
		t.Fatal(err)
	}
}

func TestSharedViewEdits(t *testing.T) {
	s, root := fixture(t)
	const schema = "properties: {priority: {type: integer}}\nentities: [{entity: task}]\n"
	write(t, root, schemaFilename, schema)
	check := func(got, want []ViewRule) {
		t.Helper()
		stored, err := loadViews(root)
		if err != nil || !reflect.DeepEqual(got, want) || !reflect.DeepEqual(stored, want) {
			t.Fatalf("returned %+v, stored %+v, want %+v: %v", got, stored, want, err)
		}
	}
	save := func(view ViewRule, want ...ViewRule) {
		t.Helper()
		got, err := s.SaveSharedView(root, view)
		if err != nil {
			t.Fatal(err)
		}
		check(got, want)
	}
	first := ViewRule{Name: "重点", Entity: "task", Where: map[string]any{"priority": map[string]any{"gte": 4}}}
	padded := first
	padded.Name = "  重点  "
	save(padded, first)
	second := ViewRule{Name: "Related", Description: "Incoming links", Anchor: "A.md", Direction: "incoming", Tags: []string{"news"}}
	save(second, first, second)
	updated := ViewRule{Name: first.Name, Query: "cache"}
	save(updated, updated, second)

	before := readTestNote(t, root, ViewsFilename)
	for _, bad := range []ViewRule{
		{Name: "  "}, {Name: first.Name, Entity: "missing"},
		{Name: "Bad", Where: map[string]any{"unknown": 1}},
		{Name: "Bad", Where: map[string]any{"priority": "high"}},
	} {
		if _, err := s.SaveSharedView(root, bad); !errors.Is(err, ErrInvalidEdit) {
			t.Fatalf("save %+v: %v", bad, err)
		}
	}
	if _, err := s.DeleteSharedView(root, "absent"); !errors.Is(err, ErrInvalidEdit) || !strings.Contains(err.Error(), "absent") {
		t.Fatal(err)
	}
	if got := readTestNote(t, root, ViewsFilename); got != before {
		t.Fatalf("rejected edit changed views: %s", got)
	}
	got, err := s.DeleteSharedView(root, "  重点 ")
	if err != nil {
		t.Fatal(err)
	}
	check(got, []ViewRule{second})
	got, err = s.DeleteSharedView(root, second.Name)
	if err != nil {
		t.Fatal(err)
	}
	check(got, []ViewRule{})
	if got := readTestNote(t, root, ViewsFilename); got != "views: []\n" {
		t.Fatal(got)
	}
	if got := readTestNote(t, root, schemaFilename); got != schema {
		t.Fatal("schema changed")
	}
}

func TestSharedViewEditsProtectExistingFiles(t *testing.T) {
	s, root := fixture(t)
	const legacy = "views: [{name: Legacy}]"
	write(t, root, schemaFilename, legacy)
	if _, err := s.SaveSharedView(root, ViewRule{Name: "New"}); err == nil || !strings.Contains(err.Error(), schemaFilename) {
		t.Fatalf("expected same schema error as loadViews, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, ViewsFilename)); !errors.Is(err, os.ErrNotExist) || readTestNote(t, root, schemaFilename) != legacy {
		t.Fatal("legacy schema was modified or shadowed")
	}
	write(t, root, schemaFilename, "{}")
	for _, raw := range []string{
		"views: [", "views: [{name: Old, typo: true}]", "views: [{name: Old}, {name: Broken, entity: unknown}]",
	} {
		write(t, root, ViewsFilename, raw)
		if _, err := s.SaveSharedView(root, ViewRule{Name: "New"}); !errors.Is(err, ErrInvalidEdit) {
			t.Fatal(raw, err)
		}
		if _, err := s.DeleteSharedView(root, "Old"); !errors.Is(err, ErrInvalidEdit) {
			t.Fatal(raw, err)
		}
		if got := readTestNote(t, root, ViewsFilename); got != raw {
			t.Fatalf("changed invalid file: %s", got)
		}
	}
}

func TestConcurrentSharedViewSaves(t *testing.T) {
	s, root := fixture(t)
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			if _, err := s.SaveSharedView(root, ViewRule{Name: fmt.Sprintf("View %d", i)}); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if views, err := loadViews(root); err != nil || len(views) != 8 {
		t.Fatal(views, err)
	}
}

func TestLegacyLeafViewsFallback(t *testing.T) {
	s, root := fixture(t)
	write(t, root, LegacyViewsFilename, "views:\n  - name: 旧视图\n    folder: projects/\n")
	views, err := loadViews(root)
	if err != nil || len(views) != 1 || views[0].Name != "旧视图" {
		t.Fatalf("expected legacy views fallback, got %+v err=%v", views, err)
	}
	saved, err := s.SaveSharedView(root, ViewRule{Name: "新视图", Query: "alpha"})
	if err != nil || len(saved) != 2 || saved[0].Name != "旧视图" || saved[1].Name != "新视图" {
		t.Fatalf("expected save to preserve legacy views into %s, got %+v err=%v", ViewsFilename, saved, err)
	}
}
