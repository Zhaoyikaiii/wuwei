package acp

import (
	"context"
	"errors"
	"os"
	"strings"
	"time"
)

// RunText collects one reply without sharing an interactive session, its event
// stream, or vault MCP credentials. Only the supplied prompt contains context.
func RunText(ctx context.Context, cfg Config, provider, model, prompt string) (string, error) {
	return RunTextStream(ctx, cfg, provider, model, prompt, nil)
}

// RunTextStream forwards only assistant text, never reasoning, tools or permissions.
// Herdr machine.exec supplies a single chunk, ACP may supply many.
func RunTextStream(ctx context.Context, cfg Config, provider, model, prompt string, onDelta func(string)) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if !IsValidProvider(provider) {
		return "", errors.New("请选择 ACP 或 Herdr 智能体")
	}
	dir, err := os.MkdirTemp("", "wuwei-text-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(ctx, 11*time.Minute)
	events := make(chan Event, 16)
	m := NewManager(Options{
		Config:    func() Config { return cfg },
		MCPTarget: func() (string, string, string, error) { return "", dir, "", nil },
		Emit: func(ev Event) {
			select {
			case events <- ev:
			case <-ctx.Done():
			}
		},
	})
	m.textOnly = true
	defer m.Retire()
	defer cancel() // unblock event producers before retiring sessions
	req := PromptRequest{
		CardID: "text", Provider: provider, Model: model, Text: prompt,
		Policy: string(PolicyAsk), HerdrText: strings.HasPrefix(provider, "herdr:"),
	}
	if err := m.Prompt(ctx, req); err != nil {
		return "", err
	}
	return m.collectText(ctx, events, onDelta)
}

func (m *Manager) collectText(ctx context.Context, events <-chan Event, onDelta func(string)) (string, error) {
	var output strings.Builder
	for {
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case ev := <-events:
			switch ev.Type {
			case "permission":
				if err := m.RespondPermission(ev.Permission.RequestID, ""); err != nil {
					return "", err
				}
			case "error":
				return "", errors.New(ev.Error)
			case "status":
				if ev.Status == "disconnected" {
					return "", errors.New("ACP 智能体已断开连接")
				}
			case "message_chunk":
				if output.Len()+len(ev.Text) > 2<<20 {
					return "", errors.New("智能体回复过长，请缩小任务范围")
				}
				output.WriteString(ev.Text)
				if onDelta != nil {
					onDelta(ev.Text)
				}
			case "turn_done":
				if ev.StopReason != "end_turn" || strings.TrimSpace(output.String()) == "" {
					return "", errors.New("ACP 智能体未返回完整文本")
				}
				return output.String(), nil
			}
		}
	}
}
