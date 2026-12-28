package wuwei

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"testing"
	"time"

	"github.com/coder/websocket/wsjson"
	"wuwei.local/app/internal/acp"
)

func TestHostdMetricAlerts(t *testing.T) {
	rules := defaultMonitorRules()
	p := acp.MetricPoint{TimeMS: 123, CPU: 90, MemoryUsed: 9, MemoryTotal: 10, DiskFree: 1, DiskTotal: 20, Outbox: true, Pending: 6144, Dropped: 3}
	want := []MetricAlert{{"cpu", 123, 90}, {"memory", 123, 90}, {"disk", 123, 5}, {"pending", 123, 6144}}
	if got := rules.recentAlerts([]acp.MetricPoint{p}); !slices.Equal(got, want) {
		t.Fatal(got)
	}
	for _, m := range []acp.MetricPoint{{}, {CPU: 89.99, MemoryUsed: 89, MemoryTotal: 100, DiskFree: 6, DiskTotal: 100, Outbox: true, Pending: 6143}, {Pending: 8192, Dropped: 1}} {
		if a := rules.recentAlerts([]acp.MetricPoint{m}); len(a) != 0 {
			t.Fatal("unexpected alert", a)
		}
	}
	stale := &acp.HostMetrics{CPU: 99, SampleMS: time.Now().Add(-time.Minute).UnixMilli()}
	monitor := hostdMonitor{rules: rules, devices: make(map[string]*monitoredDevice)}
	devices := acp.DeviceSnapshot{
		Devices: []acp.DeviceProfile{{DeviceID: "old"}, {DeviceID: "offline"}},
		Clients: []acp.HerdrMachine{{DeviceID: "old", Metrics: stale}, {DeviceID: "offline"}, {Metrics: &acp.HostMetrics{CPU: 99, SampleMS: time.Now().UnixMilli()}}},
	}
	if got, _ := monitor.observe(time.Now(), devices); len(got) > 0 {
		t.Fatal(got)
	}
	got := rules.recentAlerts([]acp.MetricPoint{
		{TimeMS: 60000, Uptime: 50, CPU: 98, Outbox: true, Dropped: 50},
		{TimeMS: 120000, Uptime: 110, CPU: 95, Outbox: true, Dropped: 52},
		{TimeMS: 150000, Uptime: 140, Dropped: 0, Pending: 8192},
		{TimeMS: 180000, Uptime: 170, Outbox: true, Dropped: 52},
		{TimeMS: 240000, Uptime: 10, Outbox: true, Dropped: 100},
		{TimeMS: 600000, Uptime: 15, Outbox: true, Dropped: 120, Pending: 8192},
	})
	if !slices.Equal(got, []MetricAlert{{"pending", 600000, 8192}, {"cpu", 120000, 95}, {"dropped", 120000, 2}}) {
		t.Fatal(got)
	}
}

func TestHostdWSMetricHistoryHTTP(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	c := dialTestHost(t, h, "desk")
	id := waitForDevice(t, h, true).DeviceID
	m := acp.HostMetrics{Cores: 4, CPU: 91, MemoryUsed: 50, MemoryTotal: 100, Agents: map[string]acp.AgentStats{
		"codex": {Running: 2}, "claude": {}, "agy": {},
	}}
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := wsjson.Write(t.Context(), c, acp.WSFrame{Version: 1, Type: "event", Method: "host.metrics", Data: raw}); err != nil {
		t.Fatal(err)
	}
	awaitCollector(t, "live alert", func() bool {
		s := h.mcpStatus()
		a := s.MetricAlerts[id]
		return s.MetricHistory && len(a) == 1 && a[0].Kind == "cpu" && a[0].Value == 91
	})
	c.CloseNow()
	waitForDevice(t, h, false)
	if len(h.mcpStatus().MetricAlerts) != 0 {
		t.Fatal("offline live alerts")
	}
	handler := h.handler("4317", "")
	read := func(key string, want int) DeviceMetrics {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:4317/api/hostd/metrics?device_id="+url.QueryEscape(key), nil))
		var report DeviceMetrics
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" || want == http.StatusOK && json.Unmarshal(w.Body.Bytes(), &report) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		return report
	}
	read("", 404)
	read("desk", 404)
	report := read(id, 200)
	if report.DeviceID != id || len(report.Points) != 1 || report.Points[0].Agents != 2 || report.AsOfMS < report.Points[0].TimeMS || len(report.Alerts) != 1 || report.Alerts[0].Value != 91 {
		t.Fatal(report)
	}
	if _, err := h.updateDevice(DeviceRequest{DeviceID: id, Action: "revoke"}); err != nil {
		t.Fatal(err)
	}
	read(id, 404)
}
