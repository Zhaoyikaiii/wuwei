package wuwei

import (
	"context"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"wuwei.local/app/internal/acp"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

var toolMachine = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$`)

func toolShell(kind string) bool {
	switch kind {
	case "zsh", "bash", "sh", "fish":
		return true
	}
	return false
}

func staleShellSessionLabel(a *hostv2.AgentInstance, provider string) bool {
	if len(a.Argv) == 0 || !toolShell(strings.TrimSuffix(filepath.Base(a.Argv[0]), ".exe")) {
		return false
	}
	kind, id, ok := strings.Cut(a.Labels["alma.session"], ":id:")
	if !ok || !sessionUUID.MatchString(id) {
		return false
	}
	if kind == "claude-code" {
		kind = "claude"
	}
	return kind != provider && (kind == "codex" || kind == "claude" || kind == "agy")
}

// Only interpret a direct CLI invocation, never shell text, a prompt, or the
// parent ID of a fork. Ambiguous explicit bindings forbid further lookups.
func toolThread(a *hostv2.AgentInstance, provider, thread string) (string, bool) {
	if a.Labels["alma.session"] != "" && thread == "" {
		if staleShellSessionLabel(a, provider) {
			return "", true
		}
		return "", false
	}
	if len(a.Argv) < 2 || strings.TrimSuffix(filepath.Base(a.Argv[0]), ".exe") != provider ||
		slices.Contains(a.Argv, "--fork-session") {
		return thread, true
	}
	for args := a.Argv[1:]; len(args) > 0; args = args[1:] {
		flag, id, inline := strings.Cut(args[0], "=")
		switch {
		case provider == "agy" && (flag == "--conversation" || flag == "--resume" || flag == "-r"),
			provider == "claude" && (flag == "--session-id" || flag == "--resume" || flag == "-r"),
			provider == "codex" && flag == "resume":
			if !inline && len(args) > 1 {
				args, id = args[1:], args[1]
			}
			if !sessionUUID.MatchString(id) || thread != "" && !strings.EqualFold(thread, id) {
				return "", false
			}
			thread = strings.ToLower(id)
		case flag == "--no-server" || flag == "--dangerously-skip-permissions":
			continue
		default:
			return thread, true
		}
	}
	return thread, true
}

type toolKey struct {
	address, machine string
	turn             uint64
	req              acp.SessionToolRequest
}

type toolEntry struct {
	ready     chan struct{}
	cancelled bool
	until     time.Time
	data      acp.SessionTools
}

type toolFallbackKey struct {
	address, machine string
	pid              uint32
	created          uint64
	provider         string
	progress         bool
	transcript       bool
}

type toolFallback struct {
	until time.Time
	data  acp.SessionTools
}

type toolCache struct {
	mu       sync.Mutex
	entries  map[toolKey]*toolEntry
	verified map[toolFallbackKey]toolFallback
}

func (c *toolCache) read(ctx context.Context, host *acp.AgentHost, a *hostv2.AgentInstance, info agentSummary, controls *sessionControls, replies bool) acp.SessionTools {
	unavailable := acp.SessionTools{Issue: "unidentified"}
	if info.Created == 0 || a.Address != "" && a.Address != info.ID {
		return unavailable
	}
	var machine string
	if prefix, terminal, remote := strings.Cut(info.ID, "/"); remote {
		if !toolMachine.MatchString(prefix) || prefix != info.Machine || terminal == "" || strings.Contains(terminal, "/") {
			return unavailable
		}
		machine = prefix
	}
	var thread string
	if controls != nil {
		thread = controls.thread
	} else {
		thread = sessionThread(ctx, a, info.Kind)
	}
	thread, ok := toolThread(a, info.Kind, thread)
	if !ok {
		return acp.SessionTools{Issue: "ambiguous"}
	}
	req := acp.SessionToolRequest{Provider: info.Kind, Thread: thread, Created: info.Created, Cwd: a.Cwd}
	req.Progress = replies && (info.Kind == "codex" || toolShell(info.Kind))
	req.Transcript = replies
	if a.State == "live" {
		req.PID = a.GetPid()
	}
	if thread == "" && (info.Kind == "codex" || toolShell(info.Kind)) {
		// The owning machine can verify the suffix against the current cwd.
		// Herdr may only have the directory where the shell was launched.
		title := codexSpinner.ReplaceAllString(a.Title, "")
		if strings.Contains(title, " | ") && len(title) <= 1024 && !executionSecret.MatchString(title) {
			req.Title = title
		}
	}
	if thread == "" && req.PID == 0 && (info.Kind != "codex" || req.Title == "") {
		return unavailable
	}
	return c.get(ctx, toolKey{info.ID, machine, info.Turn, req}, func() acp.SessionTools {
		data := host.ReadSessionTools(ctx, machine, req)
		// Keep the old local status-only projection for older Codex installs.
		if machine == "" && info.Kind == "codex" && thread != "" && (data.Issue == "missing" || data.Issue == "reader") {
			data.Calls = codexTools(ctx, thread, info.Created)
			if len(data.Calls) > 0 {
				data.Issue = ""
			}
		}
		return data
	})
}

// Share in-flight reads between the composer, detail panel and mobile polls.
// A reused address, new turn or changed binding always starts a fresh read.
func (c *toolCache) get(ctx context.Context, key toolKey, load func() acp.SessionTools) acp.SessionTools {
	for ctx.Err() == nil {
		c.mu.Lock()
		now := time.Now()
		if c.entries == nil {
			c.entries = make(map[toolKey]*toolEntry)
		}
		for k, e := range c.entries {
			if !e.until.IsZero() && !now.Before(e.until) {
				delete(c.entries, k)
			}
		}
		if e := c.entries[key]; e != nil {
			c.mu.Unlock()
			select {
			case <-e.ready:
				if e.cancelled {
					continue
				}
				return e.data
			case <-ctx.Done():
				return acp.SessionTools{Issue: "reader"}
			}
		}
		e := &toolEntry{ready: make(chan struct{})}
		c.entries[key] = e
		c.mu.Unlock()

		e.data = load()
		c.mu.Lock()
		now = time.Now()
		// The host only reports the shell PID. The reader checks its foreground
		// process before and after reading, so share only in-flight shell reads.
		e.cancelled = ctx.Err() != nil
		if !e.cancelled && !toolShell(key.req.Provider) && key.req.PID > 0 {
			fbKey := toolFallbackKey{
				address: key.address, machine: key.machine, pid: key.req.PID,
				created: key.req.Created, provider: key.req.Provider,
				progress: key.req.Progress, transcript: key.req.Transcript,
			}
			if c.verified == nil {
				c.verified = make(map[toolFallbackKey]toolFallback)
			}
			for k, fb := range c.verified {
				if !now.Before(fb.until) {
					delete(c.verified, k)
				}
			}
			if e.data.Issue == "" {
				c.verified[fbKey] = toolFallback{until: now.Add(15 * time.Second), data: e.data}
			} else if e.data.Issue == "unidentified" || e.data.Issue == "reader" {
				if prev, ok := c.verified[fbKey]; ok && now.Before(prev.until) {
					e.data = prev.data
				}
			}
		}
		if e.cancelled || toolShell(key.req.Provider) {
			delete(c.entries, key)
		}
		e.until = now.Add(3 * time.Second)
		close(e.ready)
		c.mu.Unlock()
		return e.data
	}
	return acp.SessionTools{Issue: "reader"}
}
