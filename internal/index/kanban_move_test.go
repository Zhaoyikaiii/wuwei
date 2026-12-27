package index

import (
	"errors"
	"strings"
	"testing"
)

func TestBoardMoveChecksEveryCardBeforeWriting(t *testing.T) {
	s, root := fixture(t)
	// Moves must enforce the effective task rules even when lint is disabled.
	write(t, root, schemaFilename, `properties:
  kind: {type: enum, values: [task, story]}
  status: {type: enum, values: [todo, active, done, global]}
entities:
  - entity: task
    match: {frontmatter: {key: kind, equals: task}}
    properties:
      status:
        type: enum
        values: [todo, active, done]
        transitions: {todo: [active], active: [done], done: []}
`)
	notes := map[string]string{
		"A.md":         "status: todo",
		"B.md":         "status: active",
		"C.md":         "status: done",
		"old.md":       "status: retired",
		"missing.md":   "title: New",
		"duplicate.md": "status: todo\nStatus: todo",
		"anchor.md":    "status: &state todo\ncopy: *state",
		"list.md":      "status: [todo]",
	}
	for name, fields := range notes {
		notes[name] = "---\nkind: task\n" + fields + "\n---\n# " + name
		write(t, root, name, notes[name])
	}
	syncNow(t, s, root)
	card := func(path, from, to string) BoardMove {
		return BoardMove{Path: path, Entity: "task", From: from, To: to, ExpectedHash: digest([]byte(notes[path]))}
	}
	a, b := card("A.md", "todo", "active"), card("B.md", "active", "done")
	badHash, missingHash, wrongEntity := b, b, b
	badHash.ExpectedHash, missingHash.ExpectedHash, wrongEntity.Entity = "oops", "", "note"
	for name, invalid := range map[string]BoardMove{
		"unsafe path":                       card("../B.md", "active", "done"),
		"repeated path":                     a,
		"bad hash":                          badHash,
		"missing hash":                      missingHash,
		"wrong entity":                      wrongEntity,
		"wrong old value":                   card("B.md", "todo", "active"),
		"unknown column":                    card("B.md", "active", "unknown"),
		"global value unavailable for task": card("B.md", "active", "global"),
		"same column":                       card("B.md", "active", "active"),
		"disallowed transition":             card("B.md", "active", "todo"),
		"terminal state":                    card("C.md", "done", "active"),
		"retired value":                     card("old.md", "retired", "active"),
		"unassigned":                        card("missing.md", "", "active"),
		"ambiguous key":                     card("duplicate.md", "todo", "active"),
		"anchor":                            card("anchor.md", "todo", "active"),
		"list":                              card("list.md", "todo", "active"),
	} {
		t.Run(name, func(t *testing.T) {
			res, err := s.MoveBoardCards(t.Context(), root, BoardMoveRequest{Field: "status", Moves: []BoardMove{a, invalid}})
			if !errors.Is(err, ErrInvalidEdit) || len(res.Results) != 0 {
				t.Fatalf("invalid move accepted: %+v %v", res, err)
			}
			if got := readTestNote(t, root, "A.md"); got != notes["A.md"] {
				t.Fatal("another card was partially updated")
			}
		})
	}
	for _, req := range []BoardMoveRequest{
		{Field: "status"}, {Moves: []BoardMove{a}}, {Field: "unknown", Moves: []BoardMove{a}},
		{Field: " Kind ", Moves: []BoardMove{card("A.md", "task", "story")}},
	} {
		if _, err := s.MoveBoardCards(t.Context(), root, req); !errors.Is(err, ErrInvalidEdit) {
			t.Fatalf("invalid request %+v: %v", req, err)
		}
	}
	// A save after the snapshot is a conflict even if only the body changed.
	external := notes["B.md"] + "\nExternal change."
	write(t, root, "B.md", external)
	for _, indexed := range []bool{false, true} {
		if indexed {
			syncNow(t, s, root)
		}
		res, err := s.MoveBoardCards(t.Context(), root, BoardMoveRequest{Field: "status", Moves: []BoardMove{a, b}})
		conflict, ok := errors.AsType[*HashConflict](err)
		if !ok || conflict.Path != b.Path || conflict.ContentHash != digest([]byte(external)) || len(res.Results) != 0 {
			t.Fatalf("indexed=%v: %+v %v", indexed, res, err)
		}
		if readTestNote(t, root, a.Path) != notes[a.Path] || readTestNote(t, root, b.Path) != external {
			t.Fatal("conflict overwrote a note")
		}
	}
}

func TestBoardMovePreservesFrontmatterAndUsesSnapshotHash(t *testing.T) {
	s, root := fixture(t)
	write(t, root, schemaFilename, `properties:
  phase: {type: enum, values: [draft, "true", "Bob's, phase: x"]}
`)
	const src = "\uFEFF---\r\n{title: 中文, Phase: draft, other: draft} # unchanged\r\n...\r\n# draft\r\n"
	write(t, root, "A.md", src)
	syncNow(t, s, root)
	if _, err := s.SaveSharedView(root, ViewRule{Name: "All", Layout: "kanban", GroupBy: "phase"}); err != nil {
		t.Fatal(err)
	}
	current, from := src, "draft"
	for _, tc := range []struct{ next, literal string }{{"true", "'true'"}, {"Bob's, phase: x", "'Bob''s, phase: x'"}, {"draft", "'draft'"}} {
		rows, err := s.BoardItems(t.Context(), root, BoardRequest{View: ViewRequest{Name: "All"}})
		if err != nil || len(rows) != 1 || rows[0].Value != from || rows[0].ContentHash != digest([]byte(current)) {
			t.Fatalf("wrong snapshot: %+v %v", rows, err)
		}
		req := BoardMoveRequest{Field: " PHASE ", Moves: []BoardMove{{Path: "A.md", Entity: "note", From: from, To: tc.next, ExpectedHash: rows[0].ContentHash}}}
		res, err := s.MoveBoardCards(t.Context(), root, req)
		want := strings.Replace(src, "Phase: draft", "Phase: "+tc.literal, 1)
		if err != nil || len(res.Results) != 1 || !res.Results[0].Updated || res.Results[0].ContentHash != digest([]byte(want)) || readTestNote(t, root, "A.md") != want {
			t.Fatalf("move to %q: %+v %v", tc.next, res, err)
		}
		current, from = want, tc.next
		syncNow(t, s, root)
	}
}

func TestBoardMoveRejectsIncompleteSnapshot(t *testing.T) {
	s, root := fixture(t)
	write(t, root, schemaFilename, "properties: {status: {type: enum, values: [todo, active]}}")
	const head = "---\nstatus: todo\n---\n# A\n"
	const full = head + "\nNever discard this paragraph.\n"
	write(t, root, "A.md", full)
	syncNow(t, s, root)
	// Simulate an index that retained the file version but lost part of the body.
	if _, err := s.db.ExecContext(t.Context(), "UPDATE notes SET content = ? WHERE path = 'A.md'", head); err != nil {
		t.Fatal(err)
	}
	s.snap.Store(&graphSnap{})
	req := BoardMoveRequest{Field: "status", Moves: []BoardMove{{
		Path: "A.md", Entity: "note", From: "todo", To: "active", ExpectedHash: digest([]byte(full)),
	}}}
	res, err := s.MoveBoardCards(t.Context(), root, req)
	if !errors.Is(err, ErrInvalidEdit) || len(res.Results) != 0 || readTestNote(t, root, "A.md") != full {
		t.Fatalf("incomplete snapshot was used for a write: %+v %v", res, err)
	}
}

func TestBoardMovePreservesRollbackError(t *testing.T) {
	recovery := errors.New("rollback failed, original saved at backup")
	err := boardMoveError(errors.Join(&EditConflict{Path: "A.md", ContentHash: "hash"}, recovery))
	conflict, ok := errors.AsType[*HashConflict](err)
	if !ok || conflict.Path != "A.md" || !errors.Is(err, recovery) || !strings.Contains(err.Error(), "backup") {
		t.Fatal(err)
	}
	if _, ok := errors.AsType[*EditConflict](err); ok {
		t.Fatal("exposed note body")
	}
}

func TestReviewedBoardMoveRequiresFinalCheck(t *testing.T) {
	s, root := fixture(t)
	write(t, root, schemaFilename, "properties: {status: {type: enum, values: [active, done]}}")
	const note = "---\nstatus: active\n---\n# A\n"
	write(t, root, "A.md", note)
	syncNow(t, s, root)
	req := BoardMoveRequest{Field: "status", Review: true, ReviewSessions: []BoardReviewSession{{ID: "one", Machine: "box", Created: 1, Turn: 2}},
		Moves: []BoardMove{{Path: "A.md", Entity: "note", From: "active", To: "done", ExpectedHash: digest([]byte(note))}}}
	if _, err := s.MoveBoardCards(t.Context(), root, req); !errors.Is(err, ErrInvalidEdit) {
		t.Fatal(err)
	}
	stale := errors.New("stale review")
	if _, err := s.MoveBoardCardsChecked(t.Context(), root, req, func() error { return stale }); !errors.Is(err, stale) || readTestNote(t, root, "A.md") != note {
		t.Fatal(err)
	}
	if _, err := s.MoveBoardCardsChecked(t.Context(), root, req, func() error { return nil }); err != nil || !strings.Contains(readTestNote(t, root, "A.md"), "status: done") {
		t.Fatal(err)
	}
}
