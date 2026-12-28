package wuwei

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket/wsjson"
	"wuwei.local/app/internal/acp"
)

func TestHostdWSMonitorObservesConnectionsWithoutStatusPage(t *testing.T) {
	l := NewLibrary(t.Context(), t.TempDir(), "")
	t.Cleanup(func() { CloseLibrary(l) })
	h := &l.host
	conn := dialTestHost(t, h, "brief")
	id := h.hostdHub.DeviceSnapshot().Clients[0].DeviceID
	// Neither opening the status page nor waiting for the ten-second tick
	// should be necessary to start tracking a short-lived connection.
	observed := func(online bool) {
		t.Helper()
		for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
			h.monitor.mu.Lock()
			d := h.monitor.devices[id]
			ok := d != nil && d.disconnected.IsZero() == online
			h.monitor.mu.Unlock()
			if ok {
				return
			}
		}
		t.Fatalf("monitor missed lifecycle change (online=%v)", online)
	}
	observed(true)
	conn.CloseNow()
	observed(false)
}

func TestHostdWSMonitorRulesAndVaultLifetime(t *testing.T) {
	l := NewLibrary(t.Context(), t.TempDir(), "")
	t.Cleanup(func() { CloseLibrary(l) })
	h := &l.host
	conn := dialTestHost(t, h, "desk")
	id := waitForDevice(t, h, true).DeviceID
	handler := h.handler("4317", "")
	post := func(body string, want int) MCPStatusSnapshot {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:4317/api/hostd/monitor", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Wuwei-Request", "1")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		var s MCPStatusSnapshot
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" || want == 200 && json.Unmarshal(w.Body.Bytes(), &s) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		return s
	}
	post(`{"cpu":80,"memory":85,"disk":10,"pending":4096,"offline_sec":30,"debug":true}`, 400)
	post(`{"cpu":80,"memory":85,"disk":10,"pending":0,"offline_sec":30}`, 400)
	s := post(`{"cpu":80,"memory":85,"disk":10,"pending":4096,"offline_sec":30}`, 200)
	if s.Monitor == nil || s.Monitor.Rules.CPU != 80 || s.AsOfMS <= 0 {
		t.Fatal(s.Monitor)
	}
	CloseFolder(l)
	sample := json.RawMessage(`{"cpu":81,"cores":4,"memory_used":10,"memory_total":100,"agents":{"codex":{},"claude":{},"agy":{}}}`)
	if err := wsjson.Write(t.Context(), conn, acp.WSFrame{Version: 1, Type: "event", Method: "host.metrics", Data: sample}); err != nil {
		t.Fatal(err)
	}
	awaitCollector(t, "configured alerts after closing folder", func() bool {
		s := MCPStatus(l)
		return len(s.MetricAlerts[id]) == 1 && s.MetricAlerts[id][0].Kind == "cpu"
	})
	report, err := HostdMetrics(t.Context(), l, id)
	if err != nil || len(report.Points) != 1 || len(report.Alerts) != 1 || report.Alerts[0].Kind != "cpu" {
		t.Fatal(report, err)
	}
}
