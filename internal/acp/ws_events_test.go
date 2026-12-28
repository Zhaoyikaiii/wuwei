package acp

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"google.golang.org/protobuf/proto"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

const testEventStream = "d2884870-7917-4357-820f-14897032c4ad"

func eventHub(t *testing.T, dir string) *WSHub {
	t.Helper()
	h := new(WSHub)
	h.TrackDevices(dir)
	t.Cleanup(h.CloseEvents)
	return h
}

func pairEventDevice(t *testing.T, h *WSHub, name string) pairedDevice {
	t.Helper()
	code, err := h.NewPairCode(name)
	if err != nil {
		t.Fatal(err)
	}
	pair, err := h.redeem(code.Code)
	if err != nil {
		t.Fatal(err)
	}
	return pair
}

type eventClient struct {
	t     *testing.T
	conn  *websocket.Conn
	close func()
}

func dialEventClient(t *testing.T, h *WSHub, key pairedDevice, capabilities ...string) *eventClient {
	t.Helper()
	done := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		h.ServeWS(t.Context(), w, r, nil, nil, func(context.Context, string, json.RawMessage, func(any) error) (any, error) {
			t.Error("unexpected reverse MCP call")
			return nil, nil
		})
	}))
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Bearer " + key.Credential}},
	})
	if err != nil {
		t.Fatal(err)
	}
	c := &eventClient{t: t, conn: conn, close: sync.OnceFunc(func() { conn.CloseNow(); <-done })}
	t.Cleanup(c.close)
	c.write(WSFrame{Type: "hello", Name: key.Name, MCPPort: 1234, Capabilities: capabilities})
	welcome := c.read()
	if welcome.Type != "welcome" ||
		slices.Contains(welcome.Capabilities, wsEventV2) != slices.Contains(capabilities, wsEventV2) ||
		slices.Contains(welcome.Capabilities, wsMetricsV2) != slices.Contains(capabilities, wsMetricsV2) ||
		c.read().Type != "ping" {
		t.Fatal("bad negotiation", welcome)
	}
	c.write(WSFrame{Type: "pong"})
	return c
}

func (c *eventClient) write(f WSFrame) {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(c.t.Context(), 3*time.Second)
	defer cancel()
	f.Version = wsVersion
	if err := wsjson.Write(ctx, c.conn, f); err != nil {
		c.t.Fatal(err)
	}
}

func (c *eventClient) read() WSFrame {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(c.t.Context(), 3*time.Second)
	defer cancel()
	var f WSFrame
	if err := wsjson.Read(ctx, c.conn, &f); err != nil || f.Version != wsVersion {
		c.t.Fatal("read frame", err)
	}
	return f
}

func (c *eventClient) submit(seq uint64, ev *hostv2.HostEvent) {
	c.t.Helper()
	b, err := proto.Marshal(ev)
	if err != nil {
		c.t.Fatal(err)
	}
	data, err := json.Marshal(eventEnvelope{Stream: testEventStream, Seq: seq, Event: base64.StdEncoding.EncodeToString(b)})
	if err != nil {
		c.t.Fatal(err)
	}
	c.write(WSFrame{Type: "event", Method: wsEventV2, Data: data})
}

func (c *eventClient) deliver(seq uint64, ev *hostv2.HostEvent, accepted bool) {
	c.t.Helper()
	c.submit(seq, ev)
	if accepted {
		if f := c.read(); f.Type != "event_ack" || f.Stream != testEventStream || f.Seq != seq {
			c.t.Fatal("wrong ack", f)
		}
		return
	}
	ctx, cancel := context.WithTimeout(c.t.Context(), 3*time.Second)
	defer cancel()
	if _, _, err := c.conn.Read(ctx); err == nil || ctx.Err() != nil {
		c.t.Fatal("expected disconnect without ack", err)
	}
	c.close()
}

func (c *eventClient) service(h *WSHub, name, action string) {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(c.t.Context(), 3*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := h.Service(ctx, name, h.peer(name).machine.ConnectedMS, action)
		done <- err
	}()
	f := c.read()
	if f.Type != "req" || f.Method != "host."+action {
		c.t.Fatal("wrong diagnostic", f)
	}
	c.write(WSFrame{Type: "res", ID: f.ID, OK: new(true), Data: json.RawMessage("{}")})
	if err := <-done; err != nil {
		c.t.Fatal(err)
	}
}

func toolEvent(timestamp uint64) *hostv2.HostEvent {
	return &hostv2.HostEvent{
		Seq: 777, Machine: "forged", AgentId: "t1", TimestampMs: timestamp, AgentKind: "codex",
		Layer: hostv2.EventSourceLayer_EVENT_SOURCE_LAYER_HOOK,
		Payload: &hostv2.HostEvent_Tool{Tool: &hostv2.ToolActivityEvent{
			ToolName: "Read", Phase: "completed", HookName: "PostToolUse", ToolCallId: "private-marker",
			InputJson: "private-marker", OutputJson: "private-marker",
		}},
	}
}

func TestWSEventCommitReplayAndDeviceIsolation(t *testing.T) {
	t.Setenv("WUWEI_HOSTD_DISABLE", "1")
	dir := filepath.Join(t.TempDir(), "records # %")
	h := eventHub(t, dir)
	a, b := pairEventDevice(t, h, "a"), pairEventDevice(t, h, "b")
	live := h.Subscribe(t.Context(), 0)
	c := dialEventClient(t, h, a, wsEventV2)
	c.deliver(1, toolEvent(100), true)
	select {
	case ev := <-live:
		if ev.Machine != "a" || ev.AgentId != "a/t1" || ev.Seq != 1 || ev.GetTool().InputJson != "private-marker" {
			t.Fatal("lost live event or trusted client identity", ev)
		}
	default:
		t.Fatal("acked before publish")
	}
	// The sender no longer has its rich copy after a disconnect.
	c.deliver(1, eventMetadata(toolEvent(100)), true)
	select {
	case <-live:
		t.Fatal("duplicate event was broadcast")
	default:
	}
	c.close()
	h.CloseEvents()

	path := filepath.Join(dir, "hostd-events.sqlite")
	if fi, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && fi.Mode().Perm() != 0600 {
		t.Fatal("journal permissions", err)
	}
	if raw, err := os.ReadFile(path); err != nil || bytes.Contains(raw, []byte("private-marker")) || bytes.Contains(raw, []byte("forged")) || bytes.Contains(raw, []byte(a.Credential)) {
		t.Fatal("private data in journal", err)
	}
	h = eventHub(t, dir)
	m := NewManager(Options{Hub: h})
	defer m.Retire()
	host, err := m.AgentHost(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, after := range []uint64{0, 1} {
		list, err := host.ListRecentEvents(t.Context(), &hostv2.ListRecentEventsRequest{Machine: "a", AfterSeq: after})
		if err != nil || len(list.GetEvents()) != 1-int(after) {
			t.Fatal("missing offline history", after, err)
		}
		if after == 0 {
			ev := list.Events[0]
			if ev.AgentId != "a/t1" || ev.Seq != 1 || ev.GetTool().ToolName != "Read" || ev.GetTool().InputJson != "" || ev.GetTool().ToolCallId != "" {
				t.Fatal("wrong restored metadata", ev)
			}
		}
	}
	c = dialEventClient(t, h, a, wsEventV2)
	c.deliver(1, eventMetadata(toolEvent(100)), true)
	other := dialEventClient(t, h, b, wsEventV2)
	other.deliver(1, toolEvent(101), true)
	if got := h.events.list(&hostv2.ListRecentEventsRequest{}); len(got) != 2 || got[1].Machine != "b" || got[1].Seq != 2 {
		t.Fatal("duplicate replay or shared receipt", got)
	}
	if err := h.EditDevice(a.DeviceID, "revoke", "", "", ""); err != nil {
		t.Fatal(err)
	}
	c.close()
	if len(h.events.list(&hostv2.ListRecentEventsRequest{Machine: "a"})) != 0 {
		t.Fatal("revoked history retained in memory")
	}
	replacement := pairEventDevice(t, h, "a")
	c = dialEventClient(t, h, replacement, wsEventV2)
	c.deliver(1, toolEvent(102), true)
	c.close()
	other.close()
	h.CloseEvents()
	h = eventHub(t, dir)
	if got := h.events.list(&hostv2.ListRecentEventsRequest{}); len(got) != 2 || got[0].Machine != "b" || got[1].Seq != 3 || got[1].TimestampMs != 102 {
		t.Fatal("reassigned revoked history", got)
	}
	var receipts int
	if err := h.events.db.QueryRow("SELECT count(*) FROM receipts").Scan(&receipts); err != nil || receipts != 2 {
		t.Fatal("stale receipts", receipts, err)
	}
}

func TestWSEventNoAckBeforeCommit(t *testing.T) {
	h := eventHub(t, t.TempDir())
	key := pairEventDevice(t, h, "desk")
	c := dialEventClient(t, h, key, wsEventV2, "host.doctor", "host.logs", "host.restart")
	c.deliver(1, toolEvent(101), true)
	h.events.writer.Lock()
	db := h.events.db
	h.events.writer.Unlock()
	// Abort after the receipt has been staged. A retry must still publish.
	if _, err := db.Exec("CREATE TRIGGER fail BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'fault'); END"); err != nil {
		t.Fatal(err)
	}
	c.submit(2, toolEvent(102))
	for start := time.Now(); !h.DeviceSnapshot().Warning; time.Sleep(time.Millisecond) {
		if time.Since(start) > time.Second {
			t.Fatal("failed write hidden")
		}
	}
	c.write(WSFrame{Type: "ping"})
	if f := c.read(); f.Type != "pong" || len(h.events.list(&hostv2.ListRecentEventsRequest{})) != 1 {
		t.Fatal("failed write published or acked", f)
	}
	c.service(h, "desk", "doctor")
	if _, err := db.Exec("DROP TRIGGER fail"); err != nil {
		t.Fatal(err)
	}
	c.deliver(2, toolEvent(102), true)
	if h.DeviceSnapshot().Warning || len(h.events.list(&hostv2.ListRecentEventsRequest{})) != 2 {
		t.Fatal("failed to recover")
	}
	c.deliver(2, toolEvent(999), false) // conflicting metadata for the same receipt
	bad := toolEvent(103)
	bad.AgentId = "other/t1"
	dialEventClient(t, h, key, wsEventV2).deliver(3, bad, false)
	dialEventClient(t, h, key, wsEventV2).deliver(0, toolEvent(103), false)
	dialEventClient(t, h, key).deliver(3, toolEvent(103), false)
	if got := h.events.list(&hostv2.ListRecentEventsRequest{}); len(got) != 2 || got[1].Seq != 2 {
		t.Fatal("invalid event advanced cursor", got)
	}
}

func TestWSEventHistoryBoundAndReceipts(t *testing.T) {
	dir := t.TempDir()
	h := eventHub(t, dir)
	a, b := pairEventDevice(t, h, "a"), pairEventDevice(t, h, "b")
	record := func(d pairedDevice, seq uint64) (bool, error) {
		p := &wsPeer{machine: HerdrMachine{Name: d.Name, DeviceID: d.DeviceID}, ctx: t.Context()}
		h.peers = map[string]*wsPeer{d.Name: p}
		return h.acceptEvent(p, eventEnvelope{Stream: testEventStream, Seq: seq}, toolEvent(seq))
	}
	if added, err := record(a, 1); err != nil || !added {
		t.Fatal("first event", err)
	}
	for i := uint64(1); i <= wsEventHistory+1; i++ {
		if added, err := record(b, i); err != nil || !added {
			t.Fatal("append", i, err)
		}
	}
	h.CloseEvents()
	h = eventHub(t, dir)
	if got := h.events.list(&hostv2.ListRecentEventsRequest{}); len(got) != wsEventHistory || got[0].Seq != 3 {
		t.Fatal("bad retained window", len(got))
	}
	for _, key := range []pairedDevice{a, b} {
		if added, err := record(key, 1); err != nil || added {
			t.Fatal("evicted receipt", key.Name, err)
		}
	}
	if added, err := record(a, math.MaxUint64); err != nil || !added {
		t.Fatal("uint64 sequence", err)
	}
	if _, err := record(a, 2); !errors.Is(err, errInvalidEvent) {
		t.Fatal("acknowledged unseen gap", err)
	}
}

func TestWSLegacyEventRemainsInMemory(t *testing.T) {
	dir := t.TempDir()
	h := eventHub(t, dir)
	key := pairEventDevice(t, h, "legacy")
	c := dialEventClient(t, h, key, "host.event")
	b, err := proto.Marshal(toolEvent(1))
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(b)
	c.write(WSFrame{Type: "event", Method: "host.event", Data: data})
	c.write(WSFrame{Type: "ping"})
	if f := c.read(); f.Type != "pong" || !h.HasEvents() {
		t.Fatal("legacy event or ack", f.Type)
	}
	c.close()
	if _, err := os.Stat(filepath.Join(dir, "hostd-events.sqlite")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("legacy event created journal", err)
	}
}

func TestWSEventRevokeDuringWrite(t *testing.T) {
	h := eventHub(t, t.TempDir())
	key := pairEventDevice(t, h, "desk")
	c := dialEventClient(t, h, key, wsEventV2)
	c.deliver(1, toolEvent(100), true)
	p := h.peer("desk")
	h.events.writer.Lock()
	db := h.events.db
	h.events.writer.Unlock()
	conn, err := db.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	// Hold the only database connection while the worker prepares a write.
	before := db.Stats().WaitCount
	c.submit(2, toolEvent(101))
	for start := time.Now(); db.Stats().WaitCount == before; time.Sleep(time.Millisecond) {
		if time.Since(start) > time.Second {
			t.Fatal("writer did not reach database")
		}
	}
	c.write(WSFrame{Type: "ping"})
	if f := c.read(); f.Type != "pong" {
		t.Fatal("blocked socket reader or early ack", f.Type)
	}
	revoked := make(chan error, 1)
	go func() { revoked <- h.EditDevice(key.DeviceID, "revoke", "", "", "") }()
	select {
	case <-p.ctx.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("revoke blocked by I/O")
	}
	// Cleanup can wait for the DB but must leave status and replay available.
	done := make(chan DeviceSnapshot, 1)
	go func() { done <- h.DeviceSnapshot() }()
	select {
	case status := <-done:
		if len(status.Devices) != 0 || len(status.Clients) != 0 || h.HasEvents() {
			t.Fatal("revoked data visible")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("cleanup blocked status")
	}
	conn.Close()
	if err := <-revoked; err != nil {
		t.Fatal(err)
	}
}

func TestWSCollectOnlyAndMetrics(t *testing.T) {
	t.Setenv("WUWEI_HOSTD_DISABLE", "1")
	h := eventHub(t, t.TempDir())
	key := pairEventDevice(t, h, "lab")
	c := dialEventClient(t, h, key, wsEventV2, "host.collect_only", "host.doctor", "host.logs", "host.upgrade", "host.directories", "mcp.http")
	m := h.Machines()[0]
	if !m.CollectOnly || !m.CanManage || m.CanUpgrade || m.MCPPort != 0 || len(h.executionPeers()) != 0 {
		t.Fatal("unsafe collector capabilities", m)
	}
	c.write(WSFrame{Type: "req", ID: 1, Method: "mcp.http", Params: json.RawMessage("{}")})
	if f := c.read(); f.Type != "res" || f.OK == nil || *f.OK {
		t.Fatal("reverse MCP allowed")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	for _, method := range []string{"host.files", "host.restart", "host.upgrade", "herdr.spawn", "herdr.attach", "herdr.status", "host.tools", "host.catalog", "host.directories"} {
		if _, err := h.Call(ctx, "lab", method, struct{}{}); err == nil || ctx.Err() != nil {
			t.Fatal("routed", method)
		}
	}
	if _, _, err := h.Files("lab"); err == nil {
		t.Fatal("files available")
	}
	if _, _, err := h.OpenStream(ctx, "lab", "herdr.attach", nil); err == nil {
		t.Fatal("terminal available")
	}
	mgr := NewManager(Options{Hub: h})
	defer mgr.Retire()
	host, err := mgr.AgentHost(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if machines, err := host.ListMachines(ctx); err != nil || len(machines) != 0 {
		t.Fatal("collector in launch menu", machines, err)
	}
	if _, err := mgr.SpawnHerdr(ctx, SpawnHerdrRequest{Machine: "lab"}); !errors.Is(err, errWSOffline) {
		t.Fatal("launch routed", err)
	}
	for _, action := range []string{"doctor", "logs"} {
		c.service(h, "lab", action)
	}
	metrics := HostMetrics{Cores: 1, MemoryTotal: 1024, Agents: map[string]AgentStats{"codex": {}, "claude": {}, "agy": {}},
		Collector: &CollectorStats{Herdr: true, HCVersion: "0.1.24", Hook: true, Outbox: true, MCP: true, MCPPort: new(uint16(5555)), LastSuccessMS: 200, Failures: 1, Pending: 2, Dropped: 3}}
	data, _ := json.Marshal(metrics)
	c.write(WSFrame{Type: "event", Method: "host.metrics", Data: data})
	c.deliver(1, toolEvent(1), true)
	if got := h.events.list(&hostv2.ListRecentEventsRequest{}); len(got) != 1 || got[0].GetTool().InputJson != "" {
		t.Fatal("collector exposed live tool input")
	}
	m = h.Machines()[0]
	if m.Metrics == nil || m.Metrics.Collector == nil || !m.Metrics.Collector.CollectOnly || m.Metrics.Collector.MCP || m.MCPPort != 0 || m.Version != "0.1.24" || m.Metrics.Collector.Dropped != 3 {
		t.Fatal("collector sample", m)
	}
	c.close()
	if offline := h.DeviceSnapshot().Offline[0]; !offline.CollectOnly || offline.Metrics != nil {
		t.Fatal("offline collector", offline)
	}
	// An ordinary connection can recover its listener on the same socket.
	peer := new(wsPeer)
	peer.receiveMetrics(time.Now(), data)
	if m := peer.status(); m.MCPPort != 5555 || m.Version != "0.1.24" || !m.Metrics.Collector.Outbox || !m.Metrics.Collector.Hook {
		t.Fatal("listener recovery", m)
	}
	regular := &WSHub{peers: map[string]*wsPeer{"desk": peer}}
	metrics.Collector.Herdr = false
	degraded, _ := json.Marshal(metrics)
	peer.receiveMetrics(time.Now(), degraded)
	if len(regular.executionPeers()) != 0 || !regular.Online("desk") {
		t.Fatal("degraded host should remain online without offering terminal sessions")
	}
	peer.receiveMetrics(time.Now(), data)
	if len(regular.executionPeers()) != 1 {
		t.Fatal("recovered host missing from terminal roster")
	}
}

func TestWSEventMetadataDropsFreeText(t *testing.T) {
	const secret = "sensitive-marker"
	status := &hostv2.AgentStatus{State: "working", Kind: secret, Title: secret, Message: secret, App: secret}
	agent := &hostv2.AgentInstance{
		AgentId: secret, Machine: secret, Kind: secret, Address: secret, Cwd: secret, Name: secret, Title: secret, Status: status,
		Labels: map[string]string{secret: secret}, Argv: []string{secret}, VaultRoot: secret, GroupId: secret,
	}
	for _, ev := range []*hostv2.HostEvent{
		{Payload: &hostv2.HostEvent_Lifecycle{Lifecycle: &hostv2.AgentLifecycleEvent{Action: "created", Agent: agent}}},
		{Payload: &hostv2.HostEvent_StatusChanged{StatusChanged: &hostv2.AgentStatusEvent{Title: secret, Status: status}}},
		{Payload: &hostv2.HostEvent_Permission{Permission: &hostv2.PermissionPromptEvent{ToolName: secret, InputJson: secret, RequestId: secret, Title: secret, Options: []string{secret}}}},
		{Payload: &hostv2.HostEvent_Message{Message: &hostv2.MessageEvent{Role: "assistant", Text: secret, TurnId: secret}}},
		{Payload: &hostv2.HostEvent_Tool{Tool: &hostv2.ToolActivityEvent{Phase: secret, ToolName: secret, HookName: secret, InputJson: secret, OutputJson: secret}}},
	} {
		ev.AgentId, ev.AgentKind, ev.Machine = "t1", secret, secret
		out := eventMetadata(ev)
		b, err := proto.Marshal(out)
		if err != nil || bytes.Contains(b, []byte(secret)) || out.Payload == nil || !proto.Equal(out, eventMetadata(out)) {
			t.Fatal("unsafe or unstable projection", err)
		}
	}
}

func TestWSEventUnreadableJournal(t *testing.T) {
	for _, mode := range []string{"corrupt", "symlink", "public"} {
		t.Run(mode, func(t *testing.T) {
			if runtime.GOOS == "windows" && mode != "corrupt" {
				t.Skip("Unix file protection")
			}
			dir := t.TempDir()
			path := filepath.Join(dir, "hostd-events.sqlite")
			target := path
			if mode == "symlink" {
				target = filepath.Join(dir, "target")
				if err := os.Symlink(target, path); err != nil {
					t.Fatal(err)
				}
			}
			var data []byte
			if mode == "corrupt" {
				data = []byte("corrupt journal")
			}
			if err := os.WriteFile(target, data, 0600); err != nil {
				t.Fatal(err)
			}
			if mode == "public" {
				if err := os.Chmod(path, 0644); err != nil {
					t.Fatal(err)
				}
			}
			h := eventHub(t, dir)
			if !h.DeviceSnapshot().Warning || h.HasEvents() {
				t.Fatal("invalid journal accepted")
			}
			if got, err := os.ReadFile(target); err != nil || !bytes.Equal(data, got) {
				t.Fatal("overwrote journal or symlink target", err)
			}
		})
	}
}
