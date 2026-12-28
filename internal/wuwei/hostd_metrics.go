package wuwei

import (
	"context"
	"errors"
	"net/http"
	"time"

	"wuwei.local/app/internal/acp"
)

// Value uses percentages for CPU, memory and free disk space, counts otherwise.
type MetricAlert struct {
	Kind   string  `json:"kind"`
	TimeMS int64   `json:"time_ms"`
	Value  float64 `json:"value"`
}

type DeviceMetrics struct {
	DeviceID string            `json:"device_id"`
	AsOfMS   int64             `json:"as_of_ms"`
	Points   []acp.MetricPoint `json:"points"`
	Alerts   []MetricAlert     `json:"alerts,omitempty"`
}

// Include only gauges actually measured. An absent disk or collector does
// not supply a zero reading.
func metricReadings(p acp.MetricPoint) []MetricAlert {
	var readings []MetricAlert
	add := func(kind string, value float64) {
		readings = append(readings, MetricAlert{Kind: kind, TimeMS: p.TimeMS, Value: value})
	}
	add("cpu", p.CPU)
	if p.MemoryTotal > 0 {
		add("memory", 100*float64(p.MemoryUsed)/float64(p.MemoryTotal))
	}
	if p.DiskTotal > 0 {
		add("disk", 100*float64(p.DiskFree)/float64(p.DiskTotal))
	}
	if p.Outbox {
		add("pending", float64(p.Pending))
	}
	return readings
}

func (r MonitorRules) breached(kind string, v float64) bool {
	switch kind {
	case "cpu":
		return v >= r.CPU
	case "memory":
		return v >= r.Memory
	case "disk":
		return v <= r.Disk
	case "pending":
		return v >= float64(r.Pending)
	}
	return false
}

func dropIncrease(prev, p acp.MetricPoint) float64 {
	if !prev.Outbox || !p.Outbox || prev.TimeMS <= 0 || p.TimeMS <= prev.TimeMS || p.Uptime < prev.Uptime || p.Dropped <= prev.Dropped {
		return 0
	}
	// Across an offline gap a restarted worker may already have exceeded
	// the previous uptime. Check elapsed time against server timestamps.
	seconds := (p.TimeMS - prev.TimeMS) / 1000
	elapsed := p.Uptime - prev.Uptime
	if elapsed > uint64(seconds+5) || int64(elapsed) < seconds-5 {
		return 0
	}
	return float64(p.Dropped - prev.Dropped)
}

// Show the most recent observation per rule under the current settings.
func (r MonitorRules) recentAlerts(points []acp.MetricPoint) []MetricAlert {
	var out []MetricAlert
	seen := map[string]bool{}
	for i := len(points) - 1; i >= 0; i-- {
		p := points[i]
		for _, a := range metricReadings(p) {
			if !seen[a.Kind] && r.breached(a.Kind, a.Value) {
				seen[a.Kind] = true
				out = append(out, a)
			}
		}
		if p.Outbox && !seen["dropped"] {
			j := i - 1
			for j >= 0 && !points[j].Outbox {
				j--
			}
			if j < 0 {
				continue
			}
			if delta := dropIncrease(points[j], p); delta > 0 {
				seen["dropped"] = true
				out = append(out, MetricAlert{Kind: "dropped", TimeMS: p.TimeMS, Value: delta})
			}
		}
	}
	return out
}

func HostdMetrics(ctx context.Context, l *Library, deviceID string) (DeviceMetrics, error) {
	return l.host.deviceMetrics(ctx, deviceID)
}

func (h *libraryHost) deviceMetrics(ctx context.Context, deviceID string) (DeviceMetrics, error) {
	if deviceID == "" {
		return DeviceMetrics{}, acp.ErrDeviceChanged
	}
	h.hostdHub.TrackDevices(h.data)
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	points, err := h.hostdHub.MetricHistory(ctx, deviceID)
	if err != nil {
		if errors.Is(err, acp.ErrDeviceChanged) || ctx.Err() != nil {
			return DeviceMetrics{}, err
		}
		return DeviceMetrics{}, errors.New("无法读取设备监控历史")
	}
	if points == nil {
		points = []acp.MetricPoint{}
	}
	return DeviceMetrics{DeviceID: deviceID, AsOfMS: time.Now().UnixMilli(), Points: points, Alerts: h.monitorRules().recentAlerts(points)}, nil
}

func (h *libraryHost) metricHistory(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	report, err := h.deviceMetrics(r.Context(), r.URL.Query().Get("device_id"))
	if err != nil {
		code := http.StatusServiceUnavailable
		if errors.Is(err, acp.ErrDeviceChanged) {
			code = http.StatusNotFound
		}
		apiError(w, code, err)
		return
	}
	writeJSON(w, http.StatusOK, report)
}
