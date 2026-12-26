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

func kanbanPost(t *testing.T, l *Library) func(string, any, int, any) {
	t.Helper()
	handler := l.host.handler("4317", "")
	return func(route string, body any, want int, out any) {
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
}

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
	post := kanbanPost(t, l)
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
	item := index.BoardItem{Path: "A.md", ContentHash: created.ContentHash, Title: "A", Entity: "task", Value: "todo", Fields: map[string]string{"priority": "p1"}}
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
	item.Value, item.ContentHash = "in_progress", moved.ContentHash
	checkBoard([]index.BoardItem{item})
}

func TestKanbanBatchMoveAndUndo(t *testing.T) {
	l := desktopLibrary(t)
	ctx, vault := t.Context(), t.TempDir()
	writeLibraryFile(t, vault, "schema.yaml", `entities:
  - entity: task
    match: {path: "*.md"}
    properties:
      status: {type: enum, values: [todo, in_progress, blocked]}
`)
	writeLibraryFile(t, vault, "A.md", "---\r\nStatus: 'todo'  # keep\r\n---\r\n# A\r\nBody A\r\n")
	writeLibraryFile(t, vault, "B.md", "---\nstatus: blocked\n---\n# B\nBody B\n")
	root, err := OpenFolder(l, vault)
	if err != nil {
		t.Fatal(err)
	}
	waitForIndex(t, l.host.current)
	post := kanbanPost(t, l)
	if _, err := l.SaveSharedView(ctx, root, index.ViewRule{Name: "Tasks", Layout: "kanban", Entity: "task"}); err != nil {
		t.Fatal(err)
	}
	board := func() []index.BoardItem {
		t.Helper()
		items, err := l.BoardItems(ctx, root, index.BoardRequest{View: index.ViewRequest{Name: "Tasks"}})
		if err != nil || len(items) != 2 {
			t.Fatalf("board: %+v %v", items, err)
		}
		return items
	}
	initial := board()
	req := index.BoardMoveRequest{Field: "status"}
	for _, item := range initial {
		req.Moves = append(req.Moves, index.BoardMove{
			Path: item.Path, Entity: item.Entity, From: item.Value, To: "in_progress", ExpectedHash: item.ContentHash,
		})
	}
	call := canvasRequest[index.BoardMoveRequest]{Root: root, Note: req}
	var moved index.BatchEditResult
	post("canvas/board-move", call, http.StatusOK, &moved)
	after := board()
	if len(moved.Results) != 2 {
		t.Fatalf("missing move results: %+v", moved)
	}
	undo := index.BoardMoveRequest{Field: req.Field}
	for i, result := range moved.Results {
		if !result.Updated || result.Path != initial[i].Path || result.ContentHash == initial[i].ContentHash ||
			result.ContentHash != after[i].ContentHash || after[i].Value != "in_progress" {
			t.Fatalf("move: %+v, board: %+v", result, after[i])
		}
		undo.Moves = append(undo.Moves, index.BoardMove{
			Path: result.Path, Entity: after[i].Entity, From: after[i].Value, To: initial[i].Value, ExpectedHash: result.ContentHash,
		})
	}
	var conflict struct {
		index.HashConflict
		Content *string `json:"current_content"`
	}
	post("canvas/board-move", call, http.StatusConflict, &conflict)
	if conflict.Path != after[0].Path || conflict.ContentHash != after[0].ContentHash || conflict.Content != nil {
		t.Fatalf("stale request: %+v", conflict)
	}
	reverted, err := l.MoveBoardCards(ctx, root, undo)
	if err != nil || len(reverted.Results) != 2 || !reflect.DeepEqual(board(), initial) {
		t.Fatalf("undo did not restore both original files: %+v %v", reverted, err)
	}
	// A single move uses the same workflow and indexing path as a batch.
	if _, err := l.SaveWorkflows(ctx, index.WorkflowSave{Root: root, YAML: `workflows:
  - id: start
    trigger: {entity: task, to: in_progress}
    actions: [{type: agent_prompt, prompt: "Review {{title}}"}]
`}); err != nil {
		t.Fatal(err)
	}
	req.Moves = req.Moves[:1]
	single, err := l.MoveBoardCards(ctx, root, req)
	if err != nil || len(single.Results) != 1 || len(single.Results[0].WorkflowActions) != 1 ||
		single.Results[0].WorkflowActions[0].Action.Prompt != "Review "+initial[0].Title {
		t.Fatalf("single move did not return workflow hint: %+v %v", single, err)
	}
	if _, err := OpenFolder(l, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	waitForIndex(t, l.host.current)
	post("canvas/board-move", call, http.StatusBadRequest, nil)
	if _, err := l.MoveBoardCards(ctx, root, req); !errors.Is(err, errLibraryChanged) {
		t.Fatalf("move after library switch: %v", err)
	}
}
