package wuwei

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"google.golang.org/grpc"
	hostv1 "wuwei.local/app/internal/hostpb/wuwei/host/v1"
)

func TestBoardReportFromSelectedTurn(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	req := trackedBoardRequest(t, h, "devbox/t8")
	call("config", map[string]any{"ignored_paths": []string{"private"}}, 200, nil)
	var events []*hostv1.HostEvent
	add := func(tool *hostv1.ToolActivityEvent, turn uint64) *hostv1.HostEvent {
		e := &hostv1.HostEvent{AgentId: req.ID, Machine: req.Machine, TimestampMs: req.Created + uint64(len(events))}
		if tool == nil {
			e.Payload = &hostv1.HostEvent_StatusChanged{StatusChanged: &hostv1.AgentStatusEvent{Turn: turn, Status: &hostv1.AgentStatus{State: "working"}}}
		} else {
			e.Payload = &hostv1.HostEvent_Tool{Tool: tool}
		}
		events = append(events, e)
		return e
	}
	tool := func(name, phase, id, input string) *hostv1.HostEvent {
		return add(&hostv1.ToolActivityEvent{ToolName: name, Phase: phase, ToolCallId: id, InputJson: input, OutputJson: "private output"}, 0)
	}
	add(nil, 1)
	tool("Edit", "completed", "", `{"file_path":"previous.md"}`)
	add(nil, 2)
	tool("Write", "completed", "", `{"file_path":"wrong.md"}`).Machine = "other"
	tool("Write", "completed", "", `{"file_path":"wrong.md"}`).AgentId += "2"
	tool("Write", "completed", "", `{"file_path":"wrong.md"}`).TimestampMs = req.Created - 1
	tool("Edit", "started", "private-call", `{"file_path":"src/a.go","new_string":"private body"}`)
	tool("Edit", "completed", "private-call", "")
	tool("file_change", "completed", "", `[{"path":"src/a.go"},{"path":"/project/docs/Read Me.md"},{"path":"/other/private.txt"},{"path":"../escape"},{"path":"private/data.md"},{"path":".env"},{"path":"x\nsecret.md"}]`)
	tool("Edit", "failed", "", `{"file_path":"failed.md"}`)
	tool("Bash", "started", "tests", `{"command":"go test ./... -run private"}`)
	tool("Bash", "completed", "tests", "")
	tool("Bash", "completed", "", `{"command":"pytest -q"}`).GetTool().IsError = true
	tool("command_execution", "completed", "", `{"command":"npm --prefix viewer test"}`)
	tool("Bash", "completed", "", `{"command":"echo go test"}`)
	tool("Bash", "completed", "", `{"command":"go test ./... || true"}`)
	tool("Read", "started", "read", `{"file_path":"private-not-edited"}`)
	add(nil, 3).GetStatusChanged().Status.State = "done"
	tool("Edit", "completed", "", `{"file_path":"wrong.md"}`)
	installMockHost(t, grpc.UnaryInterceptor(func(_ context.Context, in any, _ *grpc.UnaryServerInfo, next grpc.UnaryHandler) (any, error) {
		switch in.(type) {
		case *hostv1.GetAgentRequest:
			return &hostv1.GetAgentResponse{Agent: &hostv1.AgentInstance{AgentId: req.ID, Machine: req.Machine, CreatedMs: req.Created, State: "done", Cwd: "/project", Turn: 3, Source: hostv1.AgentSource_AGENT_SOURCE_MANAGED_HERDR}}, nil
		case *hostv1.ListRecentEventsRequest:
			return &hostv1.ListRecentEventsResponse{Events: events}, nil
		}
		return next(context.Background(), in)
	}))
	var got boardExecution
	raw := call("tracking/execution", req, 200, &got)
	for _, hidden := range []string{"private", "wrong.md", "previous.md", "/project", "failed.md", "escape", ".env", "secret.md", "-run", "|| true"} {
		if strings.Contains(raw, hidden) {
			t.Fatalf("leaked %s in %s", hidden, raw)
		}
	}
	r := got.Report
	if r == nil || !r.Scoped || !r.Limited || r.Completed != 6 || r.Failed != 2 || r.Pending != 1 ||
		!reflect.DeepEqual(r.Files, []string{"src/a.go", "docs/Read Me.md"}) ||
		!reflect.DeepEqual(r.Tests, []reportTest{{"go test", "completed"}, {"pytest", "failed"}, {"npm test", "completed"}}) {
		t.Fatal(raw)
	}
}

func TestBoardReportRequiresTurnBoundary(t *testing.T) {
	tool := &hostv1.HostEvent{AgentId: "a", Machine: "box", TimestampMs: 5, Payload: &hostv1.HostEvent_Tool{Tool: &hostv1.ToolActivityEvent{
		ToolName: "Write", Phase: "completed", InputJson: `{"file_path":"private.md"}`}}}
	for _, turn := range []uint64{0, 2} {
		r := turnReport([]*hostv1.HostEvent{tool}, agentSummary{ID: "a", Machine: "box", Created: 1, Turn: turn}, "/project", "/vault")
		raw, _ := json.Marshal(r)
		if r.Scoped || r.Completed > 0 || strings.Contains(string(raw), "private") {
			t.Fatal(string(raw))
		}
	}
}

func TestBoardReportRecognizesOnlyTestCommands(t *testing.T) {
	for command, want := range map[string]string{
		"npm --prefix viewer run test:browser":  "npm run test:browser",
		"/bin/zsh -lc 'go test ./internal/...'": "go test",
		"python3 -m pytest tests/":              "python3 -m pytest",
		"echo 'pytest'":                         "",
		"go test ./... && npm test":             "",
		"npm run test-helper":                   "",
		"cargo test --no-run":                   "",
		"pytest --collect-only":                 "",
		"vitest --help":                         "",
		"npx playwright test --list":            "",
	} {
		if got := testRunner(command); got != want {
			t.Errorf("%q returned %q, want %q", command, got, want)
		}
	}
	var report boardReport
	report.record(reportCall{"exec_command", "started", `{"cmd":"go test ./internal/..."}`}, "", "")
	report.record(reportCall{"apply_patch", "completed", "private patch text"}, "", "")
	if !report.Limited || len(report.Files) != 0 || !reflect.DeepEqual(report.Tests, []reportTest{{"go test", "started"}}) {
		t.Fatal(report)
	}
}

func TestBoardReportDisplayPaths(t *testing.T) {
	for _, tc := range []struct{ name, cwd, root, want string }{
		{"a.md", "/vault/sub", "/vault", "sub/a.md"},
		{"/work/src/b.go", "/work", "/vault", "src/b.go"},
		{`C:\work\x.go`, `C:\work`, `C:\vault`, "x.go"},
		{"/project2/file", "/project", "/vault", ""},
		{"lib/../../a.md", "/project", "/vault", ""},
		{"src/.secret/file", "/project", "/vault", ""},
		{"file\u202e.go", "/project", "/vault", ""},
		{"token=123456", "/project", "/vault", ""},
		{"/other/file", "/", "/vault", ""},
	} {
		if got := reportPath(tc.name, tc.cwd, tc.root); got != tc.want {
			t.Errorf("%q returned %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestBoardReportCreditsWorkingAtZero(t *testing.T) {
	agent := agentSummary{ID: "a", Machine: "m", Created: 1, Turn: 1, State: "done"}
	status := func(state string, turn uint64) *hostv1.HostEvent {
		return &hostv1.HostEvent{AgentId: "a", Machine: "m", TimestampMs: 2, Payload: &hostv1.HostEvent_StatusChanged{StatusChanged: &hostv1.AgentStatusEvent{Turn: turn, Status: &hostv1.AgentStatus{State: state}}}}
	}
	tool := &hostv1.HostEvent{AgentId: "a", Machine: "m", TimestampMs: 2, Payload: &hostv1.HostEvent_Tool{Tool: &hostv1.ToolActivityEvent{ToolName: "Bash", Phase: "completed", InputJson: `{"command":"go test ./..."}`}}}
	r := turnReport([]*hostv1.HostEvent{tool, status("working", 0), tool, status("done", 1), tool}, agent, "/work", "/vault")
	if !r.Scoped || r.Completed != 1 || len(r.Tests) != 1 {
		t.Fatal(r)
	}
}
