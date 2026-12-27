package wuwei

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"wuwei.local/app/internal/acp"
)

func skillRequestHTTP(t *testing.T, handler http.Handler, body any, want int) SkillResult {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:4317/api/agent/skills", bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Wuwei-Request", "1")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != want {
		t.Fatalf("skills %d, expected %d: %s", w.Code, want, w.Body.String())
	}
	var result SkillResult
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(w.Body.Bytes(), []byte("private-script-data")) {
		t.Fatal("script leaked to viewer")
	}
	return result
}

func TestSkillScope(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	handler := testLibrary(t, nil, "", false).handler("4317", "")
	for _, req := range []map[string]any{
		{"action": "list", "client": "codex"},
		{"action": "list", "machine": "", "client": "agy"},
		{"action": "preview", "machine": "", "client": "codex", "name": ".claude/skills/demo"},
		{"action": "preview", "machine": "", "client": "codex", "name": ".codex/skills/../../secret"},
		{"action": "remove", "machine": "", "client": "codex", "name": ".codex/config.toml"},
		{"action": "write", "machine": "", "client": "codex", "name": ".codex/skills/demo"},
		{"action": "list", "machine": "", "client": "codex", "kind": "mcp"},
		{"action": "sync", "machine": "", "source": "", "client": "codex", "name": ".codex/skills/demo"},
		{"action": "sync", "machine": "", "source": "offline", "client": "codex", "name": ".codex/skills/demo"},
		{"action": "install-wuwei", "machine": "offline", "client": "codex", "name": ".codex/skills/wuwei-skill", "expected": "missing"},
		{"action": "install-wuwei", "machine": "", "client": "codex", "name": ".codex/skills/wuwei-skill", "expected": "missing", "files": []string{"a"}},
	} {
		skillRequestHTTP(t, handler, req, 400)
	}
	if _, err := os.Stat(filepath.Join(home, ".codex", "skills")); !os.IsNotExist(err) {
		t.Fatal("invalid requests wrote local files")
	}
	const name = ".claude/skills/wuwei-skill"
	server := ""
	req := SkillRequest{Client: "claude-code", Machine: &server, Action: "install-wuwei", Name: name, Expected: "missing"}
	skillRequestHTTP(t, handler, req, 200)
	skillRequestHTTP(t, handler, req, 409)
	result := skillRequestHTTP(t, handler, SkillRequest{Client: "claude-code", Machine: &server, Action: "preview", Name: name}, 200)
	if result.Preview == "" || result.Fingerprint == "" {
		t.Fatal("missing preview")
	}
}

func TestSkillTransferPaths(t *testing.T) {
	for _, path := range []string{"../file", "a/../../b", "a\\b", "/abs", "AUX.txt", ".git/HEAD", "c:/x", "run:other", "a/.", "a/", "foo. ", "skill.MD"} {
		if validateSkillFiles([]skillFile{{Name: "SKILL.md"}, {Name: path}}) == nil {
			t.Fatal("accepted", path)
		}
	}
}

func skillPeer(t *testing.T, h *libraryHost, name string) string {
	t.Helper()
	home := t.TempDir()
	testWSHost(t, h, name, func(f acp.WSFrame) any {
		if f.Method != "host.files" {
			t.Errorf("unexpected method %s", f.Method)
			return nil
		}
		cmd := exec.CommandContext(t.Context(), "python3", "-I", "-c", agentFileScript)
		cmd.Env = append(os.Environ(), "HOME="+home)
		cmd.Stdin = bytes.NewReader(f.Params)
		raw, err := cmd.Output()
		if err != nil {
			t.Error(err)
			return nil
		}
		return json.RawMessage(raw)
	})
	return home
}

func TestHostdWSSkillSync(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 needed")
	}
	server := t.TempDir()
	t.Setenv("HOME", server)
	h := testLibrary(t, nil, "", false)
	src, dst := skillPeer(t, h, "one"), skillPeer(t, h, "two")
	handler := h.handler("4317", "")
	const name = ".agents/skills/demo"
	source, target, local := "one", "two", ""
	write := func(home, path, data string) {
		t.Helper()
		path = filepath.Join(home, name, path)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(data), 0700); err != nil {
			t.Fatal(err)
		}
	}
	write(src, "SKILL.md", "---\nname: demo\nversion: 1\n---\nHello")
	write(src, "bin/do", "private-script-data")
	write(src, ".git/HEAD", "ignored")
	list := SkillRequest{Client: "codex", Action: "list", Source: &source, Machine: &target}
	get := func(q SkillRequest) SkillResult { return skillRequestHTTP(t, handler, q, 200) }
	start := get(list)
	if len(start.Items) != 0 || len(start.Sources) != 1 || start.Sources[name] == "" {
		t.Fatal(start)
	}
	sync := SkillRequest{Client: "codex", Action: "sync", Name: name, Source: &source, Machine: &target, SourceVersion: start.Sources[name], Expected: "missing"}
	get(sync)
	both := get(list)
	if both.Items[name] != start.Sources[name] || len(both.Changes) != 0 {
		t.Fatal(both)
	}
	if _, err := os.Stat(filepath.Join(server, name)); !os.IsNotExist(err) {
		t.Fatal("intermediate server installation")
	}
	if _, err := os.Stat(filepath.Join(dst, name, ".git")); !os.IsNotExist(err) {
		t.Fatal("copied .git")
	}
	write(src, "bin/do", "changed")
	skillRequestHTTP(t, handler, sync, 409)
	diff := get(list)
	if !slices.Equal(diff.Changes[name], []string{"bin/do"}) {
		t.Fatal(diff)
	}
	sync.SourceVersion = diff.Sources[name]
	skillRequestHTTP(t, handler, sync, 409)
	sync.Expected = both.Items[name]
	if !get(sync).BackedUp {
		t.Fatal("missing backup")
	}
	history := get(SkillRequest{Machine: &target, Client: "codex", Action: "history"}).History
	if len(history) != 1 || history[0].Name != name {
		t.Fatal("missing history")
	}
	restore := SkillRequest{Client: "codex", Machine: &target, Name: name, Action: "restore", BackupID: "wrong", Expected: sync.SourceVersion}
	skillRequestHTTP(t, handler, restore, 400)
	restore.BackupID = history[0].ID
	get(restore)
	if get(list).Items[name] != both.Items[name] {
		t.Fatal("failed to restore")
	}
	sync.Machine = &local
	sync.Expected = "missing"
	get(sync)
	if raw, err := os.ReadFile(filepath.Join(server, name, "bin/do")); err != nil || strings.TrimSpace(string(raw)) != "changed" {
		t.Fatal("missing server copy", err)
	}
	get(SkillRequest{Client: "codex", Machine: &target, Name: name, Action: "remove", Expected: both.Items[name]})
	sync.Source = &local
	sync.Machine = &target
	get(sync)
	if get(list).Items[name] != diff.Sources[name] {
		t.Fatal("missing server to peer sync")
	}
}
