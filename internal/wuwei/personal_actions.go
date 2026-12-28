package wuwei

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode"

	"wuwei.local/app/internal/personal"
)

type chatAction struct {
	spawned  *agentSummary
	sentTurn uint64
	Kind     string `json:"kind"`
	Path     string `json:"path,omitempty"`
	Content  string `json:"content,omitempty"`
	Provider string `json:"provider,omitempty"`
	Machine  string `json:"machine,omitempty"`
	AgentID  string `json:"agent_id,omitempty"`
	Cwd      string `json:"cwd,omitempty"`
}

func splitArgument(s string) (string, string) {
	s = strings.TrimSpace(s)
	if i := strings.IndexFunc(s, unicode.IsSpace); i >= 0 {
		return s[:i], strings.TrimSpace(s[i:])
	}
	return s, ""
}

// These are literal requests. They also work without a configured chat model.
func directCommand(message string) (chatAction, bool) {
	if a, ok := conversationCommand(message); ok {
		return a, true
	}
	name, args := splitArgument(message)
	a := chatAction{Kind: strings.TrimPrefix(strings.ToLower(name), "/")}
	if !strings.HasPrefix(name, "/") {
		return chatAction{}, false
	}
	switch a.Kind {
	case "machines", "agents", "progress", "logs", "pause":
		a.AgentID = args
	case "resume":
		a.AgentID, a.Content = splitArgument(args)
	case "dispatch":
		target, task := splitArgument(args)
		a.Provider, a.Machine, _ = strings.Cut(target, "@")
		a.Content = task
	default:
		return chatAction{}, false
	}
	return a, true
}

func (t *personalTurn) direct(h *libraryHost, a chatAction) (chatReply, []personal.TriggeredSkill, error) {
	reply := chatReply{}
	selected := []personal.TriggeredSkill{{ID: "host-awareness", Name: "host-awareness", Source: "builtin"}}
	switch a.Kind {
	case "skills":
		return t.listSkills(), nil, nil
	case "drafts", "fact", "decision", "dismiss":
		return t.draftCommand(a), []personal.TriggeredSkill{{ID: "personal-memory", Name: "personal-memory", Source: "builtin"}}, nil
	case "machines", "agents", "progress", "logs", "workspaces":
		view := a.Kind
		if view == "workspaces" {
			view = "agents"
		}
		done := t.runtime(h).beginTool(t, "host_"+a.Kind)
		if t.user.BoardMachine != "" || t.user.BoardCreated != 0 {
			ctx, cancel := context.WithTimeout(t.ctx, 10*time.Second)
			_, err := t.boardAgent(ctx, h)
			cancel()
			if err != nil {
				done(err)
				return chatReply{hostSnapshot: true, hostFailed: true, Reply: err.Error()}, selected, nil
			}
		}
		info, err := h.hostSnapshot(t.ctx, t.machine, a.Kind, a.AgentID)
		done(err)
		reply.hostSnapshot = true
		if err != nil {
			reply.hostFailed = true
			reply.Reply = err.Error()
		} else {
			t.attachWorkspaces(h, info)
			cards := view == "agents" || view == "progress"
			reply.Reply = info.describe(view, cards)
			if a.Kind == "workspaces" {
				reply.Reply = fmt.Sprintf("**%s** · %s", mapLocal(t.machine), info.workspaceStatus())
				if info.Resources != "" {
					reply.Reply += "\n\n" + info.Resources
				}
				if a.AgentID != "" {
					reply.Reply = "这个会话已不在 Herdr 的当前列表中。"
					if len(info.Agents) > 0 {
						reply.Reply = "会话 " + info.Agents[0].ID + " · " + stateText(info.Agents[0].State)
					}
				}
			}
			if cards {
				reply.agents = (&personalEvidence{Host: info}).agents()
			}
		}
	default:
		reply.Actions = []chatAction{a}
	}
	return reply, selected, nil
}

func (t *personalTurn) applyActions(h *libraryHost, reply *chatReply) error {
	if len(reply.Actions) == 0 {
		return nil
	}
	// Keep the active library and its host manager stable while an operation runs.
	h.switchMu.Lock()
	defer h.switchMu.Unlock()
	if err := t.check(h); err != nil {
		return err
	}
	if t.boardFollow != nil {
		return t.sendBoardTask(h, reply)
	}
	var results []string
	for _, op := range reply.Actions {
		if err := t.ctx.Err(); err != nil {
			return err
		}
		var text string
		var err error
		ctx, cancel := context.WithTimeout(t.ctx, 30*time.Second)
		reply.hostSnapshot = true
		if op.Kind != "track" && op.Kind != "untrack" {
			done := t.runtime(h).beginTool(t, "host_"+op.Kind)
			if t.user.BoardMachine != "" || t.user.BoardCreated != 0 {
				_, err = t.boardAgent(ctx, h)
			}
			if err == nil {
				text, err = h.runHostAction(ctx, t, &op)
			}
			done(err)
			if err == nil {
				results = append(results, text)
			}
		}
		if err == nil && (op.Kind == "track" || op.Kind == "untrack" || op.Kind == "dispatch" && op.Path != "") {
			if op.Kind == "dispatch" {
				op.Kind = "track"
				op.Content = clipPersonal(op.Content, 120)
			}
			done := t.runtime(h).beginTool(t, "host_"+op.Kind)
			text, err = t.trackAgent(ctx, h, op)
			done(err)
			if err == nil {
				results = append(results, text)
				if op.Kind == "track" {
					if reply.evidence == nil {
						reply.evidence = &personalEvidence{}
					}
					name := op.Path
					if name == "." {
						name = t.vault.ActiveNote
					}
					reply.evidence.Notes = append(reply.evidence.Notes, personalNote{Path: name})
				}
			}
		}
		if op.spawned != nil {
			info := &hostSummary{Agents: []agentSummary{*op.spawned}}
			t.attachWorkspaces(h, info)
			reply.agents = append(reply.agents, info.Agents[0].chat())
		}
		cancel()
		if err != nil {
			reply.hostFailed = true
			results = append(results, err.Error())
			break
		}
	}
	reply.Draft = nil
	reply.Reply = strings.Join(results, "\n\n")
	return nil
}
