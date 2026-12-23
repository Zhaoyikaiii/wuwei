package wuwei

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestLocalAgentFiles(t *testing.T) {
	for _, tc := range []struct{ kind, client, path, name, body string }{
		{"mcp", "codex", ".codex/config.toml", "wuwei", "[mcp_servers.wuwei]\nenabled=false\ncommand='demo'\n[mcp_servers.keep]\ncommand='keep'\n"},
		{"mcp", "claude-code", ".claude.json", "demo", `{"mcpServers":{"demo":{"command":"demo"},"keep":{"command":"keep"}}}`},
		{"skill", "codex", ".agents/skills/demo/SKILL.md", ".agents/skills/demo", "# example"},
		{"skill", "codex", ".codex/skills/demo/SKILL.md", ".codex/skills/demo", "# example"},
		{"skill", "claude-code", ".claude/skills/demo/SKILL.md", ".claude/skills/demo", "# example"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			home := t.TempDir()
			file := filepath.Join(home, tc.path)
			if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(file, []byte(tc.body), 0600); err != nil {
				t.Fatal(err)
			}
			dirs := testMCPDirs(home, runtime.GOOS)
			req := AgentFileRequest{Local: true, Kind: tc.kind, Client: tc.client, Name: tc.name}
			run := func(action string) AgentFileResult {
				t.Helper()
				req.Action = action
				res, err := dirs.agentFiles(t.Context(), req, nil)
				if err != nil {
					t.Fatal(err)
				}
				return res
			}
			if got := run("list"); !slices.Contains(got.Local, tc.name) || len(got.Remote) != 0 {
				t.Fatal(got)
			}
			// 预览只能返回选中项，不能写配置或生成备份。
			preview := run("preview")
			want := tc.body
			if tc.kind == "mcp" {
				want = "demo"
			}
			if preview.Path != file || !strings.Contains(preview.Preview, want) || strings.Contains(preview.Preview, "keep") || preview.Backup != "" {
				t.Fatal(preview)
			}
			if got, err := os.ReadFile(file); err != nil || string(got) != tc.body {
				t.Fatal("preview modified local file", err)
			}
			if tc.kind == "mcp" && tc.client == "codex" {
				for _, action := range []string{"enable", "disable"} {
					run(action)
					for _, view := range []string{"list", "preview"} {
						if slices.Contains(run(view).Disabled, tc.name) != (action == "disable") {
							t.Fatal(action, view)
						}
					}
				}
			}
			if tc.name == "wuwei" {
				for _, token := range []string{"first", "second"} {
					if _, err := dirs.installHTTP("codex", "http://127.0.0.1:4318/mcp", token); err != nil {
						t.Fatal(err)
					}
					run("disable")
				}
			}
			before, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			backup := run("remove").Backup
			req.BackupID = filepath.Base(filepath.Dir(backup))
			if tc.kind == "skill" {
				backup = filepath.Join(backup, "SKILL.md")
			}
			if got, err := os.ReadFile(backup); err != nil || !bytes.Equal(got, before) {
				t.Fatal("invalid backup", err)
			}
			history := run("history").History
			if len(history) == 0 || history[0].Name != tc.name {
				t.Fatal(history)
			}
			got := run("list")
			if slices.Contains(got.Local, tc.name) || tc.kind == "mcp" && !slices.Contains(got.Local, "keep") {
				t.Fatal(got)
			}
			run("restore")
			if !slices.Contains(run("list").Local, tc.name) {
				t.Fatal("restore failed")
			}
		})
	}
	// 空机器名不能意外触发本机修改。
	for _, req := range []AgentFileRequest{{Action: "remove"}, {Local: true, Machine: "workspace", Action: "remove"}, {Local: true, Action: "install"}} {
		if _, err := ManageAgentFiles(t.Context(), nil, req); err == nil {
			t.Fatal(req)
		}
	}
}

func TestAgentFileRoundtrip(t *testing.T) {
	// 在隔离的 HOME 中验证覆盖与移除。显式指定 SSH 时也只写入远端临时目录。
	var peer remoteFiles
	var home string
	if target := os.Getenv("WUWEI_FILE_TEST_SSH"); target != "" {
		ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
		defer cancel()
		ssh := func(cmd string) string {
			c := exec.CommandContext(ctx, "ssh", "-T", "-o", "ClearAllForwardings=yes", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "--", target, cmd)
			out, err := c.Output()
			if err != nil {
				t.Fatal(err)
			}
			return strings.TrimSpace(string(out))
		}
		home = ssh("mktemp -d /tmp/wuwei-test.XXXXXXXXXX")
		if !strings.HasPrefix(home, "/tmp/wuwei-test.") || !agentFileName.MatchString(strings.TrimPrefix(home, "/tmp/")) {
			t.Fatal("unexpected test path")
		}
		defer ssh("python3 -c 'import shutil; shutil.rmtree(\"" + home + "\")'")
		old := agentFileScript
		agentFileScript = "import os\nos.environ[\"HOME\"]=\"" + home + "\"\n" + old
		var err error
		peer, err = sshAgentFiles(ctx, target)
		defer func() { agentFileScript = old }()
		if err != nil {
			t.Fatal(err)
		}
	} else {
		if runtime.GOOS == "windows" {
			t.Skip("set WUWEI_FILE_TEST_SSH to test a POSIX peer")
		}
		if _, err := exec.LookPath("python3"); err != nil {
			t.Skip("python3 unavailable")
		}
		home = t.TempDir()
		peer = func(op fileOp) (fileReply, error) {
			cmd := exec.CommandContext(t.Context(), "python3", "-c", agentFileScript)
			cmd.Env = append(os.Environ(), "HOME="+home)
			raw, _ := json.Marshal(op)
			cmd.Stdin = bytes.NewReader(raw)
			out, err := cmd.Output()
			var reply fileReply
			if err == nil {
				err = json.Unmarshal(out, &reply)
			}
			return reply, err
		}
	}
	local := t.TempDir()
	dirs := testMCPDirs(local, "linux")
	for _, tc := range []struct{ kind, client, path, name, body string }{
		{"mcp", "codex", ".codex/config.toml", "demo", "[mcp_servers.demo]\nenabled = true\ncommand = 'demo'\n[mcp_servers.demo.env]\nKEY='v'\n[mcp_servers.private]\ncommand='never-copy'\n"},
		{"mcp", "claude-code", ".claude.json", "demo", `{"mcpServers":{"demo":{"command":"demo"},"private":{"command":"never-copy"}}}`},
		{"skill", "codex", ".agents/skills/demo/SKILL.md", ".agents/skills/demo", "# example"},
		{"skill", "claude-code", ".claude/skills/demo/SKILL.md", ".claude/skills/demo", "# example"},
	} {
		t.Run(tc.kind+"/"+tc.client, func(t *testing.T) {
			file := filepath.Join(local, tc.path)
			if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(file, []byte(tc.body), 0600); err != nil {
				t.Fatal(err)
			}
			req := AgentFileRequest{Kind: tc.kind, Client: tc.client, Name: tc.name}
			run := func(action string) AgentFileResult {
				t.Helper()
				req.Action = action
				res, err := dirs.agentFiles(t.Context(), req, peer)
				if err != nil {
					t.Fatal(err)
				}
				return res
			}
			if len(run("list").Local) != 0 {
				t.Fatal("remote inventory includes local files")
			}
			req.Sources = true
			if !slices.Contains(run("list").Local, tc.name) {
				t.Fatal("missing source")
			}
			req.Sources = false
			run("install")
			if r := run("list"); !slices.Equal(r.Remote, []string{tc.name}) {
				t.Fatal(r.Remote)
			}
			// 下发后更改本机源文件，确保预览仍然来自对端。
			if err := os.WriteFile(file, []byte("changed locally"), 0600); err != nil {
				t.Fatal(err)
			}
			preview := run("preview")
			want := tc.body
			if tc.kind == "mcp" {
				want = "demo"
			}
			if preview.Path != home+"/"+tc.path || !strings.Contains(preview.Preview, want) || strings.Contains(preview.Preview, "never-copy") || preview.Backup != "" {
				t.Fatal(preview)
			}
			if err := os.WriteFile(file, []byte(tc.body), 0600); err != nil {
				t.Fatal(err)
			}
			req.Action = "install"
			if _, err := dirs.agentFiles(t.Context(), req, peer); err == nil {
				t.Fatal("overwrote existing item")
			}
			req.Replace = true
			run("install")
			if tc.client == "codex" && tc.kind == "mcp" {
				for _, action := range []string{"disable", "enable"} {
					run(action)
					if slices.Contains(run("list").Disabled, tc.name) != (action == "disable") {
						t.Fatalf("%s state not saved", action)
					}
				}
			}
			if target := os.Getenv("WUWEI_FILE_TEST_SSH"); target != "" && tc.kind == "mcp" {
				// 与已有服务并存，确保一键接入不会覆盖其他配置。
				res, err := InstallRemoteHTTPMCP(t.Context(), target, target, tc.client, "http://127.0.0.1:4318/mcp", "test-only")
				if err != nil || !strings.HasPrefix(res.ConfigPath, home+"/") || res.BackupPath == "" {
					t.Fatalf("remote setup failed: %v", err)
				}
				if !slices.Equal(run("list").Remote, []string{"demo", "wuwei"}) {
					t.Fatal("lost existing server")
				}
				req.Name = "wuwei"
				run("remove")
				req.Name = tc.name
			}
			// 同名配置按实际内容区分。Skill 的入口不变但新增脚本时也必须标出差异。
			req.Sources = true
			if diff := run("list"); len(diff.Changes) > 0 || len(diff.Unavailable) > 0 {
				t.Fatal(diff)
			}
			changed := "command"
			if tc.kind == "skill" {
				changed = "extra.sh"
				if err := os.WriteFile(filepath.Join(filepath.Dir(file), changed), []byte("#!/bin/sh"), 0700); err != nil {
					t.Fatal(err)
				}
			} else {
				updated := strings.Replace(tc.body, "command = 'demo'", "command = 'local'", 1)
				updated = strings.Replace(updated, "\"command\":\"demo\"", "\"command\":\"local\"", 1)
				if err := os.WriteFile(file, []byte(updated), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if diff := run("list"); !slices.Contains(diff.Changes[tc.name], changed) {
				t.Fatal(diff)
			}
			req.Sources = false
			req.Replace = false
			req.Action = "pull"
			if _, err := dirs.agentFiles(t.Context(), req, peer); err == nil {
				t.Fatal("overwrote local without replace")
			}
			req.Replace = true
			pulled := run("pull")
			if pulled.Backup == "" {
				t.Fatal("missing local backup")
			}
			req.Sources = true
			if diff := run("list"); len(diff.Changes) > 0 {
				t.Fatal(diff)
			}
			if tc.kind == "mcp" {
				data, err := os.ReadFile(file)
				if err != nil || !bytes.Contains(data, []byte("never-copy")) {
					t.Fatal("pull replaced unrelated service")
				}
			}
			req.Local = true
			req.Sources = false
			req.BackupID = filepath.Base(filepath.Dir(pulled.Backup))
			run("restore")
			req.Local = false
			req.Sources = true
			if diff := run("list"); !slices.Contains(diff.Changes[tc.name], changed) {
				t.Fatal("local restore lost changes", diff)
			}
			req.Sources = false
			backup := run("remove").Backup
			if backup == "" || len(run("list").Remote) != 0 {
				t.Fatal("remove failed")
			}
			req.Action = "restore"
			req.BackupID = "../missing"
			if _, err := dirs.agentFiles(t.Context(), req, peer); err == nil {
				t.Fatal("accepted invalid backup")
			}
			req.BackupID = filepath.Base(filepath.Dir(backup))
			run("restore")
			if !slices.Contains(run("list").Remote, tc.name) {
				t.Fatal("remote restore failed")
			}
			run("remove")
		})
	}
	for _, tc := range []struct{ client, path string }{
		{"codex", ".codex/skills/wuwei-skill"},
		{"claude-code", ".claude/skills/wuwei-skill"},
	} {
		t.Run("builtin/"+tc.client, func(t *testing.T) {
			// 先下发到远端，确保安装不依赖本机已有副本。
			for _, localTarget := range []bool{false, true} {
				req := AgentFileRequest{Kind: "skill", Client: tc.client, Local: localTarget, Name: "wuwei-skill", Action: "install-wuwei"}
				if _, err := dirs.agentFiles(t.Context(), req, peer); err != nil {
					t.Fatal(err)
				}
				preview := req
				preview.Name, preview.Action = tc.path, "preview"
				got, err := dirs.agentFiles(t.Context(), preview, peer)
				if err != nil || len(got.Fingerprint) != 10 || !strings.Contains(got.Preview, "name: wuwei-skill\n") {
					t.Fatalf("preview local=%t: %v", localTarget, err)
				}
				var files []skillFile
				if localTarget {
					files, err = readSkill(filepath.Join(local, tc.path))
				} else {
					var reply fileReply
					reply, err = peer(fileOp{Action: "export", Path: tc.path})
					files = reply.Files
				}
				if err != nil || len(files) != 2 || !slices.ContainsFunc(files, func(f skillFile) bool {
					return f.Name == "agents/openai.yaml" && bytes.Contains(f.Data, []byte("$wuwei-skill"))
				}) {
					t.Fatalf("incomplete skill local=%t: %v", localTarget, err)
				}
				if _, err := dirs.agentFiles(t.Context(), req, peer); err == nil {
					t.Fatal("overwrote skill without replace")
				}
				req.Replace = true
				if update, err := dirs.agentFiles(t.Context(), req, peer); err != nil || update.Backup == "" {
					t.Fatalf("missing update backup local=%t: %v", localTarget, err)
				}
			}
		})
	}
	for _, req := range []AgentFileRequest{
		{Kind: "skill", Name: ".codex/skills/demo"},
		{Kind: "mcp", Name: "wuwei-skill"},
	} {
		req.Local, req.Client, req.Action = true, "codex", "install-wuwei"
		if _, err := dirs.agentFiles(t.Context(), req, nil); err == nil {
			t.Fatal("accepted invalid built-in target")
		}
	}
}

func TestMCPPreview(t *testing.T) {
	for _, client := range []string{"codex", "claude-code", "agy", "cursor"} {
		t.Run(client, func(t *testing.T) {
			// 除可识别的连接信息外，覆盖未知字段、URL 中的认证、路径和查询参数。
			entry := map[string]any{
				"command": "/opt/bin/node", "args": []any{"--token", "private-arg"},
				"env": map[string]any{"API_KEY": "private-env"}, "enabled": false,
				"http_headers": map[string]any{"Authorization": "Bearer private-header"},
				"url":          "https://user:private-auth@example.org/private-path?token=private-query#private-fragment",
				"serverUrl":    "http://127.0.0.1:4318/mcp", "extra": map[string]any{"key": "private-extra"},
			}
			view, err := previewMCP(client, "demo", entry)
			if err != nil || strings.Contains(view, "private") {
				t.Fatal("unsafe preview", err)
			}
			for _, want := range []string{"node", "API_KEY", "Authorization", "https://example.org", "http://127.0.0.1:4318/mcp", "••••"} {
				if !strings.Contains(view, want) {
					t.Fatal(want, view)
				}
			}
			if parsed, err := mcpEntries(client, []byte(view)); err != nil || len(parsed) != 1 || parsed["demo"] == nil {
				t.Fatal("expected one valid entry", err)
			}
		})
	}
}

func TestSkillPreviewLimits(t *testing.T) {
	home := t.TempDir()
	dirs := testMCPDirs(home, runtime.GOOS)
	base := ".codex/skills/demo"
	file := filepath.Join(home, base, "SKILL.md")
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ label, name, body string }{
		{"traversal", base + "/../demo", "text"},
		{"binary", base, "\x00"},
		{"invalid UTF-8", base, "\xff"},
		{"too large", base, strings.Repeat("x", 1<<20+1)},
	} {
		t.Run(tc.label, func(t *testing.T) {
			if err := os.WriteFile(file, []byte(tc.body), 0600); err != nil {
				t.Fatal(err)
			}
			req := AgentFileRequest{Local: true, Kind: "skill", Client: "codex", Action: "preview", Name: tc.name}
			if _, err := dirs.agentFiles(t.Context(), req, nil); err == nil {
				t.Fatal("unexpected preview")
			}
		})
	}
}

func TestEditMCPEntry(t *testing.T) {
	for _, tc := range []struct{ client, raw string }{
		{"codex", "# keep\n[other]\nx=1\n[mcp_servers.a]\ncommand='test'\n[mcp_servers.a.env]\nTEST='x'\n[mcp_servers.b]\nurl='http://localhost'\n"},
		{"cursor", `{"id":9007199254740993,"mcpServers":{"a":{"command":"demo"},"b":{"command":"keep"}}}`},
	} {
		before, err := mcpEntries(tc.client, []byte(tc.raw))
		if err != nil {
			t.Fatal(err)
		}
		out, err := editMCPEntry(tc.client, []byte(tc.raw), "a", nil)
		if err != nil {
			t.Fatal(err)
		}
		after, err := mcpEntries(tc.client, out)
		if err != nil || len(after) != 1 || !reflect.DeepEqual(before["b"], after["b"]) {
			t.Fatalf("unrelated server changed: %v", err)
		}
		if tc.client == "codex" && !bytes.HasPrefix(out, []byte("# keep\n[other]\nx=1\n")) || tc.client == "cursor" && !bytes.Contains(out, []byte("9007199254740993")) {
			t.Fatal("lost unrelated settings")
		}
	}
	for _, name := range []string{"../skills/x", ".codex/skills/../test", ".codex/skills/.system", ".codex/skills/foo/bar", ".codex/skills/C:\\a"} {
		if validSkillPath([]string{".codex/skills"}, name) {
			t.Fatal(name)
		}
	}
}
