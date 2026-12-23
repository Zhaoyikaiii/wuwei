package wuwei

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"wuwei.local/app/internal/index"
)

func isUnmerged(code string) bool {
	switch code {
	case "UU", "AA", "DD", "AU", "UA", "UD", "DU":
		return true
	}
	return false
}

var conflictMarker = regexp.MustCompile(`(?m)^(<<<<<<< |>>>>>>> )`)

func resolveConflict(a *application, ctx context.Context, req index.EditRequest) (SaveResult, error) {
	if !gitWrite.TryLock() {
		return SaveResult{}, errors.New("Git 正忙")
	}
	defer gitWrite.Unlock()
	if req.Content == nil || conflictMarker.MatchString(*req.Content) {
		return SaveResult{}, errors.New("还有未处理的冲突标记")
	}
	st := InspectGitStatus(ctx, a.root)
	root, err := os.Stat(a.root)
	if err != nil {
		return SaveResult{}, err
	}
	repo, err := os.Stat(st.RepoRoot)
	if err != nil || !os.SameFile(root, repo) || !st.Merging {
		return SaveResult{}, errors.New("当前知识库不在合并中")
	}
	for _, file := range st.Files {
		if file.Path != req.Path || (file.Status != "UU" && file.Status != "AA") {
			continue
		}
		// 复用编辑器的路径、哈希和知识库规则检查。只暂存刚刚审核的文件。
		result, err := canvasEdit(a, ctx, req)
		if err != nil || result.Conflict != nil {
			return result, err
		}
		data, err := os.ReadFile(filepath.Join(a.root, req.Path))
		if err != nil || string(data) != *req.Content {
			return SaveResult{}, errors.New("文件已变化，请刷新")
		}
		_, err = runGitCommand(ctx, a.root, 15*time.Second, "--literal-pathspecs", "add", "--", req.Path)
		return result, err
	}
	return SaveResult{}, errors.New("请刷新并检查冲突状态")
}
