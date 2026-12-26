package wuwei

import (
	"slices"
	"time"

	"wuwei.local/app/internal/mcptools"
	"wuwei.local/app/internal/personal"
)

// Trace the operations Wuwei actually performs. The model's proposed arguments,
// tool output and error text are never copied into the event stream or history.
func (rt *personalRuntime) beginTool(t *personalTurn, name string) func(error) {
	switch name {
	case "vault_lookup", "memory_recall", "host_workspaces", "host_machines", "host_agents", "host_progress", "host_logs",
		"host_pause", "host_resume", "host_dispatch", "host_track", "host_untrack":
	default:
		if known, _ := mcptools.Classify(name); !known {
			return func(error) {}
		}
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if t == nil || rt.active != t || len(rt.tools) >= 64 {
		return func(error) {}
	}
	index := len(rt.tools)
	rt.tools = append(rt.tools, personal.ToolCall{Name: name, StartedMS: time.Now().UnixMilli(), State: "started"})
	rt.broadcastLocked("state", rt.stateLocked())
	return func(err error) {
		rt.mu.Lock()
		defer rt.mu.Unlock()
		if rt.active != t {
			return
		}
		endTool(&rt.tools[index], err)
		rt.broadcastLocked("state", rt.stateLocked())
	}
}

func endTool(call *personal.ToolCall, err error) {
	call.CompletedMS = max(call.StartedMS, time.Now().UnixMilli())
	call.State = "completed"
	if err != nil {
		call.State = "failed"
	}
}

func (rt *personalRuntime) finishedTools() []personal.ToolCall {
	calls := slices.Clone(rt.tools)
	for i := range calls {
		if calls[i].State == "started" {
			calls[i].State = "stopped"
			calls[i].CompletedMS = max(calls[i].StartedMS, time.Now().UnixMilli())
		}
	}
	return calls
}
