package acp

import (
	"slices"

	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

func eventValue(value string, accepted ...string) string {
	if slices.Contains(accepted, value) {
		return value
	}
	return ""
}

func eventAgentKind(kind string) string {
	return eventValue(kind, "codex", "claude", "agy", "gemini", "shell", "custom")
}

func eventToolName(name string) string {
	return eventValue(name, "Bash", "Read", "Write", "Edit", "MultiEdit", "Glob", "Grep", "Task",
		"Agent", "TodoWrite", "NotebookEdit", "WebFetch", "WebSearch", "AskUserQuestion", "Skill",
		"exec_command", "write_stdin", "apply_patch", "update_plan", "shell", "shell_command",
		"read", "write", "read_file", "write_file", "read_note", "search", "list_directory")
}

func eventStatus(s *hostv2.AgentStatus) *hostv2.AgentStatus {
	if s == nil {
		return nil
	}
	return &hostv2.AgentStatus{
		State: eventValue(s.State, "pending", "idle", "working", "blocked", "done", "error", "needs_login"),
		Kind:  eventValue(s.Kind, "permission", "question", "auth"), Progress: min(s.Progress, 100),
	}
}

// Build fresh messages so free-form fields, unknown protobuf fields and future
// additions cannot enter the journal. The validated local address is the only
// identifier from the event. Machine and cursor come from the server on replay.
func eventMetadata(ev *hostv2.HostEvent) *hostv2.HostEvent {
	out := &hostv2.HostEvent{
		TimestampMs: ev.TimestampMs, AgentId: ev.AgentId, AgentKind: eventAgentKind(ev.AgentKind), Layer: ev.Layer,
	}
	switch p := ev.Payload.(type) {
	case *hostv2.HostEvent_Lifecycle:
		life := &hostv2.AgentLifecycleEvent{
			Action: eventValue(p.Lifecycle.Action, "created", "discovered", "restarted", "finished", "removed", "lost", "labels_changed"),
		}
		if a := p.Lifecycle.Agent; a != nil {
			life.Agent = &hostv2.AgentInstance{
				AgentId: ev.AgentId, Address: ev.AgentId, Kind: out.AgentKind,
				Source: hostv2.AgentSource_AGENT_SOURCE_MANAGED_HERDR, Transport: hostv2.TransportMode_TRANSPORT_MODE_HERDR_PTY,
				State: eventValue(a.State, "live", "finished"), Status: eventStatus(a.Status), Turn: a.Turn,
				CreatedMs: a.CreatedMs, UpdatedMs: a.UpdatedMs, ExitCode: a.ExitCode, HasExitCode: a.HasExitCode,
			}
		}
		out.Payload = &hostv2.HostEvent_Lifecycle{Lifecycle: life}
	case *hostv2.HostEvent_StatusChanged:
		s := p.StatusChanged
		out.Payload = &hostv2.HostEvent_StatusChanged{StatusChanged: &hostv2.AgentStatusEvent{
			Status: eventStatus(s.Status), Turn: s.Turn,
		}}
	case *hostv2.HostEvent_Tool:
		t := p.Tool
		out.Payload = &hostv2.HostEvent_Tool{Tool: &hostv2.ToolActivityEvent{
			Phase: eventValue(t.Phase, "started", "completed", "failed"), IsError: t.IsError,
			HookName: eventValue(t.HookName, "PreToolUse", "PostToolUse", "PostToolUseFailure"), ToolName: eventToolName(t.ToolName),
		}}
	case *hostv2.HostEvent_Message:
		out.Payload = &hostv2.HostEvent_Message{Message: &hostv2.MessageEvent{
			Role: eventValue(p.Message.Role, "assistant", "system"), Final: p.Message.Final,
		}}
	case *hostv2.HostEvent_Permission:
		out.Payload = &hostv2.HostEvent_Permission{Permission: &hostv2.PermissionPromptEvent{ToolName: eventToolName(p.Permission.ToolName)}}
	case *hostv2.HostEvent_Heartbeat:
		out.Payload = &hostv2.HostEvent_Heartbeat{Heartbeat: &hostv2.HeartbeatEvent{LiveAgents: p.Heartbeat.LiveAgents}}
	}
	return out
}
