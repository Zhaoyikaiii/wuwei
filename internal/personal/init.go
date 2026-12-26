package personal

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"strings"
	"time"
)

//go:embed templates/.gitignore templates/README.md templates/schema.yaml templates/.wuwei/views.yaml templates/profile/*.md templates/skills/*/SKILL.md templates/skills/*/wuwei.yaml
var templates embed.FS

type InitResult struct {
	Dir            string   `json:"dir"`
	Created        []string `json:"created"`
	Skipped        []string `json:"skipped"`
	GitInitialized bool     `json:"git_initialized"`
}

func InitRepo(dir string, gitInit bool) (InitResult, error) {
	dir, err := cleanRoot(dir)
	if err != nil {
		return InitResult{}, err
	}
	res := InitResult{Dir: dir, Created: []string{}, Skipped: []string{}}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return res, err
	}
	root, err := openMemory(dir)
	if err != nil {
		return res, err
	}
	defer root.Close()
	err = fs.WalkDir(templates, "templates", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || name == "templates" {
			return err
		}
		rel := strings.TrimPrefix(name, "templates/")
		if entry.IsDir() {
			return ensureDir(root, rel)
		}
		data, err := templates.ReadFile(name)
		if err != nil {
			return err
		}
		return res.seed(root, rel, data)
	})
	if err != nil {
		return res, err
	}
	for _, folder := range []string{"memory", "memory/facts", "memory/decisions", "journal", "inbox", "local"} {
		if err := ensureDir(root, folder); err != nil {
			return res, err
		}
		if folder != "memory" {
			if err := res.seed(root, folder+"/.gitkeep", nil); err != nil {
				return res, err
			}
		}
	}
	if gitInit {
		res.GitInitialized, err = initGit(root)
	}
	return res, err
}

// Call in parent-first order. Even links within the vault could redirect
// templates or drafts into another folder.
func ensureDir(root *os.Root, name string) error {
	if err := root.Mkdir(name, 0700); !errors.Is(err, fs.ErrExist) {
		return err
	}
	info, err := root.Lstat(name)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("%s 必须为目录，不能使用符号链接", name)
	}
	return nil
}

func (res *InitResult) seed(root *os.Root, name string, data []byte) error {
	err := createFile(root, name, data)
	if errors.Is(err, fs.ErrExist) {
		info, err := root.Lstat(name)
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("%s 必须为普通文件", name)
		}
		if info.Size() != 0 || len(data) == 0 {
			res.Skipped = append(res.Skipped, name)
			return nil
		}
		if err := replaceFile(root, name, data); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	res.Created = append(res.Created, name)
	return nil
}

func initGit(root *os.Root) (bool, error) {
	if _, err := root.Lstat(".git"); !errors.Is(err, fs.ErrNotExist) {
		return false, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "init", "--quiet")
	cmd.Dir = root.Name()
	// An inherited GIT_DIR or GIT_WORK_TREE must not redirect initialization.
	for _, v := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(v), "GIT_") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	if out, err := cmd.CombinedOutput(); err != nil {
		return false, fmt.Errorf("git init: %w %s", err, strings.TrimSpace(string(out)))
	}
	return true, nil
}
