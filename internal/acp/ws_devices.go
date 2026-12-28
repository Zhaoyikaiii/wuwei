package acp

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/mod/semver"
)

// Only peers can handle requests. History is server-wide, independent of vaults.
type wsDevices struct {
	once       sync.Once
	path       string
	fileMu     sync.Mutex
	lastSave   atomic.Int64
	loadFailed bool
	saveFailed atomic.Bool
	// Protected by WSHub.mu, together with peers.
	offline map[string]HerdrMachine
	target  string
}

type deviceFile struct {
	Target   string         `json:"target_version,omitempty"`
	Machines []HerdrMachine `json:"devices"`
}

type DeviceSnapshot struct {
	Clients, Offline []HerdrMachine
	Devices          []DeviceProfile
	Target           string
	Warning          bool
}

// TrackDevices runs before accepting the first connection. Even a record
// written while connected must be treated as offline after a restart.
func (h *WSHub) TrackDevices(dir string) {
	d := &h.devices
	d.once.Do(func() {
		h.registry.load(dir)
		if dir == "" {
			return
		}
		h.events.load(dir, h.registry.devices)
		h.history.load(dir)
		d.path = filepath.Join(dir, "hostd-devices.json")
		fi, err := os.Lstat(d.path)
		if errors.Is(err, os.ErrNotExist) {
			return
		}
		d.loadFailed = true
		if err != nil || !fi.Mode().IsRegular() {
			return
		}
		var state deviceFile
		raw, err := os.ReadFile(d.path)
		if err != nil || json.Unmarshal(raw, &state) != nil || state.Machines == nil || !validTarget(state.Target) {
			return
		}
		offline := make(map[string]HerdrMachine, len(state.Machines))
		for _, m := range state.Machines {
			if !validMachineName(m.Name) || m.LastSeenMS <= 0 || offline[m.Name].Name != "" {
				return
			}
			offline[m.Name] = offlineMachine(m)
		}
		d.offline, d.target = offline, state.Target
		d.loadFailed = false
	})
}

func validMachineName(name string) bool {
	return name != "local" && name != "__local__" && wsMachineName.MatchString(name)
}

func validTarget(v string) bool {
	if v == "" {
		return true
	}
	core, _, _ := strings.Cut(v, "-")
	core, _, _ = strings.Cut(core, "+")
	return len(v) <= 128 && strings.Count(core, ".") == 2 && semver.IsValid("v"+v)
}

// Keep a whitelist of metadata. No port, connection state, RTT or session data.
func offlineMachine(m HerdrMachine) HerdrMachine {
	return HerdrMachine{DeviceID: m.DeviceID, Name: m.Name, Host: m.Host, OS: m.OS, Arch: m.Arch, CollectOnly: m.CollectOnly,
		HostdVersion: m.HostdVersion, Version: m.Version, LastSeenMS: m.LastSeenMS,
		Transport: "ws", State: "disconnected"}
}

func (h *WSHub) rememberOffline(m HerdrMachine) {
	if h.devices.offline == nil {
		h.devices.offline = make(map[string]HerdrMachine)
	}
	h.devices.offline[m.Name] = offlineMachine(m)
}

func (h *WSHub) DeviceSnapshot() DeviceSnapshot {
	h.mu.RLock()
	defer h.mu.RUnlock()
	d := &h.devices
	s := DeviceSnapshot{Devices: h.registry.list(), Clients: make([]HerdrMachine, 0, len(h.peers)), Target: d.target,
		Warning: h.registry.failed || d.loadFailed || d.saveFailed.Load() || h.events.failed.Load() || h.history.failed.Load()}
	for _, p := range h.peers {
		s.Clients = append(s.Clients, p.status())
	}
	for _, m := range d.offline {
		s.Offline = append(s.Offline, m)
	}
	byName := func(a, b HerdrMachine) int { return strings.Compare(a.Name, b.Name) }
	slices.SortFunc(s.Clients, byName)
	slices.SortFunc(s.Offline, byName)
	return s
}

func (h *WSHub) checkpointDevices(now time.Time) {
	d := &h.devices
	last := d.lastSave.Load()
	if d.path != "" && now.Unix()-last >= 60 && d.lastSave.CompareAndSwap(last, now.Unix()) {
		// Don't block responses on the socket reader while writing the checkpoint.
		go h.saveDevices()
	}
}

func (h *WSHub) saveDevices() {
	d := &h.devices
	if d.path == "" || d.loadFailed {
		return
	}
	d.fileMu.Lock()
	defer d.fileMu.Unlock()
	_ = d.persist(h.DeviceSnapshot())
}

// Serialize snapshots before reading the live set so an earlier disconnect
// cannot overwrite a later reconnect. Never publish a partial file.
func (d *wsDevices) persist(s DeviceSnapshot) error {
	if d.path == "" {
		return nil
	}
	if d.loadFailed || writeDeviceFile(d.path, s) != nil {
		d.saveFailed.Store(true)
		return errors.New("无法保存设备记录")
	}
	d.lastSave.Store(time.Now().Unix())
	d.saveFailed.Store(false)
	return nil
}

func writeDeviceFile(path string, s DeviceSnapshot) error {
	state := deviceFile{Target: s.Target, Machines: make([]HerdrMachine, 0, len(s.Clients)+len(s.Offline))}
	for _, m := range s.Clients {
		state.Machines = append(state.Machines, offlineMachine(m))
	}
	state.Machines = append(state.Machines, s.Offline...)
	return writePrivateJSON(path, state)
}

func writePrivateJSON(path string, state any) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".hostd-devices-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(state)
	if closeErr := f.Close(); err != nil {
		return err
	} else if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}

// Update a copy first. A failed write leaves the visible selection unchanged.
// New connections can proceed while writing and will save their own snapshot.
func (h *WSHub) SetTargetVersion(version string) error {
	version = strings.TrimSpace(version)
	if strings.HasPrefix(version, "v") && len(version) > 1 {
		version = version[1:]
	}
	if !validTarget(version) {
		return errors.New("请输入完整的 hostd 版本号")
	}
	d := &h.devices
	d.fileMu.Lock()
	defer d.fileMu.Unlock()
	s := h.DeviceSnapshot()
	s.Target = version
	if err := d.persist(s); err != nil {
		return err
	}
	h.mu.Lock()
	d.target = version
	h.mu.Unlock()
	return nil
}

var ErrDeviceChanged = errors.New("设备状态已变化，请刷新后重试")

func (h *WSHub) ForgetDevice(name string, lastSeen int64) error {
	d := &h.devices
	d.fileMu.Lock()
	defer d.fileMu.Unlock()
	s := h.DeviceSnapshot()
	i := slices.IndexFunc(s.Offline, func(m HerdrMachine) bool { return m.Name == name && m.LastSeenMS == lastSeen })
	if i < 0 {
		return ErrDeviceChanged
	}
	s.Offline = slices.Delete(s.Offline, i, i+1)
	if err := d.persist(s); err != nil {
		return err
	}
	h.mu.Lock()
	// Leave any newly connected/disconnected incarnation alone.
	if d.offline[name].LastSeenMS == lastSeen {
		delete(d.offline, name)
	}
	h.mu.Unlock()
	return nil
}
