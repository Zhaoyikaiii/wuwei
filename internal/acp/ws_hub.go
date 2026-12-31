package acp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

const (
	wsVersion  = 1
	wsLimit    = 4 << 20
	wsPing     = 20 * time.Second
	wsTimeout  = 60 * time.Second
	wsDeadline = 5 * time.Second
)

var (
	wsMachineName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$`)
	errWSOffline  = errors.New("hostd disconnected")
)

// WSFrame is a v1 text message. IDs are scoped to a single connection.
// Only res carries ok. Stream data is ordered by seq starting at one.
type WSFrame struct {
	Type           string          `json:"type"`
	Version        int             `json:"version"`
	ID             uint64          `json:"id,omitempty"`
	Method         string          `json:"method,omitempty"`
	OK             *bool           `json:"ok,omitempty"`
	Error          string          `json:"error,omitempty"`
	Params         json.RawMessage `json:"params,omitempty"`
	Data           json.RawMessage `json:"data,omitempty"`
	Stream         string          `json:"stream,omitempty"`
	Seq            uint64          `json:"seq,omitempty"`
	Name           string          `json:"name,omitempty"`
	Host           string          `json:"host,omitempty"`
	OS             string          `json:"os,omitempty"`
	Arch           string          `json:"arch,omitempty"`
	HostdVersion   string          `json:"hostd_version,omitempty"`
	RolledBack     string          `json:"rolled_back,omitempty"`
	HCVersion      string          `json:"hc_version,omitempty"`
	Capabilities   []string        `json:"capabilities,omitempty"`
	ServerName     string          `json:"server_name,omitempty"`
	MCPPort        uint16          `json:"mcp_port,omitempty"`
	PingIntervalMS int64           `json:"ping_interval_ms,omitempty"`
}

// WSHub belongs to the server, not a vault. The zero value is ready to use.
type WSHub struct {
	mu           sync.RWMutex
	peers        map[string]*wsPeer
	events       wsEvents
	history      wsMetricHistory
	devices      wsDevices
	registry     deviceRegistry
	onPeerModels func(string)
}

type wsPeer struct {
	machine           HerdrMachine
	eventsV2          bool
	metricsV2         bool
	canSuggestDirs    bool
	canListModels     bool
	rolledBack        string
	ctx               context.Context
	stop              context.CancelFunc
	queue             chan []byte
	pong              chan time.Time
	lastSeen, latency atomic.Int64
	metrics           atomic.Pointer[HostMetrics]
	mu                sync.Mutex
	next              uint64
	pending           map[uint64]*wsRequest
	inbound           map[uint64]context.CancelFunc
}

type wsRequest struct {
	reply    chan WSFrame
	progress chan int
	chunks   chan json.RawMessage
	seq      uint64
	done     chan struct{}
}

func (h *WSHub) peer(name string) *wsPeer {
	if h == nil || name == "" {
		return nil
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.peers[name]
}

func (h *WSHub) Online(name string) bool { return h.peer(name) != nil }

func (h *WSHub) executionPeer(name string) *wsPeer {
	if p := h.peer(name); p != nil && !p.machine.CollectOnly {
		return p
	}
	return nil
}

func (h *WSHub) executionPeers() []*wsPeer {
	// The terminal roster must not offer a known unavailable Herdr backend.
	// Files and diagnostics can still use the socket while Herdr recovers.
	return slices.DeleteFunc(h.snapshot(), func(p *wsPeer) bool {
		m := p.metrics.Load()
		return p.machine.CollectOnly || m != nil && m.Collector != nil && !m.Collector.Herdr
	})
}

func (h *WSHub) HasPeers() bool {
	if h == nil {
		return false
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.peers) > 0
}

func (h *WSHub) snapshot() []*wsPeer {
	if h == nil {
		return nil
	}
	h.mu.RLock()
	peers := make([]*wsPeer, 0, len(h.peers))
	for _, p := range h.peers {
		peers = append(peers, p)
	}
	h.mu.RUnlock()
	slices.SortFunc(peers, func(a, b *wsPeer) int { return strings.Compare(a.machine.Name, b.machine.Name) })
	return peers
}

func (h *WSHub) Machines() []HerdrMachine {
	machines := []HerdrMachine{}
	for _, p := range h.snapshot() {
		machines = append(machines, p.status())
	}
	return machines
}

func readWS(ctx context.Context, conn *websocket.Conn) (WSFrame, error) {
	kind, raw, err := conn.Read(ctx)
	var f WSFrame
	if err != nil {
		return f, err
	}
	if kind != websocket.MessageText || json.Unmarshal(raw, &f) != nil || f.Version != wsVersion {
		return f, errors.New("invalid hostd frame")
	}
	return f, nil
}

// WSRelay can return one JSON response or flush a subscription incrementally.
type WSRelay func(context.Context, string, json.RawMessage, func(any) error) (any, error)

// ServeWS upgrades an already authenticated daemon request. The caller's
// lifetime closes hijacked sockets even when http.Server.Shutdown cannot.
func (h *WSHub) ServeWS(parent context.Context, w http.ResponseWriter, r *http.Request, changed func(), release func(context.Context, *websocket.Conn, WSFrame), reverse WSRelay) {
	conn, device := h.acceptDevice(w, r, changed)
	if conn == nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(wsLimit)
	ctx, stop := context.WithCancel(parent)
	defer stop()
	unbind := context.AfterFunc(device.lease, stop)
	defer unbind()
	if device.lease.Err() != nil {
		return
	}
	opening, cancel := context.WithTimeout(ctx, wsDeadline)
	hello, err := readWS(opening, conn)
	cancel()
	if err == nil && hello.Type == "upgrade" {
		if release != nil {
			release(ctx, conn, hello)
		}
		return
	}
	if err != nil || hello.Type != "hello" || hello.Name != device.Name ||
		len(hello.Host) > 255 || len(hello.OS) > 64 || len(hello.Arch) > 64 || len(hello.HostdVersion) > 128 || len(hello.HCVersion) > 128 || len(hello.RolledBack) > 64 {
		return
	}
	collectOnly := slices.Contains(hello.Capabilities, "host.collect_only")
	machine := HerdrMachine{
		DeviceID: device.DeviceID, Name: hello.Name, Host: hello.Host, OS: hello.OS, Arch: hello.Arch,
		CollectOnly:        collectOnly,
		CanUpgrade:         !collectOnly && slices.Contains(hello.Capabilities, "host.upgrade"),
		BotUpgradeRequired: !collectOnly && !slices.Contains(hello.Capabilities, "host.bot"),
		CanManage:          slices.Contains(hello.Capabilities, "host.doctor") && slices.Contains(hello.Capabilities, "host.logs") && (collectOnly || slices.Contains(hello.Capabilities, "host.restart")),
		HostdVersion:       hello.HostdVersion, ConnectedMS: time.Now().UnixMilli(),
		Version: hello.HCVersion, State: "connected", Transport: "ws", MCPPort: hello.MCPPort,
	}
	if collectOnly {
		machine.MCPPort = 0
	}
	p := &wsPeer{machine: machine, rolledBack: hello.RolledBack, eventsV2: slices.Contains(hello.Capabilities, wsEventV2),
		metricsV2:      slices.Contains(hello.Capabilities, wsMetricsV2),
		canSuggestDirs: !collectOnly && slices.Contains(hello.Capabilities, "host.directories"),
		canListModels:  !collectOnly && slices.Contains(hello.Capabilities, "host.models"),
		ctx:            ctx, stop: stop, queue: make(chan []byte, 32), pong: make(chan time.Time, 1), pending: make(map[uint64]*wsRequest), inbound: make(map[uint64]context.CancelFunc)}
	p.lastSeen.Store(machine.ConnectedMS)
	h.mu.Lock()
	if device.lease.Err() != nil {
		h.mu.Unlock()
		return
	}
	if h.peers == nil {
		h.peers = make(map[string]*wsPeer)
	}
	old := h.peers[hello.Name]
	h.peers[hello.Name] = p
	delete(h.devices.offline, hello.Name)
	h.mu.Unlock()
	if old != nil {
		old.stop()
	}
	defer func() {
		stop()
		h.mu.Lock()
		current := h.peers[hello.Name] == p
		if current {
			delete(h.peers, hello.Name)
			h.rememberOffline(p.status())
		}
		h.mu.Unlock()
		p.mu.Lock()
		for id := range p.pending {
			p.finish(id)
		}
		p.mu.Unlock()
		if current {
			h.saveDevices()
			if changed != nil {
				changed()
			}
		}
	}()
	h.saveDevices()
	go p.writeLoop(conn)
	var deliveries chan json.RawMessage
	if p.eventsV2 {
		deliveries = make(chan json.RawMessage, 1)
		go h.eventLoop(p, deliveries, changed)
	}
	if changed != nil {
		changed()
	}
	if p.canListModels {
		h.mu.RLock()
		onModels := h.onPeerModels
		h.mu.RUnlock()
		if onModels != nil {
			go onModels(hello.Name)
		}
	}
	for ctx.Err() == nil {
		f, err := readWS(ctx, conn)
		if err != nil {
			return
		}
		now := time.Now()
		p.lastSeen.Store(now.UnixMilli())
		switch f.Type {
		case "pong":
			select {
			case p.pong <- now:
			default:
			}
			h.checkpointDevices(now)
		case "ping":
			_ = p.enqueue(WSFrame{Type: "pong"})
		case "res", "stream_chunk", "stream_end":
			if f.ID == 0 {
				return
			}
			p.deliver(f)
		case "req":
			if f.ID == 0 || f.Method != "mcp.http" {
				return
			}
			if collectOnly {
				_ = p.enqueue(WSFrame{Type: "res", ID: f.ID, OK: new(false), Error: "collect-only"})
				continue
			}
			if reverse == nil {
				return
			}
			p.reverse(f, reverse)
		case "cancel":
			p.mu.Lock()
			cancel := p.inbound[f.ID]
			p.mu.Unlock()
			if cancel != nil {
				cancel()
			}
		case "event":
			switch f.Method {
			case "host.metrics":
				if m := p.receiveMetrics(now, f.Data); m != nil {
					h.recordMetric(p, m)
				}
				continue
			case wsEventV2:
				if deliveries == nil || len(f.Data) > 256<<10 {
					return
				}
				select {
				case deliveries <- f.Data:
				default:
					// Only one delivery may be outstanding. The sender retries
					// it until acknowledged, even while the store is busy.
				}
				continue
			case "host.event":
				if published, _ := h.receiveEvent(p, f.Data, false); !published {
					continue
				}
			}
			if changed != nil {
				changed()
			}
		default:
			return
		}
	}
}

// Calls in the opposite direction have a separate ID space. A workspace
// request may itself need a terminal snapshot on this very connection.
func (p *wsPeer) reverse(f WSFrame, handler WSRelay) {
	p.mu.Lock()
	if len(p.inbound) >= 64 || p.inbound[f.ID] != nil {
		p.mu.Unlock()
		_ = p.enqueue(WSFrame{Type: "res", ID: f.ID, OK: new(false), Error: "busy"})
		return
	}
	ctx, cancel := context.WithCancel(p.ctx)
	p.inbound[f.ID] = cancel
	p.mu.Unlock()
	go func() {
		defer func() {
			cancel()
			p.mu.Lock()
			delete(p.inbound, f.ID)
			p.mu.Unlock()
		}()
		var seq uint64
		emit := func(chunk any) error {
			data, err := json.Marshal(chunk)
			if err != nil {
				return err
			}
			seq++
			if err = p.enqueue(WSFrame{Type: "stream_chunk", ID: f.ID, Seq: seq, Data: data}); err != nil {
				cancel()
			}
			return err
		}
		value, err := handler(ctx, p.machine.Name, f.Params, emit)
		if seq > 0 {
			_ = p.enqueue(WSFrame{Type: "stream_end", ID: f.ID})
			return
		}
		data, marshalErr := json.Marshal(value)
		ok := err == nil && marshalErr == nil
		if err := p.enqueue(WSFrame{Type: "res", ID: f.ID, OK: &ok, Data: data}); err != nil {
			_ = p.enqueue(WSFrame{Type: "res", ID: f.ID, OK: new(false), Error: "MCP response too large"})
		}
	}()
}

func (p *wsPeer) status() HerdrMachine {
	m := p.machine
	m.Metrics = p.metrics.Load()
	if m.Metrics != nil && m.Metrics.Collector != nil {
		c := m.Metrics.Collector
		if c.HCVersion != "" {
			m.Version = c.HCVersion
		}
		if c.MCPPort != nil {
			m.MCPPort = *c.MCPPort
		}
	}
	m.LastSeenMS = p.lastSeen.Load()
	m.LatencyMS = p.latency.Load()
	return m
}

func (p *wsPeer) writeLoop(conn *websocket.Conn) {
	defer p.stop()
	write := func(raw []byte) error {
		ctx, cancel := context.WithTimeout(p.ctx, wsDeadline)
		defer cancel()
		return conn.Write(ctx, websocket.MessageText, raw)
	}
	var capabilities []string
	if p.eventsV2 {
		capabilities = []string{wsEventV2}
	}
	if p.metricsV2 {
		capabilities = append(capabilities, wsMetricsV2)
	}
	welcome, _ := json.Marshal(WSFrame{Version: wsVersion, Type: "welcome", ServerName: "wuwei", PingIntervalMS: wsPing.Milliseconds(), Capabilities: capabilities})
	ping, _ := json.Marshal(WSFrame{Version: wsVersion, Type: "ping"})
	if write(welcome) != nil {
		return
	}
	sent := time.Now()
	if write(ping) != nil {
		return
	}
	ticker := time.NewTicker(wsPing)
	defer ticker.Stop()
	watchdog := time.NewTimer(wsTimeout)
	defer watchdog.Stop()
	for {
		select {
		case <-p.ctx.Done():
			return
		case <-watchdog.C:
			return
		case arrived := <-p.pong:
			if sent.IsZero() || arrived.Before(sent) {
				continue
			}
			p.latency.Store(max(1, arrived.Sub(sent).Round(time.Millisecond).Milliseconds()))
			sent = time.Time{}
			watchdog.Reset(wsTimeout)
		case <-ticker.C:
			// Pong has no sequence number. Keep at most one outstanding ping.
			if !sent.IsZero() {
				continue
			}
			sent = time.Now()
			if write(ping) != nil {
				return
			}
		case raw := <-p.queue:
			if write(raw) != nil {
				return
			}
		}
	}
}

func (p *wsPeer) enqueue(f WSFrame) error {
	f.Version = wsVersion
	raw, err := json.Marshal(f)
	if err != nil {
		return err
	}
	if len(raw) > wsLimit {
		return errors.New("hostd frame too large")
	}
	select {
	case <-p.ctx.Done():
		return errWSOffline
	case p.queue <- raw:
		return nil
	default:
		// A dropped cancel would orphan a stream. Retire the stalled peer.
		p.stop()
		return errors.New("hostd write queue full")
	}
}

// finish and deliver serialize channel sends and closes under the peer lock.
// Neither waits for a consumer or writes to the network.
func (p *wsPeer) finish(id uint64) {
	req := p.pending[id]
	delete(p.pending, id)
	close(req.done)
	if req.chunks != nil {
		close(req.chunks)
	}
}

func (p *wsPeer) cancel(id uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.pending[id] != nil {
		p.finish(id)
		_ = p.enqueue(WSFrame{Type: "cancel", ID: id})
	}
}

func (p *wsPeer) deliver(f WSFrame) {
	p.mu.Lock()
	defer p.mu.Unlock()
	req := p.pending[f.ID]
	if req == nil {
		return
	}
	if req.progress != nil && f.Type == "stream_chunk" {
		var info struct {
			Percent int `json:"percent"`
		}
		if f.Seq > req.seq && json.Unmarshal(f.Data, &info) == nil && info.Percent >= 1 && info.Percent <= 100 {
			req.seq = f.Seq
			select {
			case req.progress <- info.Percent:
			default:
			}
		}
		return
	}
	if req.chunks == nil {
		if f.Type == "res" {
			req.reply <- f
		}
	} else if f.Type == "stream_chunk" {
		req.seq++
		if f.Seq == req.seq && len(f.Data) > 0 {
			select {
			case req.chunks <- f.Data:
				return
			default:
			}
		}
		// An incomplete byte stream would corrupt the display.
		_ = p.enqueue(WSFrame{Type: "cancel", ID: f.ID})
	} else if f.Type == "res" && f.OK != nil && *f.OK {
		return
	}
	p.finish(f.ID)
}

func (p *wsPeer) start(ctx context.Context, method string, params any, stream bool) (uint64, *wsRequest, error) {
	if p == nil {
		return 0, nil, errWSOffline
	}
	if p.machine.CollectOnly && (stream || !p.machine.CanManage || method != "host.doctor" && method != "host.logs") {
		return 0, nil, errors.New("该设备处于仅采集模式")
	}
	raw, err := json.Marshal(params)
	if err != nil {
		return 0, nil, err
	}
	req := &wsRequest{done: make(chan struct{})}
	if method == "host.upgrade" {
		req.progress = make(chan int, 20)
	}
	if stream {
		req.chunks = make(chan json.RawMessage, wsStreamChunkBuffer)
	} else {
		req.reply = make(chan WSFrame, 1)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return 0, nil, err
	}
	if p.ctx.Err() != nil {
		return 0, nil, errWSOffline
	}
	if len(p.pending) >= 256 {
		return 0, nil, errors.New("too many hostd requests")
	}
	p.next++
	if err := p.enqueue(WSFrame{Type: "req", ID: p.next, Method: method, Params: raw}); err != nil {
		return 0, nil, err
	}
	p.pending[p.next] = req
	return p.next, req, nil
}

func (h *WSHub) Call(ctx context.Context, machine, method string, params any) (json.RawMessage, error) {
	return h.peer(machine).call(ctx, method, params)
}

func (p *wsPeer) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	return p.callProgress(ctx, method, params, nil)
}

func (p *wsPeer) callProgress(ctx context.Context, method string, params any, progress func(int)) (json.RawMessage, error) {
	id, req, err := p.start(ctx, method, params, false)
	if err != nil {
		return nil, err
	}
	for {
		select {
		case pct := <-req.progress:
			if progress != nil {
				progress(pct)
			}
		case <-ctx.Done():
			p.cancel(id)
			return nil, ctx.Err()
		case <-req.done:
			select {
			case f := <-req.reply:
				if f.OK == nil || !*f.OK {
					return nil, errors.New(firstNonEmpty(f.Error, "hostd RPC failed"))
				}
				return f.Data, nil
			default:
				return nil, errWSOffline
			}
		}
	}
}

func (h *WSHub) OpenStream(ctx context.Context, machine, method string, params any) (<-chan json.RawMessage, func(), error) {
	_, chunks, cancel, err := h.peer(machine).openStream(ctx, method, params)
	return chunks, cancel, err
}

func (p *wsPeer) openStream(ctx context.Context, method string, params any) (uint64, <-chan json.RawMessage, func(), error) {
	id, req, err := p.start(ctx, method, params, true)
	if err != nil {
		return 0, nil, nil, err
	}
	cancel := func() { p.cancel(id) }
	go func() {
		select {
		case <-ctx.Done():
			cancel()
		case <-p.ctx.Done():
			p.mu.Lock()
			if p.pending[id] != nil {
				p.finish(id)
			}
			p.mu.Unlock()
		case <-req.done:
		}
	}()
	return id, req.chunks, cancel, nil
}

func (m HerdrMachine) MCPURL() string {
	if m.MCPPort == 0 {
		return ""
	}
	return fmt.Sprintf("http://127.0.0.1:%d/mcp", m.MCPPort)
}

// Pin a multi-step file operation to a single hostd instance.
func (h *WSHub) Files(name string) (HerdrMachine, func(context.Context, any) (json.RawMessage, error), error) {
	p := h.executionPeer(name)
	if p == nil {
		return HerdrMachine{}, nil, errWSOffline
	}
	return p.status(), func(ctx context.Context, op any) (json.RawMessage, error) { return p.call(ctx, "host.files", op) }, nil
}

// SetOnPeerModels registers a callback invoked asynchronously when a hostd
// peer with the host.models capability connects, enabling model pre-warming.
func (h *WSHub) SetOnPeerModels(fn func(machine string)) {
	if h == nil {
		return
	}
	h.mu.Lock()
	h.onPeerModels = fn
	h.mu.Unlock()
}

// ModelCapableMachines returns connected execution peers advertising host.models.
func (h *WSHub) ModelCapableMachines() []string {
	if h == nil {
		return nil
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := make([]string, 0, len(h.peers))
	for name, p := range h.peers {
		if !p.machine.CollectOnly && p.canListModels {
			out = append(out, name)
		}
	}
	return out
}

// Models queries the installed CLI model catalog on a remote hostd peer.
func (h *WSHub) Models(ctx context.Context, name, provider string, refresh bool) ([]ModelChoice, string, error) {
	p := h.executionPeer(name)
	if p == nil {
		return nil, "", errors.New("目标机器未连接")
	}
	if !p.canListModels {
		return nil, "", errors.New("请更新目标机器的 hostd 后读取模型列表")
	}
	raw, err := p.call(ctx, "host.models", map[string]any{"provider": provider, "refresh": refresh})
	if err != nil {
		return nil, "", err
	}
	var reply struct {
		Models []ModelChoice `json:"models"`
		Source string        `json:"source"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return nil, "", errors.New("模型列表格式无效")
	}
	valid := make([]ModelChoice, 0, len(reply.Models))
	for _, item := range reply.Models {
		id := strings.TrimSpace(item.ID)
		if !herdrModelID.MatchString(id) {
			continue
		}
		valid = append(valid, ModelChoice{ID: id, Name: firstNonEmpty(strings.TrimSpace(item.Name), id)})
	}
	if len(valid) == 0 {
		return nil, "", errors.New("目标机器未返回可用模型")
	}
	return valid, firstNonEmpty(strings.TrimSpace(reply.Source), "cli"), nil
}

// A path belongs to the connection selected in the session form.
func (h *WSHub) Directories(ctx context.Context, name string, connected int64, dir, prefix string) (json.RawMessage, error) {
	p := h.executionPeer(name)
	if p == nil || connected <= 0 || connected != p.machine.ConnectedMS {
		return nil, ErrDeviceChanged
	}
	if !p.canSuggestDirs {
		return nil, errors.New("请更新目标机器的 hostd 后使用目录提示")
	}
	return p.call(ctx, "host.directories", map[string]string{"dir": dir, "prefix": prefix})
}

// A reconnect with the previous version is a rollback only when the
// supervisor identified the specific failed release on this connection.
func (h *WSHub) RolledBack(machine HerdrMachine, digest string) bool {
	p := h.peer(machine.Name)
	return digest != "" && p != nil && p.machine.ConnectedMS == machine.ConnectedMS && p.rolledBack == digest
}

// Upgrade checks the connection shown in the confirmation dialog and sends
// only the server-selected version and digest on that same socket.
func (h *WSHub) Upgrade(ctx context.Context, name string, connected int64, version, digest string, progress func(int)) error {
	peer := h.peer(name)
	if peer == nil || connected != peer.machine.ConnectedMS || !peer.machine.CanUpgrade {
		return ErrDeviceChanged
	}
	raw, err := peer.callProgress(ctx, "host.upgrade", map[string]string{"version": version, "sha256": digest}, progress)
	if err != nil {
		return err
	}
	var result struct {
		Version string `json:"version"`
	}
	if json.Unmarshal(raw, &result) != nil || result.Version != version {
		return errors.New("invalid upgrade response")
	}
	return nil
}

// Service sends only parameter-free operations to the exact peer shown in the UI.
func (h *WSHub) Service(ctx context.Context, name string, connected int64, action string) (json.RawMessage, error) {
	peer := h.peer(name)
	if peer == nil || connected <= 0 || peer.machine.ConnectedMS != connected || !peer.machine.CanManage {
		return nil, ErrDeviceChanged
	}
	switch action {
	case "doctor", "logs", "restart":
		return peer.call(ctx, "host."+action, struct{}{})
	default:
		return nil, errors.New("invalid hostd service action")
	}
}
