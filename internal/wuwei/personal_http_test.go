package wuwei

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/zalando/go-keyring"
	"wuwei.local/app/internal/acp"
	"wuwei.local/app/internal/auxiliary"
	"wuwei.local/app/internal/personal"
)

func personalTestAPI(t *testing.T, h *libraryHost) func(string, any, int, any) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	handler := h.handler("4317", "")
	return func(endpoint string, body any, code int, out any) string {
		t.Helper()
		method := http.MethodGet
		var buf bytes.Buffer
		if body != nil {
			method = http.MethodPost
			if err := json.NewEncoder(&buf).Encode(body); err != nil {
				t.Fatal(err)
			}
		}
		r := httptest.NewRequestWithContext(t.Context(), method, "http://127.0.0.1:4317/api/personal/"+endpoint, &buf)
		r.Header.Set("X-Wuwei-Request", "1")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s %s expected %d got %d %s", method, endpoint, code, w.Code, w.Body)
		}
		if out != nil {
			if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
				t.Fatalf("%s %s: %v", endpoint, w.Body, err)
			}
		}
		return w.Body.String()
	}
}

func TestPersonalCLI(t *testing.T) {
	var out bytes.Buffer
	for _, args := range [][]string{nil, {"bad"}, {"init"}, {"init", "-dir", "x", "extra"}} {
		if runPersonal(args, &out) == nil {
			t.Fatalf("accepted %v", args)
		}
	}
	dir := filepath.Join(t.TempDir(), "memory")
	if err := runPersonal([]string{"init", "-dir", dir}, &out); err != nil {
		t.Fatal(err)
	}
	var result personal.InitResult
	if err := json.Unmarshal(out.Bytes(), &result); err != nil || result.Dir != dir || !personal.Initialized(dir) {
		t.Fatalf("init %v %s", err, out.String())
	}
}

func TestPersonalHTTPConfigAndInit(t *testing.T) {
	h := &libraryHost{ctx: t.Context(), data: t.TempDir(), stateDir: t.TempDir()}
	t.Cleanup(h.close)
	call := personalTestAPI(t, h)
	var state struct {
		Config      personal.Config
		Initialized bool
		GitStatus   GitStatus `json:"git_status"`
	}
	call("config", nil, 200, &state)
	if state.Initialized || state.Config.DefaultTier != "deep" || len(state.Config.IgnoredPaths) != 2 {
		t.Fatalf("defaults %+v", state)
	}
	call("context", nil, 200, nil)
	call("init", map[string]any{"dir": "relative"}, 400, nil)
	call("config", map[string]any{"default_tier": "bogus"}, 400, nil)
	call("config", map[string]any{"ignored_paths": []string{"../outside"}}, 400, nil)
	call("config", map[string]any{"typo": true}, 400, nil)
	call("config", map[string]any{"model": "custom", "auto_sync": true}, 200, nil)
	memory := t.TempDir()
	call("init", map[string]any{"dir": memory}, 200, nil)
	call("config", nil, 200, &state)
	if state.Config.MemoryRoot != "" {
		t.Fatal("bound without request")
	}
	call("init", map[string]any{"dir": memory, "bind": true}, 200, nil)
	call("config", map[string]any{"default_tier": "fast"}, 200, &state)
	if !state.Initialized || state.Config.MemoryRoot != memory || state.Config.DefaultTier != "fast" || state.GitStatus.IsRepo || !state.Config.AutoSync || state.Config.Model != "custom" {
		t.Fatalf("binding %+v", state)
	}
	if cfg, err := personal.LoadConfig(h.stateDir); err != nil || cfg.MemoryRoot != memory {
		t.Fatalf("config not persisted: %+v %v", cfg, err)
	}
	call("sync", struct{}{}, 409, nil)
	call("run-skill", map[string]any{"skill_id": "no-such-skill"}, 404, nil)
	call("run-skill", map[string]any{"skill_id": "daily-briefing", "tier": "other"}, 400, nil)
	for id, tier := range map[string]string{"personal-memory": "fast", "daily-briefing": "deep"} {
		var result personalRunResult
		call("run-skill", map[string]any{"skill_id": id}, 409, &result)
		if result.Tier != tier || result.SkillID != id || result.Error == "" || result.DraftPath != "" {
			t.Fatalf("missing provider %+v", result)
		}
	}
	call("config", map[string]any{"memory_root": ""}, 200, &state)
	if state.Initialized || state.Config.MemoryRoot != "" {
		t.Fatalf("unbind failed %+v", state)
	}
}

func TestPersonalHTTPSkillsAndContext(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	memory := t.TempDir()
	call("init", map[string]any{"dir": memory, "bind": true}, 200, nil)
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{filepath.Join(home, ".agents", "skills", "user-only"), filepath.Join(h.activeRoot(), ".wuwei", "skills", "vault-only")} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		writeLibraryFile(t, dir, "SKILL.md", "---\nname: "+filepath.Base(dir)+"\n---\n# internal instructions")
	}
	var catalog struct{ Skills []personal.Skill }
	raw := call("skills", nil, 200, &catalog)
	for id, layer := range map[string]string{"user-only": "user", "vault-only": "vault", "wuwei-skill": "builtin", "personal-memory": "personal"} {
		if !slices.ContainsFunc(catalog.Skills, func(s personal.Skill) bool { return s.ID == id && s.Layer == layer }) || strings.Contains(raw, "internal instructions") {
			t.Fatalf("catalog missing %s: %s", id, raw)
		}
	}
	draft, err := personal.WriteInboxDraft(memory, "sample", "new item", "my note")
	if err != nil {
		t.Fatal(err)
	}
	writeLibraryFile(t, memory, "profile/secret.md", "SECRET")
	writeLibraryFile(t, memory, "inbox/hidden.md", "---\ntitle: SECRET\n---")
	call("config", map[string]any{"ignored_paths": []string{"profile/secret.md", "inbox/hidden.md", "private/"}}, 200, nil)
	if err := SaveWorkspaceState(h.data, WorkspaceStateSnapshot{Root: h.activeRoot(), Groups: []WorkspaceGroupSnapshot{
		{ID: "one", Selected: true, ActiveNote: "visible.md", Cards: []WorkspaceCardSnapshot{{Path: "visible.md"}, {Path: "private/SECRET.md"}}},
		{ID: "two", Cards: []WorkspaceCardSnapshot{{Path: "SECRET.md"}}},
	}}); err != nil {
		t.Fatal(err)
	}
	var summary struct {
		Initialized bool
		Profile     []personal.ProfileFile
		Inbox       []personal.InboxItem
		Active      personalVault `json:"active_vault"`
	}
	raw = call("context", nil, 200, &summary)
	if strings.Contains(raw, "SECRET") || !summary.Initialized || len(summary.Profile) != 3 || len(summary.Inbox) != 1 || summary.Inbox[0].Path != draft ||
		summary.Active.Root != h.activeRoot() || summary.Active.ActiveNote != "visible.md" || !slices.Equal(summary.Active.OpenNotes, []string{"visible.md"}) {
		t.Fatalf("context %s", raw)
	}
}

func TestPersonalHTTPFastPreview(t *testing.T) {
	keyring.MockInit()
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	var prompt string
	previous := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = previous })
	http.DefaultTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		w := httptest.NewRecorder()
		var req struct {
			Model    string
			Messages []struct{ Role, Content string }
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Model != "fast-test" || r.URL.Path != "/v1/chat/completions" || len(req.Messages) != 2 || r.Header.Get("Authorization") != "Bearer fake-key" {
			return nil, fmt.Errorf("bad model request %+v %v", req, err)
		}
		prompt = req.Messages[1].Content
		fmt.Fprint(w, `{"choices":[{"message":{"content":"# Draft\n\nA preference."}}]}`)
		return w.Result(), nil
	})
	if _, err := auxiliary.NewAssistant(h.activeRoot).Save(h.activeRoot(), "https://model.test/v1", "fast-test", "fake-key"); err != nil {
		t.Fatal(err)
	}
	memory := t.TempDir()
	call("init", map[string]any{"dir": memory, "bind": true}, 200, nil)
	if raw := call("config", map[string]any{"ignored_paths": []string{"profile/secret.md", "private/"}}, 200, nil); !strings.Contains(raw, `"default_tier":"fast"`) || strings.Contains(raw, "fake-key") {
		t.Fatal(raw)
	}
	writeLibraryFile(t, memory, "profile/identity.md", "my profile")
	writeLibraryFile(t, memory, "profile/secret.md", "HIDDEN")
	if err := SaveWorkspaceState(h.data, WorkspaceStateSnapshot{Root: h.activeRoot(), Groups: []WorkspaceGroupSnapshot{
		{ID: "group", Selected: true, ActiveNote: "private/HIDDEN.md", Cards: []WorkspaceCardSnapshot{{Path: "project.md"}, {Path: "private/HIDDEN.md"}}},
	}}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		active, selection string
		save              bool
	}{
		{"project.md", "excerpt", true}, {"private\\HIDDEN.md", "HIDDEN", false}, {"", "HIDDEN", false},
	} {
		req := map[string]any{"skill_id": "personal-memory", "input": "remember this", "group_id": "group", "active_note": tc.active, "selection": tc.selection}
		if !tc.save {
			req["save_draft"] = false
		}
		var res personalRunResult
		call("run-skill", req, 200, &res)
		if res.Tier != "fast" || res.Output != "# Draft\n\nA preference." || (res.DraftPath != "") != tc.save || res.DraftError != "" {
			t.Fatalf("result %+v", res)
		}
		if tc.save {
			raw, err := os.ReadFile(filepath.Join(memory, res.DraftPath))
			if err != nil || !strings.Contains(string(raw), res.Output) || !strings.Contains(string(raw), "status: pending") {
				t.Fatalf("draft %s %v", raw, err)
			}
		}
		for _, want := range []string{"my profile", "# 记住这件事", "remember this", "project.md", "group"} {
			if !strings.Contains(prompt, want) {
				t.Fatalf("prompt missing %q: %s", want, prompt)
			}
		}
		if strings.Contains(prompt, "HIDDEN") || strings.Contains(prompt, memory) || strings.Contains(prompt, h.activeRoot()) || strings.Contains(prompt, "excerpt") != tc.save {
			t.Fatalf("prompt %s", prompt)
		}
	}
	call("run-skill", map[string]any{
		"skill_id": "personal-memory", "input": "explicit input", "exclude_context": true,
		"active_note": "stale.md", "selection": "stale selection", "save_draft": false,
	}, 200, nil)
	if strings.Contains(prompt, "group_id") || strings.Contains(prompt, "project.md") || strings.Contains(prompt, "stale") ||
		!strings.Contains(prompt, "explicit input") || !strings.Contains(prompt, "my profile") {
		t.Fatalf("workspace opt-out did not preserve only profile and input: %s", prompt)
	}
	items, err := personal.ListInbox(memory, nil)
	if err != nil || len(items) != 1 {
		t.Fatalf("draft count %+v %v", items, err)
	}
}

func TestPersonalHTTPDeepPreview(t *testing.T) {
	bin := buildWuweiHerdrPeer(t)
	t.Setenv("WUWEI_HERDR_BIN", bin)
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	if _, err := h.setAgentConfig(acp.Config{DefaultProvider: "herdr:codex", Providers: map[string]acp.ProviderConfig{"herdr:codex": {Command: bin}}}); err != nil {
		t.Fatal(err)
	}
	memory := t.TempDir()
	call("init", map[string]any{"dir": memory, "bind": true}, 200, nil)
	call("config", map[string]any{"model": "sample-model"}, 200, nil)
	var res personalRunResult
	call("run-skill", map[string]any{"skill_id": "daily-briefing", "input": "today's plan"}, 200, &res)
	// The local Herdr peer echoes only stdin.
	if res.Tier != "deep" || !strings.Contains(res.Output, "today's plan") || !strings.Contains(res.Output, "每日简报") || res.DraftPath == "" || strings.Contains(res.Output, memory) {
		t.Fatalf("result %+v", res)
	}
}

func TestPersonalHTTPSync(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip(err)
	}
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	memory := t.TempDir()
	call("init", map[string]any{"dir": memory, "git": true, "bind": true}, 200, nil)
	git := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git(memory, "config", "user.email", "test@wuwei.local")
	git(memory, "config", "user.name", "Wuwei Test")
	git(memory, "branch", "-M", "main")
	writeLibraryFile(t, memory, "profile/hidden.md", "private")
	raw := call("config", map[string]any{"ignored_paths": []string{"profile/hidden.md"}}, 200, nil)
	if strings.Contains(raw, `"path":"profile/hidden.md"`) {
		t.Fatalf("hidden file in Git status %s", raw)
	}
	displayed := func() map[string]string {
		t.Helper()
		var view struct {
			Config personal.Config
			Status GitStatus `json:"git_status"`
		}
		call("config", nil, 200, &view)
		return map[string]string{"root": view.Config.MemoryRoot, "branch": view.Status.Branch,
			"upstream": view.Status.Upstream, "change_id": view.Status.ChangeID}
	}
	call("sync", struct{}{}, 409, nil)
	for _, field := range []string{"root", "branch", "upstream", "change_id"} {
		req := displayed()
		req[field] += "-changed"
		call("sync", req, 409, nil)
	}
	stale := displayed()
	delete(stale, "upstream")
	call("sync", stale, 409, nil)
	stale = displayed()
	writeLibraryFile(t, memory, "journal/new.md", "unseen")
	call("sync", stale, 409, nil)
	stale = displayed()
	call("config", map[string]any{"ignored_paths": []string{"other"}}, 200, nil)
	call("sync", stale, 409, nil)
	call("config", map[string]any{"ignored_paths": []string{"profile/hidden.md"}}, 200, nil)
	if tracked := git(memory, "ls-files"); tracked != "" {
		t.Fatalf("stale request staged or committed files: %s", tracked)
	}
	var local GitActionResult
	call("sync", displayed(), 200, &local)
	if !local.OK || local.Action != "commit" || !strings.Contains(local.Summary, "上游") {
		t.Fatalf("local %+v", local)
	}
	tracked := git(memory, "ls-files")
	if !strings.Contains(tracked, "profile/goals.md") || strings.Contains(tracked, "hidden.md") || strings.Contains(tracked, "local/") {
		t.Fatalf("tracked %s", tracked)
	}
	remote := t.TempDir()
	git(remote, "init", "--bare", "-b", "main")
	git(memory, "remote", "add", "origin", remote)
	git(memory, "push", "-u", "origin", "main")
	writeLibraryFile(t, memory, "journal/today.md", "entry")
	var synced GitActionResult
	call("sync", displayed(), 200, &synced)
	if !synced.OK || synced.Commit == "" || git(remote, "show", "main:journal/today.md") != "entry" {
		t.Fatalf("push %+v", synced)
	}
	other := t.TempDir()
	git(other, "clone", remote, ".")
	writeLibraryFile(t, other, "journal/remote.md", "from another device")
	git(other, "add", "journal/remote.md")
	git(other, "-c", "user.name=Test", "-c", "user.email=test@wuwei.local", "commit", "-m", "remote change")
	git(other, "push")
	var pulled GitActionResult
	call("sync", displayed(), 200, &pulled)
	if !pulled.OK || git(memory, "show", "HEAD:journal/remote.md") != "from another device" {
		t.Fatalf("pull %+v", pulled)
	}
	// A manual staging decision must survive a sync attempt unchanged.
	writeLibraryFile(t, memory, "profile/identity.md", "manual")
	git(memory, "add", "profile/identity.md")
	var blocked GitActionResult
	call("sync", displayed(), 200, &blocked)
	if blocked.OK || blocked.Error == "" || git(memory, "diff", "--cached", "--name-only") != "profile/identity.md" {
		t.Fatalf("unexpected staging result %+v", blocked)
	}
}
