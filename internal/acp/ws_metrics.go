package acp

import (
	"encoding/json"
	"regexp"
	"time"
)

// Only the latest sample belongs to a socket. No process arguments, paths,
// environment variables, terminal content or metrics history are persisted.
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
	Agents      map[string]AgentStats `json:"agents"`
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

func (p *wsPeer) receiveMetrics(now time.Time, raw json.RawMessage) {
	var m HostMetrics
	if len(raw) > 4096 || json.Unmarshal(raw, &m) != nil || m.Cores == 0 || m.Cores > 65536 ||
		m.CPU < 0 || m.CPU > 100 || m.HostdCPU < 0 || m.HostdCPU > 100 || m.MemoryTotal == 0 ||
		m.MemoryUsed > m.MemoryTotal || m.DiskFree > m.DiskTotal || len(m.Agents) != 3 {
		return
	}
	for _, key := range []string{"codex", "claude", "agy"} {
		agent, ok := m.Agents[key]
		if !ok || agent.Version != "" && !agentVersion.MatchString(agent.Version) {
			return
		}
	}
	m.SampleMS = now.UnixMilli()
	p.metrics.Store(&m)
}
