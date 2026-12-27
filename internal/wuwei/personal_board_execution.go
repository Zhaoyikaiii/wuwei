package wuwei

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	hostv1 "wuwei.local/app/internal/hostpb/wuwei/host/v1"
	"wuwei.local/app/internal/index"
	"wuwei.local/app/internal/personal"
)

var errTrackingChanged = errors.New("跟进记录或会话已变化，请刷新看板")

type reviewSession struct {
	ID      string `json:"agent_id"`
	Machine string `json:"machine"`
	Created uint64 `json:"created_ms"`
}

type boardExecutionRequest struct {
	boardTrackRequest
	// A normal inspection reads only the selected session. Acceptance pins
	// the entire set the user saw, including that session.
	Review []reviewSession `json:"review,omitempty"`
}

func (req boardExecutionRequest) current(links map[string]personal.AgentLink, cfg personal.Config) bool {
	if !req.matches(links, cfg) {
		return false
	}
	if req.Review == nil {
		return true
	}
	return reviewMatches(req.Path, links, req.Review)
}

func reviewMatches(path string, links map[string]personal.AgentLink, sessions []reviewSession) bool {
	remaining := make(map[reviewSession]bool)
	for id, link := range links {
		if link.Path != path {
			continue
		}
		if link.Stale || id == "" || link.Machine == "" || link.Created == 0 {
			return false
		}
		remaining[reviewSession{id, link.Machine, link.Created}] = true
	}
	for _, session := range sessions {
		if !remaining[session] {
			return false
		}
		delete(remaining, session)
	}
	return len(remaining) == 0
}

// No task labels, conversation titles, working directories or control handles.
type boardExecution struct {
	executionActivity
	HandoffVersion string                     `json:"handoff_version,omitempty"`
	Report         *boardReport               `json:"report,omitempty"`
	ReviewSessions []index.BoardReviewSession `json:"review_sessions,omitempty"`
	Verified       bool                       `json:"verified,omitempty"`
	Pending        string                     `json:"pending,omitempty"`
	Waiting        bool                       `json:"waiting,omitempty"`
	Agent          struct {
		ID        string `json:"id"`
		Machine   string `json:"machine"`
		Provider  string `json:"provider"`
		Herdr     bool   `json:"herdr"`
		State     string `json:"state"`
		Progress  uint32 `json:"progress"`
		CreatedMS uint64 `json:"created_ms"`
	} `json:"agent"`
}

// Version only the information used in the handoff. A new observation of
// the same turn (including a repeated status event) must stay comparable.
func (out *boardExecution) prepareHandoff(scope personalTurn) {
	if out.Report != nil {
		out.Report.filterFiles(scope.hidden)
	}
	var summary string
	if out.Detail == "" && out.Turn != 0 {
		for _, e := range out.Events {
			if e.Kind == "status" && e.Turn == out.Turn && e.State == out.Agent.State && e.Title != "" {
				summary = e.Title
			}
		}
	}
	payload, _ := json.Marshal([]any{out.Agent, out.Turn, out.Detail, summary, out.ExitCode, out.EventsUnavailable, out.Report})
	digest := sha256.Sum256(payload)
	out.HandoffVersion = hex.EncodeToString(digest[:])
}

func (h *libraryHost) boardTrackingExecution(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req boardExecutionRequest
	if !agentBody.decode(w, r, &req) {
		return
	}
	app, err := h.activeApp()
	if err != nil || req.Root == "" || !sameRoot(req.Root, app.root) || strings.TrimSpace(req.ID) == "" ||
		strings.TrimSpace(req.Machine) == "" || req.Created == 0 {
		apiError(w, http.StatusConflict, errTrackingChanged)
		return
	}
	req.Root = app.root
	// Link and config files are atomically replaced. Recheck both after the
	// host calls, without blocking untracking or switching libraries during RPC.
	var scope personalTurn
	var snapshot map[string]personal.AgentLink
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
		if active, _ := h.activeApp(); active != app || app.ctx.Err() != nil || !req.current(links, cfg) {
			apiError(w, http.StatusConflict, errTrackingChanged)
			return false
		}
		if snapshot != nil {
			for id, link := range links {
				if link.Path == req.Path && (req.Review != nil || id == req.ID) && link.MinTurn != snapshot[id].MinTurn {
					apiError(w, http.StatusConflict, errTrackingChanged)
					return false
				}
			}
		}
		snapshot = links
		scope = personalTurn{root: req.Root, cfg: cfg}
		return true
	}
	if !current() {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	defer context.AfterFunc(app.ctx, cancel)()
	out, err := h.trackedExecution(ctx, req, snapshot)
	if !current() {
		return
	}
	switch {
	case errors.Is(err, errTrackingChanged):
		apiError(w, http.StatusConflict, err)
	case err != nil:
		apiError(w, http.StatusServiceUnavailable, errHostUnavailable)
	default:
		if out.Agent.State == "done" {
			list, err := app.store.ProjectTasks(ctx, app.root, false, func(p string) bool { return boardPathAllowed(app.root, scope.cfg, p) })
			if err != nil {
				apiError(w, http.StatusConflict, errProjectChanged)
				return
			}
			tasks := list.ByPath()
			task := tasks[req.Path]
			out.Waiting = task != nil && task.Waiting(tasks)
			if req.Review != nil && (task == nil || !list.ReadyOnDisk(ctx, app.root, req.Path, task.ContentHash)) {
				out.Verified = false
			}
		}
		if !out.Verified {
			out.ReviewSessions = nil
		}
		out.prepareHandoff(scope)
		writeJSON(w, http.StatusOK, out)
	}
}

func (h *libraryHost) trackedExecution(ctx context.Context, req boardExecutionRequest, links map[string]personal.AgentLink) (out boardExecution, err error) {
	c, err := h.ensureAgent().HostClient(ctx)
	if err != nil {
		return out, err
	}
	// Recent events are keyed by address, which can be reused while we read.
	var workingDir string
	get := func(session reviewSession) (agentSummary, error) {
		agent, err := c.GetAgent(ctx, session.ID)
		if status.Code(err) == codes.NotFound {
			return agentSummary{}, errTrackingChanged
		}
		if err != nil {
			return agentSummary{}, err
		}
		info, err := session.validate(agent, req.Root)
		if err != nil {
			return agentSummary{}, err
		}
		if req.Review != nil && !info.Herdr {
			return agentSummary{}, errTrackingChanged
		}
		if session.ID == req.ID {
			workingDir = agent.GetCwd()
		}
		return info.forTurn(links[session.ID].MinTurn), nil
	}
	selected := reviewSession{req.ID, req.Machine, req.Created}
	if _, err = get(selected); err != nil {
		return out, err
	}
	recent, eventErr := c.ListRecentEvents(ctx, &hostv1.ListRecentEventsRequest{Machine: req.Machine, AgentId: req.ID, Limit: 160})
	// Never trust a watcher's cached "done" or fetch other sessions' events.
	// All status reads share this inspection's deadline.
	for _, session := range req.Review {
		if session == selected {
			continue
		}
		peer, err := get(session)
		if err != nil {
			return out, err
		}
		out.ReviewSessions = append(out.ReviewSessions, peer.reviewVersion())
		if !turnSucceeded(peer) && out.Pending == "" {
			out.Pending = session.ID
		}
	}
	info, err := get(selected)
	if err != nil {
		return out, err
	}
	out.Agent.ID, out.Agent.Machine, out.Agent.Herdr = info.ID, info.Machine, info.Herdr
	out.Agent.Provider, out.Agent.CreatedMS = executionText(info.Kind), info.Created
	out.Agent.State, out.Agent.Progress = info.State, info.Progress
	out.Verified = req.Review != nil && out.Pending == "" && turnSucceeded(info)
	if out.Verified {
		out.ReviewSessions = append(out.ReviewSessions, info.reviewVersion())
	}
	out.executionActivity = info.executionActivity()
	out.EventsUnavailable = eventErr != nil
	out.Events = sessionEvents(recent.GetEvents(), req.ID, req.Created, req.Machine)
	if info.State == "pending" {
		out.Events = []executionEvent{}
	}
	if info.State == "done" || info.State == "finished" || info.State == "error" {
		out.Report = turnReport(recent.GetEvents(), info, workingDir, req.Root)
	}
	out.ObservedMS = time.Now().UnixMilli()
	return out, nil
}

func turnSucceeded(a agentSummary) bool {
	return a.Turn > 0 && a.State == "done" && (a.ExitCode == nil || *a.ExitCode == 0)
}

func (a agentSummary) reviewVersion() index.BoardReviewSession {
	return index.BoardReviewSession{ID: a.ID, Machine: a.Machine, Created: a.Created, Turn: a.Turn}
}

func (s reviewSession) validate(agent *hostv1.AgentInstance, root string) (agentSummary, error) {
	if agent.GetAgentId() != s.ID || agent.GetMachine() != s.Machine || agent.GetCreatedMs() != s.Created ||
		agent.GetVaultRoot() != "" && !sameRoot(agent.GetVaultRoot(), root) || agent.GetState() == "removed" {
		return agentSummary{}, errTrackingChanged
	}
	info, ok := personalAgent(agent)
	if !ok || info.State == "removed" {
		return agentSummary{}, errTrackingChanged
	}
	return info, nil
}

// The caller pins the active vault and holds linksMu through publication.
// Read only current statuses here, never a cached verification or tool log.
func (h *libraryHost) checkBoardReview(ctx context.Context, root, path string, versions []index.BoardReviewSession) error {
	dir := h.personalChatDir(root)
	links, err := personal.LoadAgentLinks(dir)
	if err != nil {
		return errTrackingChanged
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	err = verifyBoardReview(root, path, versions, links, func(id string) (*hostv1.AgentInstance, error) {
		c, err := h.ensureAgentLocked().HostClient(ctx)
		if err != nil {
			return nil, err
		}
		return c.GetAgent(ctx, id)
	})
	if err != nil {
		return err
	}
	// Another process can atomically replace the link file during RPC.
	current, err := personal.LoadAgentLinks(dir)
	if err != nil {
		return errTrackingChanged
	}
	for id, link := range current {
		if link.Path == path && link != links[id] {
			return errTrackingChanged
		}
	}
	for _, v := range versions {
		if current[v.ID] != links[v.ID] {
			return errTrackingChanged
		}
	}
	return ctx.Err()
}

func verifyBoardReview(root, path string, versions []index.BoardReviewSession, links map[string]personal.AgentLink,
	get func(string) (*hostv1.AgentInstance, error)) error {
	sessions := make([]reviewSession, len(versions))
	for i, v := range versions {
		if v.Turn == 0 || v.Turn < links[v.ID].MinTurn {
			return errTrackingChanged
		}
		sessions[i] = reviewSession{v.ID, v.Machine, v.Created}
	}
	if len(sessions) == 0 || !reviewMatches(path, links, sessions) {
		return errTrackingChanged
	}
	for i, session := range sessions {
		agent, err := get(session.ID)
		if err != nil {
			return errTrackingChanged
		}
		info, err := session.validate(agent, root)
		if err != nil || !info.Herdr || !turnSucceeded(info) || info.Turn != versions[i].Turn {
			return errTrackingChanged
		}
	}
	return nil
}
