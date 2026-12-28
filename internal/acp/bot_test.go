package acp

import (
	"encoding/json"
	"testing"
)

func TestMachineBotUsesSelectedPeer(t *testing.T) {
	hub := eventHub(t, t.TempDir())
	if _, err := hub.BotRunner("box", "codex", "", Config{}); err == nil {
		t.Fatal("offline machine should not use this host")
	}
	key := pairEventDevice(t, hub, "box")
	box := dialEventClient(t, hub, key)
	run, err := hub.BotRunner("box", "claude", "sonnet", Config{})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	var text string
	go func() {
		_, err := run(t.Context(), "check status", func(s string) { text += s })
		done <- err
	}()
	frame := box.read()
	var params map[string]string
	if frame.Method != "host.bot" || json.Unmarshal(frame.Params, &params) != nil || params["provider"] != "claude" || params["model"] != "sonnet" || params["prompt"] != "check status" || len(params) != 4 {
		t.Fatal(frame, params)
	}
	box.write(WSFrame{Type: "res", ID: frame.ID, OK: new(true), Data: json.RawMessage(`{"text":"**ready**"}`)})
	if err := <-done; err != nil || text != "**ready**" {
		t.Fatal(err, text)
	}
	box.close()
	dialEventClient(t, hub, key)
	if _, err := run(t.Context(), "queued prompt", nil); err == nil {
		t.Fatal("a queued prompt was delivered to a different connection")
	}
}
