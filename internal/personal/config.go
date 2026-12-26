// Package personal manages the user's separate memory vault and skill catalog.
package personal

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	configFile     = "personal-agent.json"
	maxConfigBytes = 1 << 20
)

type Config struct {
	Companion    Companion `json:"companion,omitzero"`
	MemoryRoot   string    `json:"memory_root"`
	DefaultTier  string    `json:"default_tier,omitempty"`
	Provider     string    `json:"provider,omitempty"`
	Model        string    `json:"model,omitempty"`
	AutoSync     bool      `json:"auto_sync,omitempty"`
	IgnoredPaths []string  `json:"ignored_paths,omitempty"`
}

// A companion changes presentation only. It never grants tool permissions.
type Companion struct {
	Name   string `json:"name,omitempty"`
	CallMe string `json:"call_me,omitempty"`
	Tone   string `json:"tone,omitempty"`
	Avatar string `json:"avatar,omitempty"`
}

func (c *Companion) normalize() error {
	c.Name, c.CallMe = strings.TrimSpace(c.Name), strings.TrimSpace(c.CallMe)
	for _, label := range []string{c.Name, c.CallMe} {
		if utf8.RuneCountInString(label) > 24 || strings.IndexFunc(label, unicode.IsControl) >= 0 ||
			strings.ContainsAny(label, "\u2028\u2029\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069") {
			return errors.New("名字和称呼需在 24 个字符内，请使用单行文本")
		}
	}
	switch c.Tone {
	case "", "warm", "playful", "direct":
	default:
		return errors.New("未知的对话风格")
	}
	switch c.Avatar {
	case "", "portrait", "robot", "none":
	default:
		return errors.New("未知的助手形象")
	}
	return nil
}

// Resolve the default at use time. Binding a repo must not pin a different
// vault's auxiliary model availability in the shared configuration.
func (c Config) WithDefaults(auxiliaryConfigured bool) Config {
	if c.DefaultTier == "" {
		c.DefaultTier = "deep"
		if auxiliaryConfigured {
			c.DefaultTier = "fast"
		}
	}
	if len(c.IgnoredPaths) == 0 {
		c.IgnoredPaths = defaultIgnores()
	}
	return c
}

func defaultIgnores() []string { return []string{"local/", "private/"} }

func cleanRoot(dir string) (string, error) {
	if !filepath.IsAbs(dir) || strings.TrimSpace(dir) != dir || strings.ContainsAny(dir, "\x00\r\n") {
		return "", errors.New("请提供个人记忆库的绝对路径")
	}
	dir = filepath.Clean(dir)
	if filepath.Dir(dir) == dir {
		return "", errors.New("不能使用文件系统根目录作为个人记忆库")
	}
	return dir, nil
}

func (c *Config) normalize() error {
	if err := c.Companion.normalize(); err != nil {
		return err
	}
	if c.MemoryRoot != "" {
		dir, err := cleanRoot(c.MemoryRoot)
		if err != nil {
			return err
		}
		c.MemoryRoot = dir
	}
	if c.DefaultTier != "" && c.DefaultTier != "fast" && c.DefaultTier != "deep" {
		return errors.New("default_tier 必须为 fast 或 deep")
	}
	c.Provider, c.Model = strings.TrimSpace(c.Provider), strings.TrimSpace(c.Model)
	if strings.ContainsAny(c.Provider+c.Model, "\x00\r\n") {
		return errors.New("智能体或模型 ID 无效")
	}
	for _, prefix := range c.IgnoredPaths {
		p := strings.TrimSuffix(strings.ReplaceAll(prefix, "\\", "/"), "/")
		if !fs.ValidPath(p) || p == "." || strings.TrimSpace(p) != p || strings.ContainsAny(p, ":*?\x00\r\n") {
			return fmt.Errorf("忽略规则必须是库内相对路径 %q", prefix)
		}
	}
	if len(c.IgnoredPaths) == 0 {
		c.IgnoredPaths = defaultIgnores()
	}
	return nil
}

// LoadConfig tolerates a missing config or disconnected memory drive. An
// empty DefaultTier means automatic selection via WithDefaults.
func LoadConfig(stateDir string) (Config, error) {
	empty := Config{IgnoredPaths: defaultIgnores()}
	if stateDir == "" {
		return empty, nil
	}
	file := filepath.Join(stateDir, configFile)
	info, err := os.Lstat(file)
	if errors.Is(err, fs.ErrNotExist) {
		return empty, nil
	}
	if err != nil {
		return Config{}, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxConfigBytes {
		return Config{}, errors.New("个人助手配置必须是 1 MiB 以内的普通文件")
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return Config{}, err
	}
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return Config{}, fmt.Errorf("%s: %w", configFile, err)
	}
	err = cfg.normalize()
	return cfg, err
}

func SaveConfig(stateDir string, cfg Config) error {
	if stateDir == "" {
		return errors.New("未设置 Wuwei 状态目录")
	}
	if err := cfg.normalize(); err != nil {
		return err
	}
	if cfg.MemoryRoot != "" {
		root, err := openMemory(cfg.MemoryRoot)
		if err != nil {
			return err
		}
		root.Close()
	}
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	if len(raw)+1 > maxConfigBytes {
		return errors.New("个人助手配置不能超过 1 MiB")
	}
	if err := os.MkdirAll(stateDir, 0700); err != nil {
		return err
	}
	dir, err := os.OpenRoot(stateDir)
	if err != nil {
		return err
	}
	defer dir.Close()
	return replaceFile(dir, configFile, append(raw, '\n'))
}

func openMemory(name string) (*os.Root, error) {
	name, err := cleanRoot(name)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, errors.New("个人记忆库必须是本机目录，不能使用符号链接")
	}
	return os.OpenRoot(name)
}

func Initialized(name string) bool {
	root, err := openMemory(name)
	if err != nil {
		return false
	}
	defer root.Close()
	info, err := root.Lstat("schema.yaml")
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}

func replaceFile(dir *os.Root, name string, data []byte) error {
	tmp := path.Join(path.Dir(name), ".personal-"+rand.Text()+".tmp")
	if err := createFile(dir, tmp, data); err != nil {
		return err
	}
	defer dir.Remove(tmp)
	return dir.Rename(tmp, name)
}

func createFile(dir *os.Root, name string, data []byte) error {
	f, err := dir.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	err = errors.Join(err, f.Close())
	if err != nil {
		dir.Remove(name)
	}
	return err
}
