package acp

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

const (
	metricMinutes       = 24 * 60
	metricWriteInterval = 10 * time.Second
	maxPendingMetrics   = 8192
)

const metricSchema = `
CREATE TABLE IF NOT EXISTS metric_history (
	device TEXT NOT NULL,
	minute INTEGER NOT NULL,
	point BLOB NOT NULL CHECK(length(point) BETWEEN 1 AND 1024),
	PRIMARY KEY(device,minute)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS metric_expiry ON metric_history(minute);`

var errMetricHistory = errors.New("设备指标历史暂不可用")

// MetricPoint is one server-timestamped host summary. Keep it independent
// of HostMetrics so process details and usage never reach the database.
type MetricPoint struct {
	TimeMS      int64   `json:"time_ms"`
	CPU         float64 `json:"cpu"`
	MemoryUsed  uint64  `json:"memory_used"`
	MemoryTotal uint64  `json:"memory_total"`
	DiskFree    uint64  `json:"disk_free"`
	DiskTotal   uint64  `json:"disk_total"`
	Agents      uint32  `json:"agents"`
	Outbox      bool    `json:"outbox"`
	Pending     uint64  `json:"pending"`
	Dropped     uint64  `json:"dropped"`
	Uptime      uint64  `json:"uptime"`
}

func metricPoint(m *HostMetrics) MetricPoint {
	v := MetricPoint{
		TimeMS: m.SampleMS, CPU: m.CPU, Uptime: m.Uptime, MemoryUsed: m.MemoryUsed, MemoryTotal: m.MemoryTotal,
		DiskFree: m.DiskFree, DiskTotal: m.DiskTotal,
	}
	var agents uint64
	for _, a := range m.Agents {
		agents += uint64(a.Running)
	}
	if a := m.Activity; a != nil {
		// Older summaries do not count Gemini. A malformed optional row
		// must not reduce the counts from the original three providers.
		agents = max(agents, uint64(len(a.Processes))+uint64(a.Omitted))
	}
	v.Agents = uint32(min(agents, math.MaxUint32))
	if c := m.Collector; c != nil {
		v.Outbox, v.Pending, v.Dropped = c.Outbox, c.Pending, c.Dropped
	}
	return v
}

type metricBucket struct {
	device string
	minute int64
}

type wsMetricHistory struct {
	// The socket reader only takes mu. Opening SQLite, flushing and deleting
	// revoked identities serialize on writer, never on the event journal.
	writer     sync.Mutex
	path       string
	swept      int64
	failed     atomic.Bool
	mu         sync.Mutex
	db         *sql.DB
	pending    map[metricBucket]MetricPoint
	stop, done chan struct{}
	closed     bool
}

func (s *wsMetricHistory) load(dir string) {
	s.path = filepath.Join(dir, "hostd-metrics.sqlite")
	if _, err := os.Lstat(s.path); errors.Is(err, os.ErrNotExist) {
		return
	}
	// Existing history is immediately queryable. Do not hydrate it into
	// DeviceSnapshot or read an entire day's points during startup.
	s.flush(time.Now())
	s.mu.Lock()
	s.startLocked()
	s.mu.Unlock()
}

func (h *WSHub) recordMetric(p *wsPeer, m *HostMetrics) {
	point := metricPoint(m)
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.peers[p.machine.Name] == p && p.ctx.Err() == nil {
		h.history.queue(p.machine.DeviceID, point)
	}
}

func (s *wsMetricHistory) queue(device string, v MetricPoint) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.path == "" {
		return
	}
	key := metricBucket{device: device, minute: v.TimeMS / 60_000}
	if s.pending == nil {
		s.pending = make(map[metricBucket]MetricPoint)
	}
	old, exists := s.pending[key]
	if !exists && len(s.pending) >= maxPendingMetrics {
		s.failed.Store(true)
		return
	}
	if !exists || old.TimeMS <= v.TimeMS {
		s.pending[key] = v
	}
	s.startLocked()
}

func (s *wsMetricHistory) startLocked() {
	if s.closed || s.stop != nil {
		return
	}
	s.stop, s.done = make(chan struct{}), make(chan struct{})
	go func() {
		defer close(s.done)
		ticker := time.NewTicker(metricWriteInterval)
		defer ticker.Stop()
		s.flush(time.Now())
		for {
			select {
			case t := <-ticker.C:
				s.flush(t)
			case <-s.stop:
				s.flush(time.Now())
				return
			}
		}
	}()
}

func (s *wsMetricHistory) close() {
	s.mu.Lock()
	if s.path == "" || s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	if s.stop == nil {
		s.mu.Unlock()
		return
	}
	close(s.stop)
	s.mu.Unlock()
	<-s.done
	s.writer.Lock()
	defer s.writer.Unlock()
	if s.db != nil {
		s.db.Close()
	}
}

func (s *wsMetricHistory) flush(now time.Time) {
	s.writer.Lock()
	defer s.writer.Unlock()
	minute := now.UnixMilli() / 60_000
	s.mu.Lock()
	if len(s.pending) == 0 && s.swept == minute {
		s.mu.Unlock()
		return
	}
	maps.DeleteFunc(s.pending, func(k metricBucket, _ MetricPoint) bool { return k.minute <= minute-metricMinutes })
	batch := maps.Clone(s.pending)
	s.mu.Unlock()
	if s.db == nil {
		db, err := openHostDatabase(s.path, metricSchema, 32768)
		if err != nil {
			s.failed.Store(true)
			return
		}
		s.mu.Lock()
		s.db = db
		s.mu.Unlock()
	}
	if err := s.writeBatch(batch, minute); err != nil {
		s.failed.Store(true)
		return
	}
	s.swept = minute
	s.mu.Lock()
	for key, v := range batch {
		// A new sample may have replaced this bucket during the commit.
		if s.pending[key] == v {
			delete(s.pending, key)
		}
	}
	s.mu.Unlock()
	s.failed.Store(false)
}

func (s *wsMetricHistory) writeBatch(batch map[metricBucket]MetricPoint, minute int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if s.swept != minute {
		if _, err := tx.Exec("DELETE FROM metric_history WHERE minute<=?", minute-metricMinutes); err != nil {
			return err
		}
	}
	if len(batch) == 0 {
		return tx.Commit()
	}
	stmt, err := tx.Prepare("INSERT OR REPLACE INTO metric_history(device,minute,point) VALUES(?,?,?)")
	if err != nil {
		return err
	}
	defer stmt.Close()
	for k, v := range batch {
		raw, err := json.Marshal(v)
		if err != nil {
			return err
		}
		if _, err := stmt.Exec(k.device, k.minute, raw); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *wsMetricHistory) removeDevice(id string) {
	s.writer.Lock()
	defer s.writer.Unlock()
	s.mu.Lock()
	maps.DeleteFunc(s.pending, func(k metricBucket, _ MetricPoint) bool { return k.device == id })
	s.mu.Unlock()
	if s.db != nil {
		if _, err := s.db.Exec("DELETE FROM metric_history WHERE device=?", id); err != nil {
			s.failed.Store(true)
		}
	}
}

func (h *WSHub) knownDevice(id string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	_, ok := h.registry.devices[id]
	return ok
}

// MetricHistory returns the last sample per minute over the most recent
// 1,440 minutes, including the current minute. Disabled devices keep history.
func (h *WSHub) MetricHistory(ctx context.Context, deviceID string) ([]MetricPoint, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if !h.knownDevice(deviceID) {
		return nil, ErrDeviceChanged
	}
	points, err := h.history.read(ctx, deviceID, time.Now().UnixMilli()/60_000)
	if !h.knownDevice(deviceID) {
		return nil, ErrDeviceChanged
	}
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		h.history.failed.Store(true)
		return nil, errMetricHistory
	}
	return points, nil
}

func (s *wsMetricHistory) read(ctx context.Context, device string, minute int64) ([]MetricPoint, error) {
	// Read pending buckets first. A concurrent successful commit may also
	// appear in SQLite, so merge by minute and prefer the newest sample.
	points := map[int64]MetricPoint{}
	s.mu.Lock()
	db := s.db
	for k, v := range s.pending {
		if k.device == device && k.minute > minute-metricMinutes && k.minute <= minute {
			points[k.minute] = v
		}
	}
	s.mu.Unlock()
	if db != nil {
		rows, err := db.QueryContext(ctx, "SELECT minute,point FROM metric_history WHERE device=? AND minute>? AND minute<=?", device, minute-metricMinutes, minute)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var bucket int64
			var raw []byte
			var v MetricPoint
			if err := rows.Scan(&bucket, &raw); err != nil {
				return nil, err
			}
			if json.Unmarshal(raw, &v) != nil || v.TimeMS/60_000 != bucket || v.CPU < 0 || v.CPU > 100 || v.MemoryTotal == 0 || v.MemoryUsed > v.MemoryTotal || v.DiskFree > v.DiskTotal {
				return nil, errMetricHistory
			}
			if v.TimeMS > points[bucket].TimeMS {
				points[bucket] = v
			}
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
	} else if s.failed.Load() {
		return nil, errMetricHistory
	}
	out := slices.SortedFunc(maps.Values(points), func(a, b MetricPoint) int { return cmp.Compare(a.TimeMS, b.TimeMS) })
	if out == nil {
		return []MetricPoint{}, nil
	}
	return out, nil
}
