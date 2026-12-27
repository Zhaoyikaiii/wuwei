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

// All fields come from the managed terminal, never the HTTP request.
type SessionToolRequest struct {
	Provider string `json:"provider"`
	Thread   string `json:"id,omitempty"`
	Created  uint64 `json:"created_ms"`
	PID      uint32 `json:"pid,omitempty"`
	Cwd      string `json:"cwd,omitempty"`
	Title    string `json:"title,omitempty"`
}

type SessionTools struct {
	Provider string              `json:"provider,omitempty"`
	Calls    []personal.ToolCall `json:"tools,omitempty"`
	Issue    string              `json:"tools_issue,omitempty"`
}

func ReadSessionTools(ctx context.Context, machine string, req SessionToolRequest) SessionTools {
	ctx, cancel := context.WithTimeout(ctx, 2200*time.Millisecond)
	defer cancel()
	payload, err := json.Marshal(req)
	if err != nil {
		return SessionTools{Issue: "reader"}
	}
	raw, err := runSessionReader(ctx, machine, toolReader, payload, 2)
	var data SessionTools
	if err != nil || json.Unmarshal(raw, &data) != nil {
		return SessionTools{Issue: "reader"}
	}
	return data
}
