package wuwei

import (
	"bytes"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket/wsjson"
	"wuwei.local/app/internal/acp"
)

func monitorFixture() (*hostdMonitor, acp.DeviceSnapshot) {
	h := &libraryHost{}
	h.startMonitor()
	return &h.monitor, acp.DeviceSnapshot{
		Devices: []acp.DeviceProfile{{DeviceID: "id", Name: "desk"}},
		Clients: []acp.HerdrMachine{{DeviceID: "id", Name: "desk"}},
	}
}

func TestHostdMonitorOfflineTransitions(t *testing.T) {
	m, s := monitorFixture()
	now := time.Unix(1700000000, 0)
	live := s.Clients
	observe := func(seconds int, online bool, want int) {
		t.Helper()
		now = now.Add(time.Duration(seconds) * time.Second)
		s.Clients = nil
		if online {
			s.Clients = live
		}
		if alerts, _ := m.observe(now, s); len(alerts) != 0 || len(m.events) != want {
			t.Fatalf("at %v: alerts %v events %v", now, alerts, m.events)
		}
	}
	// Neither persisted history nor an unpaired client with the same name
	// establishes a connection for the current device.
	s.Offline = []acp.HerdrMachine{{DeviceID: "id", Name: "desk", LastSeenMS: 1}}
	s.Clients = []acp.HerdrMachine{{Name: "desk", Metrics: &acp.HostMetrics{SampleMS: now.UnixMilli(), CPU: 100}}}
	m.observe(now, s)
	observe(100, false, 0)
	observe(100, false, 0)
	observe(1, true, 0)
	observe(1, false, 0)
	observe(59, false, 0)
	observe(0, true, 0)
	observe(1, false, 0)
	observe(59, false, 0)
	observe(1, false, 1)
	observe(90, false, 1)
	observe(0, true, 2)
	observe(10, true, 2)
	a, b := m.events[0], m.events[1]
	if a.Kind != "offline" || a.Recovered || a.Value != 60 || b.Kind != "offline" || !b.Recovered || b.Value != 150 || a.ID == b.ID {
		t.Fatal(m.events)
	}
	s.Devices[0].Disabled = true
	observe(1, false, 2)
	observe(120, false, 2)
	observe(1, true, 2)
	s.Devices[0].Disabled = false
	observe(120, false, 2)
	observe(120, false, 2)
	s.Devices[0].DeviceID = "replacement"
	observe(120, false, 0)
}

func TestHostdMonitorResourceTransitions(t *testing.T) {
	m, s := monitorFixture()
	now := time.Unix(1700000000, 0)
	q := &acp.CollectorStats{Outbox: true, Pending: 6144, Dropped: 10}
	p := &acp.HostMetrics{
		SampleMS: now.UnixMilli(), Uptime: 100, CPU: 90, MemoryUsed: 90, MemoryTotal: 100,
		DiskFree: 5, DiskTotal: 100, Collector: q,
	}
	s.Clients[0].Metrics = p
	observe := func(want int, kinds ...string) {
		t.Helper()
		alerts, _ := m.observe(now, s)
		got := []string{}
		for _, a := range alerts["id"] {
			got = append(got, a.Kind)
		}
		if !slices.Equal(got, kinds) || len(m.events) != want {
			t.Fatalf("live %v, changes %v", alerts, m.events)
		}
	}
	observe(4, "cpu", "memory", "disk", "pending")
	observe(4, "cpu", "memory", "disk", "pending")
	// Stale, missing and incomplete samples cannot establish recovery.
	p.CPU, p.MemoryUsed, p.DiskTotal, p.Collector = 0, 0, 0, nil
	now = now.Add(36 * time.Second)
	observe(4)
	s.Clients[0].Metrics = nil
	observe(4)
	s.Clients[0].Metrics = p
	p.SampleMS = now.UnixMilli()
	observe(6)
	p.Collector, q.Outbox, q.Pending, q.Dropped = q, false, 0, 0
	observe(6)
	now = now.Add(4 * time.Second)
	p.SampleMS, p.Uptime, p.DiskTotal, p.DiskFree = now.UnixMilli(), 140, 100, 80
	q.Outbox, q.Dropped = true, 13
	observe(9, "dropped")
	observe(9, "dropped")
	for i, kind := range []string{"cpu", "memory", "disk", "pending"} {
		if start, end := m.events[i], m.events[i+4]; start.Kind != kind || start.Recovered || end.Kind != kind || !end.Recovered {
			t.Fatal(m.events)
		}
	}
	if e := m.events[8]; e.Value != 3 || e.Recovered || e.Kind != "dropped" {
		t.Fatal(e)
	}
	next := func(seconds, uptime, dropped uint64) {
		now = now.Add(time.Duration(seconds) * time.Second)
		p.SampleMS, p.Uptime, q.Dropped = now.UnixMilli(), uptime, dropped
	}
	next(10, 150, 13)
	observe(9)
	next(10, 2, 100) // Restart.
	observe(9)
	next(60, 3, 200) // Restart across a gap.
	observe(9)
	next(10, 13, 201)
	observe(10, "dropped")
	if e := m.events[9]; e.Value != 1 || e.Recovered {
		t.Fatal(e)
	}
}

func TestHostdMonitorRulesRebase(t *testing.T) {
	m, s := monitorFixture()
	now := time.Unix(1700000000, 0)
	p := &acp.HostMetrics{SampleMS: now.UnixMilli(), CPU: 95, MemoryTotal: 100, MemoryUsed: 99}
	s.Clients[0].Metrics = p
	m.observe(now, s)
	r := m.rules
	r.CPU, r.Memory = 99, 95
	m.setRules(r)
	if alerts, changed := m.observe(now, s); changed || len(m.events) != 2 || len(alerts["id"]) != 1 || alerts["id"][0].Kind != "memory" {
		t.Fatal(alerts, m.events)
	}
	r.CPU = 80
	m.setRules(r)
	m.observe(now, s)
	if len(m.events) != 3 || m.events[2].Kind != "cpu" || m.events[2].Recovered {
		t.Fatal(m.events)
	}
	now = now.Add(time.Second)
	p.SampleMS, p.CPU = now.UnixMilli(), 75
	m.observe(now, s)
	if len(m.events) != 4 || m.events[3].Kind != "cpu" || !m.events[3].Recovered || m.events[3].Value != 75 {
		t.Fatal(m.events)
	}
}

func TestHostdMonitorBoundedPrivateEvents(t *testing.T) {
	m, s := monitorFixture()
	now := time.Unix(1700000000, 0)
	s.Devices[0].Label = "sensitive"
	p := &acp.HostMetrics{Activity: &acp.AgentActivity{Details: true, Processes: []acp.AgentProcess{{Project: "sensitive"}}}}
	s.Clients[0].Metrics = p
	for i := 0; i < 120; i++ {
		now = now.Add(time.Second)
		p.SampleMS, p.CPU = now.UnixMilli(), float64((i+1)%2)*100
		m.observe(now, s)
	}
	status := m.status()
	data, err := json.Marshal(status)
	if err != nil || bytes.Contains(data, []byte("sensitive")) || len(status.Events) != 100 {
		t.Fatalf("len %d, encoding error %v", len(status.Events), err)
	}
	seen := map[string]bool{}
	for i, e := range status.Events {
		if e.DeviceID != "id" || e.ID == "" || seen[e.ID] || e.TimeMS != now.UnixMilli()-int64(i)*1000 {
			t.Fatal(i, e)
		}
		seen[e.ID] = true
	}
	status.Events[0].ID = ""
	if m.status().Events[0].ID == "" {
		t.Fatal("shared event backing array")
	}
}

func TestHostdMonitorTicker(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := &libraryHost{ctx: t.Context()}
		h.startMonitor()
		defer h.stopMonitor()
		done := h.monitor.done
		h.startMonitor()
		synctest.Wait()
		if done == nil || h.monitor.done != done {
			t.Fatal("expected a single worker")
		}
		// Each tick reevaluates the hub and removes revoked devices.
		h.monitor.mu.Lock()
		h.monitor.devices["revoked"] = &monitoredDevice{}
		h.monitor.mu.Unlock()
		count := func() int {
			h.monitor.mu.Lock()
			defer h.monitor.mu.Unlock()
			return len(h.monitor.devices)
		}
		time.Sleep(9 * time.Second)
		synctest.Wait()
		if count() != 1 {
			t.Fatal("unexpected early poll")
		}
		time.Sleep(time.Second)
		synctest.Wait()
		if count() != 0 {
			t.Fatal("no background poll")
		}
		h.stopMonitor()
		select {
		case <-done:
		default:
			t.Fatal("background worker still running")
		}
	})
}

func TestHostdMonitorRuleStorage(t *testing.T) {
	dir := t.TempDir()
	l := &Library{host: libraryHost{data: dir}}
	h := &l.host
	defer h.hostdHub.CloseEvents()
	if s := MCPStatus(l); s.Monitor.Warning || s.Monitor.Rules != defaultMonitorRules() || h.monitor.done != nil {
		t.Fatal(s.Monitor)
	}
	valid := MonitorRules{CPU: 80.5, Memory: 100, Disk: 2, Pending: 8192, OfflineSec: 86400}
	for _, invalid := range []MonitorRules{
		{}, {0, 80, 5, 200, 60}, {math.NaN(), 80, 5, 200, 60}, {90, 101, 5, 200, 60}, {90, 80, math.Inf(1), 200, 60}, {90, 80, -1, 200, 60},
		{90, 80, 5, 0, 60}, {90, 80, 5, 8193, 60}, {90, 80, 5, 200, 9}, {90, 80, 5, 200, 86401},
	} {
		if _, err := SetMonitorRules(l, invalid); err == nil {
			t.Fatal("accepted", invalid)
		}
	}
	if s, err := SetMonitorRules(l, valid); err != nil || s.Monitor.Warning || s.Monitor.Rules != valid {
		t.Fatal(s.Monitor, err)
	}
	path := filepath.Join(dir, monitorFile)
	if fi, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && fi.Mode().Perm() != 0600 {
		t.Fatal("file permission", fi, err)
	}
	if got, err := readMonitorRules(dir); err != nil || got != valid {
		t.Fatal(got, err)
	}
	corrupt := []byte(`{"cpu":50}`)
	if err := os.WriteFile(path, corrupt, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := SetMonitorRules(l, defaultMonitorRules()); err == nil {
		t.Fatal("corrupt config overwritten")
	}
	if s := MCPStatus(l); !s.Monitor.Warning || s.Monitor.Rules != valid {
		t.Fatal(s.Monitor)
	}
	if b, err := os.ReadFile(path); err != nil || !bytes.Equal(corrupt, b) {
		t.Fatal(string(b), err)
	}
	reloaded := &libraryHost{data: dir}
	defer reloaded.hostdHub.CloseEvents()
	if s := reloaded.mcpStatus(); !s.Monitor.Warning || s.Monitor.Rules != defaultMonitorRules() {
		t.Fatal(s.Monitor)
	}
	memory := &Library{}
	if s, err := SetMonitorRules(memory, valid); err != nil || s.Monitor.Rules != valid || memory.host.monitor.done != nil {
		t.Fatal(s.Monitor, err)
	}
}

func TestHostdMonitorConcurrentSnapshots(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	conn := dialTestHost(t, h, "desk")
	id := waitForDevice(t, h, true).DeviceID
	sample := json.RawMessage(`{"cpu":99,"cores":4,"memory_used":1,"memory_total":100,"agents":{"codex":{},"claude":{},"agy":{}}}`)
	if err := wsjson.Write(t.Context(), conn, acp.WSFrame{Version: 1, Type: "event", Method: "host.metrics", Data: sample}); err != nil {
		t.Fatal(err)
	}
	awaitCollector(t, "cpu event", func() bool { return len(h.mcpStatus().Monitor.Events) == 1 })
	first := h.mcpStatus().Monitor.Events[0]
	if first.Kind != "cpu" || first.DeviceID != id {
		t.Fatal(first)
	}
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			r := defaultMonitorRules()
			r.CPU = float64(80 + i)
			if s, err := h.setMonitorRules(r); err != nil || s.Monitor.Rules != r {
				t.Error(s.Monitor, err)
			}
		})
		wg.Go(func() {
			for range 10 {
				s := h.mcpStatus()
				if len(s.Monitor.Events) != 1 || s.Monitor.Events[0] != first {
					t.Error(s.Monitor)
					return
				}
				s.Monitor.Events[0].ID = ""
			}
		})
	}
	wg.Wait()
	if got, err := readMonitorRules(h.data); err != nil || got != h.monitorRules() {
		t.Fatal(got, err)
	}
}
