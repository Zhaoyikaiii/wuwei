package acp

import (
	"context"
	_ "embed"
	"encoding/json"
	"time"

	"wuwei.local/app/internal/personal"
)

//go:embed session_tools.py
var toolReader string

// Identity fields come from the managed terminal, never the HTTP request.
type SessionToolRequest struct {
	Provider   string `json:"provider"`
	Thread     string `json:"id,omitempty"`
	Created    uint64 `json:"created_ms"`
	PID        uint32 `json:"pid,omitempty"`
	Cwd        string `json:"cwd,omitempty"`
	Title      string `json:"title,omitempty"`
	Progress   bool   `json:"progress,omitempty"`
	Transcript bool   `json:"transcript,omitempty"`
}

type SessionProgress struct {
	At   uint64 `json:"at"`
	Text string `json:"text"`
}

type SessionMessage struct {
	At   uint64 `json:"at"`
	Role string `json:"role"`
	Text string `json:"text"`
}

type SessionContext struct {
	Used   uint64 `json:"used"`
	Window uint64 `json:"window,omitempty"`
	Model  string `json:"model,omitempty"`
}

type SessionTools struct {
	Provider string              `json:"provider,omitempty"`
	Calls    []personal.ToolCall `json:"tools,omitempty"`
	Issue    string              `json:"tools_issue,omitempty"`
	Progress []SessionProgress   `json:"progress,omitempty"`
	Messages []SessionMessage    `json:"messages,omitempty"`
	Context  *SessionContext     `json:"context,omitempty"`
}

func ReadSessionTools(ctx context.Context, req SessionToolRequest) SessionTools {
	ctx, cancel := context.WithTimeout(ctx, 2200*time.Millisecond)
	defer cancel()
	payload, err := json.Marshal(req)
	if err != nil {
		return SessionTools{Issue: "reader"}
	}
	raw, err := runSessionReader(ctx, toolReader, payload)
	var data SessionTools
	if err != nil || json.Unmarshal(raw, &data) != nil {
		return SessionTools{Issue: "reader"}
	}
	return data
}
