package wuwei

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"wuwei.local/app/skills"
)

//go:embed agent_files.py
var agentFileScript string

type AgentFileRequest struct {
	AutoTarget string `json:"auto_target,omitempty"`
	BackupID   string `json:"backup_id,omitempty"`
	Sources    bool   `json:"sources,omitempty"`
	Local      bool   `json:"local,omitempty"`
	Machine    string `json:"machine"`
	Kind       string `json:"kind"`
	Client     string `json:"client"`
	Action     string `json:"action"`
	Name       string `json:"name,omitempty"`
	Replace    bool   `json:"replace,omitempty"`

	// 仅由桌面端填充，不能从前端指定写入的地址或凭据。
	wuweiURL, wuweiToken string
}

type AgentFileResult struct {
	WuweiStatus string              `json:"wuwei_status,omitempty"`
	Protocol    string              `json:"protocol,omitempty"`
	Stdio       bool                `json:"stdio,omitempty"`
	Fingerprint string              `json:"fingerprint,omitempty"`
	History     []AgentBackup       `json:"history,omitempty"`
	Changes     map[string][]string `json:"changes,omitempty"`
	Unavailable []string            `json:"unavailable,omitempty"`
	Preview     string              `json:"preview,omitempty"`
	Local       []string            `json:"local,omitempty"`
	Disabled    []string            `json:"disabled,omitempty"`
	Remote      []string            `json:"remote,omitempty"`
	Path        string              `json:"path,omitempty"`
	Backup      string              `json:"backup,omitempty"`
}

type skillFile struct {
	Name       string `json:"name"`
	Data       []byte `json:"data"`
	Executable bool   `json:"executable,omitempty"`
}

type fileOp struct {
	Probe   *mcpProbe    `json:"probe,omitempty"`
	Entry   *AgentBackup `json:"entry,omitempty"`
	Restore string       `json:"restore,omitempty"`
	Compare bool         `json:"compare,omitempty"`
	Action  string       `json:"action"`
	Path    string       `json:"path,omitempty"`
	Roots   []string     `json:"roots,omitempty"`
	Version string       `json:"version,omitempty"`
	Data    []byte       `json:"data"`
	Files   []skillFile  `json:"files,omitempty"`
	Replace bool         `json:"replace,omitempty"`
}

type fileReply struct {
	HTTPStatus int                          `json:"http_status"`
	Protocol   string                       `json:"protocol"`
	History    []AgentBackup                `json:"history"`
	Files      []skillFile                  `json:"files"`
	Hashes     map[string]map[string]string `json:"hashes"`
	Path       string                       `json:"path"`
	Backup     string                       `json:"backup"`
	Skills     []string                     `json:"skills"`
	Data       []byte                       `json:"data"`
	Version    string                       `json:"version"`
}

type remoteFiles func(fileOp) (fileReply, error)

func sshAgentFiles(ctx context.Context, target string) (remoteFiles, error) {
	options, err := (sshMCPTunnelRunner{}).ResolveOptions(ctx, target)
	if err != nil {
		return nil, err
	}
	// SSH 会拼接命令参数，脚本整体引用，配置和文件内容只走标准输入。
	args := []string{"-T", "-S", "none", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=6"}
	args = append(args, options...)
	args = append(args, "--", target, "python3 -c '"+strings.ReplaceAll(agentFileScript, "'", "'\\''")+"'")
	return func(op fileOp) (fileReply, error) {
		var reply fileReply
		raw, err := json.Marshal(op)
		if err != nil {
			return reply, err
		}
		cmd := exec.CommandContext(ctx, "ssh", args...)
		hideWorkspaceSSH(cmd)
		cmd.Stdin = bytes.NewReader(raw)
		out, err := cmd.Output()
		if err != nil {
			if ctx.Err() != nil {
				return reply, ctx.Err()
			}
			var status *exec.ExitError
			if errors.As(err, &status) {
				lines := strings.Split(strings.TrimSpace(string(status.Stderr)), "\n")
				return reply, fmt.Errorf("SSH %s: %s", target, cmp.Or(lines[len(lines)-1], err.Error()))
			}
			return reply, err
		}
		if err = json.Unmarshal(out, &reply); err != nil {
			return reply, errors.New("远端返回格式异常，请检查 SSH 和 Python 3")
		}
		return reply, nil
	}, nil
}

// ManageAgentFiles 必须显式选择本机，失联或缺失的远端目标不能回退到本机。
func ManageAgentFiles(ctx context.Context, l *Library, req AgentFileRequest) (AgentFileResult, error) {
	dirs := mcpConfigDirs{runtime.GOOS, os.UserHomeDir, os.UserConfigDir}
	if req.Local && (req.Machine != "" || req.Action == "install" || req.AutoTarget != "") {
		return AgentFileResult{}, errors.New("无效的本机操作")
	}
	if !req.Local && req.Machine == "" {
		return AgentFileResult{}, errors.New("缺少目标机器")
	}
	if req.Kind == "mcp" && (req.Action == "list" || req.Action == "repair-wuwei") {
		if info := l.host.mcpInfo(); info != nil {
			req.wuweiURL, req.wuweiToken = info.URL, info.Token
		}
	}
	if req.Local {
		return dirs.agentFiles(ctx, req, nil)
	}
	for _, m := range l.host.ensureMCPTunnels().Statuses() {
		if m.Name != req.Machine {
			continue
		}
		if req.AutoTarget != "" && (req.AutoTarget != m.Target || m.External || !m.Enabled || m.State != "connected") {
			return AgentFileResult{}, errors.New("自动修复仅适用于当前桌面版已连接的隧道")
		}
		ctx, cancel := context.WithTimeout(ctx, 35*time.Second)
		defer cancel()
		peer, err := sshAgentFiles(ctx, cmp.Or(m.Target, m.Name))
		if err != nil {
			return AgentFileResult{}, err
		}
		if req.wuweiURL != "" {
			req.wuweiURL = fmt.Sprintf("http://127.0.0.1:%d/mcp", m.RemotePort)
		}
		if req.Action == "repair-wuwei" && m.State != "connected" {
			return AgentFileResult{}, errors.New("请先连接 MCP 隧道")
		}
		return dirs.agentFiles(ctx, req, peer)
	}
	return AgentFileResult{}, errors.New("请选择已配置的 SSH 机器")
}

var agentFileName = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$`)

func (dirs mcpConfigDirs) agentFiles(ctx context.Context, req AgentFileRequest, peer remoteFiles) (AgentFileResult, error) {
	var result AgentFileResult
	toggle := req.Kind == "mcp" && req.Client == "codex" && (req.Action == "enable" || req.Action == "disable")
	switch req.Action {
	case "list", "preview", "remove", "restore", "history":
	case "repair-wuwei":
		if req.Kind != "mcp" || req.Name != "wuwei" || req.wuweiURL == "" || req.wuweiToken == "" {
			return result, errors.New("当前无法修复 Wuwei 接入")
		}
	case "probe", "probe-stdio":
		if req.Kind != "mcp" {
			return result, errors.New("仅 MCP 支持连接检测")
		}
	case "install-wuwei":
		if req.Kind != "skill" || req.Name != "wuwei-skill" {
			return result, errors.New("无效的内置 Skill")
		}
	case "install", "pull":
		if req.Local {
			return result, errors.New("同步需要指定远端机器")
		}
	default:
		if !toggle {
			return result, errors.New("不支持的操作")
		}
	}
	if req.Action == "history" {
		return dirs.history(req, peer)
	}
	if req.Kind == "mcp" {
		return dirs.agentMCP(ctx, req, peer)
	}
	if req.Kind != "skill" {
		return result, errors.New("未知配置类型")
	}
	var roots []string
	switch req.Client {
	case "codex":
		roots = []string{".codex/skills", ".agents/skills"}
	case "claude-code":
		roots = []string{".claude/skills"}
	default:
		return result, errors.New("该客户端不支持 Skill")
	}
	home, err := dirs.homeDir()
	if err != nil {
		return result, err
	}
	if req.Action == "list" && (req.Local || req.Sources) {
		for _, root := range roots {
			entries, err := os.ReadDir(filepath.Join(home, root))
			if err != nil && !errors.Is(err, fs.ErrNotExist) {
				return result, err
			}
			for _, e := range entries {
				if (!e.IsDir() && e.Type()&fs.ModeSymlink == 0) || !agentFileName.MatchString(e.Name()) {
					continue
				}
				if f, err := os.Stat(filepath.Join(home, root, e.Name(), "SKILL.md")); err == nil && f.Mode().IsRegular() {
					result.Local = append(result.Local, root+"/"+e.Name())
				}
			}
		}
		if req.Local {
			return result, nil
		}
	}
	if req.Action == "list" {
		reply, err := peer(fileOp{Action: "list", Roots: roots, Compare: req.Sources})
		if err != nil {
			return result, err
		}
		for _, name := range reply.Skills {
			if validSkillPath(roots, name) {
				result.Remote = append(result.Remote, name)
			}
		}
		slices.Sort(result.Remote)
		if req.Sources {
			result.compareSkills(home, reply.Hashes)
		}
		return result, nil
	}
	if req.Action == "install-wuwei" {
		req.Name = roots[0] + "/wuwei-skill"
	}
	if !validSkillPath(roots, req.Name) {
		return result, errors.New("无效的 Skill 路径")
	}
	if req.Action == "preview" {
		// 仅允许清单中的 Skill 入口文件，不读取同目录的脚本和附加资源。
		name := req.Name + "/SKILL.md"
		var data []byte
		if req.Local {
			result.Path = filepath.Join(home, filepath.FromSlash(name))
			info, err := os.Lstat(result.Path)
			if err != nil {
				return result, err
			}
			if !info.Mode().IsRegular() || info.Size() > 1<<20 {
				return result, errors.New("仅支持预览不超过 1 MiB 的常规 SKILL.md 文件")
			}
			data, err = os.ReadFile(result.Path)
			if err != nil {
				return result, err
			}
		} else {
			reply, err := peer(fileOp{Action: "read", Path: name})
			if err != nil {
				return result, err
			}
			if reply.Data == nil {
				return result, errors.New("远端 Skill 不存在，请刷新列表")
			}
			result.Path, data = reply.Path, reply.Data
		}
		if len(data) > 1<<20 || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
			return result, errors.New("仅支持预览不超过 1 MiB 的 UTF-8 文本")
		}
		result.Preview = string(data)
		result.Fingerprint = fmt.Sprintf("%x", sha256.Sum256(data))[:10]
		return result, nil
	}
	var restore string
	if req.Action == "restore" {
		restore, err = dirs.backupPath(req, peer, req.Name)
		if err != nil {
			return result, err
		}
	}
	dest := filepath.Join(home, filepath.FromSlash(req.Name))
	if req.Action == "pull" {
		reply, err := peer(fileOp{Action: "export", Path: req.Name})
		if err != nil {
			return result, err
		}
		return dirs.localSkill(req, dest, "", reply.Files)
	}
	op := fileOp{Action: req.Action, Path: req.Name, Replace: req.Replace, Entry: req.entry(), Restore: restore}
	if req.Action == "install-wuwei" {
		op.Action = "install"
		op.Files = []skillFile{
			{Name: "SKILL.md", Data: []byte(skills.Wuwei)},
			{Name: "agents/openai.yaml", Data: []byte(skills.OpenAI)},
		}
	} else if req.Action == "install" {
		op.Files, err = readSkill(dest)
		if err != nil {
			return result, err
		}
	}
	if req.Local {
		return dirs.localSkill(req, dest, restore, op.Files)
	}
	reply, err := peer(op)
	return AgentFileResult{Path: reply.Path, Backup: reply.Backup}, err
}

func validSkillPath(roots []string, name string) bool {
	root, _, ok := strings.Cut(name, "/skills/")
	return ok && slices.Contains(roots, root+"/skills") && agentFileName.MatchString(strings.TrimPrefix(name, root+"/skills/"))
}

func readSkill(base string) ([]skillFile, error) {
	var files []skillFile
	var size int64
	var hasSkill bool
	err := filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if d.Name() == ".git" {
				return filepath.SkipDir
			}
			return nil
		}
		if d.Type()&fs.ModeSymlink != 0 {
			return fmt.Errorf("不复制符号链接 %s", d.Name())
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		size += info.Size()
		if !info.Mode().IsRegular() || size > 16<<20 || len(files) >= 2048 {
			return errors.New("Skill 含特殊文件或超过 16 MiB / 2048 个文件")
		}
		name, err := filepath.Rel(base, path)
		if err != nil {
			return err
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		hasSkill = hasSkill || name == "SKILL.md"
		executable := info.Mode()&0111 != 0 || bytes.HasPrefix(data, []byte("#!"))
		files = append(files, skillFile{filepath.ToSlash(name), data, executable})
		return nil
	})
	if err == nil && !hasSkill {
		err = errors.New("缺少 SKILL.md")
	}
	return files, err
}
