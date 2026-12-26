package index

import (
	"errors"
	"strings"
	"testing"
)

const trackerSchema = `entities:
  - entity: task
    match: {frontmatter: {key: kind, equals: task}}
    properties:
      status:
        type: enum
        values: [todo, in_progress, blocked, done]
        transitions:
          todo: [in_progress, blocked]
          in_progress: [blocked, done]
          blocked: [in_progress]
          done: []
`

func TestTrackerStatusEdit(t *testing.T) {
	root := t.TempDir()
	write(t, root, schemaFilename, trackerSchema)
	for _, tc := range []struct{ from, to, quoted string }{
		{"todo", "in_progress", "'todo'"},
		{"blocked", "in_progress", "blocked"},
		{"todo", "blocked", `"todo"`},
		{"in_progress", "blocked", "in_progress"},
	} {
		src := "\uFEFF---  \r\n# 保留\r\nkind: task\r\nStatus:  " + tc.quoted + "   # 原注释\r\ntitle: 其他\r\n...\r\n# " + tc.from + "\r\n"
		got, err := TrackerStatusEdit(root, "A.md", src, tc.from, tc.to)
		if want := strings.Replace(src, tc.from, tc.to, 1); err != nil || got != want {
			t.Fatalf("%s -> %s: got %q want %q: %v", tc.from, tc.to, got, want, err)
		}
	}
	const flow = "---\n{kind: task, title: 中文, status: 'todo'}\n---\n# todo"
	got, err := TrackerStatusEdit(root, "A.md", flow, "todo", "blocked")
	if err != nil || got != strings.Replace(flow, "todo", "blocked", 1) {
		t.Fatalf("flow mapping: %q %v", got, err)
	}
}

func TestTrackerStatusEditRejectsUnsafeChanges(t *testing.T) {
	root := t.TempDir()
	write(t, root, schemaFilename, trackerSchema)
	for _, tc := range []struct{ fields, from, to string }{
		{"status: todo", "todo", "done"},
		{"status: done", "done", "in_progress"},
		{"status: in_progress", "in_progress", "todo"},
		{"status: blocked", "todo", "in_progress"},
		{"status: todo", "todo", "todo"},
		{"status: todo\nStatus: todo", "todo", "blocked"},
		{"status: &s todo\nother: *s", "todo", "blocked"},
		{"other: &s todo\nstatus: *s", "todo", "blocked"},
		{"status: [todo]", "todo", "blocked"},
		{"status: |-\n  todo", "todo", "blocked"},
		{"status: !!str todo", "todo", "blocked"},
		{"status: \"to\\x64o\"", "todo", "blocked"},
		{"other: todo", "todo", "blocked"},
	} {
		src := "---\nkind: task\n" + tc.fields + "\n---\n# todo"
		if got, err := TrackerStatusEdit(root, "A.md", src, tc.from, tc.to); !errors.Is(err, ErrInvalidEdit) || got != "" {
			t.Errorf("accepted %+v: %q %v", tc, got, err)
		}
	}
}

func TestTrackerStatusEditChecksCurrentSchema(t *testing.T) {
	const note = "---\nkind: task\nstatus: todo\n---\n# A"
	for _, schema := range []string{
		"properties: {status: {type: enum, values: [todo, blocked]}}",
		"entities: [{entity: task, properties: {status: {type: string}}}]",
		"entities: [{entity: task, properties: {status: {type: enum, values: [todo, done]}}}]",
		strings.Replace(trackerSchema, "todo: [in_progress, blocked]", "todo: [in_progress]", 1),
		strings.Replace(trackerSchema, "key: kind, equals: task", "key: status, equals: todo", 1),
		trackerSchema + "constraints: [{when: {status: blocked}, require: [reason]}]\n",
	} {
		root := t.TempDir()
		write(t, root, schemaFilename, schema)
		if got, err := TrackerStatusEdit(root, "A.md", note, "todo", "blocked"); !errors.Is(err, ErrInvalidEdit) || got != "" {
			t.Errorf("accepted schema %q: %q %v", schema, got, err)
		}
	}
}
