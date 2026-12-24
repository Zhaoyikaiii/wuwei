package acp

import (
	"encoding/json"
	"testing"
)

func TestRetryHerdrMachine(t *testing.T) {
	root := t.TempDir()
	bin, _ := setupHerdrTestEnv(t, root)
	m := NewManager(Options{})
	defer m.CloseAll()
	// 重试只能命中已登记且目标没变的原机器，不触发安装，也不重复连接。
	for _, tc := range []struct {
		name, state, target string
		connect, fail       bool
	}{
		{"断开", "disconnected", "ssh-box", true, false},
		{"连接中", "connecting", "ssh-box", false, false},
		{"已恢复", "connected", "ssh-box", false, false},
		{"别名已改指", "disconnected", "different", false, true},
		{"未知状态", "unknown", "ssh-box", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sent := false
			installHerdrTestResponder(m, bin, func(method string, p json.RawMessage) (any, error) {
				if method == "machine.list" {
					return herdrListResult{Machines: []herdrMachineWire{{Name: "box", Target: tc.target, State: tc.state}}}, nil
				}
				if method != "machine.connect" {
					t.Fatal(method)
				}
				sent = true
				return herdrMachineWire{Name: "box", State: "connected"}, nil
			})
			err := m.RetryHerdrMachine(t.Context(), "box", "ssh-box")
			if sent != tc.connect || (err != nil) != tc.fail {
				t.Fatalf("connect=%t err=%v", sent, err)
			}
		})
	}
}

func TestInboxAction(t *testing.T) {
	root := t.TempDir()
	bin, _ := setupHerdrTestEnv(t, root)
	m := NewManager(Options{})
	defer m.CloseAll()
	// 先从工作组快照选择，再模拟操作前已有其他客户端改绑或开启新一轮任务。
	for _, tc := range []struct {
		name, action, value, want string
		change                    func(*herdrTermSnap)
	}{
		{"重命名", "rename", "修复", "terminal.label", nil},
		{"恢复默认名", "rename", "", "terminal.label", nil},
		{"移动工作组", "move", "b", "terminal.label", nil},
		{"正常结束", "end", "", "terminal.kill", nil},
		{"清理已退出进程", "remove", "", "terminal.rm", nil},
		{"已完成一轮但仍在线", "remove", "", "", func(s *herdrTermSnap) { s.State = "live" }},
		{"地址被复用", "end", "", "", func(s *herdrTermSnap) { s.PID++ }},
		{"新一轮已开始", "end", "", "", func(s *herdrTermSnap) { s.Turn++ }},
		{"其他知识库", "rename", "test", "", func(s *herdrTermSnap) { s.Labels["wuwei_vault"] = "other" }},
		{"工作组已变化", "move", "x", "", func(s *herdrTermSnap) { s.Labels["wuwei_group"] = "other" }},
		{"不能清理在线进程", "remove-live", "", "", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := herdrTermSnap{Address: "workspace/t7", PID: 45, State: "live", Status: json.RawMessage(`"done"`), Labels: map[string]string{"wuwei_vault": root, "wuwei_group": "a"}}
			if tc.action == "remove" {
				s.State = "finished"
			}
			req := InboxActionRequest{Terminal: toHerdrTerminal(s, root), Action: tc.action, Value: tc.value}
			if req.Action == "remove-live" {
				req.Action = "remove"
			}
			if tc.change != nil {
				tc.change(&s)
			}
			got := ""
			installHerdrTestResponder(m, bin, func(method string, p json.RawMessage) (any, error) {
				if method == "terminal.get" {
					return s, nil
				}
				got = method
				if method == "terminal.label" {
					var input struct{ Labels map[string]string }
					if err := json.Unmarshal(p, &input); err != nil {
						return nil, err
					}
					if tc.action == "rename" && input.Labels["wuwei_title"] != tc.value || tc.action == "move" && input.Labels["wuwei_group"] != tc.value {
						t.Fatal("unexpected labels")
					}
				}
				return s, nil
			})
			_, err := m.InboxAction(t.Context(), root, req)
			if got != tc.want || (err == nil) != (tc.want != "") {
				t.Fatalf("method=%s err=%v", got, err)
			}
		})
	}
}
