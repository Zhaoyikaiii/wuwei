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
	hostv1 "wuwei.local/app/internal/hostpb/wuwei/host/v1"
	"wuwei.local/app/internal/personal"
)

// The desktop activity view reads only session metadata and structured events.
// Terminal reads stay behind an explicit logs request.
type executionSnapshot struct {
	Controls *sessionControls    `json:"controls,omitempty"`
	Tools    []personal.ToolCall `json:"tools,omitempty"`
	Agent    personal.ChatAgent  `json:"agent"`
	executionActivity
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
	c, err := h.ensureAgent().HostClient(ctx)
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
	recent, eventErr := c.ListRecentEvents(ctx, &hostv1.ListRecentEventsRequest{AgentId: id, Limit: 160})
	out.EventsUnavailable = eventErr != nil
	out.Events = executionEvents(recent.GetEvents(), id, info.Created)
	out.Controls = availableControls(ctx, agent)
	if info.Kind == "codex" && out.Controls != nil && !strings.Contains(id, "/") &&
		!slices.ContainsFunc(out.Events, func(e executionEvent) bool { return e.Kind == "tool" }) {
		out.Tools = codexTools(ctx, out.Controls.thread, info.Created)
	}
	out.ObservedMS = time.Now().UnixMilli()
	writeJSON(w, http.StatusOK, out)
}

func (a agentSummary) executionActivity() executionActivity {
	return executionActivity{CreatedMS: a.Created, Turn: a.Turn, Detail: a.Detail, ExitCode: a.ExitCode}
}

func executionState(s *hostv1.AgentStatus) string {
	state := hostState(s.GetState())
	if state == "blocked" && hostState(s.GetKind()) != "unknown" {
		return s.GetKind()
	}
	return state
}

// Keep tool names and their actual lifecycle, not raw hook payloads, command
// arguments, private reasoning or terminal keystrokes.
func executionEvents(events []*hostv1.HostEvent, id string, created uint64) []executionEvent {
	return sessionEvents(events, id, created, "")
}

// The board pins a specific machine and excludes prompt text and call IDs.
func sessionEvents(events []*hostv1.HostEvent, id string, created uint64, boardMachine string) []executionEvent {
	rows := make([]executionEvent, 0, 12)
	for _, ev := range events {
		if ev.GetAgentId() != id || ev.GetTimestampMs() < created || boardMachine != "" && ev.GetMachine() != boardMachine {
			continue
		}
		row := executionEvent{At: ev.TimestampMs}
		switch payload := ev.Payload.(type) {
		case *hostv1.HostEvent_StatusChanged:
			change := payload.StatusChanged
			status := change.GetStatus()
			row.Kind, row.State, row.Turn = "status", executionState(status), change.GetTurn()
			row.Title, row.Percent = executionText(status.GetMessage()), min(status.GetProgress(), 100)
			if row.State == "unknown" && row.Title == "" {
				continue
			}
		case *hostv1.HostEvent_Tool:
			tool := payload.Tool
			if boardMachine == "" {
				row.CallID = clipPersonal(tool.GetToolCallId(), 128)
			}
			row.Kind, row.Title, row.State = "tool", executionText(tool.GetToolName()), tool.GetPhase()
			if tool.GetIsError() {
				row.State = "failed"
			}
			if row.Title == "" || !slices.Contains([]string{"started", "completed", "failed"}, row.State) {
				continue
			}
		case *hostv1.HostEvent_Permission:
			prompt := payload.Permission
			row.Kind, row.State = "permission", "permission"
			title := prompt.GetToolName()
			if boardMachine == "" {
				title = cmp.Or(prompt.GetTitle(), title)
			}
			row.Title = executionText(title)
		case *hostv1.HostEvent_Lifecycle:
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

var executionSecret = regexp.MustCompile(`(?i)(?:\b(?:[a-z0-9]+[_-])*(?:authorization|proxy-authorization|api[-_]?key|access[-_]?token|client[-_]?secret|passwd|password|secret[-_]?key|token)\b["']?[ \t]*[:=][ \t]*(?:bearer[ \t]+)?(?:"[^"\n]+"|'[^'\n]+'|[^\s"',;]{4,}["']?)|bearer\s+[\w._+/=-]{10,}|\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{15,})`)

func redactExecutionSecrets(s string) string {
	return executionSecret.ReplaceAllString(s, "•••")
}

func executionText(s string) string {
	return clipPersonal(redactExecutionSecrets(strings.Join(strings.Fields(s), " ")), 360)
}
