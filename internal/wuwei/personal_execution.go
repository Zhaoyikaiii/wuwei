package wuwei

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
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
	PID        uint32              `json:"pid,omitempty"`
	Replies    []executionReply    `json:"replies,omitempty"`
	Controls   *sessionControls    `json:"controls,omitempty"`
	Tools      []personal.ToolCall `json:"tools,omitempty"`
	ToolsIssue string              `json:"tools_issue,omitempty"`
	Agent      personal.ChatAgent  `json:"agent"`
	executionActivity
}

type executionReply struct {
	At   uint64 `json:"at"`
	Text string `json:"text"`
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
	if replies {
		out.PID = agent.GetPid()
		out.Replies = assistantReplies(recent.GetEvents(), info)
	}
	out.Controls = availableControls(ctx, agent)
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
			if replies && out.Agent.Provider == "codex" && tools.Issue == "" {
				out.Replies = mergeProgress(out.Replies, tools.Progress, info.Created)
			}
		}
	}
	out.ObservedMS = time.Now().UnixMilli()
	writeJSON(w, http.StatusOK, out)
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

func executionText(s string) string {
	return clipPersonal(redactExecutionSecrets(strings.Join(strings.Fields(s), " ")), 360)
}
