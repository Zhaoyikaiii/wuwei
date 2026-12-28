package wuwei

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"golang.org/x/mod/semver"
	"wuwei.local/app/hostd"
	"wuwei.local/app/internal/acp"
)

type UpgradeRequest struct {
	Devices []UpgradeTarget `json:"devices"`
}

type UpgradeTarget struct {
	Name        string `json:"name"`
	ConnectedMS int64  `json:"connected_ms"`
	Version     string `json:"version"`
	SHA256      string `json:"sha256"`
}

type DeviceUpgrade struct {
	Percent int    `json:"percent,omitempty"`
	Status  string `json:"status"`
	Version string `json:"version"`
	SHA256  string `json:"sha256,omitempty"`
	Size    int64  `json:"size,omitempty"`
	Error   string `json:"error,omitempty"`
}

type upgradeJobs struct {
	sync.Mutex
	entries    map[string]DeviceUpgrade
	queue      []UpgradeTarget
	restarting map[string]bool
}

func (h *libraryHost) releaseRoot() string {
	if h.data == "" {
		return ""
	}
	return filepath.Join(h.data, "hostd-releases")
}

// A short-lived, separately authenticated WS connection shares the existing
// endpoint without registering a machine or queueing binaries ahead of terminal I/O.
func (h *libraryHost) serveRelease(parent context.Context, conn *websocket.Conn, hello acp.WSFrame) {
	ctx, cancel := context.WithTimeout(conn.CloseRead(parent), 150*time.Second)
	defer cancel()
	var req struct {
		Check bool `json:"check"`
	}
	if json.Unmarshal(hello.Params, &req) != nil {
		return
	}
	target := cmp.Or(h.hostdHub.DeviceSnapshot().Target, hostd.Version)
	r, err := hostd.ReadRelease(h.releaseRoot(), target, hello.OS, hello.Arch)
	if err != nil {
		_ = wsjson.Write(ctx, conn, acp.WSFrame{Version: 1, Type: "error", Error: "release unavailable"})
		return
	}
	raw, _ := json.Marshal(r)
	if wsjson.Write(ctx, conn, acp.WSFrame{Version: 1, Type: "release", Data: raw}) != nil || req.Check || semver.Compare("v"+hello.HostdVersion, "v"+target) >= 0 {
		return
	}
	f, err := os.Open(filepath.Join(h.releaseRoot(), target, r.File))
	if err != nil {
		return
	}
	defer f.Close()
	buf := make([]byte, 256<<10)
	for left := r.Size; left > 0; {
		n, err := io.ReadFull(f, buf[:min(int64(len(buf)), left)])
		if err != nil || conn.Write(ctx, websocket.MessageBinary, buf[:n]) != nil {
			return
		}
		left -= int64(n)
	}
}

func (h *libraryHost) offer(m acp.HerdrMachine, target string) DeviceUpgrade {
	u := DeviceUpgrade{Version: target}
	current := "v" + m.HostdVersion
	switch {
	case !semver.IsValid(current):
		u.Status = "unknown"
	case semver.Compare(current, "v"+target) == 0:
		u.Status = "current"
	case semver.Compare(current, "v"+target) > 0:
		u.Status = "newer"
	case !m.CanUpgrade:
		u.Status = "unconfigured"
	default:
		r, err := hostd.ReadRelease(h.releaseRoot(), target, m.OS, m.Arch)
		if err != nil {
			u.Status = "unavailable"
			break
		}
		u.Status, u.SHA256, u.Size = "ready", r.SHA256, r.Size
		// The network may recover after the job timeout, or the server
		// may have restarted while the client was restoring its worker.
		if m.LatencyMS > 0 && h.hostdHub.RolledBack(m, r.SHA256) {
			u.Status = "rolled_back"
		}
	}
	return u
}

func (u DeviceUpgrade) busy() bool {
	return u.Status == "queued" || u.Status == "downloading" || u.Status == "verifying" || u.Status == "restarting"
}

func (h *libraryHost) upgradeStatus(s MCPStatusSnapshot) map[string]DeviceUpgrade {
	out := make(map[string]DeviceUpgrade)
	target := cmp.Or(s.TargetVersion, s.BundledVersion)
	for _, m := range s.Clients {
		if m.CollectOnly {
			continue
		}
		out[m.Name] = h.offer(m, target)
	}
	h.upgrades.Lock()
	defer h.upgrades.Unlock()
	for name, job := range h.upgrades.entries {
		live, online := out[name]
		switch {
		case job.busy():
			out[name] = job
		case job.Version != target:
			continue
		case job.Status == "failed" || job.Status == "rolled_back":
			retry := online && live.Status == "ready" && job.SHA256 == live.SHA256
			offline := !online && slices.ContainsFunc(s.Offline, func(m acp.HerdrMachine) bool { return m.Name == name })
			if retry || offline {
				out[name] = job
			}
		case job.Status == "updated" && online && live.Status == "current":
			out[name] = job
		}
	}
	return out
}

func UpgradeDevices(l *Library, request UpgradeRequest) (MCPStatusSnapshot, error) {
	return l.host.startUpgrade(request)
}

// Check the entire confirmation before reserving any devices. All requests
// share one worker so concurrent tabs cannot restart multiple clients at once.
func (h *libraryHost) startUpgrade(req UpgradeRequest) (MCPStatusSnapshot, error) {
	if len(req.Devices) == 0 || len(req.Devices) > 128 {
		return MCPStatusSnapshot{}, acp.ErrDeviceChanged
	}
	s := h.mcpStatus()
	states := make(map[string]DeviceUpgrade, len(req.Devices))
	for _, d := range req.Devices {
		state := s.Upgrades[d.Name]
		_, duplicate := states[d.Name]
		if duplicate || d.ConnectedMS <= 0 || d.SHA256 == "" || state.SHA256 != d.SHA256 || state.Version != d.Version ||
			state.Status != "ready" && state.Status != "failed" && state.Status != "rolled_back" || !h.sameConnection(d) {
			return MCPStatusSnapshot{}, acp.ErrDeviceChanged
		}
		state.Status, state.Error, state.Percent = "queued", "", 0
		states[d.Name] = state
	}
	jobs := &h.upgrades
	jobs.Lock()
	for name := range states {
		if jobs.entries[name].busy() || jobs.restarting[name] {
			jobs.Unlock()
			return MCPStatusSnapshot{}, errors.New("设备正在更新或重启")
		}
	}
	if jobs.entries == nil {
		jobs.entries = make(map[string]DeviceUpgrade)
	}
	for name, state := range states {
		jobs.entries[name] = state
	}
	start := len(jobs.queue) == 0
	jobs.queue = append(jobs.queue, req.Devices...)
	jobs.Unlock()
	h.hostdChanged()
	if start {
		go h.runUpgrades()
	}
	return h.mcpStatus(), nil
}

func (h *libraryHost) runUpgrades() {
	jobs := &h.upgrades
	jobs.Lock()
	defer jobs.Unlock()
	for len(jobs.queue) > 0 {
		req := jobs.queue[0]
		state := jobs.entries[req.Name]
		jobs.Unlock()
		h.runUpgrade(req, state)
		jobs.Lock()
		jobs.queue = jobs.queue[1:]
	}
}

func (h *libraryHost) runUpgrade(req UpgradeTarget, state DeviceUpgrade) {
	publish := func(status, reason string) {
		state.Status, state.Error = status, reason
		h.upgrades.Lock()
		h.upgrades.entries[req.Name] = state
		h.upgrades.Unlock()
		h.hostdChanged()
	}
	parent := cmp.Or(h.ctx, context.Background())
	target := cmp.Or(h.hostdHub.DeviceSnapshot().Target, hostd.Version)
	if req.Version != target || !h.sameConnection(req) || parent.Err() != nil {
		publish("failed", acp.ErrDeviceChanged.Error())
		return
	}
	publish("downloading", "")
	ctx, cancel := context.WithTimeout(parent, 165*time.Second)
	err := h.hostdHub.Upgrade(ctx, req.Name, req.ConnectedMS, req.Version, req.SHA256, func(percent int) {
		if percent <= state.Percent {
			return
		}
		state.Percent = percent
		if percent == 100 {
			publish("verifying", "")
		} else {
			publish("downloading", "")
		}
	})
	cancel()
	if err != nil && (errors.Is(err, acp.ErrDeviceChanged) || h.sameConnection(req)) {
		publish("failed", err.Error())
		return
	}
	// A lost ACK can still be followed by a verified reconnection.
	publish("restarting", "")
	switch h.awaitReconnect(parent, req) {
	case reconnected:
		state.Percent = 100
		publish("updated", "")
	case rolledBack:
		publish("rolled_back", "")
	default:
		publish("failed", "等待客户端重连超时")
	}
}

type reconnectResult uint8

const (
	reconnectTimeout reconnectResult = iota
	reconnected
	rolledBack
)

func (h *libraryHost) awaitReconnect(parent context.Context, req UpgradeTarget) reconnectResult {
	ctx, cancel := context.WithTimeout(parent, time.Minute)
	defer cancel()
	poll := time.NewTicker(250 * time.Millisecond)
	defer poll.Stop()
	for {
		for _, m := range h.hostdHub.Machines() {
			if m.Name != req.Name || m.ConnectedMS == req.ConnectedMS || m.LatencyMS <= 0 {
				continue
			}
			if req.Version == "" || m.HostdVersion == req.Version {
				return reconnected
			}
			if h.hostdHub.RolledBack(m, req.SHA256) {
				return rolledBack
			}
		}
		select {
		case <-ctx.Done():
			return reconnectTimeout
		case <-poll.C:
		}
	}
}

func (h *libraryHost) sameConnection(req UpgradeTarget) bool {
	for _, m := range h.hostdHub.Machines() {
		if m.Name == req.Name {
			return m.ConnectedMS == req.ConnectedMS
		}
	}
	return false
}
