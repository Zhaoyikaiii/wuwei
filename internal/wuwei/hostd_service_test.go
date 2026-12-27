package wuwei

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"wuwei.local/app/internal/acp"
)

func TestHostdWSBatchProgress(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	first := dialTestHost(t, h, "a")
	second := dialTestHost(t, h, "b")
	r, _ := publishTestHostd(t, h, "1.0.2", "linux", "x86_64", []byte("release"))
	req := UpgradeRequest{}
	for _, m := range h.mcpStatus().Clients {
		req.Devices = append(req.Devices, UpgradeTarget{m.Name, m.ConnectedMS, r.Version, r.SHA256})
	}
	if len(req.Devices) != 2 {
		t.Fatal(req)
	}
	if _, err := h.startUpgrade(req); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	read := func(c *websocket.Conn) uint64 {
		var f acp.WSFrame
		if err := wsjson.Read(ctx, c, &f); err != nil || f.Method != "host.upgrade" {
			t.Fatal(f, err)
		}
		return f.ID
	}
	wait := func(name, status string, pct int) {
		t.Helper()
		for ctx.Err() == nil {
			u := h.mcpStatus().Upgrades[name]
			if u.Status == status && u.Percent == pct {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatal(name, status, pct, h.mcpStatus().Upgrades)
	}
	id := read(first)
	wait("b", "queued", 0)
	if _, err := h.service(ctx, ServiceRequest{Name: "b", ConnectedMS: req.Devices[1].ConnectedMS, Action: "restart"}); err == nil {
		t.Fatal("restart bypassed queue")
	}
	send := func(c *websocket.Conn, f acp.WSFrame) {
		f.Version = 1
		if err := wsjson.Write(ctx, c, f); err != nil {
			t.Fatal(err)
		}
	}
	for i, p := range []int{45, 10, 150, 100} {
		data, _ := json.Marshal(map[string]int{"percent": p})
		send(first, acp.WSFrame{Type: "stream_chunk", ID: id, Seq: uint64(i + 1), Data: data})
		if i == 0 {
			wait("a", "downloading", 45)
		}
	}
	wait("a", "verifying", 100)
	send(first, acp.WSFrame{Type: "res", ID: id, OK: new(false), Error: "verification failed"})
	wait("a", "failed", 100)
	id = read(second)
	data, _ := json.Marshal(map[string]string{"version": r.Version})
	send(second, acp.WSFrame{Type: "res", ID: id, OK: new(true), Data: data})
	wait("b", "restarting", 0)
	second.CloseNow()
	dialTestVersion(t, h, "b", r.Version)
	wait("b", "updated", 100)
}
