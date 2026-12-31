package wuwei

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"wuwei.local/app/internal/acp"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
	"wuwei.local/app/internal/personal"
)

// Activity uses structured host events and redacted tool previews.
// Terminal reads stay behind an explicit logs request.
type executionSnapshot struct {
	PID              uint32              `json:"pid,omitempty"`
	Replies          []executionReply    `json:"replies,omitempty"`
	Messages         []executionMessage  `json:"messages,omitempty"`
	ApprovalRequests []executionEvent    `json:"approval_requests,omitzero"`
	Context          *acp.SessionContext `json:"context,omitempty"`
	Controls         *sessionControls    `json:"controls,omitempty"`
	Tools            []personal.ToolCall `json:"tools,omitempty"`
	ToolsIssue       string              `json:"tools_issue,omitempty"`
	Agent            personal.ChatAgent  `json:"agent"`
	executionActivity
}

type executionReply struct {
	At   uint64 `json:"at"`
	Text string `json:"text"`
}

type executionMessage struct {
	At         uint64   `json:"at"`
	Role       string   `json:"role"`
	Text       string   `json:"text"`
	Delivery   string   `json:"delivery,omitempty"`
	ImageFiles []string `json:"image_files,omitempty"`
}

type executionActivity struct {
	CreatedMS         uint64           `json:"created_ms,omitempty"`
	Turn              uint64           `json:"turn,omitempty"`
	ObservedMS        int64            `json:"observed_ms"`
	Detail            string           `json:"detail,omitempty"`
	ExitCode          *int32           `json:"exit_code,omitempty"`
	Events            []executionEvent `json:"events"`
	EventsUnavailable bool             `json:"events_unavailable,omitempty"`
}

type executionEvent struct {
	At      uint64 `json:"at"`
	Kind    string `json:"kind"`
	State   string `json:"state,omitempty"`
	Title   string `json:"title,omitempty"`
	Turn    uint64 `json:"turn,omitempty"`
	CallID  string `json:"call_id,omitempty"`
	Percent uint32 `json:"percent,omitempty"`
}

func (h *libraryHost) personalExecution(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		apiError(w, http.StatusBadRequest, errors.New("请选择要查看的 Herdr 会话"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	c, err := h.ensureAgent().AgentHost(ctx)
	if err != nil {
		apiError(w, http.StatusServiceUnavailable, errHostUnavailable)
		return
	}
	agent, err := c.GetAgent(ctx, id)
	if status.Code(err) == codes.NotFound {
		writeJSON(w, http.StatusOK, executionSnapshot{
			Agent:             personal.ChatAgent{ID: id, State: "removed"},
			executionActivity: executionActivity{Events: []executionEvent{}, ObservedMS: time.Now().UnixMilli()},
		})
		return
	}
	if err != nil || agent.GetAgentId() != id {
		apiError(w, http.StatusServiceUnavailable, errors.New("当前无法读取该会话"))
		return
	}

	info, _ := personalAgent(agent)
	out := executionSnapshot{Agent: info.chat(), executionActivity: info.executionActivity()}
	recent, eventErr := c.ListRecentEvents(ctx, &hostv2.ListRecentEventsRequest{AgentId: id, Limit: 160})
	out.EventsUnavailable = eventErr != nil
	out.Events = executionEvents(recent.GetEvents(), id, info.Created)
	replies := info.Herdr && r.URL.Query().Get("replies") == "1"
	var recorded []recordedInput
	if replies {
		out.PID = agent.GetPid()
		if info.State == "permission" {
			// Chat compares the exact request with the inbox before sending keys.
			// A one-line activity preview loses whitespace and the end of long commands.
			out.Detail = permissionDetail(agent.GetStatus().GetMessage())
		}
		out.Replies = assistantReplies(recent.GetEvents(), info)
		out.ApprovalRequests = approvalRequests(recent.GetEvents(), info)
		out.Messages = conversationMessages(recent.GetEvents(), info)
		recorded = h.recordedInputs.list(info.ID, int(agent.GetPid()), info.Created)
	}
	out.Controls = h.sessionControls(ctx, agent)
	shell := toolShell(info.Kind) && agent.State == "live" && agent.GetPid() != 0
	if info.Herdr && (info.Kind == "codex" || info.Kind == "claude" || info.Kind == "agy" || shell) {
		tools := h.executionTools.read(ctx, c, agent, info, out.Controls, replies)
		// A verified foreground CLI changes the display only. Session controls
		// and the terminal PID still belong to the managed shell.
		if shell && (tools.Provider == "codex" || tools.Provider == "claude" || tools.Provider == "agy") {
			out.Agent.Provider = tools.Provider
		}
		if !shell || out.Agent.Provider != info.Kind {
			out.Tools, out.ToolsIssue = tools.Calls, tools.Issue
			if tools.Issue == "" && tools.Context != nil && tools.Context.Used > 0 {
				out.Context = tools.Context
			}
			if replies && out.Agent.Provider == "codex" && tools.Issue == "" {
				out.Replies = mergeProgress(out.Replies, tools.Progress, info.Created)
			}
			if replies && tools.Issue == "" && len(tools.Messages) > 0 {
				transcript := make([]executionMessage, 0, len(tools.Messages))
				for _, m := range tools.Messages {
					if m.Role != "user" && m.Role != "assistant" {
						continue
					}
					transcript = append(transcript, executionMessage{At: m.At, Role: m.Role, Text: m.Text})
				}
				out.Messages = mergeExecutionMessages(transcript, out.Messages, info.Created)
				out.Replies = mergeAssistantMessages(out.Replies, transcript, info.Created)
			}
		}
	}
	if replies && len(out.Replies) > 0 {
		replyMsgs := make([]executionMessage, 0, len(out.Replies))
		for _, r := range out.Replies {
			replyMsgs = append(replyMsgs, executionMessage{At: r.At, Role: "assistant", Text: r.Text})
		}
		out.Messages = mergeExecutionMessages(out.Messages, replyMsgs, info.Created)
	}
	if replies && len(recorded) > 0 {
		out.Messages = reconcileRecordedInputs(out.Messages, recorded, info.Created, isWorkingInputStatus(out.Agent.State))
	}
	if r.URL.Query().Has("image") {
		h.sessionImage(ctx, w, r, info, out.Messages)
		return
	}
	out.ObservedMS = time.Now().UnixMilli()
	writeJSON(w, http.StatusOK, out)
}

// Keep requests separate from the short activity feed. Tool events can push a
// prompt out of that feed before the user opens the session. These are read-only
// observations, never evidence of a decision or a source of live controls.
func approvalRequests(events []*hostv2.HostEvent, agent agentSummary) []executionEvent {
	requests := make([]executionEvent, 0)
	var turn uint64
	var previous string
	for _, event := range events {
		if event.GetAgentId() != agent.ID || event.GetMachine() != agent.Machine || event.GetTimestampMs() < agent.Created {
			continue
		}
		var title string
		if change := event.GetStatusChanged(); change != nil {
			permission := executionState(change.Status) == "permission"
			if turn != change.Turn || !permission {
				previous = ""
			}
			turn = change.Turn
			if !permission {
				continue
			}
			title = change.GetStatus().GetMessage()
		} else if request := event.GetPermission(); request != nil {
			title = request.GetTitle()
		} else {
			continue
		}
		title = permissionDetail(title)
		if strings.TrimSpace(title) == "" || title == "•••" || title == previous {
			continue
		}
		previous = title
		requests = append(requests, executionEvent{At: event.TimestampMs, Kind: "permission", State: "permission", Title: title, Turn: turn})
	}
	return requests[max(0, len(requests)-12):]
}

// Hooks can already include these updates. Keep their complete text and
// timestamp when a transcript preview duplicates a recent host reply.
func mergeProgress(replies []executionReply, updates []acp.SessionProgress, created uint64) []executionReply {
	for _, update := range updates[max(0, len(updates)-12):] {
		text := strings.TrimSpace(update.Text)
		if update.At < created || text == "" || executionSecret.MatchString(text) {
			continue
		}
		if slices.ContainsFunc(replies, func(r executionReply) bool {
			return strings.TrimSpace(r.Text) == text && max(r.At, update.At)-min(r.At, update.At) < 5000
		}) {
			continue
		}
		replies = append(replies, executionReply{At: update.At, Text: clipPersonal(text, 600)})
	}
	slices.SortStableFunc(replies, func(a, b executionReply) int { return cmp.Compare(a.At, b.At) })
	return replies
}

// Only the live chat requests assistant output. Keep raw hook data,
// reasoning and terminal input out of both the chat and the activity API.
func assistantReplies(events []*hostv2.HostEvent, agent agentSummary) []executionReply {
	var replies []executionReply
	var turn string
	var partial bool
	for _, event := range events {
		msg := event.GetMessage()
		if msg.GetRole() != "assistant" || event.GetAgentId() != agent.ID || event.GetMachine() != agent.Machine ||
			event.GetTimestampMs() < agent.Created || msg.Text == "" {
			continue
		}
		if !partial || msg.TurnId != turn {
			replies = append(replies, executionReply{At: event.TimestampMs})
		}
		last := &replies[len(replies)-1]
		if msg.Delta {
			last.Text += msg.Text
		} else {
			last.Text = msg.Text
		}
		turn, partial = msg.TurnId, !msg.Final
	}
	replies = replies[max(0, len(replies)-12):]
	for i := range replies {
		replies[i].Text = clipPersonal(redactExecutionSecrets(replies[i].Text), 8192)
	}
	return replies
}

func conversationMessages(events []*hostv2.HostEvent, agent agentSummary) []executionMessage {
	var messages []executionMessage
	var turn, lastRole string
	var partial bool
	for _, event := range events {
		msg := event.GetMessage()
		role := msg.GetRole()
		if (role != "assistant" && role != "user") || event.GetAgentId() != agent.ID || event.GetMachine() != agent.Machine ||
			event.GetTimestampMs() < agent.Created || msg.Text == "" {
			continue
		}
		if !partial || msg.TurnId != turn || role != lastRole {
			messages = append(messages, executionMessage{At: event.TimestampMs, Role: role})
		}
		last := &messages[len(messages)-1]
		if msg.Delta {
			last.Text += msg.Text
		} else {
			last.Text = msg.Text
		}
		turn, lastRole, partial = msg.TurnId, role, !msg.Final
	}
	messages = messages[max(0, len(messages)-24):]
	out := make([]executionMessage, 0, len(messages))
	for _, m := range messages {
		limit := 8192
		if m.Role == "user" {
			limit = 4096
		}
		text := clipPersonal(redactDialogueSecrets(m.Text), limit)
		if text != "" && text != "•••" {
			m.Text = text
			sessionMessageImages(&m)
			out = append(out, m)
		}
	}
	return out
}

func mergeExecutionMessages(primary, extra []executionMessage, created uint64) []executionMessage {
	merged := make([]executionMessage, 0, len(primary)+len(extra))
	add := func(m executionMessage) {
		if m.Role != "user" && m.Role != "assistant" {
			return
		}
		if m.At < created {
			return
		}
		limit := 8192
		window := uint64(10_000)
		if m.Role == "user" {
			limit = 4096
			window = 180_000
		}
		text := clipPersonal(redactDialogueSecrets(strings.TrimSpace(m.Text)), limit)
		if text == "" || text == "•••" {
			return
		}
		m.Text = text
		sessionMessageImages(&m)
		for i, cur := range merged {
			if cur.Role != m.Role || max(cur.At, m.At)-min(cur.At, m.At) >= window {
				continue
			}
			if cur.Text != m.Text && (m.Role != "user" || normalizeUserInput(cur.Text) != normalizeUserInput(m.Text)) {
				continue
			}
			if len(cur.ImageFiles) > 0 && len(m.ImageFiles) > 0 && !slices.Equal(cur.ImageFiles, m.ImageFiles) {
				continue
			}
			if len(cur.ImageFiles) == 0 && len(m.ImageFiles) > 0 {
				merged[i].ImageFiles, merged[i].Text = m.ImageFiles, m.Text
			}
			return
		}
		merged = append(merged, m)
	}
	for _, m := range primary {
		add(m)
	}
	for _, m := range extra {
		add(m)
	}
	slices.SortStableFunc(merged, func(a, b executionMessage) int { return cmp.Compare(a.At, b.At) })
	if len(merged) > 24 {
		merged = merged[len(merged)-24:]
	}
	return merged
}

func mergeAssistantMessages(replies []executionReply, messages []executionMessage, created uint64) []executionReply {
	for _, m := range messages {
		if m.Role != "assistant" || m.At < created {
			continue
		}
		text := clipPersonal(redactDialogueSecrets(strings.TrimSpace(m.Text)), 8192)
		if text == "" || text == "•••" {
			continue
		}
		if slices.ContainsFunc(replies, func(r executionReply) bool {
			return strings.TrimSpace(r.Text) == text && max(r.At, m.At)-min(r.At, m.At) < 10_000
		}) {
			continue
		}
		replies = append(replies, executionReply{At: m.At, Text: text})
	}
	slices.SortStableFunc(replies, func(a, b executionReply) int { return cmp.Compare(a.At, b.At) })
	if len(replies) > 12 {
		replies = replies[len(replies)-12:]
	}
	return replies
}

type recordedInput struct {
	ImageFiles []string
	At         uint64
	Text       string
	SentTurn   uint64
	SentBusy   bool
	Steered    bool
}

type sessionInputKey struct {
	address string
	pid     int
	created uint64
}

type sessionInputEntry struct {
	updated  time.Time
	messages []recordedInput
	pause    *pausedTurn
}

type sessionInputStore struct {
	mu      sync.Mutex
	entries map[sessionInputKey]*sessionInputEntry
}

func isWorkingInputStatus(status string) bool {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "working", "running", "pending":
		return true
	default:
		return false
	}
}

func (s *sessionInputStore) record(address string, pid int, created uint64, text string, turn int, status string, images ...string) {
	if address == "" || pid <= 0 || created == 0 {
		return
	}
	clean := clipPersonal(redactDialogueSecrets(strings.TrimSpace(text)), 4096)
	now := time.Now()
	at := uint64(now.UnixMilli())
	if at < created {
		at = created
	}
	key := sessionInputKey{address: address, pid: pid, created: created}
	s.mu.Lock()
	defer s.mu.Unlock()
	entry := s.entryLocked(key, now)
	entry.pause = nil
	if clean == "" || clean == "•••" {
		return
	}
	entry.messages = append(entry.messages, recordedInput{
		At:         at,
		Text:       clean,
		ImageFiles: images,
		SentTurn:   uint64(max(0, turn)),
		SentBusy:   isWorkingInputStatus(status),
	})
	if len(entry.messages) > 24 {
		entry.messages = entry.messages[len(entry.messages)-24:]
	}
}

func (s *sessionInputStore) entryLocked(key sessionInputKey, now time.Time) *sessionInputEntry {
	if s.entries == nil {
		s.entries = make(map[sessionInputKey]*sessionInputEntry)
	}
	entry := s.entries[key]
	if entry == nil {
		if len(s.entries) >= 64 {
			var oldestKey sessionInputKey
			var oldest time.Time
			for k, v := range s.entries {
				if oldest.IsZero() || v.updated.Before(oldest) {
					oldest, oldestKey = v.updated, k
				}
			}
			delete(s.entries, oldestKey)
		}
		entry = &sessionInputEntry{}
		s.entries[key] = entry
	}
	entry.updated = now
	return entry
}

func (s *sessionInputStore) markSteered(address string, pid int, created uint64) {
	if address == "" || pid <= 0 || created == 0 {
		return
	}
	key := sessionInputKey{address: address, pid: pid, created: created}
	s.mu.Lock()
	defer s.mu.Unlock()
	entry := s.entries[key]
	if entry == nil {
		return
	}
	for i := range entry.messages {
		if entry.messages[i].SentBusy {
			entry.messages[i].Steered = true
		}
	}
	entry.updated = time.Now()
}

func (s *sessionInputStore) list(address string, pid int, created uint64) []recordedInput {
	if address == "" || pid <= 0 || created == 0 {
		return nil
	}
	key := sessionInputKey{address: address, pid: pid, created: created}
	s.mu.Lock()
	defer s.mu.Unlock()
	entry := s.entries[key]
	if entry == nil || len(entry.messages) == 0 {
		return nil
	}
	out := make([]recordedInput, len(entry.messages))
	copy(out, entry.messages)
	return out
}

var trailingImageSuffix = regexp.MustCompile(`\n(?:附图 \d+ 张|\d+ images? attached)$`)

func normalizeUserInput(text string) string {
	return strings.TrimSpace(trailingImageSuffix.ReplaceAllString(strings.TrimSpace(text), ""))
}

// Reconcile Wuwei-submitted inputs against confirmed CLI transcript messages.
// Inputs sent while the session was busy stay "queued" until the CLI consumes
// them into its transcript (at which point they transition to "steered" while
// the turn is still active, then clear once an assistant reply follows).
func reconcileRecordedInputs(confirmed []executionMessage, recorded []recordedInput, created uint64, working bool) []executionMessage {
	merged := make([]executionMessage, len(confirmed), len(confirmed)+len(recorded))
	copy(merged, confirmed)
	var lastAssistantAt uint64
	for _, m := range merged {
		if m.Role == "assistant" && m.At > lastAssistantAt {
			lastAssistantAt = m.At
		}
	}
	for _, rec := range recorded {
		if rec.At < created {
			continue
		}
		text := clipPersonal(redactDialogueSecrets(strings.TrimSpace(rec.Text)), 4096)
		normRec := normalizeUserInput(text)
		if normRec == "" || normRec == "•••" {
			continue
		}
		idx := -1
		for i := range merged {
			if merged[i].Role == "user" && normalizeUserInput(merged[i].Text) == normRec &&
				(len(merged[i].ImageFiles) == 0 || len(rec.ImageFiles) == 0 || slices.Equal(merged[i].ImageFiles, rec.ImageFiles)) &&
				max(merged[i].At, rec.At)-min(merged[i].At, rec.At) < 180_000 {
				idx = i
				break
			}
		}
		if idx >= 0 {
			if len(rec.ImageFiles) > 0 {
				merged[idx].ImageFiles, merged[idx].Text = rec.ImageFiles, text
			}
			if working && (rec.SentBusy || rec.Steered) && merged[idx].At >= lastAssistantAt {
				merged[idx].Delivery = "steered"
			}
			continue
		}
		delivery := ""
		if working && (rec.SentBusy || rec.Steered) && rec.At >= lastAssistantAt {
			if rec.Steered {
				delivery = "steered"
			} else {
				delivery = "queued"
			}
		}
		merged = append(merged, executionMessage{At: rec.At, Role: "user", Text: text, Delivery: delivery, ImageFiles: rec.ImageFiles})
	}
	slices.SortStableFunc(merged, func(a, b executionMessage) int { return cmp.Compare(a.At, b.At) })
	if len(merged) > 24 {
		merged = merged[len(merged)-24:]
	}
	return merged
}

func (a agentSummary) executionActivity() executionActivity {
	return executionActivity{CreatedMS: a.Created, Turn: a.Turn, Detail: a.Detail, ExitCode: a.ExitCode}
}

func executionState(s *hostv2.AgentStatus) string {
	state := hostState(s.GetState())
	if state == "blocked" && hostState(s.GetKind()) != "unknown" {
		return s.GetKind()
	}
	return state
}

// Keep tool names and their actual lifecycle, not raw hook payloads, command
// arguments, private reasoning or terminal keystrokes.
func executionEvents(events []*hostv2.HostEvent, id string, created uint64) []executionEvent {
	return sessionEvents(events, id, created, "")
}

// The board pins a specific machine and excludes prompt text and call IDs.
func sessionEvents(events []*hostv2.HostEvent, id string, created uint64, boardMachine string) []executionEvent {
	rows := make([]executionEvent, 0, 12)
	for _, ev := range events {
		if ev.GetAgentId() != id || ev.GetTimestampMs() < created || boardMachine != "" && ev.GetMachine() != boardMachine {
			continue
		}
		row := executionEvent{At: ev.TimestampMs}
		switch payload := ev.Payload.(type) {
		case *hostv2.HostEvent_StatusChanged:
			change := payload.StatusChanged
			status := change.GetStatus()
			row.Kind, row.State, row.Turn = "status", executionState(status), change.GetTurn()
			row.Title, row.Percent = executionText(status.GetMessage()), min(status.GetProgress(), 100)
			if row.State == "unknown" && row.Title == "" {
				continue
			}
		case *hostv2.HostEvent_Tool:
			tool := payload.Tool
			if boardMachine == "" {
				row.CallID = clipPersonal(redactExecutionSecrets(tool.GetToolCallId()), 128)
			}
			row.Kind, row.Title, row.State = "tool", executionText(tool.GetToolName()), tool.GetPhase()
			if tool.GetIsError() {
				row.State = "failed"
			}
			if row.Title == "" || !slices.Contains([]string{"started", "completed", "failed"}, row.State) {
				continue
			}
		case *hostv2.HostEvent_Permission:
			prompt := payload.Permission
			row.Kind, row.State = "permission", "permission"
			title := prompt.GetToolName()
			if boardMachine == "" {
				title = cmp.Or(prompt.GetTitle(), title)
			}
			row.Title = executionText(title)
		case *hostv2.HostEvent_Lifecycle:
			row.Kind, row.State = "lifecycle", hostState(payload.Lifecycle.GetAction())
			if row.State == "unknown" {
				continue
			}
		default:
			continue
		}
		rows = append(rows, row)
	}
	slices.SortStableFunc(rows, func(a, b executionEvent) int { return cmp.Compare(a.At, b.At) })
	// Herdr reports title changes (including spinner frames) as status
	// events. Keep the original time of a change, not the last redraw.
	var last executionEvent
	compressed := rows[:0]
	for _, row := range rows {
		if row.Kind == "status" {
			state := row
			state.At = 0
			if state == last {
				continue
			}
			last = state
		}
		compressed = append(compressed, row)
	}
	return compressed[max(0, len(compressed)-12):]
}

const executionValue = `(?:"(?:\\.|[^"\\])*(?:"|$)|'[^']*(?:'|$)|\S+)`

var executionSecret = regexp.MustCompile(`(?i)` +
	`\b(?:authorization|proxy-authorization|cookie|set-cookie)["']?\s*[:=]\s*[^\r\n]+` +
	`|\b(?:[a-z0-9]+[_-])*(?:api[-_]?key|access[-_]?token|client[-_]?secret|passwd|password|secret[-_]?key|token)\b["']?\s*(?:[:=]\s*|\s+)(?:(?:basic|bearer)\s+)?` + executionValue +
	`|\b(?:bearer|basic)\s+[\w._+/=-]+` +
	`|\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{4,}` +
	`|://[^/\s:@]*:[^/\s@]+@` +
	`|(?:^|[\s"'])(?:--(?:user|cookie)(?:=|\s+|["'],\s*)|-[ub](?:["'],\s*|\s*))` + executionValue +
	`|(?s:^.*(?:\b(?:write_stdin|send_input|send_keys|send_command_input)\b.|\bchars["']?\s*:).*$)`)

func redactExecutionSecrets(s string) string {
	return executionSecret.ReplaceAllString(s, "•••")
}

var dialoguePrivateKey = regexp.MustCompile(`(?s)-----BEGIN [^-]*PRIVATE KEY-----.*?(?:-----END [^-]*PRIVATE KEY-----|$)`)

var dialogueSecret = regexp.MustCompile(`(?i)` +
	`\b(?:authorization|proxy-authorization|cookie|set-cookie)["']?\s*[:=]\s*[^\r\n]+` +
	`|\b(?:[a-z0-9]+[_-])*(?:api[-_]?key|access[-_]?token|client[-_]?secret|passwd|password|secret[-_]?key|token)\b["']?\s*(?:[:=]\s*|\s+(?:basic|bearer)\s+)` + executionValue +
	`|\b(?:bearer|basic)\s+[\w._+/=-]+` +
	`|\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-|AIza|AKIA|ASIA)[a-z0-9_-]{4,}` +
	`|\beyJ[\w-]+\.[\w-]+\.[\w-]+` +
	`|://[^/\s:@]*:[^/\s@]+@` +
	`|(?:^|[\s"'])(?:--(?:user|cookie)(?:=|\s+|["'],\s*)|-[ub](?:["'],\s*|\s*))` + executionValue)

func redactDialogueSecrets(s string) string {
	return dialogueSecret.ReplaceAllString(dialoguePrivateKey.ReplaceAllString(s, "•••"), "•••")
}

func executionText(s string) string {
	return clipPersonal(redactExecutionSecrets(strings.Join(strings.Fields(s), " ")), 360)
}

func permissionDetail(s string) string {
	// Do not let a redacted or partial command match a different request.
	if len(s) > 8192 || dialoguePrivateKey.MatchString(s) || executionSecret.MatchString(s) ||
		executionSecret.MatchString(strings.Join(strings.Fields(s), " ")) {
		return "•••"
	}
	return s
}
