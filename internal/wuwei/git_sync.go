package wuwei

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// GitSyncScope restricts new sync commits. Pull and push still operate on the branch.
type GitSyncScope struct {
	Include []string `json:"include"`
	Exclude []string `json:"exclude"`
	MaxMiB  int      `json:"max_mib"`
}

func (s GitSyncScope) validate() error {
	for _, list := range [][]string{s.Include, s.Exclude} {
		for _, name := range list {
			if !fs.ValidPath(name) || name == "." || strings.ContainsAny(name, "\\:*?\r\n\x00") || strings.TrimSpace(name) != name {
				return errors.New("请填写库内相对路径，每行一个文件或目录")
			}
		}
	}
	if s.MaxMiB < 0 || s.MaxMiB > 1024 {
		return errors.New("文件大小上限应在 0 到 1024 MiB 之间")
	}
	return nil
}

func (s GitSyncScope) allows(file GitFileStatus) bool {
	matches := func(paths []string) bool {
		for _, p := range paths {
			if file.Path == p || strings.HasPrefix(file.Path, p+"/") {
				return true
			}
		}
		return false
	}
	return (len(s.Include) == 0 || matches(s.Include)) && !matches(s.Exclude) &&
		(s.MaxMiB == 0 || file.Size <= int64(s.MaxMiB)<<20)
}

// GitSyncTarget pins a scheduled run to the vault and tracking pair selected in the UI.
type GitSyncTarget struct {
	RetryHead       string       `json:"retry_head,omitempty"`
	Scope           GitSyncScope `json:"scope,omitempty"`
	Root            string       `json:"root"`
	Branch          string       `json:"branch"`
	Upstream        string       `json:"upstream"`
	LocalOnly       bool         `json:"local_only,omitempty"`
	PullOnly        bool         `json:"pull_only,omitempty"`
	CommitAndPush   bool         `json:"commit_and_push,omitempty"`
	ExpectedChanges string       `json:"expected_changes,omitempty"`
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
	if (target.RetryHead != "" && !target.CommitAndPush) || (target.PullOnly && target.CommitAndPush) || (target.LocalOnly && (target.PullOnly || target.CommitAndPush)) {
		return fail("无法同步", errors.New("同步模式冲突"))
	}
	if root == "" || root != target.Root || target.Branch == "" || (!target.LocalOnly && target.Upstream == "") {
		return fail("无法同步", errors.New("请在当前知识库选择已关联远端的分支"))
	}
	if err := target.Scope.validate(); err != nil {
		return fail("同步范围无效", err)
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
	branch, err := git("symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil || branch != target.Branch {
		return fail("无法同步", errors.New("当前分支已切换或 HEAD 已分离，请刷新 Git 状态"))
	}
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
	var remote, dest, incoming string
	if !target.LocalOnly {
		info, err := git("for-each-ref", "--format=%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)", "refs/heads/"+branch)
		if err != nil {
			return fail("读取上游", err)
		}
		refs := strings.Split(info, "\x00")
		if len(refs) != 4 || refs[0] != target.Upstream || refs[1] == "." || refs[1] == "" || !strings.HasPrefix(refs[2], "refs/heads/") || !strings.HasPrefix(refs[3], "refs/remotes/") {
			return fail("无法同步", errors.New("上游分支缺失或已变更，请检查分支跟踪设置"))
		}
		remote, dest = refs[1], refs[2]
		// 关闭时先落本地提交，即使离线也不依赖 fetch。远端前进由普通 push 拒绝。
		if !target.CommitAndPush {
			if _, err := git("fetch", "--no-tags", "--no-recurse-submodules", "--", remote, dest+":"+refs[3]); err != nil {
				return fail("拉取失败", err)
			}
			incoming, err = git("rev-parse", "--verify", refs[3])
			if err != nil {
				return fail("读取远端提交", err)
			}
		}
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
	if target.PullOnly {
		res.Action = "pull"
		before, err := git("rev-parse", "--verify", "HEAD")
		if err != nil {
			return fail("读取本地提交", err)
		}
		if _, err := git("merge", "--ff-only", "--no-edit", "--no-autostash", "--no-overwrite-ignore", incoming); err != nil {
			return fail("无法快进拉取，请检查本地改动或分叉", err)
		}
		head, err := git("rev-parse", "--verify", "HEAD")
		if err != nil {
			return fail("读取本地提交", err)
		}
		res.OK, res.Summary = true, "已是最新"
		if head != before {
			res.Commit, res.Summary = head, "已拉取远端更新"
		}
		return res
	}
	// 网络请求期间可能又有保存。定时提交只处理已经完整等待过的那批文件。
	st, err := gitWorkingTree(ctx, root)
	if err != nil {
		return fail("同步暂停", err)
	}
	if st.HasStaged || st.Merging {
		return fail("同步暂停", errors.New("存在已暂存的文件或未解决的冲突，请先手动处理"))
	}
	if target.ExpectedChanges != "" && st.ChangeID != target.ExpectedChanges {
		res.OK, res.Summary = true, "检测到新改动，重新计时"
		return res
	}
	total := len(st.Files)
	st.Files = slices.DeleteFunc(st.Files, func(f GitFileStatus) bool { return !target.Scope.allows(f) })
	skipped := total - len(st.Files)
	var steps []string
	if target.RetryHead == "" && len(st.Files) > 0 {
		paths := make([]string, len(st.Files))
		for i, f := range st.Files {
			paths[i] = f.Path
		}
		if err := stageGitFiles(ctx, root, paths, false); err != nil {
			return fail("暂存失败", err)
		}
		st.SuggestedMessage = gitCommitSubject(st.Files)
		if _, err := git("commit", "-m", st.SuggestedMessage); err != nil {
			return fail("提交失败，请检查暂存区", err)
		}
		steps = append(steps, "已提交 "+st.SuggestedMessage)
	}
	if skipped > 0 {
		steps = append(steps, fmt.Sprintf("范围外跳过 %d 项", skipped))
	}
	if target.LocalOnly {
		res.OK, res.Action, res.Summary = true, "commit", "没有待提交的变更"
		if len(steps) > 0 {
			res.Summary = steps[0]
		}
		return res
	}
	if !target.CommitAndPush {
		behind, err := git("rev-list", "--count", "HEAD.."+incoming)
		if err != nil {
			return fail("比较提交", err)
		}
		if behind != "0" {
			if err := checkBranch(); err != nil {
				return fail("同步暂停", err)
			}
			// 保留标准 Git 冲突现场，下一轮由 MERGE_HEAD 拦截，绝不自动选择任一方。
			if _, err := git("merge", "--ff", "--no-edit", "--no-autostash", "--no-overwrite-ignore", "-m", "chore(vault): 合并 "+target.Upstream+" 的变更", incoming); err != nil {
				return fail("合并未完成，未推送。请检查冲突并完成合并", err)
			}
			steps = append(steps, "已合并远端变更")
		}
	}
	if err := checkBranch(); err != nil {
		return fail("同步暂停", err)
	}
	head, err := git("rev-parse", "--verify", "HEAD")
	if err != nil {
		return fail("读取本地提交", err)
	}
	if target.RetryHead != "" && target.RetryHead != head {
		return fail("重试暂停", errors.New("本地提交已变化，请手动同步"))
	}
	if head != incoming {
		res.Commit = head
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
