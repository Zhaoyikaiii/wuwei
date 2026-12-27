package wuwei

import (
	"cmp"
	"encoding/json"
	"path"
	"slices"
	"strings"
	"unicode"

	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

// The report is a projection of the selected session's recent structured
// events. Never return tool arguments, output, message text or call IDs.
type boardReport struct {
	Scoped    bool         `json:"scoped"`
	Limited   bool         `json:"limited,omitempty"`
	Completed int          `json:"completed"`
	Failed    int          `json:"failed"`
	Pending   int          `json:"pending"`
	Files     []string     `json:"files,omitempty"`
	Tests     []reportTest `json:"tests,omitempty"`
}

type reportTest struct {
	Runner string `json:"runner"`
	State  string `json:"state"`
}

type reportCall struct {
	name, state, input string
}

// ListRecentEvents is ordered by the host. Tool events carry no turn number.
// Refuse to attribute them without an explicit boundary in this same window.
func turnReport(events []*hostv2.HostEvent, agent agentSummary, cwd, root string) *boardReport {
	r := &boardReport{}
	if agent.Turn == 0 {
		return r
	}
	var calls []reportCall
	byID := make(map[string]int)
	for _, event := range events {
		if event.GetAgentId() != agent.ID || event.GetMachine() != agent.Machine || event.GetTimestampMs() < agent.Created {
			continue
		}
		if change := event.GetStatusChanged(); change != nil {
			// Working at N (including zero) precedes completion at N+1.
			// Never collect tools from the next prompt after completion.
			if change.Turn >= agent.Turn {
				break
			}
			if change.Turn == agent.Turn-1 && executionState(change.Status) == "working" {
				r.Scoped = true
			}
			continue
		}
		tool := event.GetTool()
		if !r.Scoped || tool == nil || tool.ToolName == "" || !slices.Contains([]string{"started", "completed", "failed"}, tool.Phase) {
			continue
		}
		call := reportCall{strings.ToLower(tool.ToolName), tool.Phase, tool.InputJson}
		if tool.IsError {
			call.state = "failed"
		}
		if id := tool.ToolCallId; id != "" {
			if i, ok := byID[id]; ok && calls[i].name == call.name {
				if call.input == "" || call.input == "{}" {
					call.input = calls[i].input
				}
				calls[i] = call
				continue
			}
			byID[id] = len(calls)
		}
		calls = append(calls, call)
	}
	for _, call := range calls {
		switch call.state {
		case "completed":
			r.Completed++
		case "failed":
			r.Failed++
		default:
			r.Pending++
		}
		r.record(call, cwd, root)
	}
	return r
}

type reportInput struct {
	Path    string `json:"path"`
	File    string `json:"file_path"`
	Command string `json:"command"`
	Cmd     string `json:"cmd"`
}

func (r *boardReport) record(call reportCall, cwd, root string) {
	if len(call.input) > 256<<10 {
		r.Limited = true
		return
	}
	var files []reportInput
	var input reportInput
	switch call.name {
	case "bash", "shell", "exec_command", "command_execution", "run_command":
		if json.Unmarshal([]byte(call.input), &input) == nil {
			if runner := testRunner(cmp.Or(input.Command, input.Cmd)); runner != "" {
				r.Tests = append(r.Tests, reportTest{runner, call.state})
			}
		}
		return
	case "file_change":
		if json.Unmarshal([]byte(call.input), &files) != nil || len(files) == 0 {
			r.Limited = true
			return
		}
	case "edit", "write", "multiedit", "write_file", "edit_file":
		if json.Unmarshal([]byte(call.input), &input) != nil {
			r.Limited = true
			return
		}
		files = []reportInput{input}
	case "apply_patch":
		// Raw patches can contain file bodies. Only file_change events
		// with explicit path fields are suitable for the report.
		r.Limited = true
		return
	default:
		return
	}
	if call.state != "completed" {
		return
	}
	for _, file := range files {
		rel := reportPath(cmp.Or(file.File, file.Path), cwd, root)
		if rel == "" || len(r.Files) >= 64 {
			r.Limited = true
		} else if !slices.Contains(r.Files, rel) {
			r.Files = append(r.Files, rel)
		}
	}
}

// Display only relative paths under the vault or session workspace.
// This is lexical normalization; the report never opens a tool-supplied path.
func reportPath(name, cwd, root string) string {
	slash := func(s string) string { return strings.ReplaceAll(s, "\\", "/") }
	name, cwd, root = slash(name), slash(cwd), slash(root)
	if name == "" || strings.Contains("/"+name+"/", "/../") {
		return ""
	}
	absolute := func(s string) bool { return path.IsAbs(s) || len(s) > 2 && s[1:3] == ":/" }
	if !absolute(name) && absolute(cwd) {
		name = path.Join(cwd, name)
	}
	if absolute(name) {
		ok := false
		for _, base := range []string{root, cwd} {
			if !absolute(base) || path.Clean(base) == "/" {
				continue
			}
			if rel, found := strings.CutPrefix(path.Clean(name), path.Clean(base)+"/"); found {
				name, ok = rel, true
				break
			}
		}
		if !ok {
			return ""
		}
	}
	name = path.Clean(name)
	if len(name) > 320 || strings.ContainsAny(name, ":<>\"|?*") || strings.Contains("/"+name, "/.") ||
		strings.IndexFunc(name, func(c rune) bool { return unicode.IsControl(c) || unicode.Is(unicode.Cf, c) }) >= 0 ||
		redactExecutionSecrets(name) != name {
		return ""
	}
	return name
}

func (r *boardReport) filterFiles(hidden func(string) bool) {
	n := len(r.Files)
	r.Files = slices.DeleteFunc(r.Files, hidden)
	r.Limited = r.Limited || len(r.Files) < n
}

// Recognize a single test invocation, never interpret shell fragments or
// expose command arguments. A command's result is not a count of test cases.
func testRunner(command string) string {
	if strings.ContainsAny(command, ";&|<>\r\n`$") {
		return ""
	}
	fields := strings.Fields(command)
	if len(fields) >= 3 && slices.Contains([]string{"sh", "bash", "zsh"}, path.Base(fields[0])) &&
		(fields[1] == "-lc" || fields[1] == "-c") {
		body := strings.Join(fields[2:], " ")
		if len(body) < 2 || body[0] != body[len(body)-1] || body[0] != '\'' && body[0] != '"' {
			return ""
		}
		fields = strings.Fields(body[1 : len(body)-1])
	}
	if len(fields) == 0 {
		return ""
	}
	for _, flag := range []string{"--dry-run", "--collect-only", "--list", "--version", "--help", "-h", "-list", "--no-run"} {
		if slices.Contains(fields, flag) {
			return ""
		}
	}
	if len(fields) > 3 && fields[0] == "npm" && fields[1] == "--prefix" {
		fields = append([]string{"npm"}, fields[3:]...)
	}
	for _, runner := range []string{
		"go test", "cargo test", "npm test", "npm run test", "npm run test:browser", "pnpm test", "yarn test",
		"bun test", "pytest", "python -m pytest", "python3 -m pytest", "vitest", "npx vitest", "npx playwright test",
	} {
		parts := strings.Fields(runner)
		if len(fields) >= len(parts) && slices.Equal(fields[:len(parts)], parts) {
			return runner
		}
	}
	return ""
}
