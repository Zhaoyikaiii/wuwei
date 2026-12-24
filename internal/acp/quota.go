package acp

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"os"
	"runtime"
	"slices"
	"strings"
	"time"
)

type QuotaRequest struct {
	Machine  string `json:"machine"`
	Provider string `json:"provider"`
}

//go:embed quota.py
var quotaReader string

func codexWindows(primary, secondary *codexLimitWindow) []UsageBucket {
	var buckets []UsageBucket
	addWindow := func(id string, w *codexLimitWindow) {
		if w == nil || w.UsedPercent == nil {
			return
		}
		win, label := formatCodexWindow(w.WindowMinutes)
		reset := ""
		if w.ResetsAt > 0 {
			reset = time.Unix(w.ResetsAt, 0).UTC().Format(time.RFC3339)
		}
		buckets = append(buckets, UsageBucket{
			ID:               id,
			Name:             label,
			Window:           win,
			RemainingPercent: pctPtr(100 - *w.UsedPercent),
			UsedPercent:      pctPtr(*w.UsedPercent),
			ResetTime:        reset,
		})
	}
	addWindow("codex-primary", primary)
	addWindow("codex-secondary", secondary)
	return buckets
}

// 状态栏只读选中的机器和服务商，避免轮询所有 CLI 与完整历史。
func (m *Manager) Quota(ctx context.Context, req QuotaRequest) (ProviderUsage, error) {
	out := ProviderUsage{Provider: req.Provider, Status: "unavailable"}
	ctx, cancel := context.WithTimeout(ctx, 14*time.Second)
	defer cancel()
	if req.Provider != "codex" && req.Provider != "agy" {
		return out, errors.New("不支持该客户端的额度查询")
	}
	if req.Machine != "" {
		c, err := m.herdrClient(ctx)
		if err != nil {
			return out, err
		}
		list, err := c.listMachines(ctx)
		if err != nil {
			return out, err
		}
		if strings.HasPrefix(req.Machine, "-") || !slices.ContainsFunc(list, func(w herdrMachineWire) bool {
			return w.Name == req.Machine && w.State == "connected" && w.Name != c.coreName
		}) {
			return out, errors.New("目标机器未连接")
		}
	}
	if req.Provider == "agy" {
		if req.Machine == "" {
			target := firstNonEmpty(strings.TrimSpace(m.config().Providers["herdr:agy"].Command), "agy")
			return collectAgyUsage(ctx, target, enrichedPath(os.Getenv("PATH")), time.Now().UTC()), nil
		}
		raw, err := machineOutput(ctx, req.Machine, nil, "agy", "usage", "--json")
		if err != nil {
			return out, err
		}
		out.Buckets, err = parseAgyUsageJSON(raw)
		if err != nil {
			return out, err
		}
		out.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		out.Name = "Antigravity"
	} else {
		python := "python3"
		if req.Machine == "" && runtime.GOOS == "windows" {
			python = "python.exe"
		}
		raw, err := machineOutput(ctx, req.Machine, nil, python, "-I", "-X", "utf8", "-c", quotaReader)
		if err != nil {
			return out, err
		}
		var snap struct {
			Updated            string `json:"updated"`
			Primary, Secondary *codexLimitWindow
		}
		if err := json.Unmarshal(raw, &snap); err != nil {
			return out, err
		}
		out.Name = "Codex"
		out.UpdatedAt = snap.Updated
		out.Buckets = codexWindows(snap.Primary, snap.Secondary)
	}
	if len(out.Buckets) > 0 {
		out.Status = "ok"
		out.Installed = true
	}
	return out, nil
}
