package wuwei

import (
	"errors"
	"strings"
)

// A recipient is local to one turn. Resolve it before parsing skill prefixes
// or slash commands. Everything after the address belongs to that session.
func (req *personalChatRequest) resolveMention() error {
	req.AgentID = strings.TrimSpace(req.AgentID)
	if req.AgentID == "" && req.SkillID == "" && req.Mode == "" {
		head, body := splitArgument(req.Message)
		id := strings.TrimPrefix(head, "@")
		if id == head {
			id = strings.TrimPrefix(head, "＠")
		}
		if id != head && id != "" && !strings.ContainsAny(id, "@＠") {
			req.AgentID, req.Message = id, body
			if body == "" {
				req.Message = "/status"
			}
		}
	}
	if req.AgentID == "" {
		return nil
	}
	if req.SkillID != "" || req.Mode != "" {
		return errors.New("请分别发送会话任务和本地技能请求")
	}
	// The bot receives the task only. Neither the current note nor the
	// personal model's ambient context is needed to send a Herdr prompt.
	req.ExcludeContext = true
	req.ReviewFor = ""
	return nil
}

func mentionAction(id, text string) chatAction {
	op := chatAction{AgentID: id}
	command := strings.TrimRight(strings.ToLower(text), "。！!")
	switch command {
	case "/pause", "暂停", "暂停会话", "中断当前任务":
		op.Kind = "pause"
		return op
	}
	switch strings.TrimRight(command, "？?") {
	case "/status", "状态", "查看状态", "会话状态", "现在什么状态":
		op.Kind = "workspaces"
	case "/logs", "查看输出", "查看日志":
		op.Kind = "logs"
	default:
		op.Kind, op.Content = "resume", text
		if verb, prompt := splitArgument(text); strings.EqualFold(verb, "/resume") {
			op.Content = prompt
		}
	}
	return op
}
