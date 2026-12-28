package acp

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// Bind to the selected peer before any prompt is queued. A disconnected
// device cannot be substituted with a local CLI or a new device of the same name.
func (h *WSHub) BotRunner(machine, provider, model string, cfg Config) (func(context.Context, string, func(string)) (string, error), error) {
	if machine == "local" {
		// Bot configuration is independent of interactive canvas command overrides.
		cfg.Providers = nil
		return func(ctx context.Context, prompt string, delta func(string)) (string, error) {
			return RunTextStream(ctx, cfg, "herdr:"+provider, model, prompt, delta)
		}, nil
	}
	peer := h.executionPeer(machine)
	if peer == nil {
		return nil, errWSOffline
	}
	rules, err := cfg.launchRules("", "", "", "", provider)
	if err != nil {
		return nil, err
	}
	return func(ctx context.Context, prompt string, delta func(string)) (string, error) {
		ctx, cancel := context.WithTimeout(ctx, 610*time.Second)
		defer cancel()
		raw, err := peer.call(ctx, "host.bot", map[string]string{"provider": provider, "model": model, "prompt": prompt, "rules": rules})
		if err != nil {
			return "", err
		}
		var reply struct {
			Text string `json:"text"`
		}
		if err := json.Unmarshal(raw, &reply); err != nil {
			return "", err
		}
		text := strings.TrimSpace(StripTerminalANSI(reply.Text))
		if text == "" {
			return "", errors.New("目标机器上的智能体没有返回内容")
		}
		if delta != nil {
			delta(text)
		}
		return text, nil
	}, nil
}
