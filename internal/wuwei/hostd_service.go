package wuwei

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"time"

	"wuwei.local/app/internal/acp"
)

type ServiceRequest struct {
	Name        string `json:"name"`
	ConnectedMS int64  `json:"connected_ms"`
	Action      string `json:"action"`
}

type ServiceEvent struct {
	TimeMS int64  `json:"time_ms"`
	Event  string `json:"event"`
}

type ServiceReport struct {
	PID        int                 `json:"pid,omitempty"`
	UptimeSec  int64               `json:"uptime_sec"`
	WS         bool                `json:"ws"`
	Herdr      bool                `json:"herdr"`
	MCP        bool                `json:"mcp"`
	Collector  *acp.CollectorStats `json:"collector,omitempty"`
	ReleaseKey bool                `json:"release_key"`
	Tools      map[string]bool     `json:"tools,omitempty"`
	Events     []ServiceEvent      `json:"events,omitempty"`
	Restarting bool                `json:"restarting,omitempty"`
	Restarted  bool                `json:"restarted,omitempty"`
}

func HostdService(l *Library, req ServiceRequest) (ServiceReport, error) {
	return l.host.service(cmp.Or(l.host.ctx, context.Background()), req)
}

func (h *libraryHost) service(parent context.Context, req ServiceRequest) (ServiceReport, error) {
	var report ServiceReport
	if req.Action == "restart" {
		jobs := &h.upgrades
		jobs.Lock()
		if jobs.entries[req.Name].busy() || jobs.restarting[req.Name] {
			jobs.Unlock()
			return report, errors.New("设备正在更新或重启")
		}
		if jobs.restarting == nil {
			jobs.restarting = make(map[string]bool)
		}
		jobs.restarting[req.Name] = true
		jobs.Unlock()
		defer func() {
			jobs.Lock()
			delete(jobs.restarting, req.Name)
			jobs.Unlock()
		}()
	}
	ctx, cancel := context.WithTimeout(parent, 8*time.Second)
	raw, err := h.hostdHub.Service(ctx, req.Name, req.ConnectedMS, req.Action)
	cancel()
	if err != nil {
		return report, err
	}
	if json.Unmarshal(raw, &report) != nil || len(report.Events) > 60 || req.Action == "doctor" && report.PID <= 0 {
		return ServiceReport{}, errors.New("无效的 hostd 诊断结果")
	}
	if req.Action == "restart" {
		if !report.Restarting {
			return ServiceReport{}, errors.New("客户端未确认重启")
		}
		if h.awaitReconnect(parent, UpgradeTarget{Name: req.Name, ConnectedMS: req.ConnectedMS}) != reconnected {
			return ServiceReport{}, errors.New("等待客户端重连超时")
		}
		return ServiceReport{Restarted: true}, nil
	}
	return report, nil
}
