package acp

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

// 自动恢复只重连原来的 Herdr 目标，不走会安装远端 hostd 的手动配置流程。
func (m *Manager) RetryHerdrMachine(ctx context.Context, name, target string) error {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	c, err := m.herdrClient(ctx)
	if err != nil {
		return err
	}
	machines, err := c.listMachines(ctx)
	if err != nil {
		return err
	}
	for _, machine := range machines {
		if name == "" || name == c.coreName || machine.Name != name || target == "" || machine.Target != target || machine.Temporary || machine.Via {
			continue
		}
		switch machine.State {
		case "connected", "connecting":
			return nil
		case "disconnected":
			_, err = c.connectMachine(ctx, name)
			return err
		}
	}
	return errors.New("机器配置或连接状态已变化")
}

type InboxActionRequest struct {
	Terminal HerdrTerminal `json:"terminal"`
	Action   string        `json:"action"`
	Value    string        `json:"value,omitempty"`
}

// 每次写操作都重新检查机器、进程和归属。断线、地址复用或新一轮任务开始后，旧菜单不能再操作它。
func (m *Manager) InboxAction(ctx context.Context, root string, req InboxActionRequest) (string, error) {
	t := req.Terminal
	if t.Address == "" || t.GroupID == "" || !sameVaultPath(t.Vault, root) || t.Machine != terminalMachine(t.Address) {
		return "", errors.New("请选择当前知识库已关联的终端")
	}
	ctx, cancel := context.WithTimeout(ctx, 14*time.Second)
	defer cancel()
	c, err := m.herdrClient(ctx)
	if err != nil {
		return "", err
	}
	snap, err := c.getTerminal(ctx, t.Address)
	if err != nil {
		return "", err
	}
	if !matchesWorkspace(snap, root, t.GroupID) || snap.Address != t.Address || snap.PID != t.PID || snap.Name != t.Name || snap.State != t.State || snap.Turn != t.Turn {
		return "", errors.New("终端已变化，请刷新后重试")
	}
	if req.Action == "reply" {
		fields := sessionLabel.FindStringSubmatch(snap.Labels["alma.session"])
		if fields == nil {
			return "", errors.New("未识别到会话 ID")
		}
		source := sessionSource{strings.TrimSuffix(fields[1], "-code"), strings.ToLower(fields[2])}
		rows, err := readSessionReports(ctx, t.Machine, []sessionSource{source}, true)
		if err != nil {
			return "", err
		}
		if rows[0].Issue == "missing" || rows[0].Issue == "invalid" {
			return "", errors.New("会话日志不存在或无法读取")
		}
		if rows[0].Latest == "" {
			return "", errors.New("暂无可预览的回复")
		}
		return rows[0].Latest, nil
	}
	if req.Action == "remove" {
		if snap.State != "finished" {
			return "", errors.New("只能清理已退出的终端")
		}
		return "", c.call(ctx, "terminal.rm", map[string]string{"terminal": t.Address}, nil)
	}
	if snap.State != "" && snap.State != "live" {
		return "", errors.New("终端已离线")
	}
	value := strings.TrimSpace(req.Value)
	switch req.Action {
	case "rename":
		if utf8.RuneCountInString(value) > 80 || strings.ContainsAny(value, "\r\n\x00") {
			return "", errors.New("名称限 80 个字符且不能换行")
		}
		_, err = c.labelTerminal(ctx, t.Address, map[string]string{"wuwei_title": value})
	case "move":
		if value == "" || value == t.GroupID {
			return "", errors.New("请选择其他工作组")
		}
		_, err = c.labelTerminal(ctx, t.Address, map[string]string{"wuwei_group": value, "wuwei_binding": "", "wuwei_card": ""})
		if err == nil && m.opts.Workspace != nil {
			m.opts.Workspace.RevokeTerminal(t.Address)
		}
	case "unlink":
		err = m.UnbindHerdr(ctx, t.Address)
	case "end":
		if t.Status != toHerdrTerminal(snap, root).Status {
			return "", errors.New("终端状态已变化，请刷新后重试")
		}
		err = m.KillHerdr(ctx, t.Address)
	default:
		return "", errors.New("不支持的终端操作")
	}
	return "", err
}
