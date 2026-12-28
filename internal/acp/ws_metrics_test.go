package acp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func metricSample(t *testing.T, cpu float64, activity any, padding int) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(map[string]any{
		"sample_ms": 1, "cpu": cpu, "cores": 4, "memory_used": 123, "memory_total": 4096, "disk_free": 2, "disk_total": 10, "uptime": 321,
		"agents":    map[string]AgentStats{"codex": {Running: 1}, "claude": {}, "agy": {}},
		"collector": CollectorStats{Herdr: true, MCP: true, MCPPort: new(uint16(1234)), Outbox: true, Pending: 42, Dropped: 7},
		"activity":  activity, "device_id": "forged", "extra": strings.Repeat("z", padding),
	})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func (c *eventClient) sample(data json.RawMessage) {
	c.t.Helper()
	c.write(WSFrame{Type: "event", Method: "host.metrics", Data: data})
	c.write(WSFrame{Type: "ping"})
	if f := c.read(); f.Type != "pong" {
		c.t.Fatal("ping blocked", f.Type)
	}
}

func testActivity(details bool) AgentActivity {
	return AgentActivity{
		Details: details, Omitted: 2,
		Processes: []AgentProcess{
			{Kind: "codex", PID: 99123, StartedSec: 1212, UptimeSec: 90, CPU: 1.5, Memory: 22, Terminal: "t9", Project: "项目 private-marker", Repo: "private-repo", GroupID: "test_group"},
			{Kind: "gemini", PID: 99124, StartedSec: 1414, Memory: 30},
		},
		Usage: []AgentUsage{{Terminal: "t9", Kind: "codex", Tokens: new(uint64(0)), Model: "gpt-5.3-codex", LastTaskMS: new(uint64(0))}},
	}
}

func TestWSMetricsNegotiationAndPrivacy(t *testing.T) {
	h := eventHub(t, t.TempDir())
	d := pairEventDevice(t, h, "lab")
	c := dialEventClient(t, h, d, wsEventV2)
	c.sample(metricSample(t, 1, testActivity(true), 0))
	m := h.Machines()[0].Metrics
	if m == nil || m.Activity != nil {
		t.Fatal("unnegotiated details", m)
	}
	c.sample(metricSample(t, 2, testActivity(true), 4096))
	if h.Machines()[0].Metrics != m {
		t.Fatal("raised legacy limit")
	}
	c.close()

	c = dialEventClient(t, h, d, wsMetricsV2, "host.collect_only")
	c.sample(metricSample(t, 3, testActivity(false), 4096))
	m = h.Machines()[0].Metrics
	if m == nil || m.CPU != 3 || m.Activity == nil || len(m.Activity.Processes) != 2 || !m.Collector.CollectOnly || m.Collector.MCP {
		t.Fatal("v2 sample missing or changed policy", m)
	}
	p := m.Activity.Processes[0]
	if p.Project != "" || p.Repo != "" || p.GroupID != "" || p.Terminal != "t9" || len(m.Activity.Usage) != 0 {
		t.Fatal("non-consenting device exposed details")
	}
	c.sample(metricSample(t, 4, testActivity(true), 4096))
	m = h.Machines()[0].Metrics
	if m.CPU != 4 || m.Activity == nil || len(m.Activity.Usage) != 1 || m.Activity.Processes[0].GroupID != "test_group" || m.Activity.Processes[0].Project != "项目 private-marker" {
		t.Fatal("missing consented fields", m.Activity)
	}
	if u := m.Activity.Usage[0]; u.Tokens == nil || *u.Tokens != 0 || u.LastTaskMS == nil || *u.LastTaskMS != 0 || u.Model != "gpt-5.3-codex" {
		t.Fatal("lost optional zero", u)
	}
	c.sample(metricSample(t, 5, testActivity(true), 96<<10))
	if h.Machines()[0].Metrics != m {
		t.Fatal("accepted oversized v2 frame")
	}
}

func TestWSMetricsMissingReadingsAreNotZero(t *testing.T) {
	for _, v2 := range []bool{false, true} {
		p := &wsPeer{metricsV2: v2}
		now := time.Now()
		raw := metricSample(t, 99, nil, 0)
		first := p.receiveMetrics(now, raw)
		if first == nil || first.Collector.Pending != 42 || first.DiskFree != 2 {
			t.Fatal("missing initial sample")
		}
		for _, key := range []string{"cpu", "memory_used", "disk_free", "pending", "dropped"} {
			var packet map[string]any
			if err := json.Unmarshal(raw, &packet); err != nil {
				t.Fatal(err)
			}
			fields := packet
			if key == "pending" || key == "dropped" {
				fields = packet["collector"].(map[string]any)
			}
			delete(fields, key)
			for range 2 {
				broken, _ := json.Marshal(packet)
				if p.receiveMetrics(now.Add(time.Second), broken) != nil || p.metrics.Load() != first {
					t.Fatalf("missing or null %s replaced sample (v2=%v)", key, v2)
				}
				fields[key] = nil
			}
		}
		zero := HostMetrics{Cores: 1, MemoryTotal: 10, DiskTotal: 10, Agents: first.Agents, Collector: &CollectorStats{Outbox: true}}
		valid, _ := json.Marshal(zero)
		if got := p.receiveMetrics(now.Add(time.Second), valid); got == nil || got.Collector.Pending != 0 || got.CPU != 0 {
			t.Fatal("explicit zeros were rejected")
		}
	}
}

func TestWSMetricsBadActivityDoesNotDiscardBase(t *testing.T) {
	p := &wsPeer{metricsV2: true, machine: HerdrMachine{CollectOnly: true}}
	now := time.Now()
	for _, bad := range []any{"private", 7, []string{"unknown"}, map[string]any{"processes": 123}, map[string]any{"processes": make([]AgentProcess, 65)}} {
		m := p.receiveMetrics(now, metricSample(t, 30, bad, 0))
		if m == nil || m.CPU != 30 || m.SampleMS != now.UnixMilli() || m.Activity != nil || !m.Collector.CollectOnly || m.Collector.MCP {
			t.Fatal("malformed extension poisoned basic sample", m)
		}
	}
	for _, label := range []string{".", "..", " lead", "tail ", "repo/path", "C:\\project", "a\nb", "a🔑", strings.Repeat("汉", 33)} {
		if activityLabel(label) != "" {
			t.Error("accepted invalid label", label)
		}
	}
	activity := testActivity(true)
	a := &activity.Processes[0]
	a.Project, a.Repo, a.GroupID, a.Terminal = "~/private", "repo.git", "bad:group", "other/t1"
	activity.Processes = append(activity.Processes,
		*a,
		AgentProcess{PID: 12, StartedSec: 1, Kind: "invalid"},
		AgentProcess{PID: 13, StartedSec: 1, Kind: "agy", CPU: 101},
		AgentProcess{PID: 14, StartedSec: 1, Kind: "agy", Memory: 4097},
		AgentProcess{PID: 15, Kind: "agy"},
	)
	activity.Usage = append(activity.Usage,
		activity.Usage[0],
		AgentUsage{Kind: "claude", Terminal: "t22", Tokens: new(uint64(maxExactInteger + 1)), Model: "claude-4-opus", LastTaskMS: new(uint64(604_800_001))},
		AgentUsage{Kind: "claude", Terminal: "t23", Tokens: new(uint64(maxExactInteger)), Model: "gpt-5", LastTaskMS: new(uint64(604_800_000))},
		AgentUsage{Kind: "agy", Terminal: "t24", Tokens: new(uint64(15))},
		AgentUsage{Kind: "codex", Terminal: "other/t31", Model: "o3"},
		AgentUsage{Kind: "codex", Terminal: "t32", Model: "codex-../../"},
		AgentUsage{Kind: "codex", Terminal: "t33", Model: "gpt-" + strings.Repeat("a", 61)},
	)
	m := p.receiveMetrics(now, metricSample(t, 31, activity, 0))
	if m == nil || m.Activity == nil || len(m.Activity.Processes) != 2 || len(m.Activity.Usage) != 3 {
		t.Fatal("activity validation", m)
	}
	if got := m.Activity.Processes[0]; got.Project != "" || got.Repo != "repo.git" || got.GroupID != "" || got.Terminal != "" {
		t.Fatal("invalid identifiers", got)
	}
	u, v := m.Activity.Usage[1], m.Activity.Usage[2]
	if u.Model != "claude-4-opus" || u.Tokens != nil || u.LastTaskMS != nil || v.Model != "" || v.Tokens == nil || v.LastTaskMS == nil {
		t.Fatal("invalid usage fields", u, v)
	}
}

func TestWSMetricHistoryIsolationAndRestart(t *testing.T) {
	dir := t.TempDir()
	h := eventHub(t, dir)
	one, two := pairEventDevice(t, h, "desk"), pairEventDevice(t, h, "lab")
	history := func(id string, want int) []MetricPoint {
		t.Helper()
		got, err := h.MetricHistory(t.Context(), id)
		if err != nil || len(got) != want {
			t.Fatal("history", err, got)
		}
		return got
	}
	history(one.DeviceID, 0)
	if _, err := h.MetricHistory(t.Context(), one.Name); !errors.Is(err, ErrDeviceChanged) {
		t.Fatal("allowed device name", err)
	}
	c := dialEventClient(t, h, one, wsMetricsV2, wsEventV2)
	before := time.Now().UnixMilli()
	c.sample(metricSample(t, 10, testActivity(true), 0))
	v := history(one.DeviceID, 1)[0]
	if v.CPU != 10 || v.TimeMS < before || v.TimeMS > time.Now().UnixMilli() || !v.Outbox || v.Pending != 42 || v.Dropped != 7 || v.Uptime != 321 || v.Agents != 4 {
		t.Fatal("wrong aggregate", v)
	}
	c.close()
	c = dialEventClient(t, h, two)
	c.sample(metricSample(t, 20, nil, 0))
	c.close()
	h.CloseEvents()
	path := filepath.Join(dir, "hostd-metrics.sqlite")
	if fi, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && fi.Mode().Perm() != 0600 {
		t.Fatal("history protection", err)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{"private-marker", "private-repo", "test_group", "gpt-5.3-codex", "terminal", "project", "started_sec", `"pid"`, "forged", one.Credential} {
		if bytes.Contains(b, []byte(s)) {
			t.Fatal("private data in metric history", s)
		}
	}
	h = eventHub(t, dir)
	if history(one.DeviceID, 1)[0] != v || history(two.DeviceID, 1)[0].Agents != 1 {
		t.Fatal("history lost on restart")
	}
	if err := h.EditDevice(one.DeviceID, "disable", "", "", ""); err != nil {
		t.Fatal(err)
	}
	history(one.DeviceID, 1)
	if err := h.EditDevice(one.DeviceID, "revoke", "", "", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := h.MetricHistory(t.Context(), one.DeviceID); !errors.Is(err, ErrDeviceChanged) {
		t.Fatal("revoked history visible", err)
	}
	replacement := pairEventDevice(t, h, "desk")
	history(replacement.DeviceID, 0)
	history(two.DeviceID, 1)
	var n int
	if err := h.history.db.QueryRow("SELECT count(*) FROM metric_history WHERE device=?", one.DeviceID).Scan(&n); err != nil || n != 0 {
		t.Fatal("revoked samples retained", n, err)
	}
}

func TestWSMetricHistoryRetentionAndCoalescing(t *testing.T) {
	h := eventHub(t, t.TempDir())
	d := pairEventDevice(t, h, "lab")
	s := &h.history
	// Advance the test clock enough to cross several retention boundaries.
	now := time.Now().Truncate(time.Minute).Add(10 * time.Minute)
	for i := metricMinutes + 5; i >= 0; i-- {
		s.queue(d.DeviceID, MetricPoint{TimeMS: now.Add(-time.Duration(i) * time.Minute).UnixMilli(), MemoryTotal: 10})
	}
	for i := 1; i <= 100; i++ {
		s.queue(d.DeviceID, MetricPoint{TimeMS: now.UnixMilli() + int64(i), MemoryTotal: 10, CPU: float64(i)})
	}
	s.flush(now)
	got, err := s.read(t.Context(), d.DeviceID, now.UnixMilli()/60_000)
	if err != nil || len(got) != metricMinutes || got[0].TimeMS != now.Add(-1439*time.Minute).UnixMilli() || got[len(got)-1].CPU != 100 {
		t.Fatal("retention or latest-per-minute failed", len(got), err)
	}
	for i := 1; i < len(got); i++ {
		if got[i-1].TimeMS >= got[i].TimeMS {
			t.Fatal("history not ordered")
		}
	}
	var n int
	if err := s.db.QueryRow("SELECT count(*) FROM metric_history").Scan(&n); err != nil || n != metricMinutes {
		t.Fatal("expired data on disk", n, err)
	}
	s.flush(now.Add(24 * time.Hour))
	if err := s.db.QueryRow("SELECT count(*) FROM metric_history").Scan(&n); err != nil || n != 0 {
		t.Fatal("no expiry while idle", n, err)
	}
}

func TestWSMetricHistoryContentionAndWriteRetry(t *testing.T) {
	h := eventHub(t, t.TempDir())
	d := pairEventDevice(t, h, "box")
	s := &h.history
	s.flush(time.Now())
	db := s.db
	conn, err := db.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	c := dialEventClient(t, h, d, wsMetricsV2, wsEventV2)
	waits := db.Stats().WaitCount
	c.sample(metricSample(t, 10, testActivity(false), 0))
	for start := time.Now(); db.Stats().WaitCount == waits; time.Sleep(time.Millisecond) {
		if time.Since(start) > time.Second {
			t.Fatal("writer did not queue")
		}
	}
	// The only metrics DB connection is occupied. Keep the socket, event
	// acknowledgements and live metrics available independently.
	c.sample(metricSample(t, 20, testActivity(false), 0))
	c.deliver(1, toolEvent(1), true)
	if h.Machines()[0].Metrics.CPU != 20 || !h.HasEvents() {
		t.Fatal("metrics writer stalled the hub")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer cancel()
	if _, err := h.MetricHistory(ctx, d.DeviceID); !errors.Is(err, context.DeadlineExceeded) || h.DeviceSnapshot().Warning {
		t.Fatal("cancelled query", err)
	}
	conn.Close()
	s.flush(time.Now())
	if _, err := db.Exec("CREATE TRIGGER fail BEFORE INSERT ON metric_history BEGIN SELECT RAISE(ABORT,'fault'); END"); err != nil {
		t.Fatal(err)
	}
	c.sample(metricSample(t, 30, testActivity(false), 0))
	s.flush(time.Now())
	points, err := h.MetricHistory(t.Context(), d.DeviceID)
	if err != nil || !h.DeviceSnapshot().Warning || len(points) == 0 || points[len(points)-1].CPU != 30 {
		t.Fatal("write lost pending value", points, err)
	}
	if _, err := db.Exec("DROP TRIGGER fail"); err != nil {
		t.Fatal(err)
	}
	s.flush(time.Now())
	points, err = h.MetricHistory(t.Context(), d.DeviceID)
	if err != nil || h.DeviceSnapshot().Warning || len(points) == 0 || points[len(points)-1].CPU != 30 {
		t.Fatal("write retry failed", points, err)
	}
}

func TestWSMetricHistoryCorruptionKeepsLiveMetrics(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "hostd-metrics.sqlite")
	want := []byte("invalid database")
	if err := os.WriteFile(path, want, 0600); err != nil {
		t.Fatal(err)
	}
	h := eventHub(t, dir)
	d := pairEventDevice(t, h, "lab")
	c := dialEventClient(t, h, d, wsMetricsV2, wsEventV2)
	c.sample(metricSample(t, 20, testActivity(true), 0))
	c.deliver(1, toolEvent(2), true)
	m := h.Machines()[0].Metrics
	if !h.DeviceSnapshot().Warning || m == nil || m.CPU != 20 || m.Activity == nil || !h.HasEvents() {
		t.Fatal("damaged history blocked collection")
	}
	if _, err := h.MetricHistory(t.Context(), d.DeviceID); !errors.Is(err, errMetricHistory) {
		t.Fatal("missing history error", err)
	}
	if got, err := os.ReadFile(path); err != nil || !bytes.Equal(got, want) {
		t.Fatal("overwrote damaged journal", err)
	}
}

func TestWSUsageCostProjection(t *testing.T) {
	for _, tc := range []struct {
		part  string
		valid bool
	}{
		{`{"input":5,"cached_input":2,"cache_write":1,"output":2}`, true},
		{`{"input":10,"cached_input":0,"cache_write":0,"output":0}`, true},
		{`{"input":10,"output":0}`, false},
		{`{"input":10,"cached_input":null,"cache_write":0,"output":0}`, false},
		{`{"input":10,"cached_input":2,"cache_write":1,"output":2}`, false},
		{`{"input":"5","cached_input":2,"cache_write":1,"output":2}`, false},
		{`{"input":18446744073709551615,"cached_input":11,"cache_write":0,"output":0}`, false},
		{`{"input":5,"cached_input":2,"cache_write":1,"output":2,"text":"private"}`, false},
		{`null`, false},
	} {
		raw := json.RawMessage(`[{"kind":"claude","terminal":"t1","model":"claude-demo","tokens":10,"breakdown":` + tc.part + `},
		{"kind":"claude","terminal":"t2","tokens":10,"breakdown":` + tc.part + `}]`)
		rows := parseAgentUsage(raw)
		if len(rows) != 2 || rows[0].Tokens == nil || *rows[0].Tokens != 10 || (rows[0].Breakdown != nil) != tc.valid || rows[1].Breakdown != nil {
			t.Fatal(tc, rows)
		}
	}
}
