package wuwei

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/pelletier/go-toml/v2"
	"github.com/pelletier/go-toml/v2/unstable"
)

func (dirs mcpConfigDirs) agentMCP(ctx context.Context, req AgentFileRequest, peer remoteFiles) (AgentFileResult, error) {
	var result AgentFileResult
	path, err := remoteMCPConfigRelPath(req.Client)
	if err != nil {
		return result, err
	}
	var read fileReply
	var sourceFile fileReply
	var local map[string]any
	if req.Local || req.Action == "list" && req.Sources || req.Action == "install" || req.Action == "pull" {
		source, err := dirs.path(req.Client)
		if err != nil {
			return result, err
		}
		data, err := os.ReadFile(source)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return result, err
		}
		local, err = mcpEntries(req.Client, data)
		if err != nil {
			return result, err
		}
		sourceFile = fileReply{Path: source, Data: data}
		if req.Local {
			read = sourceFile
		}
	}
	target := local
	if !req.Local {
		read, err = peer(fileOp{Action: "read", Path: path})
		if err != nil {
			return result, err
		}
		target, err = mcpEntries(req.Client, read.Data)
		if err != nil {
			return result, err
		}
	}
	if req.Action == "pull" {
		local, target, read = target, local, sourceFile
	}
	result.Path = read.Path
	if req.Action == "list" {
		if entry, ok := target["wuwei"].(map[string]any); ok {
			result.WuweiStatus, _ = req.wuweiConnection(entry)
		}
		for k := range local {
			if agentFileName.MatchString(k) && (req.Local || !strings.EqualFold(k, "wuwei")) {
				result.Local = append(result.Local, k)
			}
		}
		for k := range target {
			if agentFileName.MatchString(k) {
				if !req.Local {
					result.Remote = append(result.Remote, k)
				}
				if entry, ok := target[k].(map[string]any); ok && req.Client == "codex" && entry["enabled"] == false {
					result.Disabled = append(result.Disabled, k)
				}
			}
		}
		if req.Sources && !req.Local {
			result.Changes = map[string][]string{}
			for _, name := range result.Local {
				if _, exists := target[name]; !exists {
					continue
				}
				a, okA := local[name].(map[string]any)
				b, okB := target[name].(map[string]any)
				if !okA || !okB {
					result.Unavailable = append(result.Unavailable, name)
					continue
				}
				if keys := changedKeys(a, b); len(keys) > 0 {
					result.Changes[name] = keys
				}
			}
		}
		slices.Sort(result.Local)
		slices.Sort(result.Remote)
		return result, nil
	}
	if !agentFileName.MatchString(req.Name) {
		return result, errors.New("无效的 MCP 名称")
	}
	_, exists := target[req.Name]
	var server any
	if req.Action == "install" || req.Action == "pull" {
		if strings.EqualFold(req.Name, "wuwei") {
			return result, errors.New("请使用 Wuwei MCP 接入")
		}
		if exists && !req.Replace {
			return result, errors.New("目标已存在同名服务，请刷新列表")
		}
		server = local[req.Name]
		if _, ok := server.(map[string]any); !ok {
			return result, errors.New("未找到来源 MCP 配置")
		}
	} else if req.Action == "restore" {
		backup, err := dirs.backupPath(req, peer, read.Path)
		if err != nil {
			return result, err
		}
		var data []byte
		if req.Local {
			data, err = os.ReadFile(backup)
		} else {
			var old fileReply
			old, err = peer(fileOp{Action: "read", Path: backup})
			data = old.Data
		}
		if err != nil {
			return result, err
		}
		entries, err := mcpEntries(req.Client, data)
		if err != nil {
			return result, err
		}
		server = entries[req.Name]
		if _, ok := server.(map[string]any); !ok {
			return result, errors.New("备份中没有该服务")
		}
	} else if !exists {
		return result, errors.New("服务不存在，请刷新")
	} else if req.Action == "preview" || req.Action == "probe" || req.Action == "probe-stdio" {
		entry, ok := target[req.Name].(map[string]any)
		if !ok {
			return result, errors.New("无效的 MCP 服务配置")
		}
		if entry["enabled"] == false || entry["disabled"] == true {
			result.Disabled = []string{req.Name}
		}
		_, result.Stdio = entry["command"]
		if req.Action != "preview" {
			if len(result.Disabled) > 0 {
				return result, errors.New("服务已停用")
			}
			if result.Stdio != (req.Action == "probe-stdio") {
				return result, errors.New("服务类型已变化，请重新预览")
			}
			result.Protocol, err = probeMCP(ctx, entry, peer)
			return result, err
		}
		result.Preview, err = previewMCP(req.Client, req.Name, entry)
		return result, err
	} else if req.Action == "repair-wuwei" {
		entry, ok := target[req.Name].(map[string]any)
		_, repaired := req.wuweiConnection(entry)
		if !ok || repaired == nil {
			return result, errors.New("接入配置已变化，请刷新后重试")
		}
		// 只向本实例管理的目标端口握手，先验证新凭证，失败时不落盘。
		if req.AutoTarget != "" {
			if _, err := probeMCP(ctx, repaired, peer); err != nil {
				return result, err
			}
		}
		server = repaired
	} else if req.Action == "enable" || req.Action == "disable" {
		entry, ok := target[req.Name].(map[string]any)
		if !ok {
			return result, errors.New("无效的 Codex MCP 配置")
		}
		entry["enabled"] = req.Action == "enable"
		server = entry
	}
	updated, err := editMCPEntry(req.Client, read.Data, req.Name, server)
	if err != nil {
		return result, err
	}
	var entry *AgentBackup
	if exists {
		entry = req.entry()
	}
	if req.Local || req.Action == "pull" {
		if read.Data != nil {
			f, err := os.Lstat(read.Path)
			if err != nil || !f.Mode().IsRegular() {
				return result, errors.New("仅支持修改本机常规配置文件")
			}
			result.Backup, err = dirs.agentBackup(read.Path, entry)
			if err != nil {
				return result, err
			}
			if err = os.WriteFile(result.Backup, read.Data, 0600); err != nil {
				return result, err
			}
			current, err := os.ReadFile(read.Path)
			if err != nil || !bytes.Equal(current, read.Data) {
				return result, errors.New("配置已经改变，请刷新后重试")
			}
		} else {
			if _, err := os.Lstat(read.Path); !errors.Is(err, fs.ErrNotExist) {
				return result, errors.New("配置已经改变，请刷新后重试")
			}
			if err = os.MkdirAll(filepath.Dir(read.Path), 0700); err != nil {
				return result, err
			}
		}
		return result, writeMCPConfig(read.Path, updated)
	}
	reply, err := peer(fileOp{Action: "write", Path: path, Version: read.Version, Data: updated, Entry: entry})
	return AgentFileResult{Path: reply.Path, Backup: reply.Backup}, err
}

var desktopMCPURL = regexp.MustCompile(`^http://127\.0\.0\.1:[0-9]+/mcp$`)

// 只修复桌面端管理的回环地址。保留客户端的工具限制、超时和额外请求头。
func (r AgentFileRequest) wuweiConnection(entry map[string]any) (string, map[string]any) {
	if entry["enabled"] == false || entry["disabled"] == true {
		return "disabled", nil
	}
	urlKey, headerKey := "url", "headers"
	if r.Client == "agy" {
		urlKey = "serverUrl"
	}
	if r.Client == "codex" {
		headerKey = "http_headers"
	}
	address, _ := entry[urlKey].(string)
	headers, ok := entry[headerKey].(map[string]any)
	if !desktopMCPURL.MatchString(address) || (!ok && entry[headerKey] != nil) ||
		entry["command"] != nil || entry["bearer_token_env_var"] != nil || entry["env_http_headers"] != nil {
		return "custom", nil
	}
	if r.wuweiURL == "" || r.wuweiToken == "" {
		return "", nil
	}
	auth := "Bearer " + r.wuweiToken
	var status string
	switch {
	case address != r.wuweiURL && headers["Authorization"] != auth:
		status = "both"
	case address != r.wuweiURL:
		status = "address"
	case headers["Authorization"] != auth:
		status = "auth"
	default:
		return "matched", nil
	}
	if r.Action != "repair-wuwei" {
		return status, nil
	}
	if headers == nil {
		headers = map[string]any{}
		entry[headerKey] = headers
	}
	for key := range headers {
		if strings.EqualFold(key, "Authorization") {
			delete(headers, key)
		}
	}
	entry[urlKey], headers["Authorization"] = r.wuweiURL, auth
	return status, entry
}

// 预览只返回单个服务的安全字段。未知字段、启动参数和认证信息在进入 WebView 前隐藏。
func previewMCP(client, name string, entry map[string]any) (string, error) {
	const hidden = "••••"
	safe := make(map[string]any, len(entry))
	for key, value := range entry {
		safe[key] = hidden
		text, _ := value.(string)
		switch key {
		case "command":
			if exe := path.Base(strings.ReplaceAll(text, "\\", "/")); agentFileName.MatchString(exe) && !strings.ContainsAny(text, "\r\n\t ") {
				safe[key] = exe
			}
		case "url", "serverUrl":
			if u, err := url.Parse(text); err == nil && u.Hostname() != "" && (u.Scheme == "http" || u.Scheme == "https") {
				endpoint := u.Scheme + "://" + u.Host
				switch u.Path {
				case "", "/", "/mcp", "/sse":
					endpoint += u.Path
				default:
					endpoint += "/" + hidden
				}
				safe[key] = endpoint
			}
		case "type", "transport":
			switch text {
			case "stdio", "http", "sse", "streamable-http", "streamable_http":
				safe[key] = text
			}
		case "enabled", "disabled", "required", "trust":
			if b, ok := value.(bool); ok {
				safe[key] = b
			}
		case "env", "headers", "http_headers", "env_http_headers":
			if fields, ok := value.(map[string]any); ok {
				masked := make(map[string]string, len(fields))
				for k := range fields {
					masked[k] = hidden
				}
				safe[key] = masked
			}
		}
	}
	var data []byte
	var err error
	if client == "codex" {
		data, err = toml.Marshal(map[string]any{"mcp_servers": map[string]any{name: safe}})
	} else {
		data, err = json.MarshalIndent(map[string]any{"mcpServers": map[string]any{name: safe}}, "", "  ")
	}
	return string(data), err
}

// Antigravity creates an empty mcp_config.json before its first server is added.
// Keep the original bytes for version checks and backups.
func mcpConfigInput(client string, data []byte) []byte {
	if client == "agy" && len(bytes.TrimSpace(data)) == 0 {
		return nil
	}
	return data
}

func mcpEntries(client string, data []byte) (map[string]any, error) {
	data = mcpConfigInput(client, data)
	if data == nil {
		return nil, nil
	}
	var config map[string]any
	key := "mcpServers"
	if client == "codex" {
		key = "mcp_servers"
		if toml.Unmarshal(data, &config) != nil {
			return nil, errors.New("无法解析 Codex TOML 配置")
		}
	} else {
		dec := json.NewDecoder(bytes.NewReader(data))
		dec.UseNumber()
		if dec.Decode(&config) != nil || config == nil || len(bytes.TrimSpace(data[dec.InputOffset():])) != 0 {
			return nil, errors.New("无法解析 MCP JSON 配置")
		}
	}
	if v, ok := config[key]; ok {
		servers, ok := v.(map[string]any)
		if !ok {
			return nil, errors.New("无效的 MCP 服务列表")
		}
		return servers, nil
	}
	return nil, nil
}

func editMCPEntry(client string, data []byte, name string, server any) ([]byte, error) {
	if client != "codex" {
		data = mcpConfigInput(client, data)
		config := map[string]json.RawMessage{}
		servers := map[string]json.RawMessage{}
		if data != nil && (json.Unmarshal(data, &config) != nil || config == nil) {
			return nil, errors.New("无效的 JSON 配置")
		}
		if raw, ok := config["mcpServers"]; ok && (json.Unmarshal(raw, &servers) != nil || servers == nil) {
			return nil, errors.New("无效的 mcpServers")
		}
		delete(servers, name)
		if server != nil {
			raw, err := json.Marshal(server)
			if err != nil {
				return nil, err
			}
			servers[name] = raw
		}
		var err error
		config["mcpServers"], err = json.Marshal(servers)
		if err != nil {
			return nil, err
		}
		out, err := json.MarshalIndent(config, "", "  ")
		return append(out, '\n'), err
	}
	// 按 TOML 表边界移除目标及其子表，保留其他服务、注释和多行字符串。
	var parser unstable.Parser
	parser.Reset(data)
	var out bytes.Buffer
	start := 0
	skip := false
	for parser.NextExpression() {
		node := parser.Expression()
		if node.Kind != unstable.Table && node.Kind != unstable.ArrayTable {
			continue
		}
		key := node.Child()
		pos := bytes.LastIndexByte(data[:key.Raw.Offset], '\n') + 1
		if !skip {
			out.Write(data[start:pos])
		}
		start = pos
		skip = string(key.Data) == "mcp_servers" && key.Next() != nil && string(key.Next().Data) == name
	}
	if parser.Error() != nil {
		return nil, errors.New("无效的 TOML 配置")
	}
	if !skip {
		out.Write(data[start:])
	}
	remaining, err := mcpEntries(client, out.Bytes())
	if err != nil {
		return nil, err
	}
	if _, ok := remaining[name]; ok {
		return nil, errors.New("该服务使用内联 TOML 定义，已取消修改")
	}
	if server != nil {
		block, err := toml.Marshal(map[string]any{"mcp_servers": map[string]any{name: server}})
		if err != nil {
			return nil, err
		}
		// Marshal 会为父表生成空表头，已有配置可能已声明该表。
		block = bytes.TrimPrefix(block, []byte("[mcp_servers]\n"))
		if out.Len() != 0 {
			out.WriteByte('\n')
		}
		out.Write(block)
	}
	if _, err = mcpEntries(client, out.Bytes()); err != nil {
		return nil, err
	}
	if out.Len() == 0 {
		return []byte{}, nil
	}
	return out.Bytes(), nil
}
