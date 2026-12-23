package wuwei

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"
)

// 重复保存同一篇笔记不会改变 Git 的 M 标记。用文件元数据区分保存，避免每轮重读附件。
func gitChangeID(root string, files []GitFileStatus) (string, error) {
	if len(files) == 0 {
		return "clean", nil
	}
	h := sha256.New()
	for i, f := range files {
		fmt.Fprintf(h, "%s\x00%s\x00", f.Status, f.Path)
		info, err := os.Lstat(filepath.Join(root, f.Path))
		if errors.Is(err, os.ErrNotExist) && strings.Contains(f.Status, "D") {
			continue
		}
		if err != nil {
			return "", err
		}
		files[i].Size = info.Size()
		fmt.Fprintf(h, "%d:%d:%d\x00", info.ModTime().UnixNano(), info.Size(), info.Mode())
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

var gitScope = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,23}$`)

// 仅从 Git 路径和动作生成说明，避免将笔记正文或 diff 放入提交信息。
func gitCommitSubject(files []GitFileStatus) string {
	if len(files) == 0 {
		return ""
	}
	kind, scope := "docs", "vault"
	first := files[0].Path
	parent := path.Dir(first)
	sameFolder := true
	var added, removed, updated int
	for _, f := range files {
		sameFolder = sameFolder && path.Dir(f.Path) == parent
		switch strings.ToLower(path.Ext(f.Path)) {
		case ".md", ".markdown", ".canvas", ".txt":
		default:
			kind = "chore"
		}
		switch f.Status {
		case "??", "A":
			added++
		case "D":
			removed++
		default:
			updated++
		}
	}
	if dir := path.Base(parent); sameFolder && gitScope.MatchString(dir) {
		scope = dir
	}
	title := path.Base(first)
	if kind == "docs" {
		title = strings.TrimSuffix(title, path.Ext(title))
		if strings.EqualFold(title, "README") && parent != "." {
			title = path.Base(parent)
		}
	}
	title = strings.Join(strings.Fields(title), " ")
	var parts []string
	for _, item := range []struct {
		verb string
		n    int
	}{{"新增", added}, {"更新", updated}, {"删除", removed}} {
		if item.n == len(files) {
			suffix := ""
			if item.n > 1 {
				suffix = fmt.Sprintf(" 等 %d 项", item.n)
			}
			parts = append(parts, item.verb+" "+title+suffix)
		} else if item.n > 0 {
			parts = append(parts, fmt.Sprintf("%s %d 项", item.verb, item.n))
		}
	}
	subject := fmt.Sprintf("%s(%s): %s", kind, scope, strings.Join(parts, "，"))
	if utf8.RuneCountInString(subject) > 72 {
		return string([]rune(subject)[:71]) + "…"
	}
	return subject
}
