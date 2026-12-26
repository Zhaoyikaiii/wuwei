package wuwei

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	hostv1 "wuwei.local/app/internal/hostpb/wuwei/host/v1"
	"wuwei.local/app/internal/personal"
)

var errTrackingChanged = errors.New("跟进记录或会话已变化，请刷新看板")

// No task labels, conversation titles, working directories or control handles.
type boardExecution struct {
	executionActivity
	Agent struct {
		ID        string `json:"id"`
		Machine   string `json:"machine"`
		Provider  string `json:"provider"`
		Herdr     bool   `json:"herdr"`
		State     string `json:"state"`
		Progress  uint32 `json:"progress"`
		CreatedMS uint64 `json:"created_ms"`
	} `json:"agent"`
}

func (h *libraryHost) boardTrackingExecution(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req boardTrackRequest
	if !agentBody.decode(w, r, &req) {
		return
	}
	app, err := h.activeApp()
	if err != nil || req.Root == "" || req.Root != app.root || strings.TrimSpace(req.ID) == "" ||
		strings.TrimSpace(req.Machine) == "" || req.Created == 0 {
		apiError(w, http.StatusConflict, errTrackingChanged)
		return
	}
	// Link and config files are atomically replaced. Recheck both after the
	// host calls, without blocking untracking or switching libraries during RPC.
	current := func() bool {
		cfg, err := personal.LoadConfig(h.workspaceStateDir())
		if err != nil {
			apiError(w, http.StatusInternalServerError, errors.New("无法确认个人助手设置"))
			return false
		}
		links, err := personal.LoadAgentLinks(h.personalChatDir(req.Root))
		if err != nil {
			apiError(w, http.StatusInternalServerError, errors.New("无法读取跟进记录"))
			return false
		}
		if active, _ := h.activeApp(); active != app || app.ctx.Err() != nil || !req.matches(links, cfg) {
			apiError(w, http.StatusConflict, errTrackingChanged)
			return false
		}
		return true
	}
	if !current() {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	defer context.AfterFunc(app.ctx, cancel)()
	out, err := h.trackedExecution(ctx, req)
	if !current() {
		return
	}
	switch {
	case errors.Is(err, errTrackingChanged):
		apiError(w, http.StatusConflict, err)
	case err != nil:
		apiError(w, http.StatusServiceUnavailable, errHostUnavailable)
	default:
		writeJSON(w, http.StatusOK, out)
	}
}

func (h *libraryHost) trackedExecution(ctx context.Context, req boardTrackRequest) (out boardExecution, err error) {
	c, err := h.ensureAgent().HostClient(ctx)
	if err != nil {
		return out, err
	}
	// Recent events are keyed by address, which can be reused while we read.
	get := func() (agentSummary, error) {
		agent, err := c.GetAgent(ctx, req.ID)
		if status.Code(err) == codes.NotFound {
			return agentSummary{}, errTrackingChanged
		}
		if err != nil {
			return agentSummary{}, err
		}
		if agent.GetAgentId() != req.ID || agent.GetMachine() != req.Machine || agent.GetCreatedMs() != req.Created ||
			agent.GetVaultRoot() != "" && agent.GetVaultRoot() != req.Root || agent.GetState() == "removed" {
			return agentSummary{}, errTrackingChanged
		}
		info, _ := personalAgent(agent)
		if info.State == "removed" {
			return agentSummary{}, errTrackingChanged
		}
		return info, nil
	}
	if _, err = get(); err != nil {
		return out, err
	}
	recent, eventErr := c.ListRecentEvents(ctx, &hostv1.ListRecentEventsRequest{Machine: req.Machine, AgentId: req.ID, Limit: 160})
	info, err := get()
	if err != nil {
		return out, err
	}
	out.Agent.ID, out.Agent.Machine, out.Agent.Herdr = info.ID, info.Machine, info.Herdr
	out.Agent.Provider, out.Agent.CreatedMS = executionText(info.Kind), info.Created
	out.Agent.State, out.Agent.Progress = info.State, info.Progress
	out.executionActivity = info.executionActivity()
	out.EventsUnavailable = eventErr != nil
	out.Events = sessionEvents(recent.GetEvents(), req.ID, req.Created, req.Machine)
	out.ObservedMS = time.Now().UnixMilli()
	return out, nil
}
