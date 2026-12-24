package wuwei

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"wuwei.local/app/internal/index"
)

func TestParseGitPorcelainStatus(t *testing.T) {
	raw := "## main...origin/main [ahead 2, behind 1]\x00M  notes/a.md\x00 M notes/b.md\x00?? notes/new.md\x00R  moved/new.md\x00old.md\x00"
	branch, upstream, ahead, behind, files := parseGitPorcelainStatus(raw)
	if branch != "main" || upstream != "origin/main" || ahead != 2 || behind != 1 {
		t.Fatalf("unexpected branch header: branch=%q upstream=%q ahead=%d behind=%d", branch, upstream, ahead, behind)
	}
	if len(files) != 4 {
		t.Fatalf("expected 4 files, got %d", len(files))
	}
	if files[0].Path != "notes/a.md" || !files[0].Staged || files[0].Status != "M" {
		t.Fatalf("unexpected file[0]: %+v", files[0])
	}
	if files[1].Path != "notes/b.md" || files[1].Staged {
		t.Fatalf("unexpected file[1]: %+v", files[1])
	}
	if files[2].Path != "notes/new.md" || files[2].Status != "??" || files[2].Staged {
		t.Fatalf("unexpected file[2]: %+v", files[2])
	}
	if files[3].Path != "moved/new.md" || !files[3].Staged {
		t.Fatalf("unexpected file[3]: %+v", files[3])
	}
}

func TestGitStatusCommitPushPullRoundTrip(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	ctx := context.Background()
	tmp := t.TempDir()
	remote := filepath.Join(tmp, "remote.git")
	repo := filepath.Join(tmp, "vault")

	run := func(dir string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}

	if err := os.MkdirAll(remote, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	run(remote, "init", "--bare", "-b", "main")
	run(repo, "init", "-b", "main")
	run(repo, "config", "user.email", "test@wuwei.local")
	run(repo, "config", "user.name", "Wuwei Test")
	run(repo, "remote", "add", "origin", remote)

	if err := os.WriteFile(filepath.Join(repo, "README.md"), []byte("# Vault\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(repo, ".obsidian"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, ".obsidian", "workspace.json"), []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run(repo, "add", "README.md", ".obsidian/workspace.json")
	run(repo, "commit", "-m", "initial")
	run(repo, "push", "-u", "origin", "main")

	// Add .obsidian/ to .gitignore AFTER it was tracked: Wuwei should filter it from status/diff.
	if err := os.WriteFile(filepath.Join(repo, ".gitignore"), []byte(".obsidian/\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, ".obsidian", "workspace.json"), []byte("{\"changed\":true}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "笔记 1.md"), []byte("hello\nworld\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "README.md"), []byte("# Vault Updated\nnew line\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	st := InspectGitStatus(ctx, repo)
	if !st.Available || !st.IsRepo || st.Branch != "main" {
		t.Fatalf("unexpected git status: %+v", st)
	}
	for _, f := range st.Files {
		if f.Path == ".obsidian/workspace.json" {
			t.Fatalf("expected gitignored tracked file to be filtered out, got: %+v", st.Files)
		}
	}
	if len(st.Files) < 2 || st.Files[0].Path != "README.md" {
		t.Fatalf("expected markdown notes sorted first, got: %+v", st.Files)
	}

	diffRes := InspectGitDiff(ctx, repo)
	if !diffRes.IsRepo || len(diffRes.Files) < 2 || diffRes.HeadCommit == "" || diffRes.RepoName != "vault" {
		t.Fatalf("unexpected git diff: %+v", diffRes)
	}
	var sawReadme, sawNote bool
	for _, df := range diffRes.Files {
		if df.Path == "README.md" && df.Additions >= 2 && df.Deletions >= 1 && df.Patch != "" {
			sawReadme = true
		}
		if df.Path == "笔记 1.md" && df.Status == "??" && df.Additions == 2 {
			sawNote = true
		}
	}
	if !sawReadme || !sawNote {
		t.Fatalf("expected tracked and untracked diffs, got: %+v", diffRes.Files)
	}

	// 手动勾选不能捎带其他工具的暂存，也不能在拒绝时扩充原暂存区。
	run(repo, "add", "README.md")
	if res := RunGitCommit(ctx, repo, "partial", []string{"笔记 1.md"}); res.OK || !strings.Contains(res.Error, "未选择") {
		t.Fatalf("unexpected partial commit: %+v", res)
	}
	if files, err := runGitCommand(ctx, repo, 5*time.Second, "diff", "--cached", "--name-only"); err != nil || files != "README.md" {
		t.Fatalf("staged files changed: %q %v", files, err)
	}
	if res := RunGitCommit(ctx, repo, "selected", []string{"README.md", "笔记 1.md"}); !res.OK {
		t.Fatal(res.Error)
	}
	commitRes := RunGitCommit(ctx, repo, "add note", nil)
	if !commitRes.OK || commitRes.Commit == "" {
		t.Fatalf("commit failed: %+v", commitRes)
	}

	pushRes := RunGitPush(ctx, repo)
	if !pushRes.OK {
		t.Fatalf("push failed: %+v", pushRes)
	}

	pullRes := RunGitPull(ctx, repo)
	if !pullRes.OK {
		t.Fatalf("pull failed: %+v", pullRes)
	}
}

func TestGitConflictSides(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	for _, tc := range []struct{ name, ours, theirs, side, want string }{
		{"binary current", "a\x00b", "c\x00d", "ours", "a\x00b"},
		{"binary incoming", "a\x00b", "c\x00d", "theirs", "c\x00d"},
		{"local deleted", "", "modified", "ours", ""},
		{"keep incoming", "", "modified", "theirs", "modified"},
		{"remote deleted", "modified", "", "theirs", ""},
		{"keep current", "modified", "", "ours", "modified"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			ctx := t.Context()
			git := func(args ...string) string {
				t.Helper()
				out, err := runGitCommand(ctx, root, 10*time.Second, args...)
				if err != nil {
					t.Fatal(args, err)
				}
				return out
			}
			git("init", "-b", "main")
			git("config", "user.name", "Test")
			git("config", "user.email", "test@example.org")
			git("config", "commit.gpgsign", "false")
			const name = "图 [1].bin"
			path := filepath.Join(root, name)
			commit := func(text string) {
				var err error
				if text == "" {
					err = os.Remove(path)
				} else {
					err = os.WriteFile(path, []byte(text), 0600)
				}
				if err != nil {
					t.Fatal(err)
				}
				git("add", "-A")
				git("commit", "-m", "change")
			}
			commit("base")
			git("checkout", "-b", "other")
			commit(tc.theirs)
			git("checkout", "main")
			commit(tc.ours)
			if _, err := runGitCommand(ctx, root, 10*time.Second, "merge", "other"); err == nil {
				t.Fatal("expected conflict")
			}
			req := GitSideRequest{Path: name}
			view, err := chooseGitSide(ctx, root, req)
			if err != nil {
				t.Fatal(err)
			}
			// 模拟预览后外部编辑，过期操作必须保留工作树和未合并索引。
			if err := os.WriteFile(path, []byte("edited"), 0600); err != nil {
				t.Fatal(err)
			}
			if _, err := chooseGitSide(ctx, root, GitSideRequest{Path: name, Expected: view.Version, Side: tc.side}); err == nil || git("ls-files", "-u") == "" {
				t.Fatal("stale selection")
			}
			view, err = chooseGitSide(ctx, root, req)
			if err != nil {
				t.Fatal(err)
			}
			req.Side, req.Expected = tc.side, view.Version
			if _, err := chooseGitSide(ctx, root, req); err != nil {
				t.Fatal(err)
			}
			if git("ls-files", "-u") != "" {
				t.Fatal("unresolved")
			}
			if tc.want == "" {
				if _, err := os.Stat(path); !os.IsNotExist(err) || git("ls-files") != "" {
					t.Fatal("deletion not staged")
				}
			} else if git("show", ":"+name) != tc.want {
				t.Fatal("wrong blob")
			}
		})
	}
}

func TestGitCommitSubject(t *testing.T) {
	for _, tc := range []struct {
		name  string
		files []GitFileStatus
		want  string
	}{
		{"clean", nil, ""},
		{"note", []GitFileStatus{{Path: "notes/同步设计.md", Status: "??"}}, "docs(notes): 新增 同步设计"},
		{"readme", []GitFileStatus{{Path: "项目/审核流程/README.md", Status: "M"}}, "docs(vault): 更新 审核流程"},
		{"config", []GitFileStatus{{Path: ".gitignore", Status: "M"}}, "chore(vault): 更新 .gitignore"},
		{"remove", []GitFileStatus{{Path: "old.md", Status: "D"}}, "docs(vault): 删除 old"},
		{"mixed", []GitFileStatus{{Path: "a.md", Status: "M"}, {Path: "b.pdf", Status: "??"}}, "chore(vault): 新增 1 项，更新 1 项"},
		{"one line", []GitFileStatus{{Path: "notes/a\nb.md", Status: "M"}, {Path: "notes/c.md", Status: "M"}}, "docs(notes): 更新 a b 等 2 项"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := gitCommitSubject(tc.files); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestGitVaultSync(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	// 两个克隆和真实裸仓库。使用不同的本地和远端分支名，避免测试只覆盖 origin/main。
	for _, tc := range []struct {
		name          string
		local, remote string
		wantError     string
	}{
		{"noop", "", "", ""},
		{"pull", "", "other.md", ""},
		{"publish", "笔记 [1].md", "", ""},
		{"merge", "a.md", "b.md", ""},
		{"conflict", "base.md", "base.md", "合并未完成"},
		{"staged", "a.md", "", "暂存"},
		{"wrong vault", "a.md", "", "当前知识库"},
		{"wrong upstream", "a.md", "", "上游"},
		{"subfolder", "a.md", "", "根目录"},
		{"ignored", "old.local.md", "", ""},
		{"delete", "base.md", "", ""},
		{"offline", "a.md", "", "拉取失败"},
		{"push rejected", "a.md", "", "推送失败"},
		{"local only", "笔记.md", "", ""},
		{"limited scope", "keep.md", "remote.md", ""},
		{"excluded only", "", "remote.md", ""},
		{"invalid scope", "keep.md", "", "同步范围无效"},
		{"local staged", "a.md", "", "暂存"},
		{"edited again", "base.md", "other.md", ""},
		{"dirty after clean", "", "other.md", ""},
		{"open", "a.md", "remote.md", ""},
		{"open overlap", "base.md", "base.md", "无法快进"},
		{"close", "a.md", "", ""},
		{"close offline", "a.md", "", "推送失败"},
		{"close diverged", "a.md", "remote.md", "推送失败"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			origin, vault, other := filepath.Join(dir, "upstream.git"), filepath.Join(dir, "vault"), filepath.Join(dir, "other")
			git := func(root string, args ...string) string {
				t.Helper()
				out, err := runGitCommand(t.Context(), root, 15*time.Second, args...)
				if err != nil {
					t.Fatalf("git %v: %v", args, err)
				}
				return out
			}
			write := func(root, name, value string) {
				t.Helper()
				if err := os.WriteFile(filepath.Join(root, name), []byte(value+"\n"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			git(dir, "init", "--bare", "-b", "notes", origin)
			for _, root := range []string{vault, other} {
				git(dir, "clone", "-o", "cloud", origin, root)
				git(root, "config", "user.name", "Vault")
				git(root, "config", "user.email", "vault@example.org")
				git(root, "config", "commit.gpgsign", "false")
			}
			write(vault, "base.md", "initial")
			write(vault, "old.local.md", "initial")
			git(vault, "add", ".")
			git(vault, "commit", "-m", "initial")
			write(vault, ".gitignore", "*.local.md")
			git(vault, "add", ".gitignore")
			git(vault, "commit", "-m", "ignore private files")
			git(vault, "push", "-u", "cloud", "HEAD:refs/heads/notes")
			git(vault, "branch", "-m", "local")
			git(vault, "config", "push.default", "nothing")
			git(other, "pull", "cloud", "notes")
			if tc.remote != "" {
				write(other, tc.remote, "remote")
				git(other, "add", ".")
				git(other, "commit", "-m", "remote")
				git(other, "push", "cloud", "HEAD:notes")
			}
			start := git(origin, "rev-parse", "notes")
			if tc.local != "" {
				write(vault, tc.local, "local")
			}
			write(vault, "private.local.md", "private")
			target := GitSyncTarget{Root: vault, Branch: "local", Upstream: "cloud/notes"}
			switch tc.name {
			case "open", "open overlap":
				target.PullOnly = true
			case "close", "close offline", "close diverged":
				target.CommitAndPush = true
				// 关闭推送只授权当前克隆中指定的分支和上游，换目标后不应沿用。
				for _, upstream := range []string{"cloud/other", "cloud/notes"} {
					git(vault, "config", "--local", "branch.local.wuweiPushOnClose", upstream)
					if InspectGitStatus(t.Context(), vault).PushOnClose != (upstream == target.Upstream) {
						t.Fatal("unexpected close default", upstream)
					}
				}
				if tc.name == "close offline" {
					git(vault, "remote", "set-url", "cloud", filepath.Join(dir, "missing.git"))
				}
			case "invalid scope":
				target.Scope.Exclude = []string{"../outside"}
			case "limited scope", "excluded only":
				// 同名目录前缀不能越界。排除和大小限制优先，跳过的文件保留在工作区。
				target.Scope = GitSyncScope{Include: []string{"keep.md", "笔记"}, Exclude: []string{"笔记/草稿"}, MaxMiB: 1}
				if err := os.MkdirAll(filepath.Join(vault, "笔记", "草稿"), 0700); err != nil {
					t.Fatal(err)
				}
				write(vault, "笔记/草稿/1.md", "draft")
				write(vault, "笔记/附件.bin", strings.Repeat("a", 1<<20))
				write(vault, "笔记本.md", "other")
				write(vault, "base.md", "private")
			case "local only", "local staged":
				// 没有远端的知识库也可以静置提交；已暂存的内容由用户自行处理。
				git(vault, "remote", "remove", "cloud")
				target.LocalOnly, target.Upstream = true, ""
				if tc.name == "local staged" {
					git(vault, "add", tc.local)
				}
				target.ExpectedChanges = InspectGitStatus(t.Context(), vault).ChangeID
			case "edited again", "dirty after clean":
				// 同一路径保持 M 且字节数不变，仅保存时间变化也必须重置计时。
				target.ExpectedChanges = InspectGitStatus(t.Context(), vault).ChangeID
				write(vault, "base.md", "later")
				stamp := time.Now().Add(-time.Minute)
				if err := os.Chtimes(filepath.Join(vault, "base.md"), stamp, stamp); err != nil {
					t.Fatal(err)
				}
			case "delete":
				if err := os.Remove(filepath.Join(vault, tc.local)); err != nil {
					t.Fatal(err)
				}
			case "staged":
				git(vault, "add", tc.local)
			case "wrong vault":
				target.Root = other
			case "wrong upstream":
				target.Upstream = "cloud/other"
			case "subfolder":
				vault = filepath.Join(vault, "subfolder")
				if err := os.Mkdir(vault, 0700); err != nil {
					t.Fatal(err)
				}
				target.Root = vault
			case "offline":
				git(vault, "remote", "set-url", "cloud", filepath.Join(dir, "missing.git"))
			case "push rejected":
				git(vault, "remote", "set-url", "--push", "cloud", filepath.Join(dir, "unavailable.git"))
			}
			result := RunGitSync(t.Context(), vault, target)
			if result.OK != (tc.wantError == "") || !strings.Contains(result.Error, tc.wantError) {
				t.Fatalf("sync: %+v", result)
			}
			end := git(origin, "rev-parse", "notes")
			if target.PullOnly {
				data, err := os.ReadFile(filepath.Join(vault, tc.local))
				if err != nil || string(data) != "local\n" || end != start || (git(vault, "rev-parse", "HEAD") == start) != result.OK || git(vault, "diff", "--cached", "--name-only") != "" {
					t.Fatal("unsafe open pull")
				}
				return
			}
			if target.CommitAndPush {
				if tc.name == "close offline" {
					git(vault, "remote", "set-url", "cloud", origin)
					write(vault, "later.md", "new unsaved work")
					target.RetryHead = start
					if RunGitSync(t.Context(), vault, target).OK {
						t.Fatal("pushed an unexpected HEAD")
					}
					target.RetryHead = result.Commit
					if !RunGitSync(t.Context(), vault, target).OK || git(origin, "rev-parse", "notes") != result.Commit || git(vault, "status", "--porcelain") != "?? later.md" {
						t.Fatal("retry included new work or lost original commit")
					}
				}
				if git(vault, "show", "HEAD:a.md") != "local" || (git(vault, "rev-parse", "HEAD") == end) != result.OK || (!result.OK && start != end) {
					t.Fatal("lost close commit or overwrote remote")
				}
				return
			}
			if !result.OK {
				if end != start {
					t.Fatal("pushed despite failure")
				}
				if tc.name == "push rejected" {
					// 网络恢复后只需推送原提交，不应重复提交或丢掉本地文件。
					pending := git(vault, "rev-parse", "HEAD")
					git(vault, "remote", "set-url", "--push", "cloud", origin)
					if next := RunGitSync(t.Context(), vault, target); pending == start || !next.OK || git(origin, "rev-parse", "notes") != pending {
						t.Fatalf("retry failed: %+v", next)
					}
				}
				if tc.name == "conflict" {
					// 再次自动同步也不能把冲突标记当作普通笔记推送。
					next := RunGitSync(t.Context(), vault, target)
					if next.OK || !strings.Contains(next.Error, "MERGE_HEAD") || git(origin, "rev-parse", "notes") != start {
						t.Fatalf("conflict not preserved: %+v", next)
					}
					if !InspectGitStatus(t.Context(), vault).Merging || RunGitCommit(t.Context(), vault, "bad", nil).OK {
						t.Fatal("committed unresolved conflict")
					}
					l := desktopLibrary(t)
					root, err := OpenFolder(l, vault)
					if err != nil {
						t.Fatal(err)
					}
					waitForIndex(t, l.host.current)
					note, err := l.host.current.store.Note(t.Context(), "base.md")
					if err != nil {
						t.Fatal(err)
					}
					req := index.EditRequest{Path: "base.md", ExpectedHash: note.ContentHash, Content: &note.Content}
					if _, err := l.ResolveConflict(t.Context(), root, req); err == nil {
						t.Fatal("accepted conflict markers")
					}
					resolved := "resolved\n"
					req.Content = &resolved
					req.ExpectedHash = strings.Repeat("0", 64)
					if r, err := l.ResolveConflict(t.Context(), root, req); err != nil || r.Conflict == nil {
						t.Fatal("expected stale revision conflict", r, err)
					}
					req.ExpectedHash = note.ContentHash
					if r, err := l.ResolveConflict(t.Context(), root, req); err != nil || r.Conflict != nil || git(vault, "show", ":base.md") != "resolved" {
						t.Fatal("expected resolved index", r, err)
					}
					write(vault, "later.md", "later")
					if res := RunGitCommit(t.Context(), vault, "merge", nil); !res.OK || git(vault, "ls-tree", "HEAD", "later.md") != "" {
						t.Fatalf("unsafe merge: %+v", res)
					}
				}
				return
			}
			if tc.name == "local only" {
				if end != start || git(vault, "log", "-1", "--format=%s") != "docs(vault): 新增 笔记" || git(vault, "rev-list", "--count", start+"..HEAD") != "1" {
					t.Fatalf("unexpected local commit: %+v", result)
				}
				return
			}
			if tc.name == "edited again" || tc.name == "dirty after clean" {
				if end != start || !strings.Contains(result.Summary, "重新计时") || git(vault, "log", "-1", "--format=%s") != "ignore private files" {
					t.Fatalf("stale schedule wrote changes: %+v", result)
				}
				target.ExpectedChanges = InspectGitStatus(t.Context(), vault).ChangeID
				if next := RunGitSync(t.Context(), vault, target); !next.OK || git(origin, "show", "notes:base.md") != "later" {
					t.Fatalf("new schedule failed: %+v", next)
				}
				return
			}
			if tc.name == "limited scope" || tc.name == "excluded only" {
				st := InspectGitStatus(t.Context(), vault)
				if len(st.Files) != 4 || st.HasStaged || !strings.Contains(result.Summary, "跳过 4 项") ||
					git(origin, "show", "notes:base.md") != "initial" || git(origin, "ls-tree", "notes", "笔记", "笔记本.md") != "" {
					t.Fatalf("unexpected scope: %+v %+v", result, st)
				}
				if tc.name == "limited scope" && !strings.Contains(result.Summary, "docs(vault): 新增 keep") {
					t.Fatal(result.Summary)
				}
				if tc.name == "excluded only" && end != start {
					t.Fatal("unexpected commit")
				}
			}
			if end != git(vault, "rev-parse", "HEAD") || git(origin, "show", "notes:old.local.md") != "initial" || git(origin, "ls-tree", "notes", "private.local.md") != "" {
				t.Fatal("unexpected remote tree")
			}
			if tc.remote != "" && git(vault, "show", "HEAD:"+tc.remote) != "remote" {
				t.Fatal("remote change missing")
			}
			if tc.name == "delete" {
				if git(origin, "ls-tree", "notes", tc.local) != "" {
					t.Fatal("deletion missing")
				}
			} else if tc.local != "" && tc.name != "ignored" && git(origin, "show", "notes:"+tc.local) != "local" {
				t.Fatal("local change missing")
			}
			if next := RunGitSync(t.Context(), vault, target); !next.OK || end != git(origin, "rev-parse", "notes") {
				t.Fatalf("not idempotent: %+v", next)
			}
		})
	}
}
