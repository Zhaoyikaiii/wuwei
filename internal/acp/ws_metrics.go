package acp

import (
	"encoding/json"
	"regexp"
	"strings"
	"time"
)

const (
	wsMetricsV2     = "host.metrics.v2"
	activityLimit   = 64
	maxExactInteger = 1<<53 - 1
)

// Only the latest detailed sample belongs to a socket. MetricPoint is the
// separate allowlist of host-wide aggregates retained by the server.
type HostMetrics struct {
	SampleMS    int64                 `json:"sample_ms"`
	CPU         float64               `json:"cpu"`
	Cores       uint32                `json:"cores"`
	MemoryUsed  uint64                `json:"memory_used"`
	MemoryTotal uint64                `json:"memory_total"`
	DiskFree    uint64                `json:"disk_free"`
	DiskTotal   uint64                `json:"disk_total"`
	HostUptime  uint64                `json:"host_uptime"`
	Uptime      uint64                `json:"uptime"`
	HostdCPU    float64               `json:"hostd_cpu"`
	HostdMemory uint64                `json:"hostd_memory"`
	Disconnects uint32                `json:"disconnects"`
	Terminals   *TerminalStats        `json:"terminals,omitempty"`
	Collector   *CollectorStats       `json:"collector,omitempty"`
	Agents      map[string]AgentStats `json:"agents"`
	Activity    *AgentActivity        `json:"activity,omitempty"`
}
type AgentActivity struct {
	Details   bool           `json:"details"`
	Processes []AgentProcess `json:"processes"`
	Omitted   uint32         `json:"omitted"`
	Usage     []AgentUsage   `json:"usage"`
}
type AgentProcess struct {
	Kind       string  `json:"kind"`
	PID        uint32  `json:"pid"`
	StartedSec uint64  `json:"started_sec"`
	UptimeSec  uint64  `json:"uptime_sec"`
	CPU        float64 `json:"cpu"`
	Memory     uint64  `json:"memory"`
	Terminal   string  `json:"terminal,omitempty"`
	Project    string  `json:"project,omitempty"`
	Repo       string  `json:"repo,omitempty"`
	GroupID    string  `json:"group_id,omitempty"`
}
type AgentUsage struct {
	Terminal   string          `json:"terminal"`
	Kind       string          `json:"kind"`
	Tokens     *uint64         `json:"tokens,omitempty"`
	Model      string          `json:"model,omitempty"`
	LastTaskMS *uint64         `json:"last_task_ms,omitempty"`
	Breakdown  *TokenBreakdown `json:"breakdown,omitempty"`
}

// Mutually exclusive token counts. Only complete single-model samples qualify.
type TokenBreakdown struct {
	Input       uint64 `json:"input"`
	CachedInput uint64 `json:"cached_input"`
	CacheWrite  uint64 `json:"cache_write"`
	Output      uint64 `json:"output"`
}
type CollectorStats struct {
	Herdr         bool    `json:"herdr"`
	MCP           bool    `json:"mcp"`
	Hook          bool    `json:"hook"`
	Outbox        bool    `json:"outbox"`
	CollectOnly   bool    `json:"collect_only"`
	HCVersion     string  `json:"hc_version,omitempty"`
	MCPPort       *uint16 `json:"mcp_port,omitempty"`
	LastSuccessMS uint64  `json:"last_success_ms"`
	Failures      uint64  `json:"failures"`
	Pending       uint64  `json:"pending"`
	Dropped       uint64  `json:"dropped"`
}
type TerminalStats struct {
	Live   uint32 `json:"live"`
	Errors uint32 `json:"errors"`
}
type AgentStats struct {
	Installed bool   `json:"installed"`
	Version   string `json:"version,omitempty"`
	Running   uint32 `json:"running"`
}

var agentVersion = regexp.MustCompile(`^[0-9][0-9A-Za-z.+_-]{0,47}$`)
var hcVersion = regexp.MustCompile(`^[0-9A-Za-z.+_-]{1,128}$`)

func (p *wsPeer) receiveMetrics(now time.Time, raw json.RawMessage) *HostMetrics {
	var m HostMetrics
	// Decode activity separately. A malformed optional extension must not
	// discard a valid basic sample or override negotiated capabilities.
	wire := struct {
		*HostMetrics
		CPU        *float64 `json:"cpu"`
		MemoryUsed *uint64  `json:"memory_used"`
		DiskFree   *uint64  `json:"disk_free"`
		Collector  *struct {
			CollectorStats
			Pending *uint64 `json:"pending"`
			Dropped *uint64 `json:"dropped"`
		} `json:"collector"`
		Activity json.RawMessage `json:"activity"`
	}{HostMetrics: &m}
	// Missing readings must never become a measured zero, which could
	// incorrectly clear a live alert or indicate a full disk.
	if len(raw) > 96<<10 || !p.metricsV2 && len(raw) > 4096 || json.Unmarshal(raw, &wire) != nil ||
		wire.CPU == nil || wire.MemoryUsed == nil || m.DiskTotal > 0 && wire.DiskFree == nil {
		return nil
	}
	m.CPU, m.MemoryUsed = *wire.CPU, *wire.MemoryUsed
	if wire.DiskFree != nil {
		m.DiskFree = *wire.DiskFree
	}
	if m.Cores == 0 || m.Cores > 65536 ||
		m.CPU < 0 || m.CPU > 100 || m.HostdCPU < 0 || m.HostdCPU > 100 || m.MemoryTotal == 0 ||
		m.MemoryUsed > m.MemoryTotal || m.DiskFree > m.DiskTotal || len(m.Agents) != 3 {
		return nil
	}
	for _, key := range []string{"codex", "claude", "agy"} {
		agent, ok := m.Agents[key]
		if !ok || agent.Version != "" && !agentVersion.MatchString(agent.Version) {
			return nil
		}
	}
	if field := wire.Collector; field != nil {
		c := &field.CollectorStats
		if field.Pending != nil && field.Dropped != nil {
			c.Pending, c.Dropped = *field.Pending, *field.Dropped
		} else if c.Outbox {
			return nil
		}
		m.Collector = c
		if c.HCVersion != "" && !hcVersion.MatchString(c.HCVersion) {
			return nil
		}
		// Only the authenticated hello establishes the connection's mode.
		c.CollectOnly = p.machine.CollectOnly
		if c.CollectOnly {
			c.MCP = false
		}
		if !c.MCP {
			c.MCPPort = new(uint16)
		}
	}
	if p.metricsV2 {
		m.Activity = parseAgentActivity(wire.Activity, m.MemoryTotal)
	}
	m.SampleMS = now.UnixMilli()
	p.metrics.Store(&m)
	return &m
}

var (
	activityName    = regexp.MustCompile(`^[\p{L}\p{N} _.-]+$`)
	activityGroupID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,80}$`)
	codexModel      = regexp.MustCompile(`^(?:(?:gpt-|codex-)[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}|o[1-9][a-zA-Z0-9._-]{0,60})$`)
	claudeModel     = regexp.MustCompile(`^claude-[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}$`)
)

func activityLabel(name string) string {
	if len(name) > 96 || name == "." || name == ".." || strings.TrimSpace(name) != name || !activityName.MatchString(name) {
		return ""
	}
	return name
}

func parseAgentActivity(raw json.RawMessage, memory uint64) *AgentActivity {
	var in struct {
		Details   bool              `json:"details"`
		Processes []json.RawMessage `json:"processes"`
		Omitted   uint32            `json:"omitted"`
		Usage     json.RawMessage   `json:"usage"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &in) != nil || in.Processes == nil || len(in.Processes) > activityLimit {
		return nil
	}
	out := &AgentActivity{Details: in.Details, Omitted: in.Omitted, Processes: []AgentProcess{}, Usage: []AgentUsage{}}
	seen := make(map[uint32]bool)
	for _, row := range in.Processes {
		var p AgentProcess
		// Distinguish an explicit zero from missing resource measurements.
		wire := struct {
			*AgentProcess
			CPU       *float64 `json:"cpu"`
			Memory    *uint64  `json:"memory"`
			UptimeSec *uint64  `json:"uptime_sec"`
		}{AgentProcess: &p}
		if json.Unmarshal(row, &wire) != nil || p.PID == 0 || p.StartedSec == 0 || seen[p.PID] ||
			wire.CPU == nil || wire.Memory == nil || wire.UptimeSec == nil {
			continue
		}
		p.CPU, p.Memory, p.UptimeSec = *wire.CPU, *wire.Memory, *wire.UptimeSec
		if p.CPU < 0 || p.CPU > 100 || p.Memory > memory || p.StartedSec > maxExactInteger || p.UptimeSec > maxExactInteger {
			continue
		}
		switch p.Kind {
		case "codex", "claude", "agy", "gemini":
		default:
			continue
		}
		if !wsLocalAddress.MatchString(p.Terminal) {
			p.Terminal = ""
		}
		if !in.Details {
			p.Project, p.Repo, p.GroupID = "", "", ""
		} else {
			p.Project, p.Repo = activityLabel(p.Project), activityLabel(p.Repo)
			if !activityGroupID.MatchString(p.GroupID) {
				p.GroupID = ""
			}
		}
		seen[p.PID] = true
		out.Processes = append(out.Processes, p)
	}
	if in.Details {
		out.Usage = parseAgentUsage(in.Usage)
	}
	return out
}

func parseAgentUsage(raw json.RawMessage) []AgentUsage {
	out := []AgentUsage{}
	var rows []json.RawMessage
	if len(raw) == 0 || json.Unmarshal(raw, &rows) != nil || len(rows) > activityLimit {
		return out
	}
	seen := make(map[string]bool)
	for _, row := range rows {
		var u AgentUsage
		wire := struct {
			*AgentUsage
			Breakdown json.RawMessage `json:"breakdown"`
		}{AgentUsage: &u}
		if json.Unmarshal(row, &wire) != nil || !wsLocalAddress.MatchString(u.Terminal) || seen[u.Terminal] || u.Kind != "codex" && u.Kind != "claude" {
			continue
		}
		if u.Tokens != nil && *u.Tokens > maxExactInteger {
			u.Tokens = nil
		}
		if u.LastTaskMS != nil && *u.LastTaskMS > 604_800_000 {
			u.LastTaskMS = nil
		}
		if len(u.Model) > 64 || u.Kind == "codex" && !codexModel.MatchString(u.Model) || u.Kind == "claude" && !claudeModel.MatchString(u.Model) {
			u.Model = ""
		}
		if u.Tokens != nil || u.Model != "" || u.LastTaskMS != nil {
			if u.Tokens != nil && u.Model != "" {
				u.Breakdown = parseTokenBreakdown(wire.Breakdown, *u.Tokens)
			}
			seen[u.Terminal] = true
			out = append(out, u)
		}
	}
	return out
}

func parseTokenBreakdown(raw json.RawMessage, tokens uint64) *TokenBreakdown {
	var fields map[string]*uint64
	if len(raw) == 0 || json.Unmarshal(raw, &fields) != nil || len(fields) != 4 {
		return nil
	}
	for _, key := range []string{"input", "cached_input", "cache_write", "output"} {
		n := fields[key]
		if n == nil || *n > tokens {
			return nil
		}
		tokens -= *n
	}
	if tokens != 0 {
		return nil
	}
	return &TokenBreakdown{Input: *fields["input"], CachedInput: *fields["cached_input"], CacheWrite: *fields["cache_write"], Output: *fields["output"]}
}
