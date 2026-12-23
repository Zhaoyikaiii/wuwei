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
				res, err := dirs.agentFiles(req, nil)
				if err != nil {
					t.Fatal(err)
				}
				return res
			}
			if got := run("list"); !slices.Contains(got.Local, tc.name) || len(got.Remote) != 0 {
				t.Fatal(got)
			}
			if tc.kind == "mcp" && tc.client == "codex" {
				for _, action := range []string{"enable", "disable"} {
					run(action)
					if slices.Contains(run("list").Disabled, tc.name) != (action == "disable") {
						t.Fatal(action)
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
			if tc.kind == "skill" {
				backup = filepath.Join(backup, "SKILL.md")
			}
			if got, err := os.ReadFile(backup); err != nil || !bytes.Equal(got, before) {
				t.Fatal("invalid backup", err)
			}
			got := run("list")
			if slices.Contains(got.Local, tc.name) || tc.kind == "mcp" && !slices.Contains(got.Local, "keep") {
				t.Fatal(got)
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
		{"mcp", "codex", ".codex/config.toml", "demo", "[mcp_servers.demo]\ncommand = 'demo'\n[mcp_servers.demo.env]\nKEY='v'\n[mcp_servers.private]\ncommand='never-copy'\n"},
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
				res, err := dirs.agentFiles(req, peer)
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
			req.Action = "install"
			if _, err := dirs.agentFiles(req, peer); err == nil {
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
			if run("remove").Backup == "" {
				t.Fatal("missing backup")
			}
			if len(run("list").Remote) != 0 {
				t.Fatal("still installed")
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
