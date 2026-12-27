package wuwei

import (
	"encoding/json"
	"strings"
	"testing"

	hostv1 "wuwei.local/app/internal/hostpb/wuwei/host/v1"
)

func TestPersonalExecution(t *testing.T) {
	h := lookupLibrary(t)
	host := installMockHost(t)
	call := personalTestAPI(t, h)
	call("execution", nil, 400, nil)
	const id = "devbox/t8"
	var got executionSnapshot
	raw := call("execution?id=devbox%2Ft8", nil, 200, &got)
	if got.Agent.ID != id || got.Agent.State != "working" || strings.Contains(raw, "output") || got.ObservedMS <= 0 || got.Events == nil || len(got.Events) != 0 || got.EventsUnavailable {
		t.Fatal(raw)
	}
	host.check(t, &hostv1.GetAgentRequest{AgentId: id})
	host.check(t, &hostv1.ListRecentEventsRequest{AgentId: id, Limit: 160})
}

func TestPersonalExecutionEvents(t *testing.T) {
	const id = "desk/t2"
	status := func(at, turn uint64, state, kind string) *hostv1.HostEvent {
		return &hostv1.HostEvent{AgentId: id, TimestampMs: at, Payload: &hostv1.HostEvent_StatusChanged{StatusChanged: &hostv1.AgentStatusEvent{
			Title: "private title", Turn: turn, Status: &hostv1.AgentStatus{State: state, Kind: kind, Title: "spinner"},
		}}}
	}
	tool := func(at uint64, phase string, failed bool) *hostv1.HostEvent {
		return &hostv1.HostEvent{AgentId: id, TimestampMs: at, Payload: &hostv1.HostEvent_Tool{Tool: &hostv1.ToolActivityEvent{
			ToolName: "Read", ToolCallId: "call-1", Phase: phase, InputJson: "private arguments", OutputJson: "private content", IsError: failed,
		}}}
	}
	unrelated := tool(10, "completed", false)
	unrelated.AgentId = "other/t2"
	message := mockHostEvent(1)
	message.AgentId, message.TimestampMs = id, 12
	permission := &hostv1.HostEvent{AgentId: id, TimestampMs: 13, Payload: &hostv1.HostEvent_Permission{Permission: &hostv1.PermissionPromptEvent{
		Title: "允许执行测试？", InputJson: "private prompt",
	}}}
	events := executionEvents([]*hostv1.HostEvent{
		status(1, 1, "done", ""), unrelated, message,
		status(4, 2, "working", ""), status(3, 2, "working", ""),
		tool(5, "started", false), status(6, 2, "working", ""), tool(7, "completed", true),
		tool(8, "other", false), status(11, 2, "blocked", "permission"), permission,
		status(14, 3, "working", ""), status(15, 4, "working", ""),
	}, id, 3)
	data, _ := json.Marshal(events)
	if len(events) != 7 || events[0].At != 3 || events[1].Title != "Read" || events[2].State != "failed" || events[2].CallID != "call-1" ||
		events[3].State != "permission" || events[4].Title != "允许执行测试？" || events[6].Turn != 4 ||
		strings.Contains(string(data), "private") || strings.Contains(string(data), "spinner") {
		t.Fatal(string(data))
	}
}

func TestPersonalExecutionDetail(t *testing.T) {
	if got := executionText("Preparing\n  build GITHUB_TOKEN='PrivateValue42'"); got != "Preparing build •••" {
		t.Fatal(got)
	}
}

func TestPersonalExecutionReplies(t *testing.T) {
	info := agentSummary{Machine: "mac", ID: "mac/t34", Created: 10}
	message := func(at uint64, machine, role, text string, final bool) *hostv1.HostEvent {
		return &hostv1.HostEvent{Machine: machine, AgentId: info.ID, TimestampMs: at, Payload: &hostv1.HostEvent_Message{
			Message: &hostv1.MessageEvent{Role: role, Text: text, Delta: true, Final: final},
		}}
	}
	replies := assistantReplies([]*hostv1.HostEvent{
		message(9, "mac", "assistant", "old", true), message(10, "other", "assistant", "other", true),
		message(11, "mac", "thinking", "private", true), message(12, "mac", "user", "input", true),
		message(13, "mac", "assistant", "ok\nTOKEN=", false), message(14, "mac", "assistant", "private", true),
	}, info)
	if len(replies) != 1 || replies[0].At != 13 || replies[0].Text != "ok\n•••" {
		t.Fatal(replies)
	}
}
