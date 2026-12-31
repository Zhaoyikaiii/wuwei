package acp

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// A phone can attach to an inbox shell without creating a canvas card. The
// watch belongs to one process and binding for its entire lifetime.
type inboxShell struct {
	*herdrObserver
	address  string
	expected HerdrInboxInput
}

func inboxProgramName(program string) string {
	base := filepath.Base(strings.ReplaceAll(strings.ToLower(program), "\\", "/"))
	return strings.TrimSuffix(strings.TrimPrefix(base, "-"), ".exe")
}

// Herdr can report a Node executable as the foreground process. Only the
// entry point identifies an Agent. Never search titles, prompts or shell text.
func inboxAgentProgram(t herdrTermSnap) string {
	program := terminalProgram(t)
	if fg := t.Foreground; fg != nil && fg.PID > 0 {
		program = fg.Name
		switch inboxProgramName(program) {
		case "node", "nodejs", "bun":
			if len(fg.Argv) < 2 || strings.HasPrefix(fg.Argv[1], "-") {
				return ""
			}
			script := strings.ToLower(strings.ReplaceAll(fg.Argv[1], "\\", "/"))
			switch {
			case strings.Contains(script, "/@openai/codex/"):
				return "codex"
			case strings.Contains(script, "/@anthropic-ai/claude-code/"):
				return "claude"
			case strings.Contains(script, "/@google/gemini-cli/"):
				return "gemini"
			}
			program = strings.TrimSuffix(script, ".js")
		}
	}
	switch name := inboxProgramName(program); name {
	case "claude-code":
		return "claude"
	case "antigravity", "antigravity-cli":
		return "agy"
	case "codex", "claude", "agy", "gemini", "cursor", "cursor-agent", "aider", "opencode", "copilot":
		return name
	}
	return ""
}

func (m *Manager) inboxShellClient(ctx context.Context, address string, expected HerdrInboxInput) (terminalClient, error) {
	client, current, err := m.inboxTerminal(ctx, address, expected.HerdrInstance)
	if err != nil {
		return nil, err
	}
	state, _, kind := herdrStatus(current.Status)
	if strings.TrimSpace(current.Labels["wuwei_group"]) != expected.GroupID ||
		strings.TrimSpace(current.Labels["wuwei_vault"]) != expected.Vault || current.Turn != expected.Turn ||
		slices.Contains([]string{"blocked", "permission", "question", "waiting", "attention", "auth", "needs_login"}, state) ||
		slices.Contains([]string{"auth", "permission", "question"}, kind) {
		return nil, errInboxChanged
	}
	// Agent prompts go through the checked message and decision endpoints.
	if agent := firstNonEmpty(current.Agent, current.Template, current.Labels["wuwei_kind"]); agent != "" {
		switch inboxProgramName(agent) {
		case "terminal", "shell", "zsh", "sh", "bash", "fish", "pwsh", "powershell", "cmd", "nu", "nushell":
		default:
			return nil, errInboxChanged
		}
	}
	if inboxAgentProgram(current) != "" {
		return nil, errInboxChanged
	}
	return client, nil
}

func (m *Manager) WatchInboxShell(ctx context.Context, address string, expected HerdrInboxInput, req HerdrWatchRequest) (HerdrFrame, error) {
	const idle = 15 * time.Second
	if req.WatchID == "" || address == "" || expected.PID <= 0 || expected.CreatedMS == 0 {
		return HerdrFrame{}, errInboxChanged
	}
	m.mu.Lock()
	w := m.inboxShells[req.WatchID]
	if m.retired || w != nil && (w.address != address || w.expected != expected) {
		m.mu.Unlock()
		return HerdrFrame{}, errInboxChanged
	}
	if req.Action == "open" {
		size, err := req.windowSize()
		if w != nil || err != nil {
			m.mu.Unlock()
			return HerdrFrame{}, errInboxChanged
		}
		if m.inboxShells == nil {
			m.inboxShells = make(map[string]*inboxShell)
		}
		viewCtx, cancel := context.WithCancel(m.lifetime)
		w = &inboxShell{herdrObserver: &herdrObserver{ctx: viewCtx, cancel: cancel, frames: make(chan HerdrFrame, herdrObserverBuffer)},
			address: address, expected: expected}
		m.inboxShells[req.WatchID] = w
		w.expiry = time.AfterFunc(idle, cancel)
		context.AfterFunc(viewCtx, func() {
			m.mu.Lock()
			defer m.mu.Unlock()
			w.expiry.Stop()
			if m.inboxShells[req.WatchID] == w {
				delete(m.inboxShells, req.WatchID)
			}
		})
		go m.observeHerdr(w.herdrObserver, address, &size, &expected)
	} else if req.Action == "close" {
		if w != nil {
			w.cancel()
		}
		m.mu.Unlock()
		return HerdrFrame{Ended: true}, nil
	} else if w == nil || w.ctx.Err() != nil {
		m.mu.Unlock()
		return HerdrFrame{}, errInboxChanged
	}
	w.expiry.Reset(idle)
	m.mu.Unlock()

	switch req.Action {
	case "open", "read":
		frame, err := w.read(ctx)
		if frame.Ended || err != nil {
			w.cancel()
		}
		return frame, err
	case "input", "resize":
		// Recheck on writes, including the interval before the next UI poll.
		check, stop := context.WithTimeout(ctx, 5*time.Second)
		defer stop()
		if _, err := m.inboxShellClient(check, address, expected); err != nil {
			w.cancel()
			return HerdrFrame{}, err
		}
		return HerdrFrame{}, w.handleControl(req)
	default:
		return HerdrFrame{}, errInboxChanged
	}
}
