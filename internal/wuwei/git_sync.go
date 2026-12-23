package wuwei

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// GitSyncTarget pins a scheduled run to the vault and tracking pair selected in the UI.
type GitSyncTarget struct {
	Root     string `json:"root"`
	Branch   string `json:"branch"`
	Upstream string `json:"upstream"`
}

func RunGitSync(ctx context.Context, root string, target GitSyncTarget) GitActionResult {
	if !gitWrite.TryLock() {
		return gitBusy("sync")
	}
	defer gitWrite.Unlock()
	res := GitActionResult{Action: "sync", Branch: target.Branch}
	fail := func(step string, err error) GitActionResult {
		res.Error = step + " · " + err.Error()
		return res
	}
	if root == "" || root != target.Root || target.Branch == "" || target.Upstream == "" {
		return fail("无法同步", errors.New("请在当前知识库选择已关联远端的分支"))
	}
	git := func(args ...string) (string, error) {
		return runGitCommand(ctx, root, 45*time.Second, args...)
	}
	top, err := git("rev-parse", "--show-toplevel")
	if err != nil {
		return fail("读取仓库", err)
	}
	vault, err := os.Stat(root)
	if err != nil {
		return fail("读取知识库", err)
	}
	repo, err := os.Stat(top)
	if err != nil || !os.SameFile(vault, repo) {
		return fail("无法同步", errors.New("请直接打开 Git 仓库根目录，避免提交知识库以外的文件"))
	}
	// 远端名、上游引用由仓库提供。即使 push.default 或 pushRemote 不同，也只推到相同的上游分支。
	branch, err := git("symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil || branch != target.Branch {
		return fail("无法同步", errors.New("当前分支已切换或 HEAD 已分离，请刷新 Git 状态"))
	}
	info, err := git("for-each-ref", "--format=%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)", "refs/heads/"+branch)
	if err != nil {
		return fail("读取上游", err)
	}
	refs := strings.Split(info, "\x00")
	if len(refs) != 4 || refs[0] != target.Upstream || refs[1] == "." || refs[1] == "" || !strings.HasPrefix(refs[2], "refs/heads/") || !strings.HasPrefix(refs[3], "refs/remotes/") {
		return fail("无法同步", errors.New("上游分支缺失或已变更，请检查分支跟踪设置"))
	}
	remote, dest, tracking := refs[1], refs[2], refs[3]
	dir, err := git("rev-parse", "--absolute-git-dir")
	if err != nil {
		return fail("读取 Git 目录", err)
	}
	for _, name := range []string{"MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge", "sequencer", "BISECT_LOG"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err == nil {
			return fail("同步暂停", errors.New("请先解决冲突或完成正在进行的 Git 操作 · "+name))
		} else if !errors.Is(err, os.ErrNotExist) {
			return fail("检查 Git 状态", err)
		}
	}
	if _, err := git("fetch", "--no-tags", "--no-recurse-submodules", "--", remote, dest+":"+tracking); err != nil {
		return fail("拉取失败", err)
	}
	incoming, err := git("rev-parse", "--verify", tracking)
	if err != nil {
		return fail("读取远端提交", err)
	}
	checkBranch := func() error {
		current, err := git("symbolic-ref", "--quiet", "--short", "HEAD")
		if err != nil || current != branch {
			return errors.New("分支已切换，请刷新 Git 状态")
		}
		return nil
	}
	if err := checkBranch(); err != nil {
		return fail("同步暂停", err)
	}
	paths, err := syncGitPaths(ctx, root)
	if err != nil {
		return fail("同步暂停", err)
	}
	var steps []string
	if paths != "" {
		if _, err := gitOutput(ctx, root, 30*time.Second, paths, "--literal-pathspecs", "add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"); err != nil {
			return fail("暂存失败", err)
		}
		if _, err := git("commit", "-m", "docs: sync vault "+time.Now().Format("2006-01-02 15:04:05")); err != nil {
			return fail("提交失败，请检查暂存区", err)
		}
		steps = append(steps, fmt.Sprintf("已提交 %d 项", strings.Count(paths, "\x00")))
	}
	behind, err := git("rev-list", "--count", "HEAD.."+incoming)
	if err != nil {
		return fail("比较提交", err)
	}
	if behind != "0" {
		if err := checkBranch(); err != nil {
			return fail("同步暂停", err)
		}
		// 保留标准 Git 冲突现场，下一轮由 MERGE_HEAD 拦截，绝不自动选择任一方。
		if _, err := git("merge", "--ff", "--no-edit", "--no-autostash", "--no-overwrite-ignore", incoming); err != nil {
			return fail("合并未完成，未推送。请检查冲突并完成合并", err)
		}
		steps = append(steps, "已合并远端变更")
	}
	if err := checkBranch(); err != nil {
		return fail("同步暂停", err)
	}
	head, err := git("rev-parse", "--verify", "HEAD")
	if err != nil {
		return fail("读取本地提交", err)
	}
	if head != incoming {
		if _, err := git("push", "--no-follow-tags", "--recurse-submodules=no", "--", remote, head+":"+dest); err != nil {
			return fail("推送失败，本地提交已保留", err)
		}
		steps = append(steps, "已推送到 "+target.Upstream)
	}
	res.OK = true
	res.Summary = strings.Join(steps, " · ")
	if len(steps) == 0 {
		res.Summary = "已是最新"
	}
	return res
}

// 只暂存同步开始时的未暂存变更。即使文件在加入忽略规则之前已跟踪，也不把它发到远端。
func syncGitPaths(ctx context.Context, root string) (string, error) {
	raw, err := gitOutput(ctx, root, 15*time.Second, "", "status", "--porcelain=v1", "-z", "--no-renames", "-uall")
	if err != nil || raw == "" {
		return "", err
	}
	ignored, err := gitOutput(ctx, root, 15*time.Second, "", "ls-files", "-ci", "--exclude-standard", "-z")
	if err != nil {
		return "", err
	}
	skip := map[string]bool{}
	for _, path := range strings.Split(ignored, "\x00") {
		skip[path] = true
	}
	var paths strings.Builder
	for _, line := range strings.Split(strings.TrimSuffix(raw, "\x00"), "\x00") {
		if len(line) < 4 || (line[0] != ' ' && !strings.HasPrefix(line, "?? ")) {
			return "", errors.New("存在已暂存的文件或未解决的冲突，请先手动处理")
		}
		if !skip[line[3:]] {
			paths.WriteString(line[3:])
			paths.WriteByte(0)
		}
	}
	return paths.String(), nil
}
