package wuwei

import (
	"context"
	"fmt"
	"net/http"
	"path"
	"slices"
	"strings"
	"time"

	"wuwei.local/app/internal/personal"
)

// The UI and the model need a working directory label, never a home path.
func workspaceBase(value string) string {
	value = path.Base(strings.ReplaceAll(strings.TrimSpace(value), "\\", "/"))
	if value == "." || value == ".." || value == "/" || strings.HasSuffix(value, ":") {
		return ""
	}
	return clipPersonal(strings.Join(strings.Fields(value), " "), 100)
}

func (t *personalTurn) attachWorkspaces(h *libraryHost, info *hostSummary) {
	if !t.lookupAllowed || t.root == "" || len(info.Agents) == 0 {
		return
	}
	groups := map[string]string{}
	if slices.ContainsFunc(info.Agents, func(a agentSummary) bool { return a.vaultRoot == t.root && a.Group != "" }) {
		if snap, err := ReadWorkspaceState(h.workspaceStateDir(), t.root); err == nil && snap.Available {
			for _, g := range snap.Groups {
				groups[g.ID] = g.Name
			}
		}
	}
	links, _ := personal.LoadAgentLinks(t.dir)
	for i := range info.Agents {
		a := &info.Agents[i]
		if a.vaultRoot == t.root && a.Group != "" {
			a.GroupName = groups[a.Group]
		}
		link, ok := links[a.ID]
		if !ok || a.State == "removed" || link.Machine != a.Machine || link.Created != 0 && link.Created != a.Created || !t.canRead(link.Path) {
			continue
		}
		if info.Tracking == nil {
			info.Tracking = map[string]personal.AgentLink{}
		}
		info.Tracking[a.ID] = link
		a.LinkedNote = link.Path
	}
}

func workspaceRank(a agentSummary) int {
	switch a.State {
	case "blocked", "permission", "auth", "question", "needs_login", "error":
		return 0
	case "working":
		return 1
	default:
		return 2
	}
}

func (s *hostSummary) workspaceStatus() string {
	if len(s.Agents) == 0 {
		return "Herdr 当前没有运行中的会话。"
	}
	slices.SortStableFunc(s.Agents, func(a, b agentSummary) int { return workspaceRank(a) - workspaceRank(b) })
	total, active, waiting := len(s.Agents), 0, 0
	for _, a := range s.Agents {
		switch workspaceRank(a) {
		case 0:
			waiting++
		case 1:
			active++
		}
	}
	text := fmt.Sprintf("Herdr 有 %d 个会话", total)
	if waiting > 0 {
		text += fmt.Sprintf("，%d 个需要处理", waiting)
	}
	if active > 0 {
		text += fmt.Sprintf("，%d 个工作中", active)
	}
	if total > 12 {
		text += "。优先显示前 12 个会话"
	}
	if s.Limited {
		text += "。部分机器状态不可用"
	}
	return text + "。"
}

type overviewFocus struct {
	State     string `json:"state"`
	Workspace string `json:"workspace,omitempty"`
	Directory string `json:"directory,omitempty"`
}

// A small, read-only summary for the conversation entry point. No prompts,
// terminal output, draft bodies, paths or profile text are included.
type personalOverview struct {
	Focus    *overviewFocus `json:"focus,omitempty"`
	Pending  *int           `json:"pending,omitempty"`
	Herdr    bool           `json:"herdr"`
	Sessions int            `json:"sessions"`
	Working  int            `json:"working"`
	Waiting  int            `json:"waiting"`
}

func (h *libraryHost) personalOverview(w http.ResponseWriter, r *http.Request, cfg personal.Config) {
	out := personalOverview{}
	if cfg.MemoryRoot != "" {
		if items, err := personal.ListInbox(cfg.MemoryRoot, cfg.IgnoredPaths); err == nil {
			count := len(items)
			out.Pending = &count
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	if info, err := h.hostSnapshot(ctx, botMachine(r), "workspaces", ""); err == nil {
		out.Herdr = true
		out.Sessions = len(info.Agents)
		best := 2
		for _, a := range info.Agents {
			rank := workspaceRank(a)
			if rank < best && (a.Workspace != "" || a.Directory != "") {
				out.Focus = &overviewFocus{State: a.State, Workspace: a.Workspace, Directory: a.Directory}
				best = rank
			}
			switch rank {
			case 0:
				out.Waiting++
			case 1:
				out.Working++
			}
		}
	}
	writeJSON(w, http.StatusOK, out)
}
