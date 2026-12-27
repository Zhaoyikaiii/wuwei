package wuwei

import (
	"context"
	"database/sql"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	hostv1 "wuwei.local/app/internal/hostpb/wuwei/host/v1"
	"wuwei.local/app/internal/personal"
)

// Some interactive Codex terminals only report "working" to Herdr. Read the
// local, structured tool projection, never terminal output or model messages.
// Unsupported CLI schemas simply leave the regular host events in place.
func openCodexIndex(name string) (*sql.DB, error) {
	home := os.Getenv("CODEX_HOME")
	if home == "" {
		dir, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		home = filepath.Join(dir, ".codex")
	}
	path := filepath.Join(home, name)
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || !filepath.IsAbs(path) {
		return nil, os.ErrInvalid
	}
	file := url.URL{Scheme: "file", Path: filepath.ToSlash(path), RawQuery: "mode=ro&_pragma=query_only(1)"}
	return sql.Open("sqlite", file.String())
}

var sessionUUID = regexp.MustCompile("^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$")
var codexSpinner = regexp.MustCompile("^[\\x{2800}-\\x{28ff}] +")

// Prefer an explicit session binding. For a locally named Codex thread, require
// the exact terminal title, working directory and a single non-archived match.
// Never choose a session by recency, or by a substring of its display name.
func sessionThread(ctx context.Context, a *hostv1.AgentInstance, provider string) string {
	if label := a.Labels["alma.session"]; label != "" {
		kind, id, ok := strings.Cut(label, ":id:")
		if ok && (kind == provider || kind == "claude-code" && provider == "claude") && sessionUUID.MatchString(id) {
			return strings.ToLower(id)
		}
		return ""
	}
	if provider != "codex" || strings.Contains(a.AgentId, "/") || a.CreatedMs == 0 {
		return ""
	}
	name := codexThreadName(a)
	if name == "" {
		return ""
	}
	db, err := openCodexIndex("state_5.sqlite")
	if err != nil {
		return ""
	}
	defer db.Close()
	var id string
	var created int64
	err = db.QueryRowContext(ctx, `SELECT min(id), min(created_at_ms) FROM threads
        WHERE cwd=? AND name=? AND archived=0 AND thread_source='user' HAVING count(*)=1`, a.Cwd, name).Scan(&id, &created)
	if err != nil || created < int64(a.CreatedMs) || !sessionUUID.MatchString(id) {
		return ""
	}
	return id
}

func codexThreadName(a *hostv1.AgentInstance) string {
	if !filepath.IsAbs(a.Cwd) {
		return ""
	}
	title := codexSpinner.ReplaceAllString(a.Title, "")
	name, ok := strings.CutSuffix(title, " | "+filepath.Base(a.Cwd))
	if !ok || strings.TrimSpace(name) == "" || executionSecret.MatchString(name) {
		return ""
	}
	return name
}

var safeToolName = regexp.MustCompile("^[A-Za-z_][a-zA-Z0-9_.:-]{0,79}$")

func codexTools(ctx context.Context, id string, created uint64) []personal.ToolCall {
	if id == "" {
		return nil
	}
	db, err := openCodexIndex("thread_history_1.sqlite")
	if err != nil {
		return nil
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(ctx, 350*time.Millisecond)
	defer cancel()
	// Restrict the projection in SQL. No commands, arguments, patches, raw
	// results, prompt text or reasoning are read into Go.
	rows, err := db.QueryContext(ctx, `SELECT started_at_ms, coalesce(completed_at_ms,0), item_type,
        coalesce(json_extract(item_json,'$.status'),''),
        CASE item_type WHEN 'mcpToolCall' THEN coalesce(json_extract(item_json,'$.tool'),'')
          WHEN 'commandExecution' THEN coalesce(json_extract(item_json,'$.commandActions[0].type'),'')
          ELSE '' END
        FROM thread_items WHERE thread_id=? AND started_at_ms >= ?
          AND item_type IN ('commandExecution','fileChange','mcpToolCall','webSearch','imageView','dynamicToolCall','collabAgentToolCall')
        ORDER BY rollout_ordinal DESC LIMIT 16`, id, created)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var calls []personal.ToolCall
	for rows.Next() {
		var call personal.ToolCall
		var kind, status, operation string
		if rows.Scan(&call.StartedMS, &call.CompletedMS, &kind, &status, &operation) != nil {
			return nil
		}
		call.Name = kind
		if kind == "commandExecution" && slices.Contains([]string{"read", "listFiles", "search"}, operation) {
			call.Name = operation
		}
		if kind == "mcpToolCall" && safeToolName.MatchString(operation) && !executionSecret.MatchString(operation) {
			call.Name = operation
		}
		switch status {
		case "failed", "error", "declined":
			call.State = "failed"
		case "cancelled", "canceled", "interrupted":
			call.State = "stopped"
		case "completed":
			call.State = "completed"
		case "inProgress", "running":
			call.State = "started"
		default:
			if call.CompletedMS == 0 {
				continue
			}
			call.State = "completed"
		}
		calls = append(calls, call)
	}
	if rows.Err() != nil {
		return nil
	}
	slices.Reverse(calls)
	return calls
}
