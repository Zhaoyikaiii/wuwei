//! The only event representation allowed in SQLite or in collection-only mode.
//! Construct a new message at each level so new protobuf fields default to empty.
use crate::{
    proto::pb::{self, EventSourceLayer as Layer, host_event::Payload},
    ws_client::valid_terminal,
};

fn allowed(value: &str, names: &[&str]) -> String {
    if names.contains(&value) {
        value.to_owned()
    } else {
        String::new()
    }
}

fn tool_name(value: &str) -> String {
    allowed(
        value,
        &[
            "Bash",
            "Read",
            "Write",
            "Edit",
            "MultiEdit",
            "Glob",
            "Grep",
            "Task",
            "Agent",
            "TodoWrite",
            "NotebookEdit",
            "WebFetch",
            "WebSearch",
            "AskUserQuestion",
            "Skill",
            "exec_command",
            "write_stdin",
            "apply_patch",
            "update_plan",
            "shell",
            "shell_command",
            "read",
            "write",
            "read_file",
            "write_file",
            "read_note",
            "search",
            "list_directory",
        ],
    )
}

fn status(s: &pb::AgentStatus) -> pb::AgentStatus {
    pb::AgentStatus {
        state: allowed(
            &s.state,
            &[
                "pending",
                "idle",
                "working",
                "blocked",
                "done",
                "error",
                "needs_login",
            ],
        ),
        kind: allowed(&s.kind, &["permission", "question", "auth"]),
        progress: s.progress.min(100),
        ..Default::default()
    }
}

pub(super) fn project(event: &pb::HostEvent) -> Option<pb::HostEvent> {
    if !valid_terminal(&event.agent_id) {
        return None;
    }
    let kind = allowed(
        &event.agent_kind,
        &["codex", "claude", "agy", "gemini", "shell", "custom"],
    );
    let payload = match (event.layer(), event.payload.as_ref()?) {
        (Layer::Herdr, Payload::Lifecycle(life)) => {
            let agent = life.agent.as_ref()?;
            Payload::Lifecycle(pb::AgentLifecycleEvent {
                action: allowed(
                    &life.action,
                    &[
                        "created",
                        "discovered",
                        "restarted",
                        "finished",
                        "removed",
                        "lost",
                        "labels_changed",
                    ],
                ),
                agent: Some(pb::AgentInstance {
                    agent_id: event.agent_id.clone(),
                    address: event.agent_id.clone(),
                    source: pb::AgentSource::ManagedHerdr as i32,
                    transport: pb::TransportMode::HerdrPty as i32,
                    kind: kind.clone(),
                    state: allowed(&agent.state, &["live", "finished"]),
                    status: agent.status.as_ref().map(status),
                    turn: agent.turn,
                    created_ms: agent.created_ms,
                    updated_ms: agent.updated_ms,
                    exit_code: agent.exit_code,
                    has_exit_code: agent.has_exit_code,
                    ..Default::default()
                }),
            })
        }
        (Layer::Herdr | Layer::Hook, Payload::StatusChanged(change)) => {
            Payload::StatusChanged(pb::AgentStatusEvent {
                status: change.status.as_ref().map(status),
                turn: change.turn,
                ..Default::default()
            })
        }
        (Layer::Hook, Payload::Tool(tool)) => Payload::Tool(pb::ToolActivityEvent {
            phase: allowed(&tool.phase, &["started", "completed", "failed"]),
            tool_name: tool_name(&tool.tool_name),
            is_error: tool.is_error,
            hook_name: allowed(
                &tool.hook_name,
                &["PreToolUse", "PostToolUse", "PostToolUseFailure"],
            ),
            ..Default::default()
        }),
        (Layer::Hook, Payload::Permission(prompt)) => {
            Payload::Permission(pb::PermissionPromptEvent {
                tool_name: tool_name(&prompt.tool_name),
                ..Default::default()
            })
        }
        (Layer::Hook, Payload::Message(message)) => Payload::Message(pb::MessageEvent {
            role: allowed(&message.role, &["assistant", "system"]),
            r#final: message.r#final,
            ..Default::default()
        }),
        _ => return None,
    };
    Some(pb::HostEvent {
        timestamp_ms: event.timestamp_ms,
        agent_id: event.agent_id.clone(),
        agent_kind: kind,
        layer: event.layer,
        payload: Some(payload),
        ..Default::default()
    })
}
