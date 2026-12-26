package wuwei

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"wuwei.local/app/internal/personal"
)

func (t *personalTurn) trackAgent(ctx context.Context, h *libraryHost, op chatAction) (string, error) {
	h.linksMu.Lock()
	defer h.linksMu.Unlock()
	links, err := personal.LoadAgentLinks(t.dir)
	if err != nil {
		return "", err
	}
	if op.Kind == "untrack" {
		if _, ok := links[op.AgentID]; !ok {
			return "这个会话没有在跟进。", nil
		}
		delete(links, op.AgentID)
		return "已停止跟进，笔记里保留最后一次进展。", personal.SaveAgentLinks(t.dir, links)
	}
	client, err := h.ensureAgent().HostClient(ctx)
	if err != nil {
		return "", errHostUnavailable
	}
	agent, err := client.GetAgent(ctx, op.AgentID)
	if err != nil || agent == nil {
		return "", errors.New("没找到这个 Herdr 会话。")
	}
	a, ok := personalAgent(agent)
	if !ok || a.ID != op.AgentID {
		return "", errors.New("会话编号已经变化。")
	}
	if op.Path == "." {
		op.Path = t.vault.ActiveNote
	}
	link := personal.AgentLink{Path: op.Path, Task: cmp.Or(op.Content, a.Task, a.Title, a.Kind), Machine: a.Machine, Created: a.Created}
	if err = t.updateAgentNote(ctx, h, a, &link); err != nil {
		return "", err
	}
	links[a.ID] = link
	if err := personal.SaveAgentLinks(t.dir, links); err != nil {
		return "", errors.New("已写入这次进展，但没能保存后续跟进设置。")
	}
	return "已开始跟进「" + link.Task + "」，状态变化会更新到 `" + link.Path + "`。", nil
}

// Maintain one line per session. A separate line leaves both user-authored
// text and the vault's own task completion criteria intact.
func (t *personalTurn) updateAgentNote(ctx context.Context, h *libraryHost, a agentSummary, link *personal.AgentLink) error {
	if a.Machine != link.Machine || (link.Created != 0 && link.Created != a.Created) {
		return errors.New("原会话已更换")
	}
	single := func(text string) string { return strings.Join(strings.Fields(text), " ") }
	status := stateText(a.State)
	if a.Progress > 0 {
		status += fmt.Sprintf(" %d%%", a.Progress)
	}
	if a.ExitCode != nil {
		status += fmt.Sprintf("（退出码 %d）", *a.ExitCode)
	}
	if a.Detail != "" {
		status += " · " + single(a.Detail)
	}
	if a.Turn > 0 {
		status += fmt.Sprintf(" · 第 %d 轮", a.Turn)
	}
	if link.Last == status {
		return nil
	}
	tools := personalMCP{host: h, turn: t}
	defer tools.close()
	raw, err := tools.call(ctx, personalToolCall{"read_note", map[string]any{"path": link.Path}})
	if err != nil {
		return err
	}
	note := raw.(indexedNote)
	prefix := "- **" + single(link.Task) + "** · " + status + " · " + single(a.Machine) + " · `" + single(a.ID) + "`"
	marker := fmt.Sprintf("<!-- wuwei-herdr:%x -->", a.ID)
	line := prefix + " " + marker
	args := map[string]any{"path": link.Path}
	if pos := strings.Index(note.Content, marker); pos >= 0 {
		start := strings.LastIndex(note.Content[:pos], "\n") + 1
		old := note.Content[start : pos+len(marker)]
		if old == line {
			link.Last = status
			return nil
		}
		args["old_text"], args["new_text"] = old, line
	} else {
		if link.Last != "" {
			return errors.New("笔记里的跟进标记已经被移除")
		}
		args["content"] = strings.TrimRight(note.Content, "\r\n") + "\n\n" + line + "\n"
	}
	if _, err = tools.call(ctx, personalToolCall{"edit_note", args}); err != nil {
		return err
	}
	link.Last = status
	return nil
}

// The watcher is scoped to the open library. No model runs in the background.
func (h *libraryHost) watchAgentNotes(app *application) {
	timer := time.NewTicker(30 * time.Second)
	defer timer.Stop()
	for {
		if app.ctx.Err() != nil {
			return
		}
		if err := h.refreshAgentNotes(app); err != nil && app.ctx.Err() == nil {
			log.Printf("personal task updates: %v", err)
		}
		select {
		case <-app.ctx.Done():
			return
		case <-timer.C:
		}
	}
}

func (h *libraryHost) refreshAgentNotes(app *application) error {
	dir := h.personalChatDir(app.root)
	h.linksMu.Lock()
	defer h.linksMu.Unlock()
	links, err := personal.LoadAgentLinks(dir)
	if err != nil || len(links) == 0 {
		return err
	}
	ctx, cancel := context.WithTimeout(app.ctx, 25*time.Second)
	defer cancel()
	cfg, err := personal.LoadConfig(h.workspaceStateDir())
	if err != nil {
		return err
	}
	t := &personalTurn{root: app.root, cfg: cfg, ctx: ctx, lookupAllowed: true}
	if err = t.check(h); err != nil {
		return err
	}
	client, err := h.ensureAgent().HostClient(ctx)
	if err != nil {
		return err
	}
	var problems []error
	changed := false
	for id, link := range links {
		agent, err := client.GetAgent(ctx, id)
		if err != nil || agent == nil {
			continue
		}
		a, ok := personalAgent(agent)
		if !ok || a.ID != id {
			continue
		}
		prev := link.Last
		if err = t.updateAgentNote(ctx, h, a, &link); err != nil {
			problems = append(problems, err)
			continue
		}
		if link.Last != prev {
			links[id] = link
			changed = true
		}
	}
	if changed {
		problems = append(problems, personal.SaveAgentLinks(dir, links))
	}
	return errors.Join(problems...)
}
