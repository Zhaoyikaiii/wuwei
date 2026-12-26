package wuwei

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"wuwei.local/app/internal/index"
)

func TestKanbanWebAndDesktop(t *testing.T) {
	l := desktopLibrary(t)
	ctx, vault := t.Context(), t.TempDir()
	writeLibraryFile(t, vault, "schema.yaml", `lint: {enforce: true}
entities:
  - entity: task
    match: {frontmatter: {key: kind, equals: task}}
    properties:
      priority: {type: enum, values: [p1, p2]}
      status:
        type: enum
        values: [todo, in_progress, done]
        transitions: {todo: [in_progress], in_progress: [done], done: []}
  - entity: report
    match: {path: "reports/**"}
`)
	root, err := OpenFolder(l, vault)
	if err != nil {
		t.Fatal(err)
	}
	waitForIndex(t, l.host.current)
	handler := l.host.handler("4317", "")
	post := func(route string, body any, want int, out any) {
		t.Helper()
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "http://127.0.0.1:4317/api/"+route, bytes.NewReader(raw))
		r.Header.Set("X-Wuwei-Request", "1")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, r)
		if rec.Code != want {
			t.Fatalf("%s: got %d, want %d: %s", route, rec.Code, want, rec.Body)
		}
		if out != nil {
			if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
	}
	wrongFolder := index.CanvasNoteRequest{Path: "Report.md", Entity: "report"}
	post("canvas/new", canvasRequest[index.CanvasNoteRequest]{Root: root, Note: wrongFolder}, http.StatusBadRequest, nil)
	view := index.ViewRule{Name: "Tasks", Layout: "kanban", Entity: "task", Where: map[string]any{"status": "todo"}, CardFields: []string{"priority"}}
	var saved []index.ViewRule
	post("views", sharedViewSave{Root: root, View: view}, http.StatusOK, &saved)
	if len(saved) != 1 || saved[0].GroupBy != "status" {
		t.Fatalf("saved views: %+v", saved)
	}
	board := index.BoardRequest{View: index.ViewRequest{Name: view.Name}}
	if _, err := l.BoardItems(ctx, root+"-old", board); !errors.Is(err, errLibraryChanged) {
		t.Fatalf("stale library: %v", err)
	}
	post("canvas/board", canvasRequest[index.BoardRequest]{Root: root + "-old", Note: board}, http.StatusBadRequest, nil)
	note := index.CanvasNoteRequest{Path: "A.md", Entity: "task", Properties: map[string]string{"status": "todo", "priority": "p1"}, Body: "Keep this body."}
	var created index.EditResult
	post("canvas/new", canvasRequest[index.CanvasNoteRequest]{Root: root, Note: note}, http.StatusCreated, &created)
	checkBoard := func(want []index.BoardItem) {
		t.Helper()
		var web []index.BoardItem
		post("canvas/board", canvasRequest[index.BoardRequest]{Root: root, Note: board}, http.StatusOK, &web)
		desktop, err := l.BoardItems(ctx, root, board)
		if err != nil || !reflect.DeepEqual(web, want) || !reflect.DeepEqual(desktop, want) {
			t.Fatalf("web %+v, desktop %+v, want %+v: %v", web, desktop, want, err)
		}
	}
	item := index.BoardItem{Path: "A.md", Title: "A", Entity: "task", Value: "todo", Fields: map[string]string{"priority": "p1"}}
	checkBoard([]index.BoardItem{item})
	doc, err := l.Note(ctx, created.Path)
	if err != nil {
		t.Fatal(err)
	}
	current := doc.(index.Note)
	if created.ContentHash == "" || created.ContentHash != current.ContentHash {
		t.Fatalf("new note version: %+v", created)
	}
	move := func(next string, status int) SaveResult {
		t.Helper()
		proposed := strings.Replace(current.Content, "todo", next, 1)
		edit := index.EditRequest{Path: current.Path, ExpectedHash: current.ContentHash, Content: &proposed}
		var result SaveResult
		post("canvas/edit", canvasRequest[index.EditRequest]{Root: root, Note: edit}, status, &result)
		return result
	}
	move("done", http.StatusUnprocessableEntity)
	checkBoard([]index.BoardItem{item})
	moved := move("in_progress", http.StatusOK)
	if moved.ContentHash == "" || moved.ContentHash == created.ContentHash || moved.Conflict != nil {
		t.Fatalf("move result: %+v", moved)
	}
	stale := move("done", http.StatusOK)
	if stale.Conflict == nil || stale.Conflict.ContentHash != moved.ContentHash || !strings.Contains(stale.Conflict.CurrentContent, note.Body) {
		t.Fatalf("stale move did not preserve latest content: %+v", stale)
	}
	checkBoard([]index.BoardItem{})
	board.AllValues = true
	item.Value = "in_progress"
	checkBoard([]index.BoardItem{item})
}
