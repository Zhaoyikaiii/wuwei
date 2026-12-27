package wuwei

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"net/http"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"wuwei.local/app/internal/index"
	"wuwei.local/app/internal/personal"
)

// This capability is supplied by the composer for a single, explicitly
// addressed turn. It is never part of a model's action schema or prompt.
type boardFollowRequest struct {
	Root           string `json:"root"`
	Path           string `json:"path"`
	Machine        string `json:"machine"`
	Created        uint64 `json:"created_ms"`
	SyncStatus     string `json:"sync_status,omitempty"`
	ProjectVersion string `json:"project_version,omitempty"`
	HandoffFrom    string `json:"handoff_from,omitempty"`
	HandoffVersion string `json:"handoff_version,omitempty"`
}

// Direct replies from a card also pin the selected session incarnation.
// They carry no note reference and grant no permission to write progress.
type boardRecipient struct {
	Root    string `json:"root"`
	Machine string `json:"machine"`
	Created uint64 `json:"created_ms"`
}

func (s boardRecipient) valid(root string, req personalChatRequest) bool {
	return root != "" && sameRoot(root, s.Root) && strings.TrimSpace(s.Machine) != "" && s.Created != 0 &&
		strings.TrimSpace(req.AgentID) != "" && req.ExcludeContext && req.ActiveNote == "" && req.Selection == ""
}

func boardPathAllowed(root string, cfg personal.Config, name string) bool {
	scope := personalTurn{root: root, cfg: cfg, lookupAllowed: true}
	return filepath.IsLocal(name) && path.Clean(name) == name && !strings.ContainsAny(name, "\\\x00") && scope.canRead(name)
}

func (b *boardFollowRequest) validate(root string, cfg personal.Config, req personalChatRequest) error {
	if root == "" || !sameRoot(b.Root, root) || !boardPathAllowed(root, cfg, b.Path) {
		return errors.New("请在当前知识库重新选择可用的看板笔记")
	}
	op := mentionAction(req.AgentID, req.Message)
	recipient := boardRecipient{Root: b.Root, Machine: b.Machine, Created: b.Created}
	if !recipient.valid(root, req) || op.Kind != "resume" || op.Content == "" {
		return errors.New("请选择 Herdr 会话并输入要发送的任务正文")
	}
	if b.HandoffFrom != "" || b.HandoffVersion != "" {
		if b.ProjectVersion == "" || strings.TrimSpace(b.HandoffFrom) == "" || b.HandoffFrom == req.AgentID || len(b.HandoffVersion) != 64 {
			return errors.New("请选择有效的交接来源和另一接收会话")
		}
	}
	switch b.SyncStatus {
	case "", "todo", "in_progress", "blocked":
		return nil
	}
	return errors.New("此状态不支持自动移列")
}

func (t *personalTurn) boardAgent(ctx context.Context, h *libraryHost) (agentSummary, error) {
	if t.user.BoardCreated == 0 || t.user.BoardMachine == "" {
		return agentSummary{}, errTrackingChanged
	}
	client, err := h.ensureAgent().HostClient(ctx)
	if err != nil {
		return agentSummary{}, errHostUnavailable
	}
	a, err := client.GetAgent(ctx, t.user.AgentID)
	if err != nil || a == nil {
		return agentSummary{}, errors.New("无法确认 Herdr 会话，请重新选择")
	}
	s, ok := personalAgent(a)
	if !ok || !s.Herdr || s.ID != t.user.AgentID || s.Machine != t.user.BoardMachine ||
		s.Created != t.user.BoardCreated || s.State == "finished" || s.State == "removed" {
		return agentSummary{}, errors.New("Herdr 会话已结束或更换，请重新选择")
	}
	if t.boardFollow != nil && s.vaultRoot != "" && !sameRoot(s.vaultRoot, t.root) {
		return agentSummary{}, errors.New("接收会话已绑定其他知识库，请重新选择")
	}
	return s, nil
}

// A handoff can sit behind another turn. Check the original source at
// delivery time without replacing any edits to the user's instructions.
func (t *personalTurn) checkHandoff(ctx context.Context, h *libraryHost, cfg personal.Config) error {
	b := t.boardFollow
	links, err := personal.LoadAgentLinks(t.dir)
	if err != nil {
		return errors.New("无法读取跟进状态")
	}
	src := links[b.HandoffFrom]
	if src.Stale || src.Path != b.Path || src.Created == 0 || src.Machine == "" {
		return errTrackingChanged
	}
	req := boardTrackRequest{ID: b.HandoffFrom, boardFollowRequest: boardFollowRequest{
		Root: t.root, Path: b.Path, Machine: src.Machine, Created: src.Created,
	}}
	out, err := h.trackedExecution(ctx, boardExecutionRequest{boardTrackRequest: req}, links)
	if err != nil {
		return errors.New("无法核实来源会话，未发送交接说明")
	}
	out.prepareHandoff(personalTurn{root: t.root, cfg: cfg})
	if out.HandoffVersion != b.HandoffVersion {
		return errors.New("来源会话有新进展，未发送交接说明，请重新核对")
	}
	return nil
}

// Check the destination before delivering a prompt. The actual note edit
// uses a fresh read and a version check, even if this preflight succeeded.
func (t *personalTurn) boardDestination(ctx context.Context, h *libraryHost) (personal.AgentLink, error) {
	var link personal.AgentLink
	b := t.boardFollow
	cfg, err := personal.LoadConfig(h.workspaceStateDir())
	if err != nil || t.dir == "" || !boardPathAllowed(t.root, cfg, b.Path) {
		return link, errors.New("无法访问跟进笔记，请检查个人助手设置")
	}
	if b.HandoffFrom != "" {
		if err := t.checkHandoff(ctx, h, cfg); err != nil {
			return link, err
		}
	}
	app, err := h.activeApp()
	if err != nil {
		return link, err
	}
	note, err := app.store.Note(ctx, b.Path)
	if err != nil || note.Path != b.Path || note.Truncated || note.ContentHash == "" {
		return link, errors.New("无法读取完整的跟进笔记，请刷新看板")
	}
	if b.SyncStatus != "" && (note.Entity != "task" || note.Properties["status"] != b.SyncStatus) {
		return link, errors.New("任务状态已变化，请刷新看板再试")
	}
	if b.ProjectVersion != "" && note.ContentHash != b.ProjectVersion {
		return link, errProjectChanged
	}
	links, err := personal.LoadAgentLinks(t.dir)
	if err != nil {
		return link, errors.New("无法读取跟进状态")
	}
	link = personal.AgentLink{Path: b.Path, Machine: b.Machine, Created: b.Created,
		Task: executionText(cmp.Or(note.Title, "看板任务")), SyncStatus: b.SyncStatus}
	return mergeAgentLink(links, t.user.AgentID, link)
}

var errProjectChanged = errors.New("任务版本或前置依赖已变化，请刷新项目总览")

func (a *application) checkProjectTask(ctx context.Context, name, version string) error {
	cfg, err := personal.LoadConfig(a.dataDir)
	if err != nil {
		return errProjectChanged
	}
	project, err := a.store.ProjectTasks(ctx, a.root, false, func(p string) bool { return boardPathAllowed(a.root, cfg, p) })
	if err != nil || !project.ReadyOnDisk(ctx, a.root, name, version) {
		return errProjectChanged
	}
	return nil
}

// applyActions holds switchMu. Send once, then attach the local watcher
// only after the host accepts the task. Never forward a note or link.
func (t *personalTurn) sendBoardTask(h *libraryHost, reply *chatReply) error {
	if len(reply.Actions) != 1 || reply.Actions[0].Kind != "resume" || reply.Actions[0].AgentID != t.user.AgentID {
		return errors.New("无法确认跟进目标，请重新选择会话")
	}
	ctx, cancel := context.WithTimeout(t.ctx, 30*time.Second)
	defer cancel()
	reply.hostSnapshot = true
	sent := h.personalRuntime.beginTool(t, "host_resume")
	link, err := t.boardDestination(ctx, h)
	var target agentSummary
	if err == nil {
		target, err = t.boardAgent(ctx, h)
	}
	if err == nil && t.boardFollow.ProjectVersion != "" {
		if target.Turn < link.MinTurn || target.State != "idle" && target.State != "done" {
			err = errors.New("会话已不再空闲，请重新选择")
		} else if app, activeErr := h.activeApp(); activeErr != nil {
			err = activeErr
		} else {
			err = app.checkProjectTask(ctx, link.Path, t.boardFollow.ProjectVersion)
		}
	}
	if err == nil {
		reply.Reply, err = h.runHostAction(ctx, t.root, t.dispatchGroup, &reply.Actions[0])
	}
	sent(err)
	if err != nil {
		reply.hostFailed, reply.Reply = true, err.Error()
		return nil
	}

	tracked := h.personalRuntime.beginTool(t, "host_track")
	// MinTurn is the first completion we can credit. A non-waiting send
	// can still return the old counter, or omit it altogether.
	link.MinTurn = max(link.MinTurn, reply.Actions[0].sentTurn, target.Turn+1)
	// An existing link must stop crediting its old turn even if the next
	// GetAgent or the note write fails after the host accepted this prompt.
	err = t.advanceBoardLink(h, link)
	var agent agentSummary
	if err == nil {
		agent, err = t.boardAgent(ctx, h)
	}
	if err == nil {
		cfg, loadErr := personal.LoadConfig(h.workspaceStateDir())
		if loadErr != nil {
			err = errors.New("无法确认助手设置")
		} else {
			local := &personalTurn{root: t.root, dir: t.dir, ctx: ctx, cfg: cfg, lookupAllowed: true}
			err = local.followBoard(ctx, h, agent, link)
		}
	}
	tracked(err)
	if err != nil {
		reply.hostFailed = true
		reply.Reply += "\n\n消息已送达，无需重发。未能开启跟进：" + err.Error()
	} else {
		reply.Reply += "\n\n已开启进度跟进，可在看板查看或停止。"
	}
	return nil
}

type boardTrackSnapshot struct {
	ID         string `json:"agent_id"`
	Path       string `json:"path"`
	Machine    string `json:"machine"`
	Created    uint64 `json:"created_ms"`
	State      string `json:"state"`
	Progress   uint32 `json:"progress,omitempty"`
	Failed     bool   `json:"failed,omitempty"`
	Stale      bool   `json:"stale,omitempty"`
	SyncStatus string `json:"sync_status,omitempty"`
}

// Only the local display fields are public here. In particular the last
// terminal message and task contents are not sent to the board.
func (h *libraryHost) boardTracking(w http.ResponseWriter, r *http.Request, cfg personal.Config) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Root     string   `json:"root"`
		Briefing bool     `json:"briefing"`
		Previous []string `json:"previous,omitempty"`
		Projects bool     `json:"projects,omitempty"`
		Dates    bool     `json:"dates,omitempty"`
	}
	if !agentBody.decode(w, r, &req) {
		return
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	if req.Root == "" || h.current == nil || !sameRoot(req.Root, h.current.root) {
		apiError(w, http.StatusConflict, errLibraryChanged)
		return
	}
	req.Root = h.current.root
	links, err := personal.LoadAgentLinks(h.personalChatDir(req.Root))
	if err != nil {
		chatStorageError(w, err)
		return
	}
	allowed := func(path string) bool { return boardPathAllowed(req.Root, cfg, path) }
	result := map[string]any{}
	if req.Projects || req.Briefing {
		list, err := h.current.store.ProjectTasks(r.Context(), req.Root, req.Projects && req.Dates, allowed)
		if err != nil {
			reportError(w, err)
			return
		}
		tasks := list.ByPath()
		if req.Projects {
			result["tasks"], result["projects"] = list.Tasks, list.Projects
			allowed = func(path string) bool { return tasks[path] != nil }
		} else {
			// A brief exposes only the wait flag, never prerequisite names,
			// task bodies or links for completed/hidden tasks.
			type briefingTask struct {
				index.BoardItem
				Waiting bool `json:"waiting,omitempty"`
			}
			tracked := make(map[string]bool, len(links))
			for _, link := range links {
				tracked[link.Path] = true
			}
			previous := make(map[string]bool, len(req.Previous))
			for _, name := range req.Previous {
				previous[name] = true
			}
			active := []briefingTask{}
			var completed []index.BoardItem
			for _, item := range list.Tasks {
				if item.Value == "done" {
					if previous[item.Path] {
						completed = append(completed, item.BoardItem)
					}
				} else if tracked[item.Path] || item.Value == "blocked" || item.Value == "in_progress" {
					active = append(active, briefingTask{item.BoardItem, item.Waiting(tasks)})
				}
			}
			allowed = func(path string) bool { return tasks[path] != nil && tasks[path].Value != "done" }
			result["tasks"] = active
			if len(completed) != 0 {
				result["completed"] = completed
			}
		}
	}
	out := make([]boardTrackSnapshot, 0, len(links))
	for _, id := range slices.Sorted(maps.Keys(links)) {
		link := links[id]
		if allowed(link.Path) {
			out = append(out, boardTrackSnapshot{ID: id, Path: link.Path, Machine: link.Machine, Created: link.Created,
				State: hostState(link.State), Progress: min(100, link.Progress), SyncStatus: link.SyncStatus, Stale: link.Stale, Failed: link.Failed})
		}
	}
	result["links"] = out
	writeJSON(w, http.StatusOK, result)
}

type boardTrackRequest struct {
	boardFollowRequest
	ID string `json:"agent_id"`
}

func (req boardTrackRequest) matches(links map[string]personal.AgentLink, cfg personal.Config) bool {
	link, exists := links[req.ID]
	return exists && link.Path == req.Path && link.Machine == req.Machine && link.Created == req.Created &&
		boardPathAllowed(req.Root, cfg, req.Path)
}

func (h *libraryHost) stopBoardTracking(w http.ResponseWriter, r *http.Request, cfg personal.Config) {
	var req boardTrackRequest
	if !agentBody.decode(w, r, &req) {
		return
	}
	h.switchMu.Lock()
	defer h.switchMu.Unlock()
	root := h.activeRoot()
	if req.Root == "" || root == "" || !sameRoot(req.Root, root) {
		apiError(w, http.StatusConflict, errLibraryChanged)
		return
	}
	req.Root = root
	h.linksMu.Lock()
	defer h.linksMu.Unlock()
	dir := h.personalChatDir(req.Root)
	links, err := personal.LoadAgentLinks(dir)
	if err != nil {
		chatStorageError(w, err)
		return
	}
	if !req.matches(links, cfg) {
		apiError(w, http.StatusConflict, errors.New("跟进记录已变化，请刷新看板"))
		return
	}
	delete(links, req.ID)
	if err = personal.SaveAgentLinks(dir, links); err != nil {
		chatStorageError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
