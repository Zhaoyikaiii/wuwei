package personal

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"wuwei.local/app/internal/index"
)

func put(t *testing.T, root, name, content string) {
	t.Helper()
	file := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestInitRepoVault(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "个人记忆")
	first, err := InitRepo(dir, false)
	if err != nil || first.Dir != dir || first.GitInitialized || len(first.Created) != 22 {
		t.Fatalf("init %+v: %v", first, err)
	}
	for _, file := range []string{".gitignore", "README.md", "schema.yaml", ".wuwei/views.yaml", "profile/goals.md", "profile/identity.md", "profile/preferences.md", "memory/facts/.gitkeep", "memory/decisions/.gitkeep", "journal/.gitkeep", "inbox/.gitkeep", "local/.gitkeep"} {
		if !slices.Contains(first.Created, file) {
			t.Errorf("missing %s", file)
		}
	}
	if !Initialized(dir) {
		t.Fatal("new repo not recognized")
	}
	check := func() {
		t.Helper()
		issues, err := index.LintVault(t.Context(), dir, index.LintRequest{})
		if err != nil || len(issues) != 0 {
			t.Fatalf("lint %v: %+v", err, issues)
		}
		if err := index.ValidateViews(dir); err != nil {
			t.Fatal(err)
		}
	}
	check()
	draft, err := WriteInboxDraft(dir, "remember", "整理偏好", "下次用中文回复。")
	if err != nil {
		t.Fatal(err)
	}
	put(t, dir, "private/ignored.md", "---\nentity: invalid\n---\n")
	put(t, dir, "local/ignored.md", "---\nentity: invalid\n---\n")
	put(t, dir, "memory/facts/hello.md", "# 已知事实")
	check()
	store, err := index.Open(filepath.Join(t.TempDir(), "vault.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if err := store.Sync(t.Context(), dir); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{"当前目标": "profile/goals.md", "待审核草稿": draft, "长期记忆": "memory/facts/hello.md"} {
		paths, err := store.ViewPaths(t.Context(), dir, index.ViewRequest{Name: name})
		if err != nil || !slices.Equal(paths, []string{want}) {
			t.Errorf("view %s got %v: %v", name, paths, err)
		}
	}
	second, err := InitRepo(dir, false)
	if err != nil || len(second.Created) != 0 || !slices.Equal(second.Skipped, first.Created) {
		t.Fatalf("repeat %+v: %v", second, err)
	}
}

func TestInitRepoPreservesFiles(t *testing.T) {
	dir := t.TempDir()
	put(t, dir, "profile/preferences.md", "my own choices")
	put(t, dir, "schema.yaml", "")
	res, err := InitRepo(dir, false)
	if err != nil || !slices.Contains(res.Created, "schema.yaml") || !slices.Contains(res.Skipped, "profile/preferences.md") {
		t.Fatalf("init %+v: %v", res, err)
	}
	if raw, err := os.ReadFile(filepath.Join(dir, "profile/preferences.md")); err != nil || string(raw) != "my own choices" {
		t.Fatalf("overwritten: %s (%v)", raw, err)
	}
	if !Initialized(dir) {
		t.Error("empty schema was not filled")
	}
	for _, bad := range []string{"", "relative", filepath.VolumeName(dir) + string(os.PathSeparator), filepath.Join(dir, "schema.yaml")} {
		if _, err := InitRepo(bad, false); err == nil {
			t.Errorf("accepted unsafe directory %q", bad)
		}
	}
}

func TestInitRepoGit(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	dir := t.TempDir()
	t.Setenv("GIT_DIR", filepath.Join(t.TempDir(), "other.git"))
	res, err := InitRepo(dir, true)
	if err != nil || !res.GitInitialized {
		t.Fatalf("git init: %+v %v", res, err)
	}
	if _, err := os.Stat(filepath.Join(dir, ".git", "HEAD")); err != nil {
		t.Fatal(err)
	}
	if second, err := InitRepo(dir, true); err != nil || second.GitInitialized {
		t.Fatalf("reinitialized git: %+v %v", second, err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, ".gitignore"))
	if err != nil || !strings.Contains(string(raw), "local/") || !strings.Contains(string(raw), ".wuwei/cache/") {
		t.Fatalf("ignores: %s %v", raw, err)
	}
}
