package wuwei

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"runtime"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// 检测只使用所选机器已安装的配置。参数和凭据不传到前端或命令行。
type mcpProbe struct {
	URL         string            `json:"url"`
	ServerURL   string            `json:"serverUrl"`
	Command     string            `json:"command"`
	Args        []string          `json:"args"`
	Env         map[string]string `json:"env"`
	Headers     map[string]string `json:"headers"`
	HTTPHeaders map[string]string `json:"http_headers"`
	Token       string            `json:"bearer_token_env_var"`
}

type probeHeaders map[string]string

func (h probeHeaders) RoundTrip(r *http.Request) (*http.Response, error) {
	clone := r.Clone(r.Context())
	for key, value := range h {
		clone.Header.Set(key, value)
	}
	return http.DefaultTransport.RoundTrip(clone)
}

func probeMCP(ctx context.Context, entry map[string]any, peer remoteFiles) (string, error) {
	var p mcpProbe
	raw, err := json.Marshal(entry)
	if err != nil || json.Unmarshal(raw, &p) != nil {
		return "", errors.New("MCP 配置格式不支持检测")
	}
	if p.URL == "" {
		p.URL = p.ServerURL
	}
	if p.Command == "" {
		u, err := url.Parse(p.URL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil {
			return "", errors.New("无效的 MCP 地址")
		}
		if p.HTTPHeaders != nil {
			p.Headers = p.HTTPHeaders
		}
	} else if p.URL != "" {
		return "", errors.New("请检查 MCP 传输方式")
	}
	failed := errors.New("MCP 握手失败，请检查服务、网络与认证")
	if peer != nil {
		reply, err := peer(fileOp{Action: "probe", Probe: &p})
		if reply.HTTPStatus == http.StatusUnauthorized {
			return "", errors.New("远端 MCP 认证失败 (HTTP 401)，请检查接入凭证")
		}
		if err != nil || reply.Protocol == "" {
			return "", failed
		}
		return reply.Protocol, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	var transport mcp.Transport
	if p.Command != "" {
		cmd := exec.CommandContext(ctx, p.Command, p.Args...)
		hideProbeWindow(cmd)
		cmd.Env = os.Environ()
		for k, v := range p.Env {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
		transport = &mcp.CommandTransport{Command: cmd, TerminateDuration: 300 * time.Millisecond}
	} else {
		headers := probeHeaders{}
		for k, v := range p.Headers {
			headers[k] = v
		}
		if p.Token != "" {
			value := os.Getenv(p.Token)
			if value == "" {
				return "", errors.New("MCP 认证环境变量未设置")
			}
			headers["Authorization"] = "Bearer " + value
		}
		client := &http.Client{Transport: headers, Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		transport = &mcp.StreamableClientTransport{Endpoint: p.URL, HTTPClient: client, DisableStandaloneSSE: true, MaxRetries: -1}
	}
	c := mcp.NewClient(&mcp.Implementation{Name: "wuwei-check", Version: "1"}, nil)
	session, err := c.Connect(ctx, transport, nil)
	if err != nil {
		return "", failed
	}
	defer session.Close()
	return session.InitializeResult().ProtocolVersion, nil
}

// The web UI can only check the managed Wuwei entry. Never run a command,
// follow a custom URL, or send arbitrary configuration headers from the file.
func (h *libraryHost) probeHTTPMCP(ctx context.Context, client, machine string) (string, error) {
	info := h.mcpInfo()
	if info == nil || info.Token == "" {
		return "", errors.New("服务端 HTTP MCP 未启动")
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req := AgentFileRequest{
		Client: client, Local: machine == "", Machine: machine,
		wuweiURL: info.URL, wuweiToken: info.Token,
	}
	var peer remoteFiles
	if !req.Local {
		var err error
		peer, req.wuweiURL, err = h.wsAgentFiles(ctx, machine)
		if err != nil || req.wuweiURL == "" {
			return "", errors.New("客户端 MCP 代理未连接")
		}
	}
	dirs := mcpConfigDirs{runtime.GOOS, os.UserHomeDir, os.UserConfigDir}
	return dirs.probeWuwei(ctx, req, peer)
}

func (dirs mcpConfigDirs) probeWuwei(ctx context.Context, req AgentFileRequest, peer remoteFiles) (string, error) {
	req.Kind, req.Action = "mcp", "list"
	result, err := dirs.agentMCP(ctx, req, peer)
	if err != nil {
		return "", errors.New("无法读取客户端 MCP 配置，请检查文件格式和权限")
	}
	switch result.WuweiStatus {
	case "":
		return "missing", nil
	case "matched":
		_, err := probeMCP(ctx, map[string]any{
			"url":     req.wuweiURL,
			"headers": map[string]string{"Authorization": "Bearer " + req.wuweiToken},
		}, peer)
		if err != nil {
			return "", err
		}
		return "verified", nil
	default:
		return result.WuweiStatus, nil
	}
}
