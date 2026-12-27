package wuwei

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	hostv1 "wuwei.local/app/internal/hostpb/wuwei/host/v1"
	"wuwei.local/app/internal/personal"
)

func askPersonal(t *testing.T, call personalCall, question string) personal.ChatMessage {
	t.Helper()
	var out chatResult
	awaitChat(t, call, map[string]any{"message": question, "vault_only": true}, &out)
	if out.Assistant.Status != "done" {
		t.Fatal(out.Assistant)
	}
	return out.Assistant
}

func (m *mockHostService) InterruptAgent(_ context.Context, r *hostv1.InterruptAgentRequest) (*hostv1.InterruptAgentResponse, error) {
	m.requests <- r
	return &hostv1.InterruptAgentResponse{}, nil
}
func (m *mockHostService) ReadOutput(_ context.Context, r *hostv1.ReadOutputRequest) (*hostv1.ReadOutputResponse, error) {
	m.requests <- r
	if r.AgentId == "masked" {
		return &hostv1.ReadOutputResponse{Text: "Build completed\nGITHUB_TOKEN='PrivateValue42'\n2 tests passed"}, nil
	}
	return &hostv1.ReadOutputResponse{Text: "Build completed\n2 tests passed"}, nil
}

func TestPersonalFailedSessionRequests(t *testing.T) {
	h := lookupLibrary(t)
	t.Setenv("WUWEI_HOSTD_DISABLE", "1")
	call := personalTestAPI(t, h)
	for _, command := range []string{"@term 重跑测试", "@term 查看输出", "/pause term"} {
		var got chatResult
		awaitChat(t, call, map[string]string{"message": command}, &got)
		m := got.Assistant
		if got.User.Status != "error" || m.Status != "error" || !m.HostSnapshot || !strings.Contains(m.Content, "Herdr") ||
			len(m.Tools) != 1 || m.Tools[0].State != "failed" {
			t.Errorf("%s recorded as %+v", command, m)
		}
	}
	if len(recentChat(waitChatIdle(t, call).Messages)) != 0 {
		t.Error("failed session requests replayed as completed turns")
	}
}

func TestPersonalSessionRedactsCredentials(t *testing.T) {
	h := lookupLibrary(t)
	installMockHost(t)
	call := personalTestAPI(t, h)
	logs := askPersonal(t, call, "@masked 查看输出")
	if strings.Contains(logs.Content, "PrivateValue42") || !strings.Contains(logs.Content, "Build completed\n    •••\n    2 tests passed") {
		t.Error("local log transcript leaked a credential or lost its formatting")
	}
	chatModel(t, h, func(prompt string) string {
		if strings.Contains(prompt, "PrivateValue42") {
			t.Error("log credential sent to model")
		}
		if !strings.Contains(prompt, "2 tests passed") {
			return `{"lookup":{"host":"logs","agent_id":"masked"}}`
		}
		return `{"reply":"两项测试通过。"}`
	})
	if answer := askPersonal(t, call, "看看 masked 会话的测试输出"); answer.Content != "两项测试通过。" {
		t.Fatal("missing log result")
	}
	info, ok := personalAgent(&hostv1.AgentInstance{
		AgentId: "t1", Title: "Build API_KEY=PrivateValue42", Labels: map[string]string{"task": "Test GITHUB_TOKEN=PrivateValue42"},
		Status: &hostv1.AgentStatus{Message: "Run password=PrivateValue42"},
	})
	if !ok || info.Title != "Build •••" || info.Task != "Test •••" || info.Detail != "Run •••" {
		t.Error("session metadata contained unredacted credentials")
	}
}

func TestPersonalHostCommands(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	ask := func(q, want string) {
		t.Helper()
		got := askPersonal(t, call, q)
		if !got.HostSnapshot || !strings.Contains(got.Content, want) {
			t.Fatal(q, got)
		}
	}
	ask("/machines", "devbox")
	host.check(t, &hostv1.ListMachinesRequest{})
	ask("/agents", "找到")
	if got := askPersonal(t, call, "/agents"); len(got.Agents) == 0 || got.Agents[0].ID == "" {
		t.Fatal("no agent cards", got)
	}
	host.check(t, &hostv1.ListMachinesRequest{})
	host.check(t, &hostv1.ListAgentsRequest{IncludeUnmanaged: true})
	host.check(t, &hostv1.ListMachinesRequest{})
	host.check(t, &hostv1.ListAgentsRequest{IncludeUnmanaged: true})
	ask("/dispatch codex@devbox 跑测试", "已派发")
	host.check(t, &hostv1.SpawnAgentRequest{Kind: "codex", Command: "codex", Prompt: "跑测试", Labels: map[string]string{"wuwei_task": "跑测试"}, Machine: "devbox", VaultRoot: h.activeRoot(), StandaloneCliMode: true})
	ask("/pause devbox/t8", "中断")
	host.check(t, &hostv1.InterruptAgentRequest{AgentId: "devbox/t8"})
	ask("/resume devbox/t8 继续回归", "发给")
	host.check(t, &hostv1.SendPromptRequest{AgentId: "devbox/t8", Text: "继续回归"})
	ask("/progress term", "找到")
	host.check(t, &hostv1.ListMachinesRequest{})
	host.check(t, &hostv1.ListAgentsRequest{IncludeUnmanaged: true, IncludeFinished: true})
	host.check(t, &hostv1.ListRecentEventsRequest{AgentId: "term", Limit: 160})
	ask("/logs devbox/t8", "2 tests passed")
	host.check(t, &hostv1.ListMachinesRequest{})
	host.check(t, &hostv1.ReadOutputRequest{AgentId: "devbox/t8", Lines: 80, StripAnsi: true})
}

func TestPersonalNaturalOperations(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	chatModel(t, h, func(text string) string {
		var prompt chatPrompt
		if err := json.Unmarshal([]byte(text[strings.LastIndex(text, "\n")+1:]), &prompt); err != nil {
			t.Error(err)
		}
		switch prompt.Message {
		case "把所有机器的状态写进计划":
			if prompt.Evidence == nil {
				return `{"triggered_skills":["host-awareness","wuwei-skill"],"lookup":{"host":"machines","note":"Plan.md"}}`
			}
			if prompt.Evidence.Host == nil || len(prompt.Evidence.Host.Machines) != 2 || len(prompt.Evidence.Notes) != 1 || prompt.Evidence.Notes[0].Path != "Plan.md" {
				t.Error(prompt.Evidence)
			}
			switch len(prompt.Tools) {
			case 0:
				return `{"mcp":[{"name":"query_vault","arguments":{"q":"Roadmap","mode":"keyword","limit":4}}]}`
			case 2:
				if prompt.Tools[0].Name != "describe_schema" || !strings.Contains(text, "Roadmap highlights") {
					t.Error(prompt.Tools)
				}
				return `{"mcp":[{"name":"read_note","arguments":{"path":"Plan.md"}}]}`
			case 3:
				if !strings.Contains(text, "content_hash") {
					t.Error("missing note hash")
				}
				return `{"mcp":[{"name":"edit_note","arguments":{"path":"Plan.md","old_text":"Roadmap highlights","new_text":"Roadmap highlights\ndevbox"}}]}`
			case 4:
				if prompt.Tools[3].Error != "" {
					t.Error(prompt.Tools[3])
				}
				return `{"mcp":[{"name":"read_note","arguments":{"path":"Plan.md"}}]}`
			default:
				if !strings.Contains(text, "Roadmap highlights\\ndevbox") {
					t.Error("read back failed")
				}
				return `{"reply":"已更新计划。"}`
			}
		case "请让 devbox 的 Claude 处理这个任务":
			return `{"actions":[{"kind":"dispatch","machine":"devbox","provider":"claude","content":"处理任务","cwd":"/work"}]}`
		default:
			return `{"reply":"Only search","actions":[{"kind":"pause","agent_id":"ignored"}]}`
		}
	})
	answer := askPersonal(t, call, "把所有机器的状态写进计划")
	if !strings.Contains(answer.Content, "已更新") || len(answer.Sources) != 1 || !answer.HostSnapshot {
		t.Fatal(answer)
	}
	host.check(t, &hostv1.ListMachinesRequest{})
	if data, err := os.ReadFile(filepath.Join(h.activeRoot(), "Plan.md")); err != nil || !strings.Contains(string(data), "devbox") {
		t.Fatal("missing change")
	}
	answer = askPersonal(t, call, "请让 devbox 的 Claude 处理这个任务")
	if !strings.Contains(answer.Content, "已派发") {
		t.Fatal(answer)
	}
	host.check(t, &hostv1.SpawnAgentRequest{Kind: "claude", Command: "claude", Machine: "devbox", VaultRoot: h.activeRoot(), StandaloneCliMode: true, Prompt: "处理任务", Labels: map[string]string{"wuwei_task": "处理任务"}, Cwd: "/work"})
	if askPersonal(t, call, "/search Roadmap").Content != "Only search" || len(host.requests) != 0 {
		t.Fatal("search invoked an action")
	}
}

func (m *mockHostService) GetAgent(_ context.Context, r *hostv1.GetAgentRequest) (*hostv1.GetAgentResponse, error) {
	m.requests <- r
	switch r.AgentId {
	case "missing":
		return nil, status.Error(codes.NotFound, "missing agent")
	case "offline":
		return nil, status.Error(codes.Unavailable, "temporary disconnect")
	}
	state := "working"
	if m.blockInfo.Load() {
		state = "blocked"
	}
	agent := &hostv1.AgentInstance{AgentId: r.AgentId, Machine: "devbox", Kind: "codex", CreatedMs: 124, Status: &hostv1.AgentStatus{State: state}}
	if strings.HasPrefix(r.AgentId, "board/") {
		if r.AgentId == "board/example" {
			agent.Turn = 12 // Still working on the prompt for completion 13.
		}
		agent.Source = hostv1.AgentSource_AGENT_SOURCE_MANAGED_HERDR
		agent.Controllable = true
		agent.Status.Progress = 40
	}
	return &hostv1.GetAgentResponse{Agent: agent}, nil
}

func TestPersonalHerdrFollow(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	chatModel(t, h, func(text string) string {
		var p chatPrompt
		if err := json.Unmarshal([]byte(text[strings.LastIndex(text, "\n")+1:]), &p); err != nil {
			t.Error(err)
		}
		if p.Message == "不用再跟进了" {
			return `{"actions":[{"kind":"untrack","agent_id":"devbox/t2"}]}`
		}
		if len(p.Tools) == 0 {
			return `{"mcp":[{"name":"create_note","arguments":{"path":"Report.md","content":"# 回归测试"}}]}`
		}
		if p.Tools[1].Error != "" {
			t.Error(p.Tools[1])
		}
		return `{"actions":[{"kind":"track","path":"Report.md","agent_id":"devbox/t2","content":"回归测试"}]}`
	})
	answer := askPersonal(t, call, "帮我持续跟进 Herdr 的回归测试，把进度整理进知识库")
	if !strings.Contains(answer.Content, "跟进") {
		t.Fatal(answer)
	}
	host.check(t, &hostv1.GetAgentRequest{AgentId: "devbox/t2"})
	check := func(state string) {
		t.Helper()
		data, err := os.ReadFile(filepath.Join(h.activeRoot(), "Report.md"))
		if err != nil || !strings.Contains(string(data), state) || strings.Count(string(data), "wuwei-herdr") != 1 {
			t.Fatal(err, string(data))
		}
	}
	check("工作中")
	host.blockInfo.Store(true)
	for range 2 {
		if err := h.refreshAgentNotes(h.current); err != nil {
			t.Fatal(err)
		}
		host.check(t, &hostv1.GetAgentRequest{AgentId: "devbox/t2"})
		check("等待处理")
	}
	answer = askPersonal(t, call, "不用再跟进了")
	if !strings.Contains(answer.Content, "已停止跟进") {
		t.Fatal(answer)
	}
	if err := h.refreshAgentNotes(h.current); err != nil || len(host.requests) > 0 {
		t.Fatal(err)
	}
}

func TestPersonalDispatchAndFollow(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	chatModel(t, h, func(string) string {
		return `{"actions":[{"kind":"dispatch","provider":"codex","machine":"devbox","content":"跑测试","path":"Plan.md"}]}`
	})
	msg := askPersonal(t, call, "让办公室的 Codex 跑测试，把进展同步到计划")
	host.check(t, &hostv1.SpawnAgentRequest{Kind: "codex", Command: "codex", Prompt: "跑测试", Labels: map[string]string{"wuwei_task": "跑测试"}, Machine: "devbox", VaultRoot: h.activeRoot(), StandaloneCliMode: true})
	host.check(t, &hostv1.GetAgentRequest{AgentId: "term"})
	if !strings.Contains(msg.Content, "已派发") || !strings.Contains(msg.Content, "跟进") || len(msg.Sources) != 1 {
		t.Fatal(msg)
	}
	data, err := os.ReadFile(filepath.Join(h.activeRoot(), "Plan.md"))
	if err != nil || !strings.Contains(string(data), "跑测试") {
		t.Fatal(err, string(data))
	}
}

func TestPersonalInspectThenReadOutput(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	chatModel(t, h, func(text string) string {
		var p chatPrompt
		if err := json.Unmarshal([]byte(text[strings.LastIndex(text, "\n")+1:]), &p); err != nil {
			t.Error(err)
		}
		if p.Evidence == nil {
			return `{"lookup":{"host":"agents"}}`
		}
		if len(p.Tools) == 0 {
			return `{"lookup":{"host":"logs","agent_id":"term"}}`
		}
		if !strings.Contains(text, "2 tests passed") {
			t.Error("output missing")
		}
		return `{"reply":"两项测试通过。"}`
	})
	msg := askPersonal(t, call, "帮我看看测试跑得怎么样")
	if msg.Content != "两项测试通过。" || !msg.HostSnapshot {
		t.Fatal(msg)
	}
	host.check(t, &hostv1.ListMachinesRequest{})
	host.check(t, &hostv1.ListAgentsRequest{IncludeUnmanaged: true})
	host.check(t, &hostv1.ListMachinesRequest{})
	host.check(t, &hostv1.ReadOutputRequest{AgentId: "term", Lines: 80, StripAnsi: true})
}

func TestPersonalLocalLogsStayOutOfModelHistory(t *testing.T) {
	h := lookupLibrary(t)
	installMockHost(t)
	call := personalTestAPI(t, h)
	for _, command := range []string{"/logs devbox/t8", "@term 查看输出"} {
		if !strings.Contains(askPersonal(t, call, command).Content, "2 tests passed") {
			t.Fatal("local output missing")
		}
	}
	chatModel(t, h, func(prompt string) string {
		if strings.Contains(prompt, "2 tests passed") || strings.Contains(prompt, "Build completed") {
			t.Error("local terminal contents sent to the model")
		}
		if !strings.Contains(prompt, "devbox/t8") || !strings.Contains(prompt, "@term") {
			t.Error("lost the session references for follow-up questions")
		}
		return `{"reply":"OK"}`
	})
	askPersonal(t, call, "Hello")
}

func TestPersonalSessionUnavailableVsRemoved(t *testing.T) {
	h := lookupLibrary(t)
	installMockHost(t)
	call := personalTestAPI(t, h)
	for _, endpoint := range []string{"execution", "agents"} {
		call(endpoint+"?id=offline", nil, 503, nil)
		if raw := call(endpoint+"?id=missing", nil, 200, nil); !strings.Contains(raw, `"state":"removed"`) {
			t.Fatal(raw)
		}
	}
}

func TestPersonalAgentsRefresh(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	var res struct{ Agents []personal.ChatAgent }
	call("agents?id=devbox/t2&id=devbox/t3", nil, 200, &res)
	host.check(t, &hostv1.GetAgentRequest{AgentId: "devbox/t2"})
	host.check(t, &hostv1.GetAgentRequest{AgentId: "devbox/t3"})
	if len(res.Agents) != 2 || res.Agents[0].ID != "devbox/t2" || res.Agents[0].State != "working" || res.Agents[1].Provider != "codex" {
		t.Fatal(res)
	}
}
