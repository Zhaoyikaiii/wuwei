package acp

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

// A terminal address is reusable. Pin the process selected in the inbox,
// independently of any canvas card, workspace grant or active vault.
type HerdrInstance struct {
	PID       int    `json:"pid"`
	CreatedMS uint64 `json:"created_ms"`
}

var errInboxChanged = errors.New("终端已变化，请刷新后重试")

func (id HerdrInstance) matches(address string, t herdrTermSnap) bool {
	if id.PID <= 0 || id.CreatedMS == 0 || address == "" || t.Address != address || id.PID != t.PID || id.CreatedMS != t.CreatedMS {
		return false
	}
	state, _ := parseHerdrStatusField(t.Status)
	return (t.State == "" || t.State == "live") && t.ExitCode == nil &&
		!slices.Contains([]string{"finished", "removed", "exited", "disconnected", "lost", "offline"}, state)
}

// Check the same core that will receive the command. Only exact inbox
// addresses qualify, never aliases resolved by terminal.get.
func (m *Manager) inboxTerminal(ctx context.Context, address string, id HerdrInstance) (terminalClient, herdrTermSnap, error) {
	if id.PID <= 0 || id.CreatedMS == 0 {
		return nil, herdrTermSnap{}, errInboxChanged
	}
	c, err := m.terminalClient(ctx, address)
	if err != nil {
		return nil, herdrTermSnap{}, err
	}
	if _, remote := c.(*wsTerminal); remote {
		t, err := c.getTerminal(ctx, address)
		if err != nil || !id.matches(address, t) {
			return nil, herdrTermSnap{}, errInboxChanged
		}
		return c, t, nil
	}
	list, err := c.(*herdrRPC).listTerminals(ctx)
	if err != nil {
		return nil, herdrTermSnap{}, err
	}
	for _, t := range list.Terminals {
		if id.matches(address, t) {
			return c, t, nil
		}
	}
	return nil, herdrTermSnap{}, errInboxChanged
}

type HerdrInboxInput struct {
	HerdrInstance
	Turn    int    `json:"turn"`
	Status  string `json:"status"`
	Kind    string `json:"kind"`
	GroupID string `json:"group_id"`
	Vault   string `json:"vault"`
	Message string `json:"message"`
}

// InboxFileCall is bound to the same host connection as the selected terminal.
// A nil call means the terminal belongs to this host.
type InboxFileCall func(any) (json.RawMessage, error)

func bracketedPasteBytes(s string) []byte {
	clean := strings.ReplaceAll(s, "\x1b[201~", "")
	return []byte("\x1b[200~" + clean + "\x1b[201~")
}

func writeBracketedImagesAndText(ctx context.Context, write func([]byte) error, paths []string, text string) error {
	pause := func(d time.Duration) error {
		t := time.NewTimer(d)
		defer t.Stop()
		select {
		case <-t.C:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	for _, p := range paths {
		if err := write(bracketedPasteBytes(p)); err != nil {
			return err
		}
		if err := pause(220 * time.Millisecond); err != nil {
			return err
		}
	}
	if strings.TrimSpace(text) != "" {
		if err := write(bracketedPasteBytes(text)); err != nil {
			return err
		}
		if err := pause(200 * time.Millisecond); err != nil {
			return err
		}
	}
	if err := write([]byte("\r")); err != nil {
		return err
	}
	return pause(80 * time.Millisecond)
}

func (m *Manager) SendInboxImages(ctx context.Context, address string, expected HerdrInboxInput, text string, attach func(InboxFileCall) ([]string, error)) error {
	if attach == nil || strings.ContainsRune(text, 0) {
		return errInboxChanged
	}
	c, current, err := m.inboxTerminal(ctx, address, expected.HerdrInstance)
	if err != nil {
		return err
	}
	if !expected.canAttach(current) {
		return errors.New("当前会话不支持发送图片，请检查 Agent 状态")
	}
	var call InboxFileCall
	if remote, ok := c.(*wsTerminal); ok {
		call = func(op any) (json.RawMessage, error) { return remote.peer.call(ctx, "host.files", op) }
	}
	paths, err := attach(call)
	if err != nil || len(paths) == 0 {
		if err != nil {
			return err
		}
		return errors.New("缺少图片路径")
	}
	// Uploading may take several seconds. Check the connection, process,
	// prompt and turn again before sending any input.
	next, snapshot, err := m.inboxTerminal(ctx, address, expected.HerdrInstance)
	if err != nil {
		return err
	}
	if remote, ok := c.(*wsTerminal); ok {
		if other, ok := next.(*wsTerminal); !ok || other.peer != remote.peer {
			return errInboxChanged
		}
	}
	if !expected.canAttach(snapshot) {
		return errInboxChanged
	}
	if err := next.pasteAndSend(ctx, address, expected.HerdrInstance, paths, text); err == nil {
		return nil
	} else if errors.Is(err, errInboxChanged) {
		return err
	}
	joined := strings.Join(paths, " ")
	if strings.TrimSpace(text) == "" {
		return next.sendTerminal(ctx, address, joined, false)
	}
	return next.sendTerminal(ctx, address, text+"\n"+joined, false)
}

func (expected HerdrInboxInput) canAttach(t herdrTermSnap) bool {
	state, _, kind := herdrStatus(t.Status)
	if kind == "auth" || state != expected.Status || slices.Contains([]string{"blocked", "permission", "question", "waiting", "attention", "auth", "needs_login"}, state) {
		return false
	}
	return expected.Turn == t.Turn && strings.TrimSpace(t.Labels["wuwei_group"]) == expected.GroupID &&
		strings.TrimSpace(t.Labels["wuwei_vault"]) == expected.Vault && (strings.TrimSpace(t.Agent) != "" ||
		slices.Contains([]string{"codex", "claude", "gemini", "opencode", "agy", "copilot"}, strings.ToLower(strings.TrimSuffix(terminalProgram(t), ".exe"))))
}

func (m *Manager) SendInboxInput(ctx context.Context, address string, expected HerdrInboxInput, text string, keys []string) error {
	if expected.PID <= 0 || expected.CreatedMS == 0 {
		return errInboxChanged
	}
	// Herdr can wait up to a minute for a human draft before submitting.
	ctx, cancel := context.WithTimeout(ctx, 75*time.Second)
	defer cancel()
	check, stop := context.WithTimeout(ctx, 5*time.Second)
	c, current, err := m.inboxTerminal(check, address, expected.HerdrInstance)
	stop()
	if err != nil {
		return err
	}
	if strings.TrimSpace(current.Labels["wuwei_group"]) != expected.GroupID ||
		strings.TrimSpace(current.Labels["wuwei_vault"]) != expected.Vault || current.Turn != expected.Turn {
		return errInboxChanged
	}
	state, message, kind := herdrStatus(current.Status)
	samePrompt := state == expected.Status && kind == expected.Kind && message == expected.Message
	// terminal.send preserves the text and submits with Enter. Herdr refuses
	// blocked prompts by default. Only answer a verified free-text question,
	// never type a chat message through a permission or login prompt.
	guarded := func(status string) bool {
		return slices.Contains([]string{"blocked", "permission", "question", "waiting", "attention"}, status)
	}
	if (guarded(state) || guarded(expected.Status)) && !samePrompt {
		return errInboxChanged
	}
	if len(keys) == 0 && strings.TrimSpace(text) != "" && !strings.ContainsRune(text, 0) {
		return c.sendTerminal(ctx, address, text, state == "blocked" && kind == "question")
	}
	if text != "" || state != expected.Status {
		return errInboxChanged
	}
	if len(keys) == 1 {
		switch keys[0] {
		case "enter", "esc", "ctrl+c", "alt+m":
			return c.sendKeys(ctx, address, keys)
		case "tab", "up", "down", "left", "right", "space", "backspace", "ctrl+d", "ctrl+z":
			if !guarded(state) && state != "auth" && state != "needs_login" && inboxAgentProgram(current) == "" {
				return c.sendKeys(ctx, address, keys)
			}
		}
	}
	if len(keys) == 2 && (keys[0] == "y" || keys[0] == "n") && keys[1] == "enter" && samePrompt &&
		kind != "auth" && guarded(state) {
		return c.sendKeys(ctx, address, keys)
	}
	return errors.New("无效的终端输入")
}

// Observe on an independent read-only channel. Closing the HTTP stream
// detaches only this viewer, leaving any desktop observer untouched.
func (m *Manager) WatchInboxTerminal(ctx context.Context, address string, id HerdrInstance) (<-chan HerdrFrame, error) {
	open, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	c, _, err := m.inboxTerminal(open, address, id)
	if err != nil {
		return nil, err
	}
	if remote, ok := c.(*wsTerminal); ok {
		return remote.watch(ctx, open, address, nil, nil)
	}
	st, err := c.(*herdrRPC).attachTerminal(open, address, 0, 0, 300, true)
	if err != nil {
		return nil, err
	}
	if !id.matches(address, st.Terminal()) {
		st.Close()
		return nil, errInboxChanged
	}
	w := &herdrObserver{ctx: ctx, frames: make(chan HerdrFrame, herdrObserverBuffer)}
	go func() {
		defer close(w.frames)
		w.relay(st, nil)
	}()
	return w.frames, nil
}
