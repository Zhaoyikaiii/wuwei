package wuwei

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"time"
)

const monitorFile = "hostd-monitor.json"

type MonitorRules struct {
	CPU        float64 `json:"cpu"`
	Memory     float64 `json:"memory"`
	Disk       float64 `json:"disk"`
	Pending    uint64  `json:"pending"`
	OfflineSec int     `json:"offline_sec"`
}

type MonitorStatus struct {
	Rules   MonitorRules   `json:"rules"`
	Events  []MonitorEvent `json:"events"`
	Warning bool           `json:"warning,omitempty"`
}

type MonitorEvent struct {
	ID        string  `json:"id"`
	DeviceID  string  `json:"device_id"`
	Kind      string  `json:"kind"`
	TimeMS    int64   `json:"time_ms"`
	Recovered bool    `json:"recovered"`
	Value     float64 `json:"value"`
}

func defaultMonitorRules() MonitorRules {
	return MonitorRules{CPU: 90, Memory: 90, Disk: 5, Pending: 6144, OfflineSec: 60}
}

func (r MonitorRules) valid() bool {
	return r.CPU > 0 && r.CPU <= 100 && r.Memory > 0 && r.Memory <= 100 && r.Disk > 0 && r.Disk <= 100 &&
		r.Pending >= 1 && r.Pending <= 8192 && r.OfflineSec >= 10 && r.OfflineSec <= 86400
}

// One monitor belongs to the server and remains active across vault changes.
// Configuration writes have their own lock so polling never waits for disk.
type hostdMonitor struct {
	once    sync.Once
	cancel  context.CancelFunc
	done    chan struct{}
	fileMu  sync.Mutex
	mu      sync.Mutex
	rules   MonitorRules
	warning bool
	devices map[string]*monitoredDevice
	events  []MonitorEvent
}

func (h *libraryHost) startMonitor() {
	m := &h.monitor
	m.once.Do(func() {
		h.hostdHub.TrackDevices(h.data)
		rules, err := readMonitorRules(h.data)
		m.rules, m.warning = rules, err != nil
		m.devices = make(map[string]*monitoredDevice)
		m.events = make([]MonitorEvent, 0, monitorEventLimit)
		if h.ctx == nil || h.ctx.Err() != nil {
			return
		}
		ctx, cancel := context.WithCancel(h.ctx)
		m.cancel, m.done = cancel, make(chan struct{})
		go func() {
			defer close(m.done)
			ticker := time.NewTicker(10 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					if h.sampleMonitor(nil) {
						h.hostdChanged()
					}
				}
			}
		}()
	})
}

func (h *libraryHost) stopMonitor() {
	m := &h.monitor
	// Synchronize with startup without launching a worker for an unused hub.
	m.once.Do(func() {})
	if m.cancel != nil {
		m.cancel()
		<-m.done
	}
}

// Use one snapshot for both status and its alerts. A lifecycle notification
// already refreshes clients, so the caller decides whether to signal a change.
func (h *libraryHost) sampleMonitor(status *MCPStatusSnapshot) bool {
	h.startMonitor()
	m := &h.monitor
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.devices == nil {
		// Shutdown won the race with the first delayed lifecycle callback.
		return false
	}
	devices := h.hostdHub.DeviceSnapshot()
	now := time.Now()
	alerts, changed := m.observe(now, devices)
	if status != nil {
		status.Devices, status.Clients, status.Offline = devices.Devices, devices.Clients, devices.Offline
		status.TargetVersion, status.DeviceWarning = devices.Target, devices.Warning
		status.AsOfMS = now.UnixMilli()
		status.MetricAlerts = alerts
		status.Monitor = m.status()
	}
	return changed
}

// Caller holds mu. Return an independent, newest-first copy to each client.
func (m *hostdMonitor) status() *MonitorStatus {
	events := slices.Clone(m.events)
	slices.Reverse(events)
	return &MonitorStatus{Rules: m.rules, Events: events, Warning: m.warning}
}

func (h *libraryHost) monitorRules() MonitorRules {
	h.startMonitor()
	m := &h.monitor
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.rules
}

func SetMonitorRules(l *Library, rules MonitorRules) (MCPStatusSnapshot, error) {
	return l.host.setMonitorRules(rules)
}

func (h *libraryHost) setMonitorRules(rules MonitorRules) (MCPStatusSnapshot, error) {
	if !rules.valid() {
		return MCPStatusSnapshot{}, errors.New("资源阈值须大于 0 且不超过 100，待传事件数为 1 到 8192，离线延迟为 10 到 86400 秒")
	}
	h.startMonitor()
	m := &h.monitor
	m.fileMu.Lock()
	defer m.fileMu.Unlock()
	err := saveMonitorRules(h.data, rules)
	m.mu.Lock()
	m.warning = err != nil
	if err == nil {
		m.setRules(rules)
	}
	m.mu.Unlock()
	if err != nil {
		return MCPStatusSnapshot{}, errors.New("无法保存设备监控规则，请检查配置文件")
	}
	if h.ctx != nil {
		h.hostdChanged()
	}
	return h.mcpStatus(), nil
}

func readMonitorRules(dir string) (MonitorRules, error) {
	defaults := defaultMonitorRules()
	if dir == "" {
		return defaults, nil
	}
	path := filepath.Join(dir, monitorFile)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return defaults, nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > 4096 || runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		return defaults, errors.New("invalid device monitor file")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return defaults, err
	}
	var r MonitorRules
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if dec.Decode(&r) != nil || dec.Decode(new(any)) != io.EOF || !r.valid() {
		return defaults, errors.New("invalid device monitor rules")
	}
	return r, nil
}

func saveMonitorRules(dir string, r MonitorRules) error {
	if dir == "" {
		return nil
	}
	// Also check for corruption introduced since startup.
	if _, err := readMonitorRules(dir); err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".hostd-monitor-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = json.NewEncoder(f).Encode(r); err == nil {
		err = f.Sync()
	}
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(dir, monitorFile))
}
