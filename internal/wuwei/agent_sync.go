package wuwei

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
)

// MCP 比较解析后的字段，Skill 比较相对路径和文件内容。界面只接收变化的字段名或文件名。
func changedKeys[T any](a, b map[string]T) []string {
	var changed []string
	for k, x := range a {
		if y, ok := b[k]; !ok || !reflect.DeepEqual(x, y) {
			changed = append(changed, k)
		}
	}
	for k := range b {
		if _, ok := a[k]; !ok {
			changed = append(changed, k)
		}
	}
	slices.Sort(changed)
	return changed
}

func (r *AgentFileResult) compareSkills(home string, hashes map[string]map[string]string) {
	r.Changes = map[string][]string{}
	for _, name := range r.Remote {
		if hashes[name] == nil {
			r.Unavailable = append(r.Unavailable, name)
		}
	}
	for _, name := range r.Local {
		files, err := readSkill(filepath.Join(home, filepath.FromSlash(name)))
		if err != nil && !slices.Contains(r.Unavailable, name) {
			r.Unavailable = append(r.Unavailable, name)
		}
		remote := hashes[name]
		if err != nil || remote == nil {
			continue
		}
		if keys := changedKeys(skillHashes(files), remote); len(keys) > 0 {
			r.Changes[name] = keys
		}
	}
}

func skillHashes(files []skillFile) map[string]string {
	hashes := make(map[string]string, len(files))
	for _, file := range files {
		digest := sha256.Sum256(file.Data)
		hashes[file.Name] = hex.EncodeToString(digest[:])
	}
	return hashes
}

// 在目标同一文件系统中暂存，拒绝路径穿越、Windows 保留名和大小写冲突。
func stageSkill(dir string, files []skillFile) error {
	size := 0
	hasSkill := false
	for _, file := range files {
		size += len(file.Data)
		if size > 16<<20 || len(files) > 2048 {
			return errors.New("Skill 超过 16 MiB / 2048 个文件")
		}
		name, err := filepath.Localize(file.Name)
		if err != nil || name == "." || strings.Contains(file.Name, "\\") {
			return errors.New("无效的 Skill 文件路径")
		}
		dest := filepath.Join(dir, name)
		if err = os.MkdirAll(filepath.Dir(dest), 0700); err != nil {
			return err
		}
		mode := fs.FileMode(0600)
		if file.Executable {
			mode = 0700
		}
		f, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
		if err != nil {
			return err
		}
		_, err = f.Write(file.Data)
		if err = errors.Join(err, f.Close()); err != nil {
			return err
		}
		hasSkill = hasSkill || file.Name == "SKILL.md"
	}
	if !hasSkill {
		return errors.New("未找到 SKILL.md")
	}
	return nil
}

func (dirs mcpConfigDirs) localSkill(req AgentFileRequest, dest, restore string, files []skillFile) (AgentFileResult, error) {
	result := AgentFileResult{Path: dest}
	install := req.Action == "pull" || req.Action == "install-wuwei"
	_, err := os.Lstat(dest)
	exists := err == nil
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return result, err
	}
	if exists {
		if f, err := os.Stat(filepath.Join(dest, "SKILL.md")); err != nil || !f.Mode().IsRegular() {
			return result, errors.New("目标不是 Skill 目录")
		}
		if install && !req.Replace {
			return result, errors.New("本机已存在同名 Skill，请刷新")
		}
	} else if req.Action == "remove" {
		return result, errors.New("未找到本机 Skill，请刷新列表")
	}
	if err = os.MkdirAll(filepath.Dir(dest), 0700); err != nil {
		return result, err
	}
	source := restore
	if req.Action == "restore" {
		if f, err := os.Stat(filepath.Join(source, "SKILL.md")); err != nil || !f.Mode().IsRegular() {
			return result, errors.New("备份缺少 SKILL.md")
		}
	}
	if install {
		stage, err := os.MkdirTemp(filepath.Dir(dest), ".wuwei-stage-")
		if err != nil {
			return result, err
		}
		defer os.RemoveAll(stage)
		if err = stageSkill(stage, files); err != nil {
			return result, err
		}
		source = stage
	}
	if exists {
		result.Backup, err = dirs.agentBackup(dest, req.entry())
		if err != nil {
			return result, err
		}
		if err = os.Rename(dest, result.Backup); err != nil {
			return result, err
		}
	}
	if req.Action != "remove" {
		if err = os.Rename(source, dest); err != nil {
			if exists {
				if undo := os.Rename(result.Backup, dest); undo != nil {
					return result, fmt.Errorf("还原失败，原目录在 %s: %w", result.Backup, errors.Join(err, undo))
				}
			}
			return result, err
		}
	}
	return result, nil
}
