package acp

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

//go:embed session_files.py
var sessionFiles string

//go:embed session_report.py
var sessionReader string

type SessionReportRequest struct {
	GroupID    string `json:"group_id"`
	Highlights bool   `json:"highlights,omitempty"`
}

type SessionReport struct {
	Address    string   `json:"address"`
	Machine    string   `json:"machine,omitempty"`
	Title      string   `json:"title"`
	Provider   string   `json:"provider,omitempty"`
	Tokens     *int64   `json:"tokens"`
	Highlights []string `json:"highlights,omitempty"`
	Issue      string   `json:"issue,omitempty"`
}

var sessionLabel = regexp.MustCompile(`^(codex|claude|claude-code):id:([0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12})$`)

type sessionSource struct {
	Provider string `json:"provider"`
	ID       string `json:"id"`
}

func reportSources(list herdrListResult, root, group string) ([]SessionReport, map[string]map[sessionSource]int) {
	reports := []SessionReport{}
	machines := map[string]map[sessionSource]int{}
	for _, t := range list.Terminals {
		if t.Address == "" || !matchesWorkspace(t, root, group) {
			continue
		}
		machine := terminalMachine(t.Address)
		provider := terminalProgram(t)
		row := SessionReport{Address: t.Address, Machine: machine, Title: firstNonEmpty(t.Title, t.Name, provider, t.Address), Provider: provider}
		fields := sessionLabel.FindStringSubmatch(t.Labels["alma.session"])
		if fields == nil {
			row.Issue = "unidentified"
		} else {
			row.Provider = strings.TrimSuffix(fields[1], "-code")
			source := sessionSource{row.Provider, strings.ToLower(fields[2])}
			if machines[machine] == nil {
				machines[machine] = map[sessionSource]int{}
			}
			// 多个终端可能恢复了同一会话，累计用量只能计一次。
			if _, ok := machines[machine][source]; ok {
				continue
			}
			machines[machine][source] = len(reports)
		}
		reports = append(reports, row)
	}
	return reports, machines
}

func (m *Manager) SessionReports(ctx context.Context, root string, req SessionReportRequest) ([]SessionReport, error) {
	if root == "" || strings.TrimSpace(req.GroupID) == "" {
		return nil, errors.New("请选择知识库和工作组")
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	client, err := m.herdrClient(ctx)
	if err != nil {
		return nil, err
	}
	list, err := client.listTerminals(ctx)
	if err != nil {
		return nil, err
	}
	reports, machines := reportSources(list, root, req.GroupID)
	for machine, refs := range machines {
		keys := make([]sessionSource, 0, len(refs))
		for key := range refs {
			keys = append(keys, key)
		}
		data, err := readSessionReports(ctx, machine, keys, req.Highlights)
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		for i, key := range keys {
			row := &reports[refs[key]]
			if err != nil {
				row.Issue = "reader"
				continue
			}
			row.Tokens = data[i].Tokens
			row.Issue = data[i].Issue
			if req.Highlights {
				row.Highlights = data[i].Highlights
			}
		}
	}
	return reports, nil
}

// 仅将已关联的会话 ID 发送到所属机器，原始日志始终留在目标机器。
func readSessionReports(ctx context.Context, machine string, keys []sessionSource, highlights bool) ([]SessionReport, error) {
	ctx, cancel := context.WithTimeout(ctx, 9*time.Second)
	defer cancel()
	payload, err := json.Marshal(map[string]any{"sessions": keys, "highlights": highlights})
	if err != nil {
		return nil, err
	}
	raw, err := runSessionReader(ctx, machine, sessionReader, payload, 8)
	if err != nil {
		return nil, err
	}
	var data []SessionReport
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, err
	}
	if len(data) != len(keys) {
		return nil, errors.New("会话统计结果数量不匹配")
	}
	return data, nil
}

// Run fixed, embedded code on the owner. Session data is always JSON on
// stdin, never interpolated into the program or interpreted by a shell.
func runSessionReader(ctx context.Context, machine, script string, payload []byte, seconds int) ([]byte, error) {
	python := "python3"
	if machine == "" && runtime.GOOS == "windows" {
		python = "python.exe"
	}
	exe := python
	args := []string{"-I", "-X", "utf8", "-c", sessionFiles + "\n" + script}
	if machine != "" {
		bin, ok := findHerdr(enrichedPath(os.Getenv("PATH")))
		if !ok {
			return nil, errors.New("未检测到 Herdr")
		}
		exe = bin
		prefix := []string{"exec", "--on", machine, "--timeout", strconv.Itoa(seconds), "--stdin", python}
		if strings.HasPrefix(strings.ToLower(filepath.Base(bin)), "wuwei-hostd") {
			prefix = append([]string{"hc"}, prefix...)
		}
		args = append(prefix, args...)
	}
	cmd := exec.CommandContext(ctx, exe, args...)
	hideUsageWindow(cmd)
	cmd.Stdin = bytes.NewReader(payload)
	return cmd.Output()
}
