package wuwei

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"wuwei.local/app/internal/acp"
)

func TestShellWorkspaceMCP(t *testing.T) {
	h := testLibrary(t, map[string]string{"A.md": "# A\n", "B.md": "# Private B\n", "C.md": "# C\n"}, "", false)
	h.setMCPInfo(4317, "admin")
	h.pdfHandler = func(_ context.Context, r PDFRequest) (PDFResponse, error) {
		if r.Group != "b" || r.Path != "book.pdf" || r.Root != h.current.root {
			t.Errorf("request escaped bound group: %+v", r)
		}
		return PDFResponse{Page: 41, EndPage: 42, Chapter: r.Chapter}, nil
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	root := h.current.root
	a := WorkspaceGroupSnapshot{ID: "a", Name: "Alpha", ActiveNote: "A.md", Selected: true, Cards: []WorkspaceCardSnapshot{{Path: "A.md"}}}
	b := WorkspaceGroupSnapshot{ID: "b", Name: "Bravo", ActiveNote: "B.md", Cards: []WorkspaceCardSnapshot{{Path: "B.md"}}}
	publish := func(groups ...WorkspaceGroupSnapshot) {
		t.Helper()
		if err := h.syncWorkspace(WorkspaceStateSnapshot{Root: root, Available: true, Groups: groups}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := h.IssueWorkspace(root, a.ID, ""); err == nil {
		t.Fatal("authorized without live workspace")
	}
	publish(a, b)
	if _, err := h.IssueWorkspace(t.TempDir(), a.ID, ""); err == nil {
		t.Fatal("authorized different vault")
	}
	mux := http.NewServeMux()
	h.workspaceRoutes(mux)
	mux.Handle("/mcp", dynamicMCPHandler(h.activeApp, "admin"))
	srv := httptest.NewTestServer(t, mux)
	clientHTTP := srv.Client()
	endpoint := srv.URL + "/mcp/workspace"
	issueWithAccess := func(group, access string) *acp.WorkspaceGrant {
		t.Helper()
		g, err := h.IssueWorkspace(root, group, access)
		if err != nil {
			t.Fatal(err)
		}
		if !g.Activate("t-"+group, func(context.Context) ([]acp.HerdrTerminal, error) {
			return []acp.HerdrTerminal{{Address: "t-a", GroupID: "a"}, {Address: "t-b", GroupID: "b", Title: "Private B"}}, nil
		}) {
			t.Fatal("activation failed")
		}
		return g
	}
	issue := func(group string) *acp.WorkspaceGrant { return issueWithAccess(group, "") }
	ga, gb := issue("a"), issue("b")
	if ga.Token == gb.Token || ga.Token == "admin" || !strings.HasSuffix(ga.URL, "/mcp/workspace") {
		t.Fatal("expected distinct credentials")
	}
	client := func(g *acp.WorkspaceGrant, updates chan string) *mcp.ClientSession {
		t.Helper()
		cli := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, &mcp.ClientOptions{
			ResourceUpdatedHandler: func(_ context.Context, r *mcp.ResourceUpdatedNotificationRequest) {
				if updates != nil {
					updates <- r.Params.URI
				}
			},
		})
		s, err := cli.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: endpoint, HTTPClient: &http.Client{Transport: bearerRoundTripper{token: g.Token, base: clientHTTP.Transport}}}, nil)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	updates := make(chan string, 32)
	ca, cb := client(ga, updates), client(gb, nil)
	defer ca.Close()
	defer cb.Close()
	get := func(url, token string, want int) {
		t.Helper()
		req, _ := http.NewRequestWithContext(ctx, "GET", url, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := clientHTTP.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("HTTP %d want %d", res.StatusCode, want)
		}
		if want == 200 {
			var v workspaceView
			if json.NewDecoder(res.Body).Decode(&v) != nil || v.GroupID != "a" || len(v.Terminals) != 1 || v.Terminals[0].Address != "t-a" {
				t.Fatalf("unexpected snapshot %+v", v)
			}
		}
	}
	get(endpoint+"/context", ga.Token, 200)
	// A forwarded port cannot be used with another valid group's token or
	// as a proxy to the full vault endpoint.
	h.current.workspace.mu.Lock()
	forwarded := h.tunnelHandler(h.current.workspace.grants[ga.Token])
	h.current.workspace.mu.Unlock()
	for _, tc := range []struct {
		path, token string
		want        int
	}{
		{"/mcp/workspace/context", ga.Token, 200},
		{"/mcp/workspace/context", gb.Token, 401},
		{"/mcp/workspace/context", "admin", 401},
		{"/mcp", ga.Token, 404},
		{"/api/mcp", ga.Token, 404},
	} {
		request := httptest.NewRequest("GET", tc.path, nil)
		request.Header.Set("Authorization", "Bearer "+tc.token)
		result := httptest.NewRecorder()
		forwarded.ServeHTTP(result, request)
		if result.Code != tc.want {
			t.Fatalf("forwarding %s returned %d", tc.path, result.Code)
		}
	}
	w := &h.current.workspace
	w.mu.Lock()
	w.freshUntil = time.Now().Add(-time.Second)
	w.mu.Unlock()
	// Persisted desktop-state.json keeps existing workspace grants usable even
	// when the desktop UI heartbeat expires or the GUI is closed.
	get(endpoint+"/context", ga.Token, 200)
	if _, err := h.IssueWorkspace(root, a.ID, ""); err == nil {
		t.Fatal("expired snapshot allowed spawn")
	}
	publish(a, b)
	get(endpoint+"/context", ga.Token, 200)
	get(endpoint+"/context", "admin", 401)
	req, _ := http.NewRequestWithContext(ctx, "GET", endpoint, nil)
	req.Header.Set("Authorization", "Bearer "+gb.Token)
	req.Header.Set("Mcp-Session-Id", ca.ID())
	req.Header.Set("Accept", "text/event-stream")
	res, err := clientHTTP.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 404 {
		t.Fatalf("cross-grant session response %d", res.StatusCode)
	}
	if _, err := h.PromptWorkspace(ctx, root, "b", "t-a"); err == nil {
		t.Fatal("accepted mismatched prompt")
	}

	get(srv.URL+"/mcp", ga.Token, 401)
	tool := func(c *mcp.ClientSession, name string, in, out any) {
		t.Helper()
		res, err := c.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: in})
		if out == nil {
			if err == nil && !res.IsError {
				t.Fatalf("%s unexpectedly allowed", name)
			}
			return
		}
		if err != nil || res.IsError {
			t.Fatalf("%s: %v %+v", name, err, res)
		}
		data, _ := json.Marshal(res.StructuredContent)
		if err := json.Unmarshal(data, out); err != nil {
			t.Fatal(err)
		}
		if c == ca && (strings.Contains(string(data), "Bravo") || strings.Contains(string(data), "Private B") || strings.Contains(string(data), "B.md")) {
			t.Fatalf("leak: %s", data)
		}
	}
	inspect := func(c *mcp.ClientSession) workspaceView {
		t.Helper()
		var v workspaceView
		tool(c, "inspect_workspace", inspectWorkspaceInput{}, &v)
		return v
	}
	before := inspect(ca)
	if before.ActiveNote != "A.md" || len(before.Cards) != 1 || before.Cards[0].ContentHash == "" || inspect(cb).ActiveNote != "B.md" {
		t.Fatal("incorrect starting state")
	}
	for _, p := range []string{"B.md", "../B.md", "A.md/../B.md", "a.md", "C.md", ""} {
		tool(ca, "read_note", noteInput{Path: p}, nil)
	}
	tool(cb, "read_note", noteInput{Path: "A.md"}, nil)
	tools, err := ca.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 5 {
		t.Fatalf("tool surface %v %v", tools, err)
	}
	if err := ca.Subscribe(ctx, &mcp.SubscribeParams{URI: workspaceURI}); err != nil {
		t.Fatal(err)
	}
	wait := func() {
		t.Helper()
		select {
		case uri := <-updates:
			if uri != workspaceURI {
				t.Fatalf("uri %s", uri)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("missing context update")
		}
	}
	a.Selected, b.Selected = false, true
	b.Name = "Beta"
	writeLibraryFile(t, root, "book.pdf", "%PDF-1.7")
	b.Cards = append(b.Cards, WorkspaceCardSnapshot{Path: "book.pdf", PDFPage: 41})
	publish(a, b)
	if cards := inspect(cb).Cards; len(cards) != 2 || cards[1].PDFPage != 41 {
		t.Fatalf("missing PDF position: %+v", cards)
	}
	// 即使另一组知道文件名，也不能读取正文或控制这张卡片。
	for _, tc := range []struct {
		client *mcp.ClientSession
		name   string
		input  any
		allow  bool
	}{
		{cb, "read_pdf_chapter", pdfReadInput{Path: "book.pdf"}, true},
		{cb, "navigate_pdf", pdfJumpInput{Path: "book.pdf", Chapter: "1.2"}, true},
		{cb, "navigate_pdf", pdfJumpInput{Path: "book.pdf", Page: 41, Query: "term"}, false},
		{cb, "navigate_pdf", pdfJumpInput{Path: "book.pdf"}, false},
		{cb, "read_pdf_chapter", pdfReadInput{Path: "B.md"}, false},
		{ca, "read_pdf_chapter", pdfReadInput{Path: "book.pdf"}, false},
		{ca, "navigate_pdf", pdfJumpInput{Path: "book.pdf", Page: 41}, false},
	} {
		if !tc.allow {
			tool(tc.client, tc.name, tc.input, nil)
			continue
		}
		var result PDFResponse
		tool(tc.client, tc.name, tc.input, &result)
		if result.Page != 41 {
			t.Fatal(tc.name, result)
		}
	}
	if inspect(ca).Version != before.Version {
		t.Fatal("other group's change leaked")
	}
	select {
	case <-updates:
		t.Fatal("spurious notification")
	case <-time.After(120 * time.Millisecond):
	}
	a.Name = "Renamed"
	a.Cards[0].Pinned = true
	a.Cards = append(a.Cards, WorkspaceCardSnapshot{Path: "C.md"})
	a.ActiveNote = "C.md"
	publish(a, b)
	wait()
	v := inspect(ca)
	prompt, err := h.PromptWorkspace(ctx, root, "a", "t-a")
	if err != nil || !strings.Contains(prompt, "C.md") || strings.Contains(prompt, "B.md") {
		t.Fatalf("wrong prompt %q: %v", prompt, err)
	}
	if v.ActiveNote != "C.md" || !v.Cards[0].Pinned || v.Name != "Renamed" || v.Version == before.Version {
		t.Fatalf("stale %+v", v)
	}
	writeLibraryFile(t, root, "C.md", "# Fresh\n")
	h.current.startIndex()
	waitForIndex(t, h.current)
	wait()
	var n workspaceNote
	tool(ca, "read_note", noteInput{Path: "C.md"}, &n)
	// 同组标注的变化应单独通知订阅者，不改变 Markdown 正文的哈希。
	empty, err := canvasAnnotations(h.current, ctx, AnnotationRequest{Path: "C.md"})
	if err != nil {
		t.Fatal(err)
	}
	item := Annotation{ID: "one", Quote: "Fresh", Note: "补充例子", Line: 1, CreatedAt: 120, UpdatedAt: 240, Context: "这里是上下文"}
	saved, err := canvasAnnotations(h.current, ctx, AnnotationRequest{Path: "C.md", ExpectedHash: empty.Hash, Items: []Annotation{item}})
	if err != nil {
		t.Fatal(err)
	}
	wait()
	annotated := inspect(ca)
	if annotated.Version == n.Version || annotated.Cards[1].AnnotationCount != 1 || annotated.Cards[1].AnnotationHash != saved.Hash || annotated.Cards[1].ContentHash != n.ContentHash {
		t.Fatal(annotated)
	}
	var marks AnnotationSet
	tool(ca, "read_annotations", annotationInput{Path: "C.md"}, &marks)
	if len(marks.Items) != 1 || marks.Items[0].Note != item.Note || marks.Items[0].Context != "" {
		t.Fatal(marks)
	}
	// 时间游标取修改时间，等于上次游标的标注不重复返回。
	for _, tc := range []struct {
		since int64
		count int
	}{{119, 1}, {239, 1}, {240, 0}} {
		var delta AnnotationSet
		tool(ca, "read_annotations", annotationInput{Path: "C.md", SinceMS: tc.since, IncludeContext: true}, &delta)
		if len(delta.Items) != tc.count || tc.count > 0 && delta.Items[0].Context != item.Context {
			t.Fatal(delta)
		}
	}
	prompt, err = h.PromptWorkspace(ctx, root, "a", "t-a")
	if err != nil || !strings.Contains(prompt, "annotation_count") || strings.Contains(prompt, item.Note) || strings.Contains(prompt, item.Quote) {
		t.Fatalf("标注正文不能随工作组元数据自动发送: %s %v", prompt, err)
	}
	for _, path := range []string{"B.md", "../C.md", "c.md", ""} {
		tool(ca, "read_annotations", annotationInput{Path: path}, nil)
	}
	tool(cb, "read_annotations", annotationInput{Path: "C.md"}, nil)
	if n.Content != "# Fresh\n" || n.Version == v.Version || n.ContentHash == v.Cards[1].ContentHash {
		t.Fatalf("stale body %+v", n)
	}
	a.Cards = a.Cards[:1]
	a.Cards[0].Minimized = true
	publish(a, b)
	wait()
	tool(ca, "read_note", noteInput{Path: "C.md"}, nil)
	tool(ca, "read_annotations", annotationInput{Path: "C.md"}, nil)
	resource, err := ca.ReadResource(ctx, &mcp.ReadResourceParams{URI: workspaceURI})
	var minimized workspaceView
	if err != nil || json.Unmarshal([]byte(resource.Contents[0].Text), &minimized) != nil || minimized.ActiveNote != "" || !minimized.Cards[0].Minimized {
		t.Fatalf("stale resource %+v %v", minimized, err)
	}
	publish(b)
	publish(a, b)
	get(endpoint+"/context", ga.Token, 401)
	tool(ca, "inspect_workspace", inspectWorkspaceInput{}, nil)
	if inspect(cb).Name != "Beta" {
		t.Fatal("unrelated grant revoked")
	}
	meta := issueWithAccess("a", "metadata")
	restricted := client(meta, nil)
	defer restricted.Close()
	allowed, err := restricted.ListTools(ctx, nil)
	if err != nil || len(allowed.Tools) != 1 || allowed.Tools[0].Name != "inspect_workspace" {
		t.Fatalf("metadata tools: %v %v", allowed, err)
	}
	tool(restricted, "read_note", noteInput{Path: "A.md"}, nil)
	tool(restricted, "read_annotations", annotationInput{Path: "A.md"}, nil)
	off := issueWithAccess("a", "off")
	get(endpoint+"/context", off.Token, 401)
	if prompt, err := h.PromptWorkspace(ctx, root, "a", "t-a"); err != nil || prompt != "" {
		t.Fatalf("disabled prompt %q %v", prompt, err)
	}
	fresh := issue("a")
	h.RevokeTerminal("t-a")
	get(endpoint+"/context", fresh.Token, 401)
	if _, err := h.open(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	get(endpoint+"/context", gb.Token, 401)
	tool(cb, "inspect_workspace", inspectWorkspaceInput{}, nil)
}

func TestShellRejectsGlobalStdio(t *testing.T) {
	t.Setenv("WUWEI_WORKSPACE_ID", "a")
	if err := Run([]string{"mcp", "-root", t.TempDir()}); err == nil || !strings.Contains(err.Error(), "WUWEI_MCP_URL") {
		t.Fatalf("unexpected result %v", err)
	}
}

func TestWorkspaceGrantSurvivesDesktopRestartAndHeadlessDaemon(t *testing.T) {
	desktop := testLibrary(t, map[string]string{"A.md": "# Alpha\n", "B.md": "# Secret Beta\n"}, "", false)
	desktop.setMCPInfo(4317, "admin")
	root := desktop.current.root
	stateDir := desktop.workspaceStateDir()
	a := WorkspaceGroupSnapshot{ID: "a", Name: "Alpha", ActiveNote: "A.md", Selected: true, Cards: []WorkspaceCardSnapshot{{Path: "A.md"}}}
	b := WorkspaceGroupSnapshot{ID: "b", Name: "Bravo", ActiveNote: "B.md", Cards: []WorkspaceCardSnapshot{{Path: "B.md"}}}
	if err := desktop.syncWorkspace(WorkspaceStateSnapshot{Root: root, Available: true, Groups: []WorkspaceGroupSnapshot{a, b}}); err != nil {
		t.Fatal(err)
	}
	grant, err := desktop.IssueWorkspace(root, "a", "")
	if err != nil {
		t.Fatal(err)
	}
	if !grant.Activate("t-remote", func(context.Context) ([]acp.HerdrTerminal, error) {
		return []acp.HerdrTerminal{{Address: "t-remote", GroupID: "a"}}, nil
	}) {
		t.Fatal("activation failed")
	}

	// Simulate desktop GUI shutting down while a separate headless daemon
	// (with its own SQLite cache directory and shared desktop stateDir) serves
	// the persisted workspace grant.
	desktop.close()

	daemon := &libraryHost{ctx: t.Context(), data: t.TempDir(), stateDir: stateDir}
	t.Cleanup(daemon.close)
	if _, err := daemon.open(root); err != nil {
		t.Fatal(err)
	}
	waitForIndex(t, daemon.current)
	mux := http.NewServeMux()
	daemon.workspaceRoutes(mux)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	// Unauthenticated probe exposes opaque vault hash headers for fixed-tunnel detection.
	probeRes, err := srv.Client().Get(srv.URL + "/mcp/workspace")
	if err != nil {
		t.Fatal(err)
	}
	probeRes.Body.Close()
	if probeRes.StatusCode != http.StatusUnauthorized ||
		probeRes.Header.Get("X-Wuwei-MCP") != "1" ||
		probeRes.Header.Get("X-Wuwei-Vault-Hash") != vaultHash(root) {
		t.Fatalf("unexpected probe response: status=%d headers=%v", probeRes.StatusCode, probeRes.Header)
	}

	// Persisted grant works on /mcp/workspace/context and /mcp/workspace.
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL+"/mcp/workspace/context", nil)
	req.Header.Set("Authorization", "Bearer "+grant.Token)
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("context HTTP %d want 200", res.StatusCode)
	}
	var view workspaceView
	if err := json.NewDecoder(res.Body).Decode(&view); err != nil || view.GroupID != "a" || len(view.Cards) != 1 || view.Cards[0].Path != "A.md" {
		t.Fatalf("unexpected persisted context: %+v %v", view, err)
	}

	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	cli := mcp.NewClient(&mcp.Implementation{Name: "headless-test", Version: "1"}, nil)
	session, err := cli.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:   srv.URL + "/mcp/workspace",
		HTTPClient: &http.Client{Transport: bearerRoundTripper{token: grant.Token, base: srv.Client().Transport}},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()

	okRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "read_note", Arguments: noteInput{Path: "A.md"}})
	if err != nil || okRes.IsError {
		t.Fatalf("read A.md failed: %v %+v", err, okRes)
	}
	denyRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "read_note", Arguments: noteInput{Path: "B.md"}})
	if err == nil && !denyRes.IsError {
		t.Fatal("read B.md unexpectedly allowed on persisted grant")
	}

	// Revoking the terminal removes the persisted grant on disk and blocks access.
	daemon.RevokeTerminal("t-remote")
	req2, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL+"/mcp/workspace/context", nil)
	req2.Header.Set("Authorization", "Bearer "+grant.Token)
	res2, err := srv.Client().Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	res2.Body.Close()
	if res2.StatusCode != http.StatusUnauthorized {
		t.Fatalf("revoked persisted grant returned %d want 401", res2.StatusCode)
	}
}
