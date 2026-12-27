package wuwei

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"wuwei.local/app/internal/acp"
)

func TestWorkspaceCLIBridge(t *testing.T) {
	python := "python3"
	if runtime.GOOS == "windows" {
		python = "python.exe"
	}
	if _, err := exec.LookPath(python); err != nil {
		t.Skip("Python unavailable")
	}
	h := testLibrary(t, map[string]string{"A.md": "# Alpha\n", "B.md": "# Beta\n"}, "", false)
	h.setMCPInfo(4317, "unused")
	root := h.current.root
	publish := func(path string) {
		t.Helper()
		if err := h.syncWorkspace(WorkspaceStateSnapshot{Root: root, Available: true, Groups: []WorkspaceGroupSnapshot{
			{ID: "a", Name: "Alpha", ActiveNote: path, Cards: []WorkspaceCardSnapshot{{Path: path}}},
			{ID: "b", Name: "Other group"},
		}}); err != nil {
			t.Fatal(err)
		}
	}
	publish("A.md")
	grant, err := h.IssueWorkspace(root, "a", "")
	if err != nil {
		t.Fatal(err)
	}
	grant.Activate("t1", func(context.Context) ([]acp.HerdrTerminal, error) { return nil, nil })
	defer grant.Revoke()
	mux := http.NewServeMux()
	h.workspaceRoutes(mux)
	server := httptest.NewServer(mux)
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, python, "-I", filepath.Join("..", "acp", "workspace_cli.py"), "--stdio")
	cmd.Env = append(os.Environ(), "WUWEI_WORKSPACE_ID=a", "WUWEI_MCP_URL="+server.URL+"/mcp/workspace", "WUWEI_MCP_TOKEN="+grant.Token)
	cmd.Stderr = os.Stderr
	updated := make(chan string, 4)
	client := mcp.NewClient(&mcp.Implementation{Name: "stdio-test", Version: "1"}, &mcp.ClientOptions{ResourceUpdatedHandler: func(_ context.Context, req *mcp.ResourceUpdatedNotificationRequest) { updated <- req.Params.URI }})
	s, err := client.Connect(ctx, &mcp.CommandTransport{Command: cmd}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	instructions := s.InitializeResult().Instructions
	if !strings.Contains(instructions, "A.md") || strings.Contains(instructions, "Other group") || strings.Contains(instructions, grant.Token) {
		t.Fatal("unsafe or missing startup context")
	}
	check := func(path string, deny bool) {
		t.Helper()
		res, err := s.CallTool(ctx, &mcp.CallToolParams{Name: "read_note", Arguments: noteInput{Path: path}})
		if err != nil || res.IsError != deny {
			t.Fatalf("read %q: %v %+v", path, err, res)
		}
		if !deny {
			body, _ := json.Marshal(res.StructuredContent)
			var note workspaceNote
			if json.Unmarshal(body, &note) != nil || note.Path != path {
				t.Fatal("wrong note")
			}
		}
	}
	check("A.md", false)
	check("B.md", true)
	if err := s.Subscribe(ctx, &mcp.SubscribeParams{URI: workspaceURI}); err != nil {
		t.Fatal(err)
	}
	publish("B.md")
	select {
	case uri := <-updated:
		if uri != workspaceURI {
			t.Fatal(uri)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("no notification over stdio")
	}
	check("A.md", true)
	check("B.md", false)

	// Simulate upstream restart (new StreamableHTTPHandler with fresh session map)
	// and verify the bridge transparently re-initializes on HTTP 404.
	h.current.workspace.mu.Lock()
	g := h.current.workspace.grants[grant.Token]
	g.handler = mcp.NewStreamableHTTPHandler(func(r *http.Request) *mcp.Server { return g.server(r.Context()) }, &mcp.StreamableHTTPOptions{SessionTimeout: 2 * time.Hour, JSONResponse: true})
	h.current.workspace.mu.Unlock()
	check("B.md", false)
}
