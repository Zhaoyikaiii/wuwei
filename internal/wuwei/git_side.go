package wuwei

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// 空 Side 只预览。确认版本包含两端提交、索引阶段和当前工作树内容。
type GitSideRequest struct {
	Path     string `json:"path"`
	Side     string `json:"side,omitempty"`
	Expected string `json:"expected,omitempty"`
}
type GitSides struct {
	Version  string `json:"version"`
	Current  string `json:"current"`
	Incoming string `json:"incoming"`
}

func gitSides(a *application, ctx context.Context, req GitSideRequest) (GitSides, error) {
	if !gitWrite.TryLock() {
		return GitSides{}, errors.New("Git 正忙")
	}
	defer gitWrite.Unlock()
	return chooseGitSide(ctx, a.root, req)
}

func chooseGitSide(ctx context.Context, root string, req GitSideRequest) (GitSides, error) {
	var result GitSides
	local, err := filepath.Localize(req.Path)
	if err != nil || local == "." || strings.ContainsAny(req.Path, "\\:\x00") {
		return result, errors.New("无效的冲突路径")
	}
	git := func(args ...string) (string, error) {
		return runGitCommand(ctx, root, 30*time.Second, append([]string{"--literal-pathspecs"}, args...)...)
	}
	top, err := git("rev-parse", "--show-prefix")
	if err != nil || top != "" {
		return result, errors.New("请打开仓库根目录")
	}
	heads, err := git("rev-parse", "HEAD", "MERGE_HEAD")
	if err != nil {
		return result, errors.New("合并状态已变化")
	}
	entries, err := git("ls-files", "-u", "-z", "--", req.Path)
	if err != nil || entries == "" {
		return result, errors.New("文件已不在冲突列表")
	}
	for _, row := range strings.Split(strings.TrimSuffix(entries, "\x00"), "\x00") {
		meta, p, _ := strings.Cut(row, "\t")
		f := strings.Fields(meta)
		if p != req.Path || len(f) != 3 || (f[0] != "100644" && f[0] != "100755") {
			return result, errors.New("仅支持普通文件")
		}
		switch f[2] {
		case "2":
			result.Current = f[1]
		case "3":
			result.Incoming = f[1]
		}
	}
	h := sha256.New()
	fmt.Fprintf(h, "%s\x00%s\x00", heads, entries)
	dir, err := os.OpenRoot(root)
	if err != nil {
		return result, err
	}
	defer dir.Close()
	for parent := filepath.Dir(local); parent != "."; parent = filepath.Dir(parent) {
		info, err := dir.Lstat(parent)
		if err != nil || !info.IsDir() {
			return result, errors.New("请检查冲突文件所在目录")
		}
	}
	info, err := dir.Lstat(local)
	if err == nil {
		if !info.Mode().IsRegular() {
			return result, errors.New("仅支持普通文件")
		}
		fmt.Fprintf(h, "%d\x00", info.Mode())
		file, err := dir.Open(local)
		if err != nil {
			return result, err
		}
		_, err = io.Copy(h, file)
		file.Close()
		if err != nil {
			return result, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return result, err
	}
	result.Version = fmt.Sprintf("%x", h.Sum(nil))
	if req.Side == "" {
		return result, nil
	}
	if req.Expected != result.Version {
		return result, errors.New("文件或合并状态已变化，请重新读取")
	}
	var blob string
	switch req.Side {
	case "ours":
		blob = result.Current
	case "theirs":
		blob = result.Incoming
	default:
		return result, errors.New("无效的合并选择")
	}
	if blob == "" {
		// 只有该侧在合并索引中确实缺失时才能接受删除。
		_, err = git("rm", "--", req.Path)
	} else {
		if _, err = git("checkout", "--"+req.Side, "--", req.Path); err == nil {
			_, err = git("add", "--", req.Path)
		}
	}
	return result, err
}
