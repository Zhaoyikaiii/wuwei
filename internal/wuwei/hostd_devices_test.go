package wuwei

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"wuwei.local/app/internal/acp"
)

func waitForDevice(t *testing.T, h *libraryHost, online bool) acp.HerdrMachine {
	t.Helper()
	for start := time.Now(); time.Since(start) < 3*time.Second; time.Sleep(5 * time.Millisecond) {
		s := h.mcpStatus()
		if online && len(s.Clients) == 1 && len(s.Offline) == 0 && s.Clients[0].LatencyMS > 0 {
			return s.Clients[0]
		}
		if !online && len(s.Clients) == 0 && len(s.Offline) == 1 {
			return s.Offline[0]
		}
	}
	t.Fatal("unexpected device state", h.mcpStatus())
	return acp.HerdrMachine{}
}

func TestHostdWSDeviceHistory(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	conn := dialTestHost(t, h, "desk")
	live := waitForDevice(t, h, true)
	if live.HostdVersion != "0.1.0" || live.Version != "test" || live.ConnectedMS <= 0 || live.LastSeenMS < live.ConnectedMS || h.mcpStatus().BundledVersion == "" {
		t.Fatal(live)
	}
	if _, err := h.updateDevice(DeviceRequest{Action: "forget", Name: "desk", LastSeenMS: live.LastSeenMS}); !errors.Is(err, acp.ErrDeviceChanged) {
		t.Fatal(err)
	}
	if _, err := h.updateDevice(DeviceRequest{Action: "version", Version: "v1.2.3-rc.1"}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(h.data, "hostd-devices.json")
	fi, err := os.Stat(path)
	if err != nil || runtime.GOOS != "windows" && fi.Mode().Perm() != 0600 {
		t.Fatal("permissions", err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{testCredential(t, h, "desk"), "mcp_port", "connected_ms", "latency_ms", "token", "session"} {
		if bytes.Contains(raw, []byte(key)) {
			t.Fatal("unexpected persistent field", key)
		}
	}
	// An abrupt restart must not turn recorded history into a routable peer.
	restarted := &libraryHost{ctx: t.Context(), data: h.data}
	history := waitForDevice(t, restarted, false)
	if history.LastSeenMS != live.LastSeenMS || history.State != "disconnected" || history.HostdVersion != live.HostdVersion || history.MCPPort != 0 || history.ConnectedMS != 0 || history.LatencyMS != 0 || restarted.mcpStatus().TargetVersion != "1.2.3-rc.1" {
		t.Fatal(history)
	}
	if restarted.hostdHub.Online("desk") || restarted.hostdHub.HasPeers() || len(restarted.hostdHub.Machines()) != 0 {
		t.Fatal("history became active")
	}
	if _, _, err := restarted.hostdHub.Files("desk"); err == nil {
		t.Fatal("routed to historical client")
	}
	conn.CloseNow()
	old := waitForDevice(t, h, false)
	if old.LastSeenMS != live.LastSeenMS {
		t.Fatal("disconnect advanced last response time")
	}
	newConn := dialTestHost(t, h, "desk")
	_ = dialTestHost(t, h, "desk")
	newConn.CloseNow()
	current := waitForDevice(t, h, true)
	if current.Name != "desk" || current.ConnectedMS < live.ConnectedMS {
		t.Fatal(current)
	}
	if _, err := h.updateDevice(DeviceRequest{Action: "forget", Name: old.Name, LastSeenMS: old.LastSeenMS}); !errors.Is(err, acp.ErrDeviceChanged) {
		t.Fatal("removed reconnected client", err)
	}
}

func TestHostdWSDeviceHTTP(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	c := dialTestHost(t, h, "laptop")
	waitForDevice(t, h, true)
	c.CloseNow()
	m := waitForDevice(t, h, false)
	handler := h.handler("4317", "")
	post := func(body string, want int) MCPStatusSnapshot {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:4317/api/hostd/devices", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Wuwei-Request", "1")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		var s MCPStatusSnapshot
		if w.Code != want || want == 200 && json.Unmarshal(w.Body.Bytes(), &s) != nil {
			t.Fatal(body, w.Code, w.Body.String())
		}
		return s
	}
	for _, bad := range []string{`{"action":"forget","name":"laptop"}`, `{"action":"version","version":"v1.2"}`, `{"action":"version","version":"1.0.0","name":"x"}`, `{"action":"version","version":"1.2.3","execute":true}`, `{"action":"upgrade"}`} {
		post(bad, 400)
	}
	post(`{"action":"forget","name":"laptop","last_seen_ms":1}`, 409)
	s := post(`{"action":"version","version":"1.0.0"}`, 200)
	if len(s.Offline) != 1 || s.TargetVersion != "1.0.0" {
		t.Fatal(s)
	}
	body, _ := json.Marshal(DeviceRequest{Action: "forget", Name: m.Name, LastSeenMS: m.LastSeenMS})
	if s = post(string(body), 200); len(s.Offline) != 0 || s.TargetVersion != "1.0.0" {
		t.Fatal(s)
	}
	post(string(body), 409)
	post(`{"action":"version","version":""}`, 200)
	s = (&libraryHost{ctx: t.Context(), data: h.data}).mcpStatus()
	if s.DeviceWarning || s.TargetVersion != "" || len(s.Offline) != 0 || s.Clients == nil {
		t.Fatal(s)
	}
}

func TestHostdWSDeviceUnreadable(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	path := filepath.Join(h.data, "hostd-devices.json")
	if err := os.WriteFile(path, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	c := dialTestHost(t, h, "laptop")
	waitForDevice(t, h, true)
	if !h.mcpStatus().DeviceWarning {
		t.Fatal("no warning")
	}
	c.CloseNow()
	m := waitForDevice(t, h, false)
	for _, req := range []DeviceRequest{{Action: "version", Version: "2.0.0"}, {Action: "forget", Name: m.Name, LastSeenMS: m.LastSeenMS}} {
		if _, err := h.updateDevice(req); err == nil {
			t.Fatal(req)
		}
	}
	b, err := os.ReadFile(path)
	if err != nil || string(b) != "{" || h.mcpStatus().TargetVersion != "" || len(h.mcpStatus().Offline) != 1 {
		t.Fatal("lost history", err)
	}
}
