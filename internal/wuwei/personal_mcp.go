package wuwei

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"wuwei.local/app/internal/index"
	"wuwei.local/app/internal/mcptools"
)

// All providers, including plain text ACP clients, share the same per-turn
// connection to the Wuwei MCP server. The server owns hashes and indexing.
type personalMCP struct {
	turn     *personalTurn
	host     *libraryHost
	server   *mcp.ServerSession
	client   *mcp.ClientSession
	schema   schemaResult
	seen     map[string]string
	written  []string
	hostRead bool
}

type personalToolCall struct {
	Name string         `json:"name"`
	Args map[string]any `json:"arguments"`
}
type personalToolResult struct {
	Name   string `json:"name"`
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
}

func (p *personalMCP) close() {
	if p.client != nil {
		_ = p.client.Close()
	}
	if p.server != nil {
		_ = p.server.Close()
	}
}

func (p *personalMCP) connect(ctx context.Context) error {
	if !p.turn.lookupAllowed {
		return errors.New("本轮没有附带知识库")
	}
	if p.client != nil {
		return nil
	}
	resolve := func() (*application, error) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		a, err := p.host.activeApp()
		if err != nil || a.root != p.turn.root {
			return nil, errLibraryChanged
		}
		return a, nil
	}
	app, err := resolve()
	if err != nil {
		return err
	}
	ct, st := mcp.NewInMemoryTransports()
	p.server, err = newScopedMCPServer(resolve, app.root, p.turn.hidden).Connect(ctx, st, nil)
	if err != nil {
		return err
	}
	p.client, err = mcp.NewClient(&mcp.Implementation{Name: "personal", Version: "1"}, nil).Connect(ctx, ct, nil)
	if err != nil {
		return err
	}
	p.seen = map[string]string{}
	done := p.turn.runtime(p.host).beginTool(p.turn, "describe_schema")
	err = callPersonalTool(ctx, p.client, "describe_schema", schemaInput{}, &p.schema)
	done(err)
	return err
}

func (p *personalMCP) call(ctx context.Context, call personalToolCall) (_ any, err error) {
	if err := p.connect(ctx); err != nil {
		return nil, err
	}
	args := call.Args
	if args == nil {
		args = map[string]any{}
	}
	path, _ := args["path"].(string)
	if path == "." {
		path = p.turn.vault.ActiveNote
		args["path"] = path
	}
	if p.turn.hiddenArg(args) {
		return nil, errors.New("笔记不在当前知识库的可用范围")
	}
	known, read := mcptools.Classify(call.Name)
	if !known {
		return nil, fmt.Errorf("unknown Wuwei MCP tool %q", call.Name)
	}
	if call.Name == "edit_note" || call.Name == "move_note" || call.Name == "archive_note" {
		if args["expected_hash"] == nil || args["expected_hash"] == "" {
			if hash, ok := p.seen[path]; ok {
				args["expected_hash"] = hash
			}
		}
	}
	done := p.turn.runtime(p.host).beginTool(p.turn, call.Name)
	defer func() { done(err) }()
	response, err := p.client.CallTool(ctx, &mcp.CallToolParams{Name: call.Name, Arguments: args})
	if err != nil {
		return nil, err
	}
	if response.IsError {
		for _, c := range response.Content {
			if text, ok := c.(*mcp.TextContent); ok {
				return nil, errors.New(clipPersonal(text.Text, 1200))
			}
		}
		return nil, errors.New("Wuwei MCP 未能完成本次操作")
	}
	raw, err := json.Marshal(response.StructuredContent)
	if err != nil {
		return nil, err
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, err
	}
	value = p.turn.prune(value)
	if call.Name == "read_note" {
		var note indexedNote
		raw, err := json.Marshal(value)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &note); err != nil {
			return nil, err
		}
		p.seen[note.Path] = note.ContentHash
		return note, nil
	}
	if !read {
		var result struct {
			Path    string             `json:"path"`
			Results []index.EditResult `json:"results"`
		}
		raw, err := json.Marshal(value)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &result); err != nil {
			return nil, err
		}
		paths := []string{}
		if result.Path != "" {
			paths = append(paths, result.Path)
		}
		for _, item := range result.Results {
			paths = append(paths, item.Path)
		}
		if len(paths) > 0 {
			p.written = append(p.written, paths...)
			if app, err := p.host.activeApp(); err == nil && app.root == p.turn.root {
				app.indexCanvas(ctx, paths)
			}
		}
	}
	return value, nil
}

func (p *personalMCP) steps(calls []personalToolCall, prompt *chatPrompt) error {
	ctx := p.turn.ctx
	if err := p.connect(ctx); err != nil {
		return err
	}
	if !slices.ContainsFunc(prompt.Tools, func(r personalToolResult) bool { return r.Name == "describe_schema" }) {
		prompt.Tools = append(prompt.Tools, personalToolResult{Name: "describe_schema", Result: p.schema})
	}
	for _, call := range calls {
		if err := ctx.Err(); err != nil {
			return err
		}
		if call.Name == "describe_schema" && len(call.Args) == 0 {
			continue
		}
		p.turn.runtime(p.host).phase(p.turn, "notes")
		value, err := p.call(ctx, call)
		step := personalToolResult{Name: call.Name, Result: value}
		if err != nil {
			step.Error = err.Error()
		}
		prompt.Tools = append(prompt.Tools, step)
	}
	return nil
}

func (p *personalMCP) finish(reply *chatReply) {
	if len(p.seen) == 0 && len(p.written) == 0 {
		return
	}
	if reply.evidence == nil {
		reply.evidence = &personalEvidence{}
	}
	for name := range p.seen {
		reply.evidence.Notes = append(reply.evidence.Notes, personalNote{Path: name})
	}
	for _, name := range p.written {
		reply.evidence.Notes = append(reply.evidence.Notes, personalNote{Path: name})
	}
	if len(p.written) > 0 && strings.TrimSpace(reply.Reply) == "" {
		reply.Reply = "已更新 " + strings.Join(p.written, "、") + "。"
	}
}

func callPersonalTool(ctx context.Context, c *mcp.ClientSession, name string, args, out any) error {
	r, err := c.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		return err
	}
	if r.IsError {
		return errors.New("personal read failed")
	}
	body, err := json.Marshal(r.StructuredContent)
	if err != nil {
		return err
	}
	return json.Unmarshal(body, out)
}

// Any path-valued argument, including nested batch items and move
// destinations, may not point into a hidden path.
func (t *personalTurn) hiddenArg(v any) bool {
	switch v := v.(type) {
	case map[string]any:
		for k, x := range v {
			switch k {
			case "path", "paths", "destination", "source_path", "source":
				for _, s := range pathStrings(x) {
					if t.hidden(s) {
						return true
					}
				}
			}
			if t.hiddenArg(x) {
				return true
			}
		}
	case []any:
		return slices.ContainsFunc(v, t.hiddenArg)
	}
	return false
}

func pathStrings(v any) []string {
	switch v := v.(type) {
	case string:
		return []string{v}
	case []any:
		var out []string
		for _, x := range v {
			if s, ok := x.(string); ok {
				out = append(out, s)
			}
		}
		return out
	}
	return nil
}

// Results are generic JSON from any Wuwei tool. Drop list entries that carry
// a hidden "path" and hidden strings in "paths" lists.
func (t *personalTurn) prune(v any) any {
	switch v := v.(type) {
	case map[string]any:
		for k, x := range v {
			if list, ok := x.([]any); ok && k == "paths" {
				v[k] = slices.DeleteFunc(list, func(e any) bool { s, ok := e.(string); return ok && t.hidden(s) })
				continue
			}
			v[k] = t.prune(x)
		}
		return v
	case []any:
		v = slices.DeleteFunc(v, func(e any) bool {
			m, ok := e.(map[string]any)
			if !ok {
				return false
			}
			s, ok := m["path"].(string)
			return ok && t.hidden(s)
		})
		for i, x := range v {
			v[i] = t.prune(x)
		}
		return v
	}
	return v
}
