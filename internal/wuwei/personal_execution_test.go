package wuwei

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket/wsjson"
	"google.golang.org/protobuf/proto"
	"wuwei.local/app/internal/acp"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
	"wuwei.local/app/internal/personal"
)

func TestPersonalExecution(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	call("execution", nil, 400, nil)
	const id = "t8"
	var got executionSnapshot
	raw := call("execution?id=t8", nil, 200, &got)
	if got.Agent.ID != id || got.Agent.State != "working" || strings.Contains(raw, "output") || got.ObservedMS <= 0 || got.Events == nil || len(got.Events) != 0 || got.EventsUnavailable {
		t.Fatal(raw)
	}
	host.check(t, &hostv2.GetAgentRequest{AgentId: id})
	host.check(t, &hostv2.ListRecentEventsRequest{AgentId: id, Limit: 160})
}

func TestPersonalExecutionEvents(t *testing.T) {
	const id = "desk/t2"
	status := func(at, turn uint64, state, kind string) *hostv2.HostEvent {
		return &hostv2.HostEvent{AgentId: id, TimestampMs: at, Payload: &hostv2.HostEvent_StatusChanged{StatusChanged: &hostv2.AgentStatusEvent{
			Title: "private title", Turn: turn, Status: &hostv2.AgentStatus{State: state, Kind: kind, Title: "spinner"},
		}}}
	}
	tool := func(at uint64, phase string, failed bool) *hostv2.HostEvent {
		return &hostv2.HostEvent{AgentId: id, TimestampMs: at, Payload: &hostv2.HostEvent_Tool{Tool: &hostv2.ToolActivityEvent{
			ToolName: "Read", ToolCallId: "call-1", Phase: phase, InputJson: "private arguments", OutputJson: "private content", IsError: failed,
		}}}
	}
	unrelated := tool(10, "completed", false)
	unrelated.AgentId = "other/t2"
	message := mockHostEvent(1)
	message.AgentId, message.TimestampMs = id, 12
	permission := &hostv2.HostEvent{AgentId: id, TimestampMs: 13, Payload: &hostv2.HostEvent_Permission{Permission: &hostv2.PermissionPromptEvent{
		Title: "允许执行测试？", InputJson: "private prompt",
	}}}
	events := executionEvents([]*hostv2.HostEvent{
		status(1, 1, "done", ""), unrelated, message,
		status(4, 2, "working", ""), status(3, 2, "working", ""),
		tool(5, "started", false), status(6, 2, "working", ""), tool(7, "completed", true),
		tool(8, "other", false), status(11, 2, "blocked", "permission"), permission,
		status(14, 3, "working", ""), status(15, 4, "working", ""),
	}, id, 3)
	data, _ := json.Marshal(events)
	if len(events) != 7 || events[0].At != 3 || events[1].Title != "Read" || events[2].State != "failed" || events[2].CallID != "call-1" ||
		events[3].State != "permission" || events[4].Title != "允许执行测试？" || events[6].Turn != 4 ||
		strings.Contains(string(data), "private") || strings.Contains(string(data), "spinner") {
		t.Fatal(string(data))
	}
}

func TestPersonalExecutionDetail(t *testing.T) {
	if got := executionText("Preparing\n  build GITHUB_TOKEN='PrivateValue42'"); got != "Preparing build •••" {
		t.Fatal(got)
	}
}

func TestPersonalExecutionPermissionDetail(t *testing.T) {
	message := "允许执行以下命令吗？\n  go test  " + strings.Repeat("./目录/测试 ", 40) + "\n  ./last"
	if permissionDetail(message) != message || executionText(message) == message {
		t.Fatal("only the permission view should preserve the entire command and its whitespace")
	}
	for _, value := range []string{"Authorization: Bearer PRIVATE", "GITHUB_TOKEN='PRIVATE'", "write_stdin({chars:'PRIVATE'})", strings.Repeat("a", 8193)} {
		if permissionDetail(value) != "•••" {
			t.Fatal("unsafe or incomplete approval content was returned")
		}
	}
}

func TestSessionApprovalRequests(t *testing.T) {
	agent := agentSummary{ID: "desk/t2", Machine: "desk", Created: 100}
	prompt := "允许检查发布文件吗？\n  git diff  " + strings.Repeat("docs/guide.md ", 40) + "\n  END"
	request := func(at uint64, title string) *hostv2.HostEvent {
		return &hostv2.HostEvent{Machine: agent.Machine, AgentId: agent.ID, TimestampMs: at,
			Payload: &hostv2.HostEvent_Permission{Permission: &hostv2.PermissionPromptEvent{
				Title: title, ToolName: "Bash", InputJson: "private arguments",
			}}}
	}
	status := func(at uint64, state string) *hostv2.HostEvent {
		return &hostv2.HostEvent{Machine: agent.Machine, AgentId: agent.ID, TimestampMs: at,
			Payload: &hostv2.HostEvent_StatusChanged{StatusChanged: &hostv2.AgentStatusEvent{
				Turn: 3, Status: &hostv2.AgentStatus{State: state, Message: prompt},
			}}}
	}
	other, reused := request(110, "other"), request(111, "reused")
	other.Machine, reused.AgentId = "another", "desk/t3"
	events := []*hostv2.HostEvent{
		request(99, "old"), other, reused, status(120, "permission"), request(121, prompt),
		status(122, "working"), request(130, "TOKEN=private"), request(140, "Allow writing?"),
	}
	for i := range 18 {
		events = append(events, &hostv2.HostEvent{AgentId: agent.ID, Machine: agent.Machine, TimestampMs: uint64(150 + i),
			Payload: &hostv2.HostEvent_Tool{Tool: &hostv2.ToolActivityEvent{ToolName: "wait", Phase: "completed"}}})
	}
	rows := approvalRequests(events, agent)
	if len(rows) != 2 || rows[0].Title != prompt || rows[0].Turn != 3 || rows[1].Title != "Allow writing?" {
		t.Fatalf("unexpected approval history: %+v", rows)
	}
}

func TestPersonalExecutionReplies(t *testing.T) {
	info := agentSummary{Machine: "mac", ID: "mac/t34", Created: 10}
	message := func(at uint64, machine, role, text string, final bool) *hostv2.HostEvent {
		return &hostv2.HostEvent{Machine: machine, AgentId: info.ID, TimestampMs: at, Payload: &hostv2.HostEvent_Message{
			Message: &hostv2.MessageEvent{Role: role, Text: text, Delta: true, Final: final},
		}}
	}
	replies := assistantReplies([]*hostv2.HostEvent{
		message(9, "mac", "assistant", "old", true), message(10, "other", "assistant", "other", true),
		message(11, "mac", "thinking", "private", true), message(12, "mac", "user", "input", true),
		message(13, "mac", "assistant", "ok\nTOKEN=", false), message(14, "mac", "assistant", "private", true),
	}, info)
	if len(replies) != 1 || replies[0].At != 13 || replies[0].Text != "ok\n•••" {
		t.Fatal(replies)
	}
	replies = mergeProgress(replies, []acp.SessionProgress{
		{At: 1, Text: "old"}, {At: 11, Text: "checking"}, {At: 12, Text: "checking"}, {At: 14, Text: "TOKEN=private"},
	}, info.Created)
	if len(replies) != 2 || replies[0].Text != "checking" || replies[1].At != 13 {
		t.Fatal(replies)
	}
}

const executionSID = "00000000-1111-2222-3333-444444444444"

func executionAgent(provider string) *hostv2.AgentInstance {
	return &hostv2.AgentInstance{AgentId: "ykmac-mini/t32", Address: "ykmac-mini/t32", Machine: "ykmac-mini",
		Kind: provider, Source: hostv2.AgentSource_AGENT_SOURCE_MANAGED_HERDR, Controllable: true, State: "live",
		CreatedMs: 1000, Turn: 34, Labels: map[string]string{"alma.session": provider + ":id:" + executionSID}}
}

func mockToolRelay(t *testing.T, h *libraryHost, a *hostv2.AgentInstance) (string, *acp.AgentHost) {
	t.Helper()
	root := t.TempDir()
	t.Setenv("CODEX_HOME", root)
	conn := testWSHost(t, h, a.Machine, func(f acp.WSFrame) any {
		switch f.Method {
		case "herdr.status":
			return map[string]any{"terminals": []map[string]any{{"address": "t32", "agent": a.Kind, "pid": a.Pid, "created_ms": a.CreatedMs, "turn": a.Turn, "cwd": a.Cwd, "title": a.Title, "labels": a.Labels, "state": "live"}}}
		case "host.files":
			var req fileOp
			if err := json.Unmarshal(f.Params, &req); err != nil || req.Action != "read" ||
				req.Path != chatImagesDir+"/CQIUX6EM2KYHCDLPWIFWUV7KUL.png" {
				t.Errorf("unexpected file request %s", f.Params)
				return nil
			}
			return fileReply{Data: testPhoto(t)}
		case "host.tools":
			if err := os.WriteFile(filepath.Join(root, "request"), f.Params, 0600); err != nil {
				t.Error(err)
			}
			if raw, err := os.ReadFile(filepath.Join(root, "response")); err == nil {
				return json.RawMessage(raw)
			}
			var req acp.SessionToolRequest
			if err := json.Unmarshal(f.Params, &req); err != nil {
				t.Error(err)
			}
			result := acp.ReadSessionTools(t.Context(), req)
			raw, _ := json.Marshal(result)
			if err := os.WriteFile(filepath.Join(root, "wire"), raw, 0600); err != nil {
				t.Error(err)
			}
			return result
		default:
			t.Errorf("unexpected method %s", f.Method)
			return nil
		}
	})
	hook := &hostv2.HostEvent{AgentId: "t32", TimestampMs: 1767225600000,
		Payload: &hostv2.HostEvent_Tool{Tool: &hostv2.ToolActivityEvent{ToolCallId: "a", ToolName: "exec_command", Phase: "started", InputJson: "PRIVATE"}}}
	wire, _ := proto.Marshal(hook)
	data, _ := json.Marshal(wire)
	if err := wsjson.Write(t.Context(), conn, acp.WSFrame{Version: 1, Type: "event", Method: "host.event", Data: data}); err != nil {
		t.Fatal(err)
	}
	host, err := h.ensureAgent().AgentHost(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "sessions", "2026", "01", "01")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	const log = `{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"Checking the working tree"}]}}
{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"function_call","call_id":"a","name":"exec_command","arguments":{"cmd":"git status","password":"PRIVATE"}}}
{"timestamp":"2026-01-01T00:00:01Z","type":"response_item","payload":{"type":"function_call_output","call_id":"a","output":"ok\nAuthorization: Bearer PRIVATE"}}`
	if err := os.WriteFile(filepath.Join(dir, "rollout-now-"+executionSID+".jsonl"), []byte(log), 0600); err != nil {
		t.Fatal(err)
	}
	return root, host
}

func TestPersonalExecutionRemoteTools(t *testing.T) {
	a := executionAgent("codex")
	root, host := mockToolRelay(t, lookupLibrary(t), a)
	info, _ := personalAgent(a)
	controls := availableControls(t.Context(), a)
	var cache toolCache
	got := cache.read(t.Context(), host, a, info, controls, false)
	if got.Issue != "" || len(got.Calls) != 1 || got.Calls[0].Summary != "git status" || got.Calls[0].Output != "ok\n•••" {
		t.Fatal(got)
	}
	wire, err := os.ReadFile(filepath.Join(root, "wire"))
	if err != nil || strings.Contains(string(wire), "PRIVATE") {
		t.Fatalf("unsafe wire response or relay failed: %v", err)
	}
	a.Machine = "yk-3"
	info, _ = personalAgent(a)
	if got := cache.read(t.Context(), host, a, info, controls, false); got.Issue != "unidentified" || len(got.Calls) != 0 {
		t.Fatal(got)
	}
}

func TestPersonalExecutionWithTranscript(t *testing.T) {
	h := lookupLibrary(t)
	mockToolRelay(t, h, executionAgent("codex"))
	call := personalTestAPI(t, h)
	var out executionSnapshot
	raw := call("execution?id=ykmac-mini%2Ft32&replies=1", nil, 200, &out)
	if len(out.Tools) != 1 || out.Tools[0].Summary != "git status" || len(out.Events) != 1 || out.Tools[0].CallID != out.Events[0].CallID ||
		len(out.Replies) != 1 || out.Replies[0].Text != "Checking the working tree" ||
		strings.Contains(raw, "PRIVATE") || strings.Contains(raw, executionSID) {
		t.Fatal(raw)
	}
	if raw := call("execution?id=ykmac-mini%2Ft32", nil, 200, nil); strings.Contains(raw, "Checking the working tree") {
		t.Fatal("progress leaked from the replies cache")
	}
}

func TestPersonalExecutionShellProvider(t *testing.T) {
	h := lookupLibrary(t)
	a := executionAgent("zsh")
	a.Labels, a.Pid, a.Cwd, a.Title = nil, 42, "/home/me", "⠏ Release | workspace"
	root, _ := mockToolRelay(t, h, a)
	call := personalTestAPI(t, h)
	for _, tc := range []struct {
		response, provider string
		count              int
	}{
		{`{"provider":"codex","tools":[{"name":"exec","state":"completed"}]}`, "codex", 1},
		{`{"tools_issue":"unidentified"}`, "zsh", 0},
	} {
		if err := os.WriteFile(filepath.Join(root, "response"), []byte(tc.response), 0600); err != nil {
			t.Fatal(err)
		}
		// The foreground process can change without advancing the shell turn.
		var out executionSnapshot
		call("execution?id=ykmac-mini%2Ft32&replies=1&pid=99&title=ignored", nil, 200, &out)
		if out.Agent.Provider != tc.provider || len(out.Tools) != tc.count || out.ToolsIssue != "" ||
			out.Controls != nil || out.PID != 42 {
			t.Fatalf("unexpected shell snapshot: %+v", out)
		}
		b, err := os.ReadFile(filepath.Join(root, "request"))
		var req acp.SessionToolRequest
		if err != nil || json.Unmarshal(b, &req) != nil || req.PID != 42 || req.Created != a.CreatedMs ||
			req.Cwd != a.Cwd || req.Provider != "zsh" || req.Title != "Release | workspace" || req.Thread != "" {
			t.Fatalf("invalid relay request: %+v, %v", req, err)
		}
	}
}

func TestPersonalExecutionToolIdentity(t *testing.T) {
	const other = "00000000-1111-2222-3333-444444444445"
	for _, test := range []struct {
		provider, label string
		argv            []string
		want            string
		valid           bool
	}{
		{"agy", "agy:id:" + executionSID, nil, executionSID, true},
		{"agy", "", []string{"agy", "--conversation", executionSID}, executionSID, true},
		{"agy", "", []string{"agy", "-i", "--resume", executionSID}, "", true},
		{"agy", "", []string{"agy", "--resume=" + executionSID, "-r", other}, "", false},
		{"agy", "agy:id:" + other, []string{"agy", "--resume", executionSID}, "", false},
		{"agy", "codex:id:" + executionSID, nil, "", false},
		{"agy", "codex:id:" + executionSID, []string{"/usr/bin/zsh"}, "", true},
		{"agy", "agy:id:../unsafe", []string{"/usr/bin/zsh"}, "", false},
		{"agy", "agy:id:../unsafe", nil, "", false},
		{"codex", "", []string{"codex", "resume", executionSID}, executionSID, true},
		{"claude", "claude-code:id:" + executionSID, nil, executionSID, true},
		{"claude", "", []string{"claude", "--resume", executionSID, "--fork-session"}, "", true},
	} {
		a := executionAgent(test.provider)
		a.Labels["alma.session"], a.Argv = test.label, test.argv
		controls := availableControls(t.Context(), a)
		if controls == nil || test.provider == "agy" && controls.Fork != "brief" {
			t.Fatal(controls)
		}
		if got, ok := toolThread(a, test.provider, controls.thread); got != test.want || ok != test.valid {
			t.Fatalf("%+v got %q, %v", test, got, ok)
		}
		if test.want == "" {
			info, _ := personalAgent(a)
			var cache toolCache
			got := cache.read(t.Context(), nil, a, info, controls, false)
			if got.Issue == "" || len(got.Calls) > 0 {
				t.Fatal(got)
			}
		}
	}
}

func TestPersonalExecutionToolCache(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var cache toolCache
		key := toolKey{address: "devbox/t1", machine: "devbox", req: acp.SessionToolRequest{Created: 1, Thread: executionSID}}
		reads := 0
		wait := make(chan struct{})
		load := func() acp.SessionTools {
			reads++
			<-wait
			return acp.SessionTools{Issue: "missing"}
		}
		ctx := t.Context()
		for range 3 {
			go func() {
				if cache.get(ctx, key, load).Issue != "missing" {
					t.Error("lost result")
				}
			}()
		}
		synctest.Wait()
		close(wait)
		synctest.Wait()
		time.Sleep(2500 * time.Millisecond)
		cache.get(ctx, key, load)
		if reads != 1 {
			t.Fatalf("in-flight and polling requests made %d reads", reads)
		}
		time.Sleep(501 * time.Millisecond)
		cache.get(ctx, key, load)
		key.turn++
		cache.get(ctx, key, load)
		key.req.Created++
		cache.get(ctx, key, load)
		key.req.Thread = ""
		cache.get(ctx, key, load)
		if reads != 5 {
			t.Fatalf("stale entry reused, got %d reads", reads)
		}
	})
}

func TestPersonalExecutionRemoteNamedCodex(t *testing.T) {
	a := executionAgent("codex")
	root, host := mockToolRelay(t, lookupLibrary(t), a)
	db, err := sql.Open("sqlite", filepath.Join(root, "state_5.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`CREATE TABLE threads(id TEXT, created_at_ms INTEGER, cwd TEXT, name TEXT, archived INTEGER, thread_source TEXT)`); err != nil {
		t.Fatal(err)
	}
	add := func(id string) {
		t.Helper()
		if _, err := db.Exec(`INSERT INTO threads VALUES(?,1200,'/work/project','Release',0,'user')`, id); err != nil {
			t.Fatal(err)
		}
	}
	add(executionSID)
	a.Labels = nil
	a.Cwd, a.Title = "/work/project", "⠏ Release | project"
	read := func() acp.SessionTools {
		info, _ := personalAgent(a)
		var cache toolCache
		return cache.read(t.Context(), host, a, info, availableControls(t.Context(), a), false)
	}
	if got := read(); len(got.Calls) != 1 || got.Calls[0].Summary != "git status" {
		t.Fatal(got)
	}
	add("00000000-1111-2222-3333-444444444445")
	if got := read(); got.Issue != "ambiguous" || len(got.Calls) > 0 {
		t.Fatal(got)
	}
}

func TestExecutionSecretForms(t *testing.T) {
	for _, s := range []string{
		"curl -u user:PRIVATE", "curl --user 'name:PRIVATE data'", "curl --user=user:PRIVATE",
		"redis://:PRIVATE@example.invalid", "curl -b 'id=PRIVATE; foo=PRIVATE'", "curl --cookie=id=PRIVATE",
		`password="PRIVATE with space`, "Cookie: id=PRIVATE; data=PRIVATE", "Authorization: Basic PRIVATE", "Basic PRIVATE",
		`["curl","-u","name:PRIVATE"]`, `write_stdin({"chars":"PRIVATE`, `{"chars":"PRIVATE`, "token=Bearer PRIVATE",
		"const value='PRIVATE'; tools.write_stdin({chars:value})",
	} {
		if got := redactExecutionSecrets(s); strings.Contains(got, "PRIVATE") {
			t.Errorf("unsafe preview %q", got)
		}
	}
}

func TestToolCacheCancelledOwner(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var cache toolCache
		key := toolKey{address: "t1"}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		go cache.get(ctx, key, func() acp.SessionTools {
			<-ctx.Done()
			return acp.SessionTools{Issue: "reader"}
		})
		synctest.Wait()
		got := make(chan acp.SessionTools, 1)
		go func() {
			got <- cache.get(t.Context(), key, func() acp.SessionTools { return acp.SessionTools{Provider: "codex"} })
		}()
		synctest.Wait()
		cancel()
		if result := <-got; result.Provider != "codex" {
			t.Fatal(result)
		}
	})
}

func TestToolCacheRechecksShellWithoutTurnChange(t *testing.T) {
	var cache toolCache
	key := toolKey{address: "box/t1", req: acp.SessionToolRequest{PID: 42, Provider: "zsh"}}
	for _, provider := range []string{"codex", "agy", ""} {
		result := cache.get(t.Context(), key, func() acp.SessionTools { return acp.SessionTools{Provider: provider} })
		if result.Provider != provider {
			t.Fatalf("reused foreground provider %q, want %q", result.Provider, provider)
		}
	}
}

func TestPersonalExecutionMessagesAndRecordedInputs(t *testing.T) {
	h := lookupLibrary(t)
	a := executionAgent("codex")
	a.Pid = 77
	root, _ := mockToolRelay(t, h, a)
	dir := filepath.Join(root, "sessions", "2026", "01", "01")
	const log = `{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"请检查构建状态"}]}}
{"timestamp":"2026-01-01T00:00:01Z","type":"response_item","payload":{"type":"message","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"已检查 send_keys 链路并验证通过，TOKEN=PRIVATE"}]}}`
	if err := os.WriteFile(filepath.Join(dir, "rollout-now-"+executionSID+".jsonl"), []byte(log), 0600); err != nil {
		t.Fatal(err)
	}
	h.recordedInputs.record(a.AgentId, int(a.Pid), a.CreatedMs, "继续推送远端", 1, "idle")

	call := personalTestAPI(t, h)
	var out executionSnapshot
	raw := call("execution?id=ykmac-mini%2Ft32&replies=1", nil, 200, &out)
	if strings.Contains(raw, "PRIVATE") || len(out.Messages) != 3 {
		t.Fatalf("unexpected messages: %+v (%s)", out.Messages, raw)
	}
	if out.Messages[0].Role != "user" || out.Messages[0].Text != "请检查构建状态" ||
		out.Messages[1].Role != "assistant" || !strings.Contains(out.Messages[1].Text, "send_keys") ||
		!strings.Contains(out.Messages[1].Text, "•••") ||
		out.Messages[2].Role != "user" || out.Messages[2].Text != "继续推送远端" {
		t.Fatalf("unexpected message sequence: %+v", out.Messages)
	}
	if rawNoReplies := call("execution?id=ykmac-mini%2Ft32", nil, 200, nil); strings.Contains(rawNoReplies, "请检查构建状态") || strings.Contains(rawNoReplies, "继续推送远端") {
		t.Fatalf("messages leaked without replies=1: %s", rawNoReplies)
	}
}

func TestReconcileRecordedInputsQueueAndSteer(t *testing.T) {
	created := uint64(1000)
	base := []executionMessage{
		{At: 2000, Role: "user", Text: "先跑测试"},
		{At: 3000, Role: "assistant", Text: "正在运行测试"},
	}
	rec := []recordedInput{
		{At: 4000, Text: "顺便检查布局", SentTurn: 1, SentBusy: true},
	}
	// While working and absent from CLI transcript, the busy input is queued.
	queued := reconcileRecordedInputs(base, rec, created, true)
	if got := queued[len(queued)-1]; got.Text != "顺便检查布局" || got.Delivery != "queued" {
		t.Fatalf("expected queued delivery, got %+v", got)
	}
	// Once consumed into the CLI transcript while still working, it becomes steered.
	withTranscript := append(slices.Clone(base), executionMessage{At: 4200, Role: "user", Text: "顺便检查布局"})
	steered := reconcileRecordedInputs(withTranscript, rec, created, true)
	if got := steered[len(steered)-1]; got.Text != "顺便检查布局" || got.Delivery != "steered" {
		t.Fatalf("expected steered delivery, got %+v", got)
	}
	// After an assistant reply follows, the transient delivery badge clears.
	withReply := append(slices.Clone(withTranscript), executionMessage{At: 5000, Role: "assistant", Text: "已处理"})
	done := reconcileRecordedInputs(withReply, rec, created, true)
	if got := done[2]; got.Delivery != "" {
		t.Fatalf("expected delivery cleared after reply, got %+v", got)
	}
	// Explicitly triggering Alt+M steer marks the busy input steered even before transcript flush.
	recSteered := []recordedInput{{At: 4000, Text: "顺便检查布局", SentTurn: 1, SentBusy: true, Steered: true}}
	marked := reconcileRecordedInputs(base, recSteered, created, true)
	if got := marked[len(marked)-1]; got.Delivery != "steered" {
		t.Fatalf("expected explicit steer delivery, got %+v", got)
	}
	// When the agent is idle, no stale queued tag remains.
	idle := reconcileRecordedInputs(base, rec, created, false)
	if got := idle[len(idle)-1]; got.Delivery != "" {
		t.Fatalf("expected no delivery tag when idle, got %+v", got)
	}
	// Legacy recorded image suffix deduplicates against native transcript text.
	photoRec := []recordedInput{{At: 4100, Text: "顺便检查布局\n附图 1 张", SentTurn: 1, SentBusy: true}}
	deduped := reconcileRecordedInputs(withTranscript, photoRec, created, true)
	if len(deduped) != len(withTranscript) {
		t.Fatalf("expected image suffix input to deduplicate, got %+v", deduped)
	}
}

func TestToolCacheHoldsLastVerifiedAcrossTransientUnidentified(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var cache toolCache
		key := toolKey{address: "workspace/t5z", machine: "workspace", turn: 1, req: acp.SessionToolRequest{Provider: "agy", PID: 99, Created: 1000}}
		good := acp.SessionTools{Calls: []personal.ToolCall{{Name: "read_file", State: "completed", StartedMS: 1100}}}
		if got := cache.get(t.Context(), key, func() acp.SessionTools { return good }); len(got.Calls) != 1 {
			t.Fatalf("expected initial tools, got %+v", got)
		}
		time.Sleep(3500 * time.Millisecond)
		if got := cache.get(t.Context(), key, func() acp.SessionTools { return acp.SessionTools{Issue: "unidentified"} }); got.Issue != "" || len(got.Calls) != 1 {
			t.Fatalf("expected transient unidentified blip to keep verified tools, got %+v", got)
		}
		time.Sleep(3500 * time.Millisecond)
		if got := cache.get(t.Context(), key, func() acp.SessionTools { return acp.SessionTools{Issue: "ambiguous"} }); got.Issue != "ambiguous" || len(got.Calls) != 0 {
			t.Fatalf("ambiguous must never reuse verified tools, got %+v", got)
		}
	})
}

func TestPersonalExecutionSessionImage(t *testing.T) {
	h := lookupLibrary(t)
	a := executionAgent("codex")
	a.Pid = 77
	root, _ := mockToolRelay(t, h, a)
	const filename = "CQIUX6EM2KYHCDLPWIFWUV7KUL.png"
	const log = `{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<image name=\"[Image #1]\" path=\"/tmp/codex-clipboard-abc.jpeg\">"},{"type":"input_image","image_url":"data:image/png;base64,ignored"},{"type":"input_text","text":"</image>"},{"type":"input_text","text":"[Image #1] 需要全选\n/root/.wuwei/chat-images/CQIUX6EM2KYHCDLPWIFWUV7KUL.png"}]}}`
	if err := os.WriteFile(filepath.Join(root, "sessions", "2026", "01", "01", "rollout-now-"+executionSID+".jsonl"), []byte(log), 0600); err != nil {
		t.Fatal(err)
	}
	call := personalTestAPI(t, h)
	var out executionSnapshot
	const url = "execution?id=ykmac-mini%2Ft32&replies=1"
	raw := call(url, nil, 200, &out)
	if len(out.Messages) != 1 || out.Messages[0].Text != "需要全选" || !slices.Equal(out.Messages[0].ImageFiles, []string{filename}) ||
		strings.Contains(raw, "codex-clipboard") || strings.Contains(raw, "/root/") || strings.Contains(raw, "ignored") {
		t.Fatalf("unexpected upload projection: %s", raw)
	}
	var data []byte
	call(url+"&created_ms=1000&image="+filename, nil, 200, &data)
	if !slices.Equal(data, testPhoto(t)) {
		t.Fatal("missing remote image")
	}
	call(url+"&created_ms=1001&image="+filename, nil, 404, nil)
	call(url+"&created_ms=1000&image=JMGNPIRGRVZOQK74A57454UUUM.png", nil, 404, nil)
	call(url+"&created_ms=1000&image=../"+filename, nil, 404, nil)
	call("execution?id=ykmac-mini%2Ft32&created_ms=1000&image="+filename, nil, 404, nil)
}
