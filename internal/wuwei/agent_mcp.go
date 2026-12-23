package wuwei

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"net/url"
	"os"
	"path"
	"slices"
	"strings"

	"github.com/pelletier/go-toml/v2"
	"github.com/pelletier/go-toml/v2/unstable"
)

func (dirs mcpConfigDirs) agentMCP(req AgentFileRequest, peer remoteFiles) (AgentFileResult, error) {
	var result AgentFileResult
	path, err := remoteMCPConfigRelPath(req.Client)
	if err != nil {
		return result, err
	}
	var read fileReply
	var local map[string]any
	if req.Local || req.Action == "list" && req.Sources || req.Action == "install" {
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
		if req.Local {
			read = fileReply{Path: source, Data: data}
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
	result.Path = read.Path
	if req.Action == "list" {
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
		slices.Sort(result.Local)
		slices.Sort(result.Remote)
		return result, nil
	}
	if !agentFileName.MatchString(req.Name) {
		return result, errors.New("无效的 MCP 名称")
	}
	_, exists := target[req.Name]
	var server any
	if req.Action == "install" {
		if strings.EqualFold(req.Name, "wuwei") {
			return result, errors.New("请使用 Wuwei MCP 接入")
		}
		if exists && !req.Replace {
			return result, errors.New("远端存在同名服务，请刷新后确认更新")
		}
		server = local[req.Name]
		if _, ok := server.(map[string]any); !ok {
			return result, errors.New("未找到本机 MCP 配置")
		}
	} else if !exists {
		return result, errors.New("服务不存在，请刷新")
	} else if req.Action == "preview" {
		entry, ok := target[req.Name].(map[string]any)
		if !ok {
			return result, errors.New("无效的 MCP 服务配置")
		}
		result.Preview, err = previewMCP(req.Client, req.Name, entry)
		return result, err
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
	if req.Local {
		f, err := os.Lstat(read.Path)
		if err != nil || !f.Mode().IsRegular() {
			return result, errors.New("仅支持修改本机常规配置文件")
		}
		backup, err := dirs.agentBackup(read.Path)
		if err != nil {
			return result, err
		}
		if err = os.WriteFile(backup, read.Data, 0600); err != nil {
			return result, err
		}
		current, err := os.ReadFile(read.Path)
		if err != nil || !bytes.Equal(current, read.Data) {
			return result, errors.New("配置已经改变，请刷新后重试")
		}
		if err = writeMCPConfig(read.Path, updated); err != nil {
			return result, err
		}
		result.Backup = backup
		return result, nil
	}
	reply, err := peer(fileOp{Action: "write", Path: path, Version: read.Version, Data: updated})
	return AgentFileResult{Path: reply.Path, Backup: reply.Backup}, err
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

func mcpEntries(client string, data []byte) (map[string]any, error) {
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
