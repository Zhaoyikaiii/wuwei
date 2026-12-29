package wuwei

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"wuwei.local/app/internal/personal"
)

// Agent links belong to the vault. Only history, subscriptions and queues
// belong to the pair (vault, machine).
func botDir(dir, machine string) string {
	if machine == "" || machine == "local" || dir == "" {
		return dir
	}
	return filepath.Join(dir, "machines", fmt.Sprintf("%x", machine))
}

func (t *personalTurn) chatDir() string { return botDir(t.dir, t.machine) }
func (t *personalTurn) runtime(h *libraryHost) *personalRuntime {
	if t.rt != nil {
		return t.rt
	}
	return &h.personalRuntime
}

func (h *libraryHost) botRuntime(name string) *personalRuntime {
	if name == "local" {
		return &h.personalRuntime
	}
	h.botMu.Lock()
	defer h.botMu.Unlock()
	if h.bots == nil {
		h.bots = map[string]*personalRuntime{}
	}
	if h.bots[name] == nil {
		h.bots[name] = &personalRuntime{}
	}
	return h.bots[name]
}

// Keep new subscriptions outside the vault switch until the new root is published.
func (h *libraryHost) detachBots() func() {
	h.botMu.Lock()
	all := []*personalRuntime{&h.personalRuntime}
	for _, rt := range h.bots {
		all = append(all, rt)
	}
	for _, rt := range all {
		rt.mu.Lock()
		rt.detachLocked(h.ctx)
	}
	return func() {
		for _, rt := range all {
			rt.mu.Unlock()
		}
		h.botMu.Unlock()
	}
}

// Each machine owns one FIFO and one writer. The mutex orders disk commits,
// subscription snapshots and broadcasts. Neither model nor network I/O holds it.
type personalRuntime struct {
	mu            sync.Mutex
	active        *personalTurn
	cancelActive  context.CancelFunc
	queue         []*personalTurn
	pending       *personalCommit
	detached      map[string]*personalCommit
	worker        bool
	streamingText strings.Builder
	activity      string
	phases        []string
	tools         []personal.ToolCall
	subscribers   map[chan string]struct{}
	loaded        bool
	messageCount  int
}

// Keep the final row (including IDs and tool results) across write failures.
// Only the disk transaction can be retried, never execute or applyActions.
type personalCommit struct {
	statuses   map[string]string
	reply      []personal.ChatMessage
	clearQueue bool
}

var errChatSave = errors.New("对话未能保存，队列已暂停。请检查存储空间并重试保存，无需重新发送")

type personalState struct {
	State        string              `json:"state"`
	Error        string              `json:"error,omitempty"`
	ActiveTurnID string              `json:"active_turn_id"`
	QueuedCount  int                 `json:"queued_count"`
	MessageCount int                 `json:"message_count"`
	Activity     string              `json:"activity"`
	Phases       []string            `json:"phases,omitempty"` // every phase the active turn has entered
	Tools        []personal.ToolCall `json:"tools,omitempty"`
}

type personalSnapshot struct {
	personalState
	StreamingText string                 `json:"streaming_text"`
	Messages      []personal.ChatMessage `json:"messages"`
}

type personalAccepted struct {
	personalState
	Status   string                 `json:"status"`
	User     personal.ChatMessage   `json:"user_message"`
	Messages []personal.ChatMessage `json:"messages"`
}

func (rt *personalRuntime) stateLocked() personalState {
	s := personalState{State: "idle", QueuedCount: len(rt.queue), MessageCount: rt.messageCount, Activity: rt.activity}
	if rt.active != nil {
		s.State, s.ActiveTurnID, s.Phases = "working", rt.active.user.ID, slices.Clone(rt.phases)
		s.Tools = slices.Clone(rt.tools)
	}
	if rt.pending != nil {
		s.Error = errChatSave.Error()
	}
	return s
}

// After an unclean shutdown, unfinished turns are marked stopped, not replayed.
func (rt *personalRuntime) snapshotLocked(dir string) (personalSnapshot, error) {
	// A switch stops the old queue. Finish its failed write before treating
	// any remaining running rows as interrupted after a restart.
	if commit := rt.detached[dir]; commit != nil {
		if _, err := personal.UpdateChat(dir, commit.statuses, commit.reply...); err != nil {
			return personalSnapshot{}, fmt.Errorf("%w：%w", errChatSave, err)
		}
		delete(rt.detached, dir)
	}
	messages, err := personal.LoadChat(dir, 0)
	if err == nil && !rt.loaded {
		stale := make(map[string]string)
		for _, m := range messages {
			if m.Status == "running" || m.Status == "queued" {
				stale[m.ID] = "stopped"
			}
		}
		if len(stale) > 0 {
			messages, err = personal.UpdateChat(dir, stale)
		}
		rt.loaded = err == nil
	}
	if err == nil {
		rt.messageCount = len(messages)
	}
	return personalSnapshot{rt.stateLocked(), rt.streamingText.String(), messages}, err
}

func (rt *personalRuntime) broadcastLocked(event string, data any) {
	if len(rt.subscribers) > 0 {
		broadcastFrame(rt.subscribers, sseFrame(event, data))
	}
}

func (h *libraryHost) enqueuePersonal(t *personalTurn) (personalAccepted, error) {
	rt := t.runtime(h)
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if err := t.check(h); err != nil {
		return personalAccepted{}, err
	}
	if rt.pending != nil {
		return personalAccepted{}, errChatSave
	}
	if !rt.loaded {
		if _, err := rt.snapshotLocked(t.chatDir()); err != nil {
			return personalAccepted{}, err
		}
	}
	t.user.Status = "running"
	if rt.active != nil {
		t.user.Status = "queued"
	}
	messages, err := personal.AppendChatMessages(t.chatDir(), t.user)
	var duplicate *personal.DuplicateChatRequest
	if errors.As(err, &duplicate) {
		user := duplicate.User
		if user.ImageCount != t.user.ImageCount || user.Content != t.user.Content || user.AgentID != t.user.AgentID || user.SkillID != t.user.SkillID ||
			user.BoardPath != t.user.BoardPath || user.BoardStatus != t.user.BoardStatus ||
			user.BoardMachine != t.user.BoardMachine || user.BoardCreated != t.user.BoardCreated ||
			user.BoardVersion != t.user.BoardVersion || user.HandoffFrom != t.user.HandoffFrom || user.HandoffVersion != t.user.HandoffVersion ||
			user.Mode != t.user.Mode || user.ActiveNote != t.user.ActiveNote {
			return personalAccepted{}, errChatRequestConflict
		}
		return personalAccepted{rt.stateLocked(), user.Status, user, messages}, nil
	}
	if err != nil {
		return personalAccepted{}, err
	}
	rt.messageCount = len(messages)
	rt.broadcastLocked("message", t.user)
	if rt.active == nil {
		rt.startLocked(h.ctx, t)
	} else {
		rt.queue = append(rt.queue, t)
		rt.broadcastLocked("state", rt.stateLocked())
	}
	h.startPersonalWorkerLocked(rt)
	return personalAccepted{rt.stateLocked(), t.user.Status, t.user, messages}, nil
}

func (h *libraryHost) startPersonalWorkerLocked(rt *personalRuntime) {
	if rt.active != nil && rt.pending == nil && !rt.worker {
		rt.worker = true
		go h.runPersonalQueue(rt)
	}
}

func (rt *personalRuntime) startLocked(parent context.Context, t *personalTurn) {
	t.ctx, rt.cancelActive = context.WithCancel(parent)
	rt.active = t
	rt.activity, rt.phases = "thinking", []string{"thinking"}
	rt.broadcastLocked("state", rt.stateLocked())
	rt.broadcastLocked("activity", map[string]string{"turn_id": t.user.ID, "activity": rt.activity})
}

// Send only a phase code. Skill names come from arbitrary user files and
// must not become dialogue, even in a mid-turn snapshot.
func (rt *personalRuntime) phase(t *personalTurn, phase string) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if rt.active != t || rt.pending != nil {
		return
	}
	rt.activity = phase
	if !slices.Contains(rt.phases, phase) {
		rt.phases = append(rt.phases, phase)
	}
	rt.streamingText.Reset()
	rt.broadcastLocked("activity", map[string]any{"turn_id": t.user.ID, "activity": phase, "reset": true})
}

func (rt *personalRuntime) delta(t *personalTurn, text string) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if rt.active == t && t.ctx.Err() == nil {
		rt.deltaLocked(text)
	}
}

func (rt *personalRuntime) deltaLocked(text string) {
	if text == "" {
		return
	}
	rt.streamingText.WriteString(text)
	rt.broadcastLocked("delta", map[string]string{"turn_id": rt.active.user.ID, "delta": text})
}

func (h *libraryHost) runPersonalQueue(rt *personalRuntime) {
	for {
		rt.mu.Lock()
		t := rt.active
		if t == nil || rt.pending != nil {
			rt.worker = false
			rt.mu.Unlock()
			return
		}
		rt.mu.Unlock()

		reply, skills, err := t.execute(h)
		if err == nil {
			err = t.applyActions(h, &reply)
		}
		if err := h.completePersonal(t, reply, skills, err); err != nil {
			log.Printf("personal chat: %v", err)
		}
	}
}

func (h *libraryHost) completePersonal(t *personalTurn, reply chatReply, skills []personal.TriggeredSkill, err error) error {
	h.personalMu.Lock()
	defer h.personalMu.Unlock()
	rt := t.runtime(h)
	rt.mu.Lock()
	defer rt.mu.Unlock()
	// Stop, clear or a vault switch may have already committed this turn.
	// Late output can never append another reply or save a draft.
	if rt.active != t || rt.pending != nil {
		return nil
	}
	if h.ctx.Err() != nil {
		return rt.finishLocked(h.ctx, "stopped", nil, true)
	}
	if changed := t.check(h); changed != nil {
		err = changed
		rt.streamingText.Reset()
	}
	reviewRequested := reply.review != nil
	if err == nil && reviewRequested {
		// Only literal user requests can create a review. The same lock
		// serializes stop/clear, configuration changes and the HTTP review UI.
		reply.Reply, reply.review = t.commitReview(h, *reply.review)
	}
	if err == nil && strings.TrimSpace(reply.Reply) == "" {
		err = errors.New("模型未返回回复内容，请重试")
	}
	if err != nil {
		msg := personal.ChatMessage{Status: "error", Error: err.Error(), Content: rt.streamingText.String()}
		return rt.finishLocked(h.ctx, msg.Status, &msg, false)
	}
	// Providers that return a single JSON result still deliver a text
	// delta before the durable message.
	if rt.streamingText.Len() == 0 {
		rt.deltaLocked(reply.Reply)
	}
	msg := personal.ChatMessage{
		SkillList: reply.skillList, ReviewHint: reviewRequested && reply.review == nil,
		DraftList: reply.draftList, Drafts: reply.drafts, Review: reply.review, HostSnapshot: reply.hostSnapshot, Content: reply.Reply, TriggeredSkills: skills, Expression: reply.expression(), Status: "done", Agents: reply.agents}
	// The host already supplied a user-facing explanation and any partial
	// results. Do not show a delivery receipt or suggest retrying blindly.
	if reply.hostFailed {
		msg.Status = "error"
	}
	if e := reply.evidence; e != nil {
		msg.Sources = e.sources()
		msg.Tasks = e.tasks()
		for _, agent := range e.agents() {
			if !slices.ContainsFunc(msg.Agents, func(a personal.ChatAgent) bool { return a.ID == agent.ID }) {
				msg.Agents = append(msg.Agents, agent)
			}
		}
		msg.HostSnapshot = msg.HostSnapshot || e.Host != nil
		switch {
		case !t.lookupAllowed:
			msg.LookupStatus = "disabled"
		case e.Limited || len(e.Unavailable) > 0:
			msg.LookupStatus = "limited"
		case len(msg.Sources) == 0 && !msg.HostSnapshot:
			msg.LookupStatus = "empty"
		default:
			msg.LookupStatus = "found"
		}
	}
	t.saveChatDraft(h, &msg, reply.Draft)
	return rt.finishLocked(h.ctx, msg.Status, &msg, false)
}

func (rt *personalRuntime) resetLocked() {
	if rt.cancelActive != nil {
		rt.cancelActive()
	}
	rt.active, rt.cancelActive, rt.queue = nil, nil, nil
	rt.pending = nil
	rt.streamingText.Reset()
	rt.activity, rt.phases = "", nil
	rt.tools = nil
	rt.messageCount = 0
}

// Stop is synchronous with persistence, even when the provider takes time
// to observe cancellation. The same worker drains any remaining requests.
func (rt *personalRuntime) finishLocked(parent context.Context, status string, msg *personal.ChatMessage, clearQueue bool) error {
	t := rt.active
	if t == nil {
		return nil
	}
	commit := rt.pending
	if commit == nil {
		commit = &personalCommit{statuses: map[string]string{t.user.ID: status}}
		if msg == nil && (strings.TrimSpace(rt.streamingText.String()) != "" || len(rt.tools) != 0) {
			msg = &personal.ChatMessage{Content: rt.streamingText.String(), Status: status}
		}
		if msg != nil {
			msg.ID, msg.TurnID, msg.Role = rand.Text(), t.user.ID, "assistant"
			msg.Tools = rt.finishedTools()
			msg.Time, msg.Mode, msg.BotMachine = chatTime(), t.user.Mode, t.machine
			if !msg.HostSnapshot && t.run != nil {
				engine := t.cfg.Models(t.machine).Bot
				msg.BotEngine = &engine
			}
			commit.reply = []personal.ChatMessage{*msg}
		}
	} else {
		status = commit.statuses[t.user.ID]
		clearQueue = clearQueue || commit.clearQueue
	}
	queue := rt.queue
	commit.clearQueue = clearQueue
	if clearQueue {
		for _, pending := range queue {
			commit.statuses[pending.user.ID] = "stopped"
		}
	} else if len(queue) > 0 {
		commit.statuses[queue[0].user.ID] = "running"
	}
	messages, err := personal.UpdateChat(t.chatDir(), commit.statuses, commit.reply...)
	if err != nil {
		rt.pending = commit
		if rt.cancelActive != nil {
			rt.cancelActive()
		}
		rt.broadcastLocked("state", rt.stateLocked())
		return fmt.Errorf("%w：%w", errChatSave, err)
	}
	rt.resetLocked()
	rt.messageCount = len(messages)
	if len(commit.reply) != 0 {
		rt.broadcastLocked("message", commit.reply[0])
	} else {
		user := t.user
		user.Status = status
		rt.broadcastLocked("message", user)
	}
	if clearQueue {
		for _, pending := range queue {
			user := pending.user
			user.Status = "stopped"
			rt.broadcastLocked("message", user)
		}
		queue = nil
	}
	if status == "stopped" || len(queue) == 0 {
		rt.broadcastLocked("state", rt.stateLocked())
	}
	if len(queue) > 0 {
		rt.queue = queue[1:]
		rt.startLocked(parent, queue[0])
	}
	return nil
}

func (h *libraryHost) personalCancelQueued(w http.ResponseWriter, r *http.Request) {
	var req struct {
		TurnID string `json:"turn_id"`
	}
	if !agentBody.decode(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.TurnID) == "" {
		apiError(w, http.StatusBadRequest, errors.New("请指定要撤回的消息"))
		return
	}
	// Promotion to the active turn uses the same lock. A delayed cancel
	// must never be interpreted as a stop, even for the same ID.
	rt := h.botRuntime(botMachine(r))
	rt.mu.Lock()
	i := slices.IndexFunc(rt.queue, func(t *personalTurn) bool { return t.user.ID == req.TurnID })
	if i < 0 {
		rt.mu.Unlock()
		apiError(w, http.StatusConflict, errors.New("这条消息已不在队列中，无法撤回"))
		return
	}
	t := rt.queue[i]
	messages, err := personal.UpdateChat(t.chatDir(), map[string]string{req.TurnID: "stopped"})
	if err != nil {
		rt.mu.Unlock()
		chatStorageError(w, err)
		return
	}
	rt.queue = slices.Delete(rt.queue, i, i+1)
	if rt.pending != nil {
		delete(rt.pending.statuses, req.TurnID)
	}
	rt.messageCount = len(messages)
	user := t.user
	user.Status = "stopped"
	state := rt.stateLocked()
	rt.broadcastLocked("message", user)
	rt.broadcastLocked("state", state)
	rt.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "turn_id": req.TurnID, "queued_count": state.QueuedCount})
}

func (h *libraryHost) personalStop(w http.ResponseWriter, r *http.Request) {
	var req struct {
		TurnID     *string `json:"turn_id"`
		ClearQueue bool    `json:"clear_queue"`
	}
	if r.ContentLength != 0 && !agentBody.decode(w, r, &req) {
		return
	}
	rt := h.botRuntime(botMachine(r))
	rt.mu.Lock()
	if req.TurnID != nil && (rt.active == nil || rt.active.user.ID != *req.TurnID) {
		rt.mu.Unlock()
		apiError(w, http.StatusConflict, errors.New("当前回复已变化，请刷新后重试"))
		return
	}
	err := rt.finishLocked(h.ctx, "stopped", nil, req.ClearQueue)
	if err == nil {
		h.startPersonalWorkerLocked(rt)
	}
	rt.mu.Unlock()
	if err != nil {
		chatStorageError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "state": "idle"})
}

// Called under rt.mu before publishing a new vault or closing the host.
func (rt *personalRuntime) detachLocked(ctx context.Context) {
	if err := rt.finishLocked(ctx, "stopped", nil, true); err != nil {
		log.Printf("personal chat: %v", err)
		if rt.detached == nil {
			rt.detached = make(map[string]*personalCommit)
		}
		rt.detached[rt.active.chatDir()] = rt.pending
		rt.resetLocked()
	}
	for ch := range rt.subscribers {
		close(ch)
	}
	rt.subscribers = nil
	rt.loaded = false
}

// Both transports subscribe under the snapshot lock so the first update
// cannot slip between reading the history and installing the subscriber.
func (h *libraryHost) subscribePersonalRoot(expected *string, machine string) (string, <-chan string, func(), error) {
	if !personal.ValidMachine(machine) {
		return "", nil, nil, errors.New("无效的机器名")
	}
	rt := h.botRuntime(machine)
	rt.mu.Lock()
	defer rt.mu.Unlock()
	root, err := h.chatRoot(expected)
	if err != nil {
		return "", nil, nil, err
	}
	snapshot, err := rt.snapshotLocked(botDir(h.personalChatDir(root), machine))
	if err != nil {
		return "", nil, nil, err
	}
	if rt.subscribers == nil {
		rt.subscribers = make(map[chan string]struct{})
	}
	updates := make(chan string, 128)
	rt.subscribers[updates] = struct{}{}
	off := func() { rt.mu.Lock(); delete(rt.subscribers, updates); rt.mu.Unlock() }
	// The native watcher only takes a stream key. Let the viewer validate
	// its initial frame before accepting any events from that connection.
	return sseFrame("snapshot", struct {
		personalSnapshot
		Root string `json:"root"`
	}{snapshot, root}), updates, off, nil
}

func (h *libraryHost) personalEvents(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	frame, updates, off, err := h.subscribePersonalRoot(chatQueryRoot(r), botMachine(r))
	if err != nil {
		chatStorageError(w, err)
		return
	}
	defer off()
	if r.Method == http.MethodHead {
		return
	}
	serveSSE(w, r, h.ctx, frame, updates, 20*time.Second)
}
