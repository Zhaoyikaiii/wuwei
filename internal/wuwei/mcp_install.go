package wuwei

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/pelletier/go-toml/v2"
	"github.com/pelletier/go-toml/v2/unstable"
)

type MCPInstallResult struct {
	Client     string `json:"client"`
	Machine    string `json:"machine,omitempty"`
	ConfigPath string `json:"config_path"`
	BackupPath string `json:"backup_path,omitempty"`
}

type mcpConfigDirs struct {
	goos               string
	homeDir, configDir func() (string, error)
}

func (dirs mcpConfigDirs) path(clientID string) (string, error) {
	base := dirs.homeDir
	var path string
	switch clientID {
	case "agy":
		path = ".gemini/config/mcp_config.json"
	case "claude-code":
		path = ".claude.json"
	case "cursor":
		path = ".cursor/mcp.json"
	case "codex":
		path = ".codex/config.toml"
	case "claude-desktop":
		path = "Claude/claude_desktop_config.json"
		switch dirs.goos {
		case "darwin":
			path = "Library/Application Support/" + path
		case "windows":
			base = dirs.configDir
		default:
			path = ".config/" + path
		}
	default:
		return "", fmt.Errorf("unsupported MCP client %q", clientID)
	}
	dir, err := base()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, path), nil
}

func remoteMCPConfigRelPath(clientID string) (string, error) {
	switch clientID {
	case "agy":
		return ".gemini/config/mcp_config.json", nil
	case "codex":
		return ".codex/config.toml", nil
	case "claude-code":
		return ".claude.json", nil
	case "cursor":
		return ".cursor/mcp.json", nil
	default:
		return "", fmt.Errorf("unsupported remote MCP client %q", clientID)
	}
}

// InstallMCPClient registers the current vault in the client's user configuration.
func InstallMCPClient(clientID, cli, root, model string) (MCPInstallResult, error) {
	dirs := mcpConfigDirs{runtime.GOOS, os.UserHomeDir, os.UserConfigDir}
	return dirs.install(clientID, cli, root, model)
}

func (dirs mcpConfigDirs) install(clientID, cli, root, model string) (MCPInstallResult, error) {
	cli, root = strings.TrimSpace(cli), strings.TrimSpace(root)
	if cli == "" {
		return MCPInstallResult{}, errors.New("Wuwei executable path is required")
	}
	if root == "" {
		return MCPInstallResult{}, errors.New("vault root is required")
	}
	args := []string{"mcp", "-root", root}
	if model != "" {
		args = append(args, "-model", model)
	}
	path, err := dirs.path(clientID)
	if err != nil {
		return MCPInstallResult{}, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return MCPInstallResult{}, err
	}

	var original, updated []byte
	info, err := os.Lstat(path)
	if err == nil {
		if !info.Mode().IsRegular() {
			return MCPInstallResult{}, fmt.Errorf("%s is not a regular file", path)
		}
		original, err = os.ReadFile(path)
		if err != nil {
			return MCPInstallResult{}, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return MCPInstallResult{}, err
	}
	if clientID == "codex" {
		updated, err = codexMCPConfig(original, cli, args)
	} else {
		updated, err = jsonMCPConfig(original, cli, args)
	}
	if err != nil {
		return MCPInstallResult{}, fmt.Errorf("cannot update %s: %w", path, err)
	}

	result := MCPInstallResult{Client: clientID, ConfigPath: path}
	if info != nil {
		result.BackupPath = path + ".wuwei.bak"
		if err := writeMCPConfig(result.BackupPath, original); err != nil {
			return MCPInstallResult{}, fmt.Errorf("cannot back up %s: %w", path, err)
		}
	}
	if err := writeMCPConfig(path, updated); err != nil {
		return MCPInstallResult{}, err
	}
	return result, nil
}

func writeMCPConfig(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".wuwei-mcp-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_ = f.Chmod(0o600)
	_, err = f.Write(data)
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func formatHTTPMCPConfig(clientID string, original []byte, endpoint, token string) ([]byte, error) {
	endpoint = strings.TrimSpace(endpoint)
	token = strings.TrimSpace(token)
	if endpoint == "" {
		return nil, errors.New("HTTP MCP endpoint is required")
	}
	if clientID == "codex" {
		nl := "\n"
		if bytes.Contains(original, []byte("\r\n")) {
			nl = "\r\n"
		}
		quotedURL, _ := json.Marshal(endpoint)
		body := "url = " + string(quotedURL) + nl
		if token != "" {
			quotedAuth, _ := json.Marshal("Bearer " + token)
			body += "http_headers = { Authorization = " + string(quotedAuth) + " }" + nl
		}
		return codexReplaceSection(original, body, nl)
	}
	var server map[string]any
	switch clientID {
	case "agy":
		server = map[string]any{"serverUrl": endpoint}
	case "claude-code":
		server = map[string]any{"type": "http", "url": endpoint}
	case "cursor":
		server = map[string]any{"url": endpoint}
	default:
		return nil, fmt.Errorf("unsupported MCP client %q", clientID)
	}
	if token != "" {
		server["headers"] = map[string]any{"Authorization": "Bearer " + token}
	}
	return jsonReplaceServer(original, server)
}

func (dirs mcpConfigDirs) installHTTP(clientID, endpoint, token string) (MCPInstallResult, error) {
	path, err := dirs.path(clientID)
	if err != nil {
		return MCPInstallResult{}, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return MCPInstallResult{}, err
	}
	var original []byte
	info, err := os.Lstat(path)
	if err == nil {
		if !info.Mode().IsRegular() {
			return MCPInstallResult{}, fmt.Errorf("%s is not a regular file", path)
		}
		original, err = os.ReadFile(path)
		if err != nil {
			return MCPInstallResult{}, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return MCPInstallResult{}, err
	}
	updated, err := formatHTTPMCPConfig(clientID, original, endpoint, token)
	if err != nil {
		return MCPInstallResult{}, fmt.Errorf("cannot update %s: %w", path, err)
	}
	result := MCPInstallResult{Client: clientID, ConfigPath: path}
	if info != nil {
		result.BackupPath = path + ".wuwei.bak"
		if err := writeMCPConfig(result.BackupPath, original); err != nil {
			return MCPInstallResult{}, fmt.Errorf("cannot back up %s: %w", path, err)
		}
	}
	if err := writeMCPConfig(path, updated); err != nil {
		return MCPInstallResult{}, err
	}
	return result, nil
}

// InstallLocalHTTPMCP registers Wuwei's built-in HTTP MCP endpoint for a local agent.
func InstallLocalHTTPMCP(clientID, endpoint, token string) (MCPInstallResult, error) {
	dirs := mcpConfigDirs{runtime.GOOS, os.UserHomeDir, os.UserConfigDir}
	return dirs.installHTTP(clientID, endpoint, token)
}

// InstallRemoteHTTPMCP registers Wuwei's forwarded HTTP MCP endpoint on a remote
// SSH machine without passing credentials on the command line.
func InstallRemoteHTTPMCP(ctx context.Context, machine, target, clientID, endpoint, token string) (MCPInstallResult, error) {
	target = cmp.Or(strings.TrimSpace(target), strings.TrimSpace(machine))
	if !sshWorkspaceTarget.MatchString(target) {
		return MCPInstallResult{}, fmt.Errorf("无效的 SSH 目标 %q", target)
	}
	relPath, err := remoteMCPConfigRelPath(clientID)
	if err != nil {
		return MCPInstallResult{}, err
	}
	opCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	lookup := exec.CommandContext(opCtx, "ssh", "-G", "--", target)
	hideWorkspaceSSH(lookup)
	cfgOut, err := lookup.Output()
	if err != nil {
		return MCPInstallResult{}, fmt.Errorf("无法解析 SSH 目标 %s: %w", target, err)
	}
	options := workspaceSSHOptions(string(cfgOut))
	baseSSH := func() []string {
		args := []string{"-T", "-S", "none", "-o", "BatchMode=yes",
			"-o", "StrictHostKeyChecking=yes", "-o", "ForwardAgent=no", "-o", "ForwardX11=no",
			"-o", "ConnectTimeout=6",
		}
		return append(args, options...)
	}

	readScript := fmt.Sprintf(
		`p="$HOME/%s"; printf 'PATH:%%s\n' "$p"; if [ -f "$p" ]; then printf 'EXISTS:1\n'; base64 < "$p" | tr -d '\r\n'; printf '\n'; else printf 'EXISTS:0\n'; fi`,
		relPath,
	)
	readArgs := append(baseSSH(), "--", target, "sh", "-c", readScript)
	readCmd := exec.CommandContext(opCtx, "ssh", readArgs...)
	hideWorkspaceSSH(readCmd)
	rawOut, err := readCmd.Output()
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && len(exitErr.Stderr) > 0 {
			return MCPInstallResult{}, fmt.Errorf("读取远端配置失败: %s", strings.TrimSpace(string(exitErr.Stderr)))
		}
		return MCPInstallResult{}, fmt.Errorf("读取远端配置失败: %w", err)
	}

	lines := strings.Split(strings.TrimRight(string(rawOut), "\r\n"), "\n")
	var remotePath string
	var existed bool
	var b64 string
	for _, line := range lines {
		line = strings.TrimRight(line, "\r")
		switch {
		case strings.HasPrefix(line, "PATH:"):
			remotePath = strings.TrimPrefix(line, "PATH:")
		case strings.HasPrefix(line, "EXISTS:"):
			existed = strings.TrimPrefix(line, "EXISTS:") == "1"
		default:
			if existed && b64 == "" {
				b64 = strings.TrimSpace(line)
			}
		}
	}
	if remotePath == "" {
		remotePath = "~/" + relPath
	}
	var original []byte
	if existed {
		original, err = base64.StdEncoding.DecodeString(b64)
		if err != nil {
			return MCPInstallResult{}, fmt.Errorf("解码远端配置失败: %w", err)
		}
	}
	updated, err := formatHTTPMCPConfig(clientID, original, endpoint, token)
	if err != nil {
		return MCPInstallResult{}, fmt.Errorf("无法更新远端 %s: %w", remotePath, err)
	}

	writeScript := fmt.Sprintf(
		`set -e; p="$HOME/%s"; mkdir -p "$(dirname "$p")"; umask 077; [ -f "$p" ] && cp "$p" "$p.wuwei.bak"; cat > "$p.wuwei.tmp"; mv "$p.wuwei.tmp" "$p"`,
		relPath,
	)
	writeArgs := append(baseSSH(), "--", target, "sh", "-c", writeScript)
	writeCmd := exec.CommandContext(opCtx, "ssh", writeArgs...)
	hideWorkspaceSSH(writeCmd)
	writeCmd.Stdin = bytes.NewReader(updated)
	if out, err := writeCmd.CombinedOutput(); err != nil {
		return MCPInstallResult{}, fmt.Errorf("写入远端配置失败: %s", cmp.Or(strings.TrimSpace(string(out)), err.Error()))
	}

	res := MCPInstallResult{
		Client:     clientID,
		Machine:    cmp.Or(strings.TrimSpace(machine), target),
		ConfigPath: remotePath,
	}
	if existed {
		res.BackupPath = remotePath + ".wuwei.bak"
	}
	return res, nil
}

// InstallHTTPMCP installs Wuwei's dynamic HTTP MCP configuration onto either
// the local machine (machine == "") or a configured remote SSH machine.
func InstallHTTPMCP(ctx context.Context, l *Library, clientID, machine, target string) (MCPInstallResult, error) {
	if l == nil {
		return MCPInstallResult{}, errors.New("library unavailable")
	}
	return l.host.installHTTPMCP(ctx, clientID, machine, target)
}

func (h *libraryHost) installHTTPMCP(ctx context.Context, clientID, machine, target string) (MCPInstallResult, error) {
	info := h.mcpInfo()
	if info == nil || info.Port <= 0 {
		return MCPInstallResult{}, errors.New("本地 HTTP MCP 服务未启动")
	}
	machine = strings.TrimSpace(machine)
	target = strings.TrimSpace(target)
	if machine == "" && target == "" {
		return InstallLocalHTTPMCP(clientID, info.URL, info.Token)
	}
	tm := h.ensureMCPTunnels()
	remotePort := info.Port
	sshTarget := cmp.Or(target, machine)
	for _, st := range tm.Statuses() {
		if st.Name == machine || (machine == "" && st.Target == target) {
			sshTarget = cmp.Or(st.Target, sshTarget)
			if st.RemotePort > 0 {
				remotePort = st.RemotePort
			}
			if !st.Enabled {
				_ = tm.SetTunnel(st.Name, sshTarget, true, remotePort)
			}
			break
		}
	}
	remoteURL := fmt.Sprintf("http://127.0.0.1:%d/mcp", remotePort)
	return InstallRemoteHTTPMCP(ctx, cmp.Or(machine, sshTarget), sshTarget, clientID, remoteURL, info.Token)
}

func jsonMCPConfig(original []byte, cli string, args []string) ([]byte, error) {
	return jsonReplaceServer(original, map[string]any{"command": cli, "args": args})
}

func jsonReplaceServer(original []byte, server map[string]any) ([]byte, error) {
	config := map[string]any{}
	if original != nil {
		decoder := json.NewDecoder(bytes.NewReader(original))
		decoder.UseNumber() // Keep large IDs and other numeric settings exact.
		if err := decoder.Decode(&config); err != nil {
			return nil, fmt.Errorf("invalid JSON configuration: %w", err)
		}
		if config == nil || len(bytes.TrimSpace(original[decoder.InputOffset():])) != 0 {
			return nil, errors.New("expected a single JSON object")
		}
	}
	servers := map[string]any{}
	if existing, ok := config["mcpServers"]; ok {
		servers, ok = existing.(map[string]any)
		if !ok {
			return nil, errors.New("mcpServers must be a JSON object")
		}
	}
	servers["wuwei"] = server
	config["mcpServers"] = servers
	data, err := json.MarshalIndent(config, "", "  ")
	return append(data, '\n'), err
}

func codexMCPConfig(original []byte, cli string, args []string) ([]byte, error) {
	nl := "\n"
	if bytes.Contains(original, []byte("\r\n")) {
		nl = "\r\n"
	}
	command, _ := json.Marshal(cli)
	arguments, _ := json.Marshal(args)
	body := "command = " + string(command) + nl + "args = " + string(arguments) + nl
	return codexReplaceSection(original, body, nl)
}

func codexReplaceSection(original []byte, body, nl string) ([]byte, error) {

	// Use source ranges so table-like lines in multiline strings and arrays
	// cannot trigger a replacement. Keep the header and standalone comments.
	var p unstable.Parser
	p.Reset(original)
	var out bytes.Buffer
	lineEnd := func(offset int) int {
		if n := bytes.IndexByte(original[offset:], '\n'); n >= 0 {
			return offset + n + 1
		}
		return len(original)
	}
	pos := 0
	for p.NextExpression() {
		node := p.Expression()
		if node.Kind == unstable.Table || node.Kind == unstable.ArrayTable {
			if pos != 0 {
				break
			}
			key := node.Child()
			if node.Kind != unstable.Table || string(key.Data) != "mcp_servers" ||
				key.Next() == nil || string(key.Next().Data) != "wuwei" || key.Next().Next() != nil {
				continue
			}
			pos = lineEnd(int(key.Raw.Offset))
			out.Write(original[:pos])
			if original[pos-1] != '\n' {
				out.WriteString(nl)
			}
			out.WriteString(body)
		} else if pos != 0 && node.Kind == unstable.KeyValue {
			start := bytes.LastIndexByte(original[:node.Raw.Offset], '\n') + 1
			out.Write(original[pos:start])
			pos = lineEnd(int(node.Raw.Offset + node.Raw.Length))
		}
	}
	if err := p.Error(); err != nil {
		return nil, fmt.Errorf("invalid TOML: %w", err)
	}
	out.Write(original[pos:])
	if pos == 0 {
		if len(original) > 0 {
			if !bytes.HasSuffix(original, []byte("\n")) {
				out.WriteString(nl)
			}
			if !bytes.HasSuffix(out.Bytes(), []byte(nl+nl)) {
				out.WriteString(nl)
			}
		}
		out.WriteString("[mcp_servers.wuwei]" + nl + body)
	}
	// Reject conflicts such as an existing inline mcp_servers table.
	var config map[string]any
	if err := toml.Unmarshal(out.Bytes(), &config); err != nil {
		return nil, fmt.Errorf("invalid TOML: %w", err)
	}
	return out.Bytes(), nil
}
