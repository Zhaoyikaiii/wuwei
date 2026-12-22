package wuwei

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"wuwei.local/app/internal/acp"
	"wuwei.local/app/internal/index"
)

func TestMCPQuerySectionsSlicedReadAndGuardedEdit(t *testing.T) {
	longDoc := strings.Join([]string{
		"---",
		"aliases:",
		"  - Agent Loop Guide",
		"---",
		"# Agent Architecture",
		"",
		"## Intro",
		"Brief mention of ReAct in the overview.",
		"",
		"## Execution",
		"### ReAct Trajectory",
		"ReAct interleaves reasoning and actions.",
		"ReAct observes tool output before the next step.",
		"",
		"## Memory",
		"### Episodic Memory",
		"Redis connection pool hit timeout under heavy load.",
		"",
	}, "\n")
	h := testLibrary(t, map[string]string{
		"Long.md":  longDoc,
		"Other.md": "# Other\n\nReAct ReAct ReAct\n",
	}, "", false)
	a := h.current
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()

	clientTransport, serverTransport := mcp.NewInMemoryTransports()
	server, err := newMCPServer(a).Connect(ctx, serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	session, err := mcp.NewClient(&mcp.Implementation{Name: "slice-test", Version: "1"}, nil).Connect(ctx, clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()

	call := func(name string, args any, out any, wantErr bool) {
		t.Helper()
		res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil || res.IsError != wantErr {
			t.Fatalf("%s: res=%+v err=%v", name, res, err)
		}
		if out != nil {
			raw, err := json.Marshal(res.StructuredContent)
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(raw, out); err != nil {
				t.Fatal(err)
			}
		}
	}

	// 1. Multi-term keyword query locates exact section & line window.
	var qRes index.QueryResult
	call("query_vault", map[string]any{"mode": "keyword", "q": "redis timeout"}, &qRes, false)
	if len(qRes.Items) != 1 || qRes.Items[0].Path != "Long.md" || qRes.Fallback != "" {
		t.Fatalf("unexpected query result: %+v", qRes)
	}
	hit := qRes.Items[0]
	if !slices.Equal(hit.HeadingPath, []string{"Agent Architecture", "Memory", "Episodic Memory"}) || hit.SectionStart != 16 || hit.SectionEnd != 17 || hit.TotalLines != 17 {
		t.Fatalf("unexpected hit section coordinates: %+v", hit)
	}

	// 2. Alias title-tier ranking via MCP query_vault.
	var aliasRes index.QueryResult
	call("query_vault", map[string]any{"mode": "keyword", "q": "agent loop guide"}, &aliasRes, false)
	if len(aliasRes.Items) != 1 || aliasRes.Items[0].Path != "Long.md" {
		t.Fatalf("unexpected alias result: %+v", aliasRes)
	}

	// 3. Partial-match OR fallback surfaces fallback notice.
	var fbRes index.QueryResult
	call("query_vault", map[string]any{"mode": "keyword", "q": "redis timeout missingword"}, &fbRes, false)
	if len(fbRes.Items) != 1 || fbRes.Items[0].Path != "Long.md" || fbRes.Fallback == "" {
		t.Fatalf("expected fallback notice: %+v", fbRes)
	}

	// 4. Sliced read_note by from_line..to_line returns only that window + full-note content_hash.
	var win indexedNote
	call("read_note", noteInput{Path: "Long.md", FromLine: hit.SectionStart, ToLine: hit.SectionEnd}, &win, false)
	if !win.Truncated || win.TotalLines != 17 || win.FromLine != 16 || win.ToLine != 17 || !strings.Contains(win.Content, "Redis connection pool") || strings.Contains(win.Content, "ReAct Trajectory") {
		t.Fatalf("unexpected windowed note: %+v", win)
	}

	// 5. Guarded edit_note patch succeeds using the content_hash from the sliced read_note!
	oldText := "Redis connection pool hit timeout under heavy load."
	newText := "Redis connection pool hit timeout under heavy load (mitigated with retry)."
	var edited index.EditResult
	call("edit_note", index.EditRequest{Path: "Long.md", ExpectedHash: win.ContentHash, OldText: &oldText, NewText: &newText}, &edited, false)
	if !edited.Updated || edited.ContentHash == win.ContentHash {
		t.Fatalf("unexpected edit result: %+v", edited)
	}

	// 6. Section read verifies updated section while untouched sections remain intact.
	var sec indexedNote
	call("read_note", noteInput{Path: "Long.md", Section: "Memory"}, &sec, false)
	if !sec.Truncated || sec.Section != "Memory" || !strings.Contains(sec.Content, "mitigated with retry") || strings.Contains(sec.Content, "## Execution") {
		t.Fatalf("unexpected section note: %+v", sec)
	}
	var full indexedNote
	call("read_note", noteInput{Path: "Long.md"}, &full, false)
	if full.Truncated || !strings.Contains(full.Content, "## Intro") || !strings.Contains(full.Content, "mitigated with retry") || full.ContentHash != edited.ContentHash {
		t.Fatalf("unexpected full note after sliced edit: %+v", full)
	}

	// 7. Invalid slice returns tool error.
	call("read_note", noteInput{Path: "Long.md", Section: "Does Not Exist"}, nil, true)
	call("read_note", noteInput{Path: "Long.md", FromLine: 10, ToLine: 5}, nil, true)

	// 8. HTTP /api/note slicing parity.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/note?path=Long.md&from_line=10&to_line=13", nil)
	a.read(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("HTTP /api/note slice status %d: %s", rec.Code, rec.Body.String())
	}
	var httpNote index.Note
	if err := json.Unmarshal(rec.Body.Bytes(), &httpNote); err != nil {
		t.Fatal(err)
	}
	if !httpNote.Truncated || httpNote.FromLine != 10 || httpNote.ToLine != 13 || !strings.Contains(httpNote.Content, "ReAct Trajectory") {
		t.Fatalf("unexpected HTTP sliced note: %+v", httpNote)
	}
	recBad := httptest.NewRecorder()
	a.read(recBad, httptest.NewRequest(http.MethodGet, "/api/note?path=Long.md&from_line=abc", nil))
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid from_line, got %d", recBad.Code)
	}
}

func TestWorkspaceMCPSlicedReadNote(t *testing.T) {
	doc := "# Lecture\n\n## Part One\nAlpha text.\n\n## Part Two\nBeta text.\n"
	h := testLibrary(t, map[string]string{"Lecture.md": doc}, "", false)
	h.setMCPInfo(4317, "admin")
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	root := h.current.root
	group := WorkspaceGroupSnapshot{ID: "g1", Name: "Study", ActiveNote: "Lecture.md", Selected: true, Cards: []WorkspaceCardSnapshot{{Path: "Lecture.md"}}}
	if err := h.syncWorkspace(WorkspaceStateSnapshot{Root: root, Available: true, Groups: []WorkspaceGroupSnapshot{group}}); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	h.workspaceRoutes(mux)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	grant, err := h.IssueWorkspace(root, "g1", "")
	if err != nil {
		t.Fatal(err)
	}
	if !grant.Activate("t-1", func(context.Context) ([]acp.HerdrTerminal, error) {
		return []acp.HerdrTerminal{{Address: "t-1", GroupID: "g1"}}, nil
	}) {
		t.Fatal("activate failed")
	}
	cli := mcp.NewClient(&mcp.Implementation{Name: "ws-slice", Version: "1"}, nil)
	session, err := cli.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:   srv.URL + "/mcp/workspace",
		HTTPClient: &http.Client{Transport: bearerRoundTripper{token: grant.Token, base: srv.Client().Transport}},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()

	res, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "read_note",
		Arguments: noteInput{Path: "Lecture.md", Section: "Part Two"},
	})
	if err != nil || res.IsError {
		t.Fatalf("workspace read_note section: %+v %v", res, err)
	}
	var note workspaceNote
	raw, _ := json.Marshal(res.StructuredContent)
	if err := json.Unmarshal(raw, &note); err != nil {
		t.Fatal(err)
	}
	if !note.Truncated || note.Section != "Part Two" || note.FromLine != 6 || note.ToLine != 7 || note.TotalLines != 7 || !strings.Contains(note.Content, "Beta text.") || strings.Contains(note.Content, "Alpha text.") || !slices.Equal(note.HeadingPath, []string{"Lecture", "Part Two"}) {
		t.Fatalf("unexpected sliced workspace note: %+v", note)
	}
}
