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
	Name        string `json:"name"`
	ConnectedMS int64  `json:"connected_ms"`
	Version     string `json:"version"`
	SHA256      string `json:"sha256"`
}

type DeviceUpgrade struct {
	Status  string `json:"status"`
	Version string `json:"version"`
	SHA256  string `json:"sha256,omitempty"`
	Size    int64  `json:"size,omitempty"`
	Error   string `json:"error,omitempty"`
}

type upgradeJobs struct {
	sync.Mutex
	entries map[string]DeviceUpgrade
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
	}
	return u
}

func (u DeviceUpgrade) busy() bool { return u.Status == "downloading" || u.Status == "restarting" }

func (h *libraryHost) upgradeStatus(s MCPStatusSnapshot) map[string]DeviceUpgrade {
	out := make(map[string]DeviceUpgrade)
	target := cmp.Or(s.TargetVersion, s.BundledVersion)
	for _, m := range s.Clients {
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
		case job.Status == "failed":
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

func UpgradeDevice(l *Library, request UpgradeRequest) (MCPStatusSnapshot, error) {
	return l.host.startUpgrade(request)
}

func (h *libraryHost) startUpgrade(req UpgradeRequest) (MCPStatusSnapshot, error) {
	s := h.mcpStatus()
	state := s.Upgrades[req.Name]
	if req.ConnectedMS <= 0 || req.SHA256 == "" || state.SHA256 != req.SHA256 || state.Version != req.Version || state.Status != "ready" && state.Status != "failed" {
		return MCPStatusSnapshot{}, acp.ErrDeviceChanged
	}
	for _, m := range s.Clients {
		if m.Name == req.Name && m.ConnectedMS == req.ConnectedMS {
			h.upgrades.Lock()
			if h.upgrades.entries == nil {
				h.upgrades.entries = make(map[string]DeviceUpgrade)
			}
			if h.upgrades.entries[req.Name].busy() {
				h.upgrades.Unlock()
				return MCPStatusSnapshot{}, errors.New("该设备正在更新")
			}
			state.Status, state.Error = "downloading", ""
			h.upgrades.entries[req.Name] = state
			h.upgrades.Unlock()
			h.hostdChanged()
			go h.runUpgrade(req, state)
			return h.mcpStatus(), nil
		}
	}
	return MCPStatusSnapshot{}, acp.ErrDeviceChanged
}

func (h *libraryHost) runUpgrade(req UpgradeRequest, state DeviceUpgrade) {
	publish := func(status, reason string) {
		state.Status, state.Error = status, reason
		h.upgrades.Lock()
		h.upgrades.entries[req.Name] = state
		h.upgrades.Unlock()
		h.hostdChanged()
	}
	parent := cmp.Or(h.ctx, context.Background())
	ctx, cancel := context.WithTimeout(parent, 165*time.Second)
	err := h.hostdHub.Upgrade(ctx, req.Name, req.ConnectedMS, req.Version, req.SHA256)
	cancel()
	if err != nil && h.sameConnection(req) {
		publish("failed", err.Error())
		return
	}
	// An ACK only means that the replacement was staged. Check the new
	// connection independently, including when the old socket lost its ACK.
	publish("restarting", "")
	wait := time.NewTimer(60 * time.Second)
	defer wait.Stop()
	poll := time.NewTicker(250 * time.Millisecond)
	defer poll.Stop()
	for {
		if h.upgradeConfirmed(req) {
			publish("updated", "")
			return
		}
		select {
		case <-parent.Done():
			publish("failed", "等待客户端重连超时")
			return
		case <-wait.C:
			publish("failed", "等待客户端重连超时")
			return
		case <-poll.C:
		}
	}
}

func (h *libraryHost) upgradeConfirmed(req UpgradeRequest) bool {
	for _, m := range h.hostdHub.Machines() {
		if m.Name == req.Name && m.ConnectedMS != req.ConnectedMS && m.HostdVersion == req.Version && m.LatencyMS > 0 {
			return true
		}
	}
	return false
}

func (h *libraryHost) sameConnection(req UpgradeRequest) bool {
	for _, m := range h.hostdHub.Machines() {
		if m.Name == req.Name {
			return m.ConnectedMS == req.ConnectedMS
		}
	}
	return false
}
