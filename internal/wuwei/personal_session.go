package wuwei

import (
	"cmp"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

// Version is an optimistic concurrency check, not a credential. Re-read both
// terminals before acting. Never accept a PID, path, native thread ID, CLI
// argument or command from the browser.
type sessionControls struct {
	Version string `json:"version"`
	Pause   bool   `json:"pause,omitempty"`
	Resume  bool   `json:"resume,omitempty"`
	Fork    string `json:"fork"`
	thread  string
}

func availableControls(ctx context.Context, agent *hostv2.AgentInstance) *sessionControls {
	info, ok := personalAgent(agent)
	if !ok || !info.Herdr || !info.Control || !agentProvider(info.Kind) || info.Created == 0 || agent.State != "live" || agent.HasExitCode {
		return nil
	}
	controls := &sessionControls{
		Pause:  info.State == "working" || info.State == "permission",
		Resume: info.State == "idle" || info.State == "done",
		Fork:   "brief",
	}
	if info.Kind == "codex" || info.Kind == "claude" || info.Kind == "agy" {
		controls.thread = sessionThread(ctx, agent, info.Kind)
		if controls.thread != "" && info.Kind != "agy" {
			controls.Fork = "native"
		}
	}
	version := fmt.Appendf(nil, "%q %d %d %d %q %q %q %q", agent.AgentId, agent.Pid, agent.CreatedMs, agent.Turn, info.Kind, info.State, agent.Cwd, controls.thread)
	// Successive permission prompts can belong to the same turn. A confirmation
	// for an earlier prompt must not interrupt the next one.
	if info.State == "permission" {
		version = fmt.Appendf(version, " %q", agent.Status.GetMessage())
	}
	sum := sha256.Sum256(version)
	controls.Version = fmt.Sprintf("%x", sum[:16])
	return controls
}

type sessionAction struct {
	ID            string `json:"id"`
	Version       string `json:"version"`
	Action        string `json:"action"`
	Text          string `json:"text,omitempty"`
	Target        string `json:"target,omitempty"`
	TargetVersion string `json:"target_version,omitempty"`
	Provider      string `json:"provider,omitempty"`
}

var errChangedSession = errors.New("会话或轮次已变化，请刷新后再操作。")
var errSessionResult = errors.New("未能确认操作结果，请先查看会话状态，避免重复操作。")

// Interactive controls bypass the model and its FIFO so pausing never waits
// behind another chat turn and never consumes the composer's draft.
func (h *libraryHost) personalSessionAction(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req sessionAction
	if !agentBody.decode(w, r, &req) {
		return
	}
	req.Text = strings.TrimSpace(req.Text)
	if req.ID == "" || req.Version == "" || len(req.Text) > 16<<10 || strings.ContainsRune(req.Text, 0) ||
		(req.Action != "pause" && req.Action != "resume" && req.Action != "fork" && req.Action != "handoff") ||
		(req.Action != "handoff" && (req.Target != "" || req.Provider != "" || req.TargetVersion != "")) ||
		(req.Action == "handoff" && (req.Text == "" || (req.Provider == "") == (req.Target == "") || req.Target == req.ID ||
			req.Provider != "" && !agentProvider(req.Provider) || (req.Target != "") != (req.TargetVersion != ""))) ||
		(req.Action == "pause" || req.Action == "resume") && req.Text != "" {
		apiError(w, http.StatusBadRequest, errors.New("请核对会话和操作内容。"))
		return
	}
	if !h.sessionActionMu.TryLock() {
		apiError(w, http.StatusConflict, errors.New("还有会话操作正在执行，请稍后重试。"))
		return
	}
	defer h.sessionActionMu.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	c, err := h.ensureAgent().AgentHost(ctx)
	if err != nil {
		apiError(w, http.StatusServiceUnavailable, errHostUnavailable)
		return
	}
	get := func(id, version string) (*hostv2.AgentInstance, *sessionControls) {
		agent, err := c.GetAgent(ctx, id)
		if err != nil || agent.GetAgentId() != id {
			return nil, nil
		}
		controls := availableControls(ctx, agent)
		if controls == nil || controls.Version != version {
			return nil, nil
		}
		return agent, controls
	}
	agent, controls := get(req.ID, req.Version)
	if controls == nil || req.Action == "pause" && !controls.Pause || req.Action == "resume" && !controls.Resume {
		apiError(w, http.StatusConflict, errChangedSession)
		return
	}
	destination := req.ID
	switch {
	case req.Action == "pause":
		err = c.InterruptAgent(ctx, req.ID)
	case req.Action == "resume" || req.Target != "":
		text := "请从上次中断的地方继续。"
		if req.Target != "" {
			_, other := get(req.Target, req.TargetVersion)
			if other == nil || !other.Resume {
				apiError(w, http.StatusConflict, errChangedSession)
				return
			}
			destination, text = req.Target, req.Text
		}
		sent, sendErr := c.SendPrompt(ctx, &hostv2.SendPromptRequest{AgentId: destination, Text: text})
		if sendErr != nil || !sent.GetAccepted() {
			err = errSessionResult
		}
	default:
		info, _ := personalAgent(agent)
		provider := cmp.Or(req.Provider, info.Kind)
		var args []string
		if req.Action == "fork" && controls.Fork == "native" {
			if provider == "claude" {
				args = []string{"--resume", controls.thread, "--fork-session"}
			} else {
				args = []string{"fork", controls.thread}
			}
		} else if req.Text == "" {
			apiError(w, http.StatusBadRequest, errors.New("请填写交接内容。"))
			return
		} else if provider == "agy" || provider == "gemini" {
			args = []string{"-i"}
		}
		rules, ruleErr := h.getAgentConfig().HostCapabilityRules(agent.VaultRoot, "", provider)
		if ruleErr != nil {
			apiError(w, http.StatusBadRequest, ruleErr)
			return
		}
		machine := "local"
		if remote, _, ok := strings.Cut(agent.Address, "/"); ok {
			machine = remote
		}
		child, spawnErr := c.SpawnAgent(ctx, &hostv2.SpawnAgentRequest{
			Machine: machine, Kind: provider, Command: provider, Args: args, Prompt: req.Text,
			Cwd: agent.Cwd, VaultRoot: agent.VaultRoot, GroupId: agent.GroupId,
			Labels:            map[string]string{"wuwei_origin": agent.AgentId, "wuwei_operation": req.Action},
			StandaloneCliMode: true, CapabilityRules: rules,
		})
		destination = child.GetAgentId()
		if spawnErr != nil || destination == "" || destination == req.ID {
			err = errSessionResult
		}
	}
	if err != nil {
		apiError(w, http.StatusBadGateway, errSessionResult)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"action": req.Action, "id": destination})
}
