package wuwei

import (
	"strings"
	"testing"

	hostv1 "wuwei.local/app/internal/hostpb/wuwei/host/v1"
	"wuwei.local/app/internal/personal"
)

func TestPersonalMentionSendToExistingSession(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	for _, tc := range []struct {
		req      map[string]string
		id, text string
	}{
		{map[string]string{"agent_id": "devbox/t8", "message": "对比失败用例\n只重跑失败的测试", "active_note": "Private.md", "selection": "private selection"}, "devbox/t8", "对比失败用例\n只重跑失败的测试"},
		{map[string]string{"message": "@term 帮我回看上次结果"}, "term", "帮我回看上次结果"},
		{map[string]string{"message": "＠devbox/t8 $outline 先列个提纲"}, "devbox/t8", "$outline 先列个提纲"},
		{map[string]string{"agent_id": "devbox/t8", "message": "/dispatch agy other"}, "devbox/t8", "/dispatch agy other"},
		{map[string]string{"message": "@devbox/t8 暂停？"}, "devbox/t8", "暂停？"},
		{map[string]string{"message": "@devbox/t8 /resume 继续回归"}, "devbox/t8", "继续回归"},
	} {
		var got chatResult
		awaitChat(t, call, tc.req, &got)
		if got.User.AgentID != tc.id || got.User.ActiveNote != "" || got.User.SkillID != "" || !got.Assistant.HostSnapshot || !strings.Contains(got.Assistant.Content, tc.id) {
			t.Fatal(got)
		}
		host.check(t, &hostv1.SendPromptRequest{AgentId: tc.id, Text: tc.text})
	}
	if len(host.requests) != 0 {
		t.Fatal("unexpected extra host calls")
	}
	call("chat", map[string]string{"agent_id": "term", "skill_id": "research-partner", "message": "Hi"}, 400, nil)
}

func TestPersonalMentionRosterAndCommands(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	var got struct{ Agents []personal.ChatAgent }
	call("agents?herdr=1&links=1", nil, 200, &got)
	host.check(t, &hostv1.ListAgentsRequest{})
	if len(got.Agents) != 1 || got.Agents[0].ID != "term" {
		t.Fatal(got)
	}
	for _, query := range []string{"@term", "@term 状态", "@term /status"} {
		status := askPersonal(t, call, query)
		if len(status.Agents) != 1 || status.Agents[0].ID != "term" || !status.HostSnapshot {
			t.Fatal(status)
		}
		host.check(t, &hostv1.ListMachinesRequest{})
		host.check(t, &hostv1.ListAgentsRequest{})
	}
	askPersonal(t, call, "@devbox/t8 暂停")
	host.check(t, &hostv1.InterruptAgentRequest{AgentId: "devbox/t8"})
	askPersonal(t, call, "@devbox/t8 /logs")
	host.check(t, &hostv1.ListMachinesRequest{})
	host.check(t, &hostv1.ReadOutputRequest{AgentId: "devbox/t8", Lines: 80, StripAnsi: true})
	if len(host.requests) != 0 {
		t.Fatal("command leaked as a prompt")
	}
}

func TestPersonalMentionOrdinaryText(t *testing.T) {
	for _, text := range []string{"姓名 user@domain.tld", "一段话 @term", "请用「研读与整理」分析"} {
		q := personalChatRequest{Message: text}
		if q.resolveMention() != nil || q.AgentID != "" || q.Message != text {
			t.Fatal(q)
		}
	}
}

func TestPersonalMentionRejectsStaleRecipient(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	for _, req := range []map[string]any{
		{"message": "@board/example hello", "machine": "devbox"},
		{"message": "@board/example hello", "created_ms": 124},
		{"message": "@board/example hello", "machine": "devbox", "created_ms": 0},
	} {
		call("chat", req, 400, nil)
	}
	host := installMockHost(t)
	for _, command := range []string{"hello", "/pause", "/logs", "/status"} {
		for _, pin := range []map[string]any{{"machine": "wrong", "created_ms": 124}, {"machine": "devbox", "created_ms": 125}} {
			pin["message"] = "@board/example " + command
			var out chatResult
			awaitChat(t, call, pin, &out)
			host.check(t, &hostv1.GetAgentRequest{AgentId: "board/example"})
			if len(host.requests) != 0 || out.Assistant.Status != "error" {
				t.Fatal(command, out.Assistant)
			}
		}
	}
}
