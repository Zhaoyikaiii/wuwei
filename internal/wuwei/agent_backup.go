package wuwei

import (
	"cmp"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// 旧备份没有记录所属客户端、Skill 根目录或 MCP 服务名，不能猜测还原目标。
type AgentBackup struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"`
	Client string `json:"client"`
	Name   string `json:"name"`
	Time   int64  `json:"time"`
}

const backupBase = ".wuwei/agent-backups"

func (r AgentFileRequest) entry() *AgentBackup {
	return &AgentBackup{Kind: r.Kind, Client: r.Client, Name: r.Name, Time: time.Now().UnixMilli()}
}

func (dirs mcpConfigDirs) agentBackup(path string, entry *AgentBackup) (string, error) {
	home, err := dirs.homeDir()
	if err != nil {
		return "", err
	}
	base := filepath.Join(home, backupBase)
	if err = os.MkdirAll(base, 0700); err != nil {
		return "", err
	}
	folder, err := os.MkdirTemp(base, "change-")
	if err != nil {
		return "", err
	}
	if entry != nil {
		data, err := json.Marshal(entry)
		if err != nil {
			return "", err
		}
		if err = os.WriteFile(filepath.Join(folder, ".entry.json"), data, 0600); err != nil {
			return "", err
		}
	}
	return filepath.Join(folder, filepath.Base(path)), nil
}

func (dirs mcpConfigDirs) history(req AgentFileRequest, peer remoteFiles) (AgentFileResult, error) {
	var result AgentFileResult
	var entries []AgentBackup
	if !req.Local {
		reply, err := peer(fileOp{Action: "history", Entry: req.entry()})
		if err != nil {
			return result, err
		}
		entries = reply.History
	} else {
		home, err := dirs.homeDir()
		if err != nil {
			return result, err
		}
		base := filepath.Join(home, backupBase)
		folders, err := os.ReadDir(base)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return result, err
		}
		for _, folder := range folders {
			if !folder.IsDir() {
				continue
			}
			dir := filepath.Join(base, folder.Name())
			data, err := os.ReadFile(filepath.Join(dir, ".entry.json"))
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			if err != nil {
				return result, err
			}
			var entry AgentBackup
			if err = json.Unmarshal(data, &entry); err != nil {
				return result, err
			}
			if entry.Kind != req.Kind || entry.Client != req.Client {
				continue
			}
			// 还原 Skill 会将备份目录移回原处，已用掉的版本不再列出。
			children, err := os.ReadDir(dir)
			if err != nil {
				return result, err
			}
			if len(children) < 2 {
				continue
			}
			entry.ID = folder.Name()
			entries = append(entries, entry)
		}
	}
	for _, item := range entries {
		if item.Kind == req.Kind && item.Client == req.Client && agentFileName.MatchString(item.ID) {
			result.History = append(result.History, item)
		}
	}
	slices.SortFunc(result.History, func(a, b AgentBackup) int { return cmp.Compare(b.Time, a.Time) })
	return result, nil
}

// 从机器自己的索引核对归属，前端只提交标识，不接受绝对路径。
func (dirs mcpConfigDirs) backupPath(req AgentFileRequest, peer remoteFiles, filename string) (string, error) {
	list, err := dirs.history(req, peer)
	if err != nil {
		return "", err
	}
	for _, item := range list.History {
		if item.ID != req.BackupID || item.Name != req.Name {
			continue
		}
		rel := strings.Join([]string{backupBase, item.ID, filepath.Base(filename)}, "/")
		if !req.Local {
			return rel, nil
		}
		home, err := dirs.homeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, filepath.FromSlash(rel)), nil
	}
	return "", errors.New("备份不存在或不属于该配置，请刷新")
}
