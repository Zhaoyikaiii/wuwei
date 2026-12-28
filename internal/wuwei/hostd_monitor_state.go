package wuwei

import (
	"crypto/rand"
	"maps"
	"slices"
	"time"

	"wuwei.local/app/internal/acp"
)

const monitorEventLimit = 100

type monitoredDevice struct {
	disconnected time.Time
	offline      bool
	active       map[string]float64
	counter      acp.MetricPoint
	delta        float64
}

func (m *hostdMonitor) setRules(r MonitorRules) {
	m.rules = r
	// A threshold change alone cannot establish that a device recovered.
	// Keep breaches that still qualify so the next poll cannot duplicate them.
	for _, d := range m.devices {
		maps.DeleteFunc(d.active, func(kind string, v float64) bool { return !r.breached(kind, v) })
	}
}

// observe is deterministic with respect to observation time. Only a device
// actually seen online in this server lifetime can have a disconnect.
func (m *hostdMonitor) observe(now time.Time, s acp.DeviceSnapshot) (map[string][]MetricAlert, bool) {
	paired := make(map[string]bool, len(s.Devices))
	online := make(map[string]*acp.HostMetrics, len(s.Clients))
	for _, d := range s.Devices {
		if d.DeviceID != "" {
			paired[d.DeviceID] = !d.Disabled
		}
	}
	for _, c := range s.Clients {
		online[c.DeviceID] = c.Metrics
	}
	maps.DeleteFunc(m.devices, func(id string, _ *monitoredDevice) bool { return !paired[id] })
	m.events = slices.DeleteFunc(m.events, func(e MonitorEvent) bool { _, ok := paired[e.DeviceID]; return !ok })

	changed := false
	emit := func(id, kind string, recovered bool, value float64) {
		if len(m.events) == monitorEventLimit {
			m.events = slices.Delete(m.events, 0, 1)
		}
		m.events = append(m.events, MonitorEvent{
			ID: rand.Text(), DeviceID: id, Kind: kind, Recovered: recovered, Value: value, TimeMS: now.UnixMilli(),
		})
		changed = true
	}
	var live map[string][]MetricAlert
	for _, profile := range s.Devices {
		id := profile.DeviceID
		if !paired[id] {
			continue
		}
		d := m.devices[id]
		sample, connected := online[id]
		if !connected {
			if d == nil {
				continue
			}
			if d.disconnected.IsZero() {
				d.disconnected = now
			}
			elapsed := now.Sub(d.disconnected)
			if !d.offline && elapsed >= time.Duration(m.rules.OfflineSec)*time.Second {
				d.offline = true
				emit(id, "offline", false, float64(elapsed/time.Second))
			}
			continue
		}
		if d == nil {
			d = &monitoredDevice{active: make(map[string]float64)}
			m.devices[id] = d
		}
		if d.offline {
			emit(id, "offline", true, float64(max(0, now.Sub(d.disconnected)/time.Second)))
		}
		d.disconnected, d.offline = time.Time{}, false

		// A live socket can have no usable metrics yet. Keep any outstanding
		// resource alerts until the relevant gauge is measured again.
		if sample == nil || sample.SampleMS <= 0 || sample.SampleMS < now.Add(-35*time.Second).UnixMilli() || sample.SampleMS > now.UnixMilli() {
			continue
		}
		p := acp.MetricPoint{
			TimeMS: sample.SampleMS, CPU: sample.CPU, MemoryUsed: sample.MemoryUsed, MemoryTotal: sample.MemoryTotal,
			DiskFree: sample.DiskFree, DiskTotal: sample.DiskTotal, Uptime: sample.Uptime,
		}
		if c := sample.Collector; c != nil && c.Outbox {
			p.Outbox, p.Pending, p.Dropped = true, c.Pending, c.Dropped
		}
		var alerts []MetricAlert
		for _, g := range metricReadings(p) {
			_, active := d.active[g.Kind]
			if m.rules.breached(g.Kind, g.Value) {
				if !active {
					emit(id, g.Kind, false, g.Value)
				}
				d.active[g.Kind] = g.Value
				alerts = append(alerts, g)
			} else if active {
				delete(d.active, g.Kind)
				emit(id, g.Kind, true, g.Value)
			}
		}
		if p.Outbox {
			if p.TimeMS > d.counter.TimeMS {
				d.delta = dropIncrease(d.counter, p)
				d.counter = p
				if d.delta > 0 {
					emit(id, "dropped", false, d.delta)
				}
			}
			if d.delta > 0 && d.counter.TimeMS == p.TimeMS {
				alerts = append(alerts, MetricAlert{Kind: "dropped", TimeMS: p.TimeMS, Value: d.delta})
			}
		}
		if len(alerts) > 0 {
			if live == nil {
				live = make(map[string][]MetricAlert)
			}
			live[id] = alerts
		}
	}
	return live, changed
}
