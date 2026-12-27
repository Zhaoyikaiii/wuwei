package wuwei

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"wuwei.local/app/internal/index"
	"wuwei.local/app/internal/personal"
)

func (t *personalTurn) trackAgent(ctx context.Context, h *libraryHost, op chatAction) (string, error) {
	if op.Kind == "untrack" {
		h.linksMu.Lock()
		defer h.linksMu.Unlock()
		links, err := personal.LoadAgentLinks(t.dir)
		if err != nil {
			return "", err
		}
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
	link := personal.AgentLink{Path: op.Path, Task: executionText(cmp.Or(op.Content, a.Task, a.Title, a.Kind)), Machine: a.Machine, Created: a.Created}
	if err := t.followBoard(ctx, h, a, link); err != nil {
		return "", err
	}
	return "已开始跟进「" + link.Task + "」，状态变化会更新到 `" + link.Path + "`。", nil
}

// Both dispatch preflight and the post-send write use the same ownership
// rules. Only the latter can rely on its result while holding linksMu.
func mergeAgentLink(links map[string]personal.AgentLink, id string, link personal.AgentLink) (personal.AgentLink, error) {
	if id == "" {
		return personal.AgentLink{}, errors.New("缺少会话编号")
	}
	if link.SyncStatus != "" && link.SyncStatus != "todo" && link.SyncStatus != "in_progress" && link.SyncStatus != "blocked" {
		return personal.AgentLink{}, errors.New("此状态不支持自动移列")
	}
	if previous, exists := links[id]; exists {
		if previous.Path != link.Path || previous.Machine != link.Machine || previous.Created != link.Created {
			return personal.AgentLink{}, errors.New("该会话已有其他跟进记录，请先停止原跟进")
		}
		previous.Task = cmp.Or(previous.Task, link.Task)
		previous.SyncStatus = cmp.Or(previous.SyncStatus, link.SyncStatus)
		previous.MinTurn = max(previous.MinTurn, link.MinTurn)
		link = previous
	}
	if link.SyncStatus != "" {
		for otherID, other := range links {
			if otherID != id && other.Path == link.Path && other.SyncStatus != "" {
				return personal.AgentLink{}, errors.New("已有其他会话在同步该任务的状态")
			}
		}
	}
	return link, nil
}

func (t *personalTurn) advanceBoardLink(h *libraryHost, sent personal.AgentLink) error {
	h.linksMu.Lock()
	defer h.linksMu.Unlock()
	links, err := personal.LoadAgentLinks(t.dir)
	if err != nil {
		return errors.New("无法确认原跟进记录")
	}
	id := t.user.AgentID
	old, ok := links[id]
	if !ok {
		return nil
	}
	if old.Path != sent.Path || old.Machine != sent.Machine || old.Created != sent.Created {
		return errTrackingChanged
	}
	old.MinTurn, old.Stale = max(old.MinTurn, sent.MinTurn), true
	links[id] = old
	if personal.SaveAgentLinks(t.dir, links) != nil {
		return errors.New("无法更新原跟进记录")
	}
	return nil
}

func (t *personalTurn) followBoard(ctx context.Context, h *libraryHost, agent agentSummary, link personal.AgentLink) error {
	h.linksMu.Lock()
	defer h.linksMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if t.dir == "" {
		return errors.New("无法保存跟进设置")
	}
	if agent.Machine != link.Machine || agent.Created != link.Created {
		return errors.New("原会话已更换")
	}
	links, err := personal.LoadAgentLinks(t.dir)
	if err != nil {
		return err
	}
	link, err = mergeAgentLink(links, agent.ID, link)
	if err != nil {
		return err
	}
	if err := t.updateAgentNote(ctx, h, agent, &link); err != nil {
		return err
	}
	if links[agent.ID] == link {
		return nil
	}
	links[agent.ID] = link
	if err := personal.SaveAgentLinks(t.dir, links); err != nil {
		return errors.New("已写入这次进展，但没能保存后续跟进设置。")
	}
	return nil
}

func trackedColumn(state string) string {
	switch state {
	case "working":
		return "in_progress"
	case "blocked", "error", "permission", "auth", "question", "needs_login":
		return "blocked"
	}
	return ""
}

// Keep progress on one line. Untrusted session text must not introduce a
// second marker, note link or a new YAML/Markdown block.
var trackingMarkup = strings.NewReplacer("<", "&lt;", ">", "&gt;", "[", "&#91;", "]", "&#93;", "#", "&#35;")

// Herdr counts completed turns. While a prompt is running the counter is
// still one below its completion threshold, including during a prompt for input.
func activeTurn(state string) bool {
	switch state {
	case "working", "blocked", "permission", "auth", "question", "needs_login":
		return true
	}
	return false
}

func (a agentSummary) forTurn(minTurn uint64) agentSummary {
	if a.Turn < minTurn && a.State != "finished" && a.State != "removed" &&
		!(a.Turn == minTurn-1 && activeTurn(a.State)) {
		a.State, a.Detail, a.Progress, a.ExitCode, a.Turn = "pending", "", 0, nil, 0
	}
	return a
}

func agentProgress(a agentSummary, link personal.AgentLink) personal.AgentLink {
	a = a.forTurn(link.MinTurn)
	next := link
	next.Stale = false
	next.Task = executionText(cmp.Or(link.Task, a.Task, a.Title, a.Kind))
	next.State, next.Progress = hostState(a.State), min(100, a.Progress)
	next.Failed = a.ExitCode != nil && *a.ExitCode != 0
	status := stateText(next.State)
	if next.Progress > 0 {
		status += fmt.Sprintf(" %d%%", next.Progress)
	}
	if a.ExitCode != nil {
		status += fmt.Sprintf("（退出码 %d）", *a.ExitCode)
	}
	if detail := executionText(a.Detail); detail != "" {
		status += " · " + detail
	}
	turn := a.Turn
	if activeTurn(a.State) {
		turn++
	}
	if turn > 0 {
		status += fmt.Sprintf(" · 第 %d 轮", turn)
	}
	next.Last = trackingLine(a.ID, next.Task, status, next.Machine)
	return next
}

func trackingMarker(id string) string {
	return fmt.Sprintf("<!-- wuwei-herdr:%x -->", id)
}

func trackingLine(id, task, status, machine string) string {
	return trackingMarkup.Replace("- **"+task+"** · "+status+" · "+executionText(machine)+" · `"+executionText(id)+"`") + " " + trackingMarker(id)
}

func progressLine(content, id string, previous personal.AgentLink, line string) (string, error) {
	marker := trackingMarker(id)
	if pos := strings.Index(content, marker); pos >= 0 {
		start := strings.LastIndex(content[:pos], "\n") + 1
		if strings.Contains(content[pos+len(marker):], marker) {
			return "", errors.New("笔记里的跟进标记有歧义")
		}
		current, _, _ := strings.Cut(content[start:], "\n")
		current = strings.TrimSuffix(current, "\r")
		// Last now stores the entire published line. Older links kept only
		// the status, so require an exact reconstruction before upgrading.
		last := previous.Last
		if last == "" {
			last = line
		} else if !strings.HasSuffix(last, marker) {
			last = trackingLine(id, previous.Task, last, previous.Machine)
		}
		if current != last {
			return "", errors.New("跟进内容已被手动修改，已暂停更新")
		}
		if current != line {
			content = content[:start] + line + content[start+len(current):]
		}
	} else {
		if previous.Last != "" {
			return "", errors.New("笔记里的跟进标记已经被移除")
		}
		eol := "\n"
		if strings.Contains(content, "\r\n") {
			eol = "\r\n"
		}
		if content != "" && !strings.HasSuffix(content, "\n") {
			content += eol
		}
		if content != "" && !strings.HasSuffix(content, eol+eol) {
			content += eol
		}
		content += line + eol
	}
	return content, nil
}

// A manual move or a schema restriction ends column sync. Progress logging
// continues independently. Other errors abort this edit and can be retried.
func (t *personalTurn) syncTaskColumn(note indexedNote, content string, next personal.AgentLink) (string, string, error) {
	from := next.SyncStatus
	if from == "" || note.Entity != "task" || note.Properties["status"] != from {
		return content, "", nil
	}
	to := trackedColumn(next.State)
	if to == "" || to == from {
		return content, from, nil
	}
	edited, err := index.TrackerStatusEdit(t.root, next.Path, content, from, to)
	if errors.Is(err, index.ErrInvalidEdit) {
		return content, "", nil
	}
	return edited, to, err
}

// A single guarded edit updates both the column and the progress line. The
// saved column is a precondition, not a request to restore it after a user edit.
func (t *personalTurn) updateAgentNote(ctx context.Context, h *libraryHost, a agentSummary, link *personal.AgentLink) error {
	if a.ID == "" || a.Machine == "" || a.Machine != link.Machine || link.Created == 0 || link.Created != a.Created {
		return errors.New("原会话已更换")
	}
	if a.vaultRoot != "" && !sameRoot(a.vaultRoot, t.root) {
		return errors.New("会话已绑定其他知识库，已暂停跟进")
	}
	if err := t.check(h); err != nil {
		return err
	}
	if !t.canRead(link.Path) {
		return errors.New("笔记不在当前知识库的可用范围")
	}
	next := agentProgress(a, *link)
	tools := personalMCP{host: h, turn: t}
	defer tools.close()
	raw, err := tools.call(ctx, personalToolCall{"read_note", map[string]any{"path": link.Path}})
	if err != nil {
		return err
	}
	note := raw.(indexedNote)
	if note.Path != link.Path || note.Truncated || note.ContentHash == "" {
		return errors.New("未能读取完整的跟进笔记")
	}
	content, err := progressLine(note.Content, a.ID, *link, next.Last)
	if err != nil {
		return err
	}
	content, next.SyncStatus, err = t.syncTaskColumn(note, content, next)
	if err != nil {
		return err
	}
	if content != note.Content {
		args := map[string]any{"path": link.Path, "expected_hash": note.ContentHash, "content": content}
		if _, err = tools.call(ctx, personalToolCall{"edit_note", args}); err != nil {
			// A conflict response can contain the full note. Never log it or
			// copy it into a chat error.
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return errors.New("笔记已变化或不允许写入，未更新本次进展")
		}
	}
	*link = next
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
	t := &personalTurn{root: app.root, dir: dir, cfg: cfg, ctx: ctx, lookupAllowed: true}
	if err = t.check(h); err != nil {
		return err
	}
	client, hostErr := h.ensureAgent().HostClient(ctx)
	if hostErr != nil {
		return errors.Join(errHostUnavailable, t.refreshLinks(h, links, nil))
	}
	return t.refreshLinks(h, links, func(id string) (agentSummary, bool) {
		agent, err := client.GetAgent(ctx, id)
		if err != nil || agent == nil || agent.AgentId != id {
			return agentSummary{}, false
		}
		return personalAgent(agent)
	})
}

// Called with linksMu held. A nil lookup marks all links stale.
func (t *personalTurn) refreshLinks(h *libraryHost, links map[string]personal.AgentLink, lookup func(string) (agentSummary, bool)) error {
	var problems []error
	for id, link := range links {
		if t.ctx.Err() != nil {
			break
		}
		prev := link
		// A missing host, replaced session or failed write cannot confirm
		// the previous progress. Keep the last good value, marked stale.
		link.Stale = true
		if lookup != nil {
			if a, ok := lookup(id); ok {
				if err := t.updateAgentNote(t.ctx, h, a, &link); err != nil {
					problems = append(problems, err)
				}
			}
		}
		if link != prev {
			links[id] = link
			// The next refresh compares Last against the exact published
			// line. Save it even if cancellation raced this successful edit.
			if err := personal.SaveAgentLinks(t.dir, links); err != nil {
				problems = append(problems, err)
				break
			}
		}
	}
	return errors.Join(problems...)
}
