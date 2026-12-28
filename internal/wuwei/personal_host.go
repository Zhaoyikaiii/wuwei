package wuwei

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
	"wuwei.local/app/internal/personal"
)

// Keep the snapshot compact. Terminal output is requested separately.
type hostSummary struct {
	Resources string                        `json:"resources,omitempty"`
	Tracking  map[string]personal.AgentLink `json:"tracking,omitempty"`
	Machines  []machineSummary              `json:"machines"`
	Agents    []agentSummary                `json:"agents,omitempty"`
	Output    string                        `json:"output,omitempty"`
	Events    []agentEvent                  `json:"events,omitempty"`
	Limited   bool                          `json:"limited,omitempty"`
}
type machineSummary struct {
	Name  string `json:"name"`
	State string `json:"state"`
	Local bool   `json:"local"`
}
type agentSummary struct {
	Herdr      bool `json:"herdr,omitempty"`
	vaultRoot  string
	Workspace  string `json:"workspace,omitempty"`
	Directory  string `json:"directory,omitempty"`
	GroupName  string `json:"group_name,omitempty"`
	LinkedNote string `json:"linked_note,omitempty"`
	Title      string `json:"title,omitempty"`
	Task       string `json:"task,omitempty"`
	Group      string `json:"group_id,omitempty"`
	Turn       uint64 `json:"turn,omitempty"`
	Detail     string `json:"detail,omitempty"`
	Created    uint64 `json:"created_ms,omitempty"`
	ExitCode   *int32 `json:"exit_code,omitempty"`
	ID         string `json:"agent_id"`
	Machine    string `json:"machine"`
	Kind       string `json:"provider"`
	State      string `json:"state"`
	Progress   uint32 `json:"progress,omitempty"`
	Control    bool   `json:"controllable"`
}
type agentEvent struct {
	ID    string `json:"agent_id"`
	At    string `json:"time"`
	State string `json:"state"`
}

var errHostUnavailable = errors.New("Herdr 连接不可用。请在「机器与终端」里检查连接。")

func agentProvider(kind string) bool {
	return kind == "codex" || kind == "claude" || kind == "agy" || kind == "gemini"
}

func personalAgent(a *hostv2.AgentInstance) (agentSummary, bool) {
	kind := strings.ToLower(a.Kind)
	if kind == "claude-code" {
		kind = "claude"
	}
	if a.AgentId == "" {
		return agentSummary{}, false
	}
	if kind == "" {
		kind = "terminal"
	}
	state := executionState(a.Status)
	if state == "unknown" {
		state = hostState(a.State)
	}
	if a.State == "finished" {
		state = "finished"
	}
	control := a.Controllable && a.State != "finished"
	summary := agentSummary{Herdr: a.Source == hostv2.AgentSource_AGENT_SOURCE_MANAGED_HERDR, ID: a.AgentId, Machine: a.Machine, Kind: kind, State: state, Progress: min(100, a.Status.GetProgress()), Control: control,
		Title:     clipPersonal(redactExecutionSecrets(cmp.Or(a.Status.GetTitle(), a.Title, a.Name)), 200),
		Task:      clipPersonal(redactExecutionSecrets(cmp.Or(a.Labels["wuwei_task"], a.Labels["task"], a.Labels["task_id"], a.Labels["wuwei_workflow"])), 400),
		Workspace: workspaceBase(cmp.Or(a.Labels["workspace_name"], a.Labels["workspace"], a.Labels["wuwei_workspace"], a.VaultRoot)),
		Directory: workspaceBase(a.Cwd), vaultRoot: a.VaultRoot,
		Group: a.GroupId, Turn: a.Turn, Detail: executionText(a.Status.GetMessage()), Created: a.CreatedMs}
	if a.HasExitCode {
		summary.ExitCode = &a.ExitCode
	}
	return summary, true
}

var hostStates = map[string]string{
	"pending": "等待新一轮",
	"idle":    "空闲", "working": "工作中", "blocked": "等待处理", "done": "本轮完成", "error": "出错",
	"live": "进程在运行", "finished": "会话已结束", "online": "在线", "offline": "离线",
	"connected": "已连接", "disconnected": "已断开", "connecting": "连接中", "ready": "就绪", "local": "本机",
	"lost": "失联", "created": "已启动", "restarted": "已重启", "removed": "已移除",
	"permission": "等待授权", "auth": "等待登录", "question": "等待回答", "needs_login": "需要登录",
}

func hostState(state string) string {
	if _, ok := hostStates[state]; ok {
		return state
	}
	return "unknown"
}
func stateText(state string) string { return cmp.Or(hostStates[state], "状态未知") }

func (h *libraryHost) hostSnapshot(ctx context.Context, machine, view, id string) (*hostSummary, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	c, err := h.ensureAgent().AgentHost(ctx)
	if err != nil {
		return nil, errHostUnavailable
	}
	out := &hostSummary{}
	for _, m := range h.hostdHub.Machines() {
		if m.Name != machine || m.Metrics == nil {
			continue
		}
		metrics := m.Metrics
		fields := []string{fmt.Sprintf("CPU %.0f%%", metrics.CPU)}
		if metrics.MemoryTotal > 0 {
			fields = append(fields, fmt.Sprintf("内存 %.0f%%", 100*float64(metrics.MemoryUsed)/float64(metrics.MemoryTotal)))
		}
		if metrics.DiskTotal > 0 {
			fields = append(fields, fmt.Sprintf("磁盘可用 %.1f GiB", float64(metrics.DiskFree)/(1<<30)))
		}
		out.Resources = strings.Join(fields, " · ")
		break
	}
	machines, err := c.ListMachines(ctx)
	if err != nil {
		return nil, errHostUnavailable
	}
	for _, m := range machines {
		name := m.Name
		if m.Local {
			name = "local"
		}
		if name == "" {
			out.Limited = true
			continue
		}
		state := hostState(m.State)
		if m.Local {
			state = "online"
		}
		if view == "machines" || machine == "" || name == machine {
			out.Machines = append(out.Machines, machineSummary{name, state, m.Local})
		}
	}
	if view == "machines" {
		return out, nil
	}
	if view == "logs" {
		if id == "" {
			return nil, errors.New("请告诉我要看哪个会话。")
		}
		if name, _, ok := strings.Cut(id, "/"); machine != "" && ((ok && name != machine) || (!ok && machine != "local")) {
			return nil, errors.New("请选择当前机器上的会话")
		}
		r, err := c.ReadOutput(ctx, &hostv2.ReadOutputRequest{AgentId: id, Lines: 80, StripAnsi: true})
		if err != nil {
			return nil, errors.New("没读到这个会话的输出。用 /agents 看看会话编号。")
		}
		// Mask credentials before taking the tail. Clipping first can cut off
		// the assignment or header that identifies a sensitive value.
		out.Output = redactExecutionSecrets(r.GetText())
		if len(out.Output) > 16384 {
			out.Output = strings.ToValidUTF8(out.Output[len(out.Output)-16384:], "")
			out.Limited = true
		}
		return out, nil
	}
	if view != "agents" && view != "progress" && view != "workspaces" {
		return nil, errHostUnavailable
	}
	list, err := c.ListAgents(ctx, &hostv2.ListAgentsRequest{Machine: machine, IncludeFinished: view == "progress", IncludeUnmanaged: view != "workspaces"})
	if err != nil {
		return nil, errHostUnavailable
	}
	allowed := map[string]bool{}
	for _, a := range list.Agents {
		agent, ok := personalAgent(a)
		if !ok || (id != "" && agent.ID != id) {
			continue
		}
		out.Agents = append(out.Agents, agent)
		allowed[agent.ID] = true
	}
	if view != "progress" || len(allowed) == 0 {
		return out, nil
	}
	events, err := c.ListRecentEvents(ctx, &hostv2.ListRecentEventsRequest{Machine: machine, AgentId: id, Limit: 160})
	if err != nil {
		out.Limited = true
		return out, nil
	}
	for _, e := range events.Events {
		if !allowed[e.AgentId] {
			continue
		}
		state := ""
		switch {
		case e.GetPermission() != nil:
			state = "permission"
		case e.GetStatusChanged() != nil:
			state = hostState(e.GetStatusChanged().GetStatus().GetState())
		case e.GetLifecycle() != nil:
			state = hostState(e.GetLifecycle().Action)
		}
		if state == "" || state == "unknown" {
			continue
		}
		out.Events = append(out.Events, agentEvent{e.AgentId, time.UnixMilli(int64(e.TimestampMs)).Local().Format("01-02 15:04:05"), state})
	}
	if len(out.Events) > 12 {
		out.Events = out.Events[len(out.Events)-12:]
		out.Limited = true
	}
	return out, nil
}

// With cards, the viewer renders the agent list, so the text only counts it.
func (s *hostSummary) describe(view string, cards bool) string {
	if view == "logs" {
		if strings.TrimSpace(s.Output) == "" {
			return "这个会话还没有可回看的输出。"
		}
		return "最近的终端输出\n\n    " + strings.ReplaceAll(s.Output, "\n", "\n    ")
	}
	var lines []string
	if view == "machines" {
		for _, m := range s.Machines {
			name := "`" + m.Name + "`"
			if m.Local {
				name = "本机 " + name
			}
			lines = append(lines, "- "+name+" · "+stateText(m.State))
		}
		if !slices.ContainsFunc(s.Machines, func(m machineSummary) bool { return !m.Local }) {
			lines = append(lines, "\n暂无在线客户端。在其他机器上运行 wuwei-hostd install 即可连接。")
		}
	} else if cards && len(s.Agents) > 0 {
		lines = append(lines, fmt.Sprintf("找到 %d 个会话。", len(s.Agents)))
	} else {
		for _, a := range s.Agents {
			extra := ""
			if title := cmp.Or(a.Task, a.Title); title != "" {
				extra += " · " + strings.Join(strings.Fields(title), " ")
			}
			if a.Progress > 0 {
				extra += fmt.Sprintf(" %d%%", a.Progress)
			}
			if !a.Control {
				extra += " · 只读"
			}
			lines = append(lines, fmt.Sprintf("- `%s` · `%s` · `%s` · %s%s", a.ID, a.Kind, a.Machine, stateText(a.State), extra))
		}
		if len(lines) == 0 {
			lines = append(lines, "当前没有匹配的 Herdr 会话。")
		}
	}
	if view == "progress" {
		if len(s.Events) == 0 {
			lines = append(lines, "\n暂时没有可回看的状态变化。")
		} else {
			lines = append(lines, "\n**最近的变化**\n")
		}
		for _, e := range s.Events {
			lines = append(lines, fmt.Sprintf("- %s · `%s` · %s", e.At, e.ID, stateText(e.State)))
		}
	}
	if s.Limited {
		lines = append(lines, "\n这里只列出了部分记录。")
	}
	return strings.Join(lines, "\n")
}

func mapLocal(name string) string {
	if name == "local" || name == "" {
		return "本机"
	}
	return name
}

func (h *libraryHost) runHostAction(ctx context.Context, t *personalTurn, p *chatAction) (string, error) {
	c, err := h.ensureAgent().AgentHost(ctx)
	if err != nil {
		return "", errHostUnavailable
	}
	switch p.Kind {
	case "dispatch":
		root, groupID := t.root, t.dispatchGroup
		p.Machine = cmp.Or(p.Machine, t.machine, "local")
		agent := t.cfg.Models(p.Machine).Agent
		p.Provider = strings.ToLower(p.Provider)
		if p.Provider == "" || p.Provider == "agent" {
			p.Provider = agent.Provider
		}
		if !agentProvider(p.Provider) || strings.TrimSpace(p.Content) == "" {
			return "", errors.New("用法为 /dispatch agent 任务，或指定工具和机器，例如 /dispatch codex@devbox 任务。")
		}
		rules, err := h.getAgentConfig().HostCapabilityRules(root, "", p.Provider)
		if err != nil {
			return "", err
		}
		req := &hostv2.SpawnAgentRequest{Machine: p.Machine, Kind: p.Provider, Command: p.Provider, Prompt: p.Content, VaultRoot: root, GroupId: groupID, CapabilityRules: rules, StandaloneCliMode: true, Cwd: p.Cwd}
		if p.Provider == agent.Provider && agent.Model != "" {
			req.Args = []string{"--model", agent.Model}
		}
		req.Labels = map[string]string{"wuwei_task": clipPersonal(strings.Join(strings.Fields(p.Content), " "), 160)}
		if p.Provider == "agy" || p.Provider == "gemini" {
			req.Args = append(req.Args, "-i")
		}
		a, err := c.SpawnAgent(ctx, req)
		if err == nil && a.GetAgentId() != "" {
			p.AgentID = a.AgentId
			if summary, ok := personalAgent(a); ok {
				p.spawned = &summary
			}
			return fmt.Sprintf("已派发给 %s 的 %s，会话是 `%s`。", mapLocal(req.Machine), p.Provider, a.AgentId), nil
		}
	case "pause":
		if p.AgentID == "" {
			return "", errors.New("请指定会话编号，例如 /pause t1。")
		}
		if c.InterruptAgent(ctx, p.AgentID) == nil {
			return "已向 `" + p.AgentID + "` 发出中断请求。", nil
		}
	case "resume":
		if p.AgentID == "" {
			return "", errors.New("请指定会话编号，例如 /resume t1。")
		}
		res, err := c.SendPrompt(ctx, &hostv2.SendPromptRequest{AgentId: p.AgentID, Text: cmp.Or(p.Content, "请从上次中断的地方继续。")})
		if err == nil && res.GetAccepted() {
			p.sentTurn = res.GetTurn()
			return "消息已发给 `" + p.AgentID + "`。", nil
		}
	}
	return "", errors.New("没能确认执行结果。用 /progress 看看会话状态，避免重复操作。")
}
