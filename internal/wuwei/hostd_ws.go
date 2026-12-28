package wuwei

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"

	"wuwei.local/app/hostd"
	"wuwei.local/app/internal/acp"
)

type MCPStatusSnapshot struct {
	Devices        []acp.DeviceProfile      `json:"devices,omitempty"`
	Available      bool                     `json:"available"`
	Port           int                      `json:"port,omitempty"`
	URL            string                   `json:"url,omitempty"`
	Clients        []acp.HerdrMachine       `json:"clients"`
	Offline        []acp.HerdrMachine       `json:"offline,omitempty"`
	BundledVersion string                   `json:"bundled_version,omitempty"`
	TargetVersion  string                   `json:"target_version,omitempty"`
	Upgrades       map[string]DeviceUpgrade `json:"upgrades,omitempty"`
	DeviceWarning  bool                     `json:"device_warning,omitempty"`
	MetricHistory  bool                     `json:"metric_history,omitempty"`
	MetricAlerts   map[string][]MetricAlert `json:"metric_alerts,omitempty"`
	Monitor        *MonitorStatus           `json:"monitor,omitempty"`
	AsOfMS         int64                    `json:"as_of_ms,omitempty"`
}

type PairRequest struct {
	Name string `json:"name"`
}

func PairDevice(l *Library, req PairRequest) (acp.PairCode, error) {
	return l.host.createPair(req)
}

func (h *libraryHost) createPair(req PairRequest) (acp.PairCode, error) {
	h.hostdHub.TrackDevices(h.data)
	return h.hostdHub.NewPairCode(req.Name)
}

type DeviceRequest struct {
	DeviceID   string `json:"device_id,omitempty"`
	Label      string `json:"label,omitempty"`
	Group      string `json:"group,omitempty"`
	Note       string `json:"note,omitempty"`
	Action     string `json:"action"`
	Name       string `json:"name,omitempty"`
	LastSeenMS int64  `json:"last_seen_ms,omitempty"`
	Version    string `json:"version,omitempty"`
}

func (h *libraryHost) updateDevice(req DeviceRequest) (MCPStatusSnapshot, error) {
	h.hostdHub.TrackDevices(h.data)
	var err error
	switch {
	case req.DeviceID != "" && req.Name == "" && req.LastSeenMS == 0 && req.Version == "":
		err = h.hostdHub.EditDevice(req.DeviceID, req.Action, req.Label, req.Group, req.Note)
	case req.DeviceID != "" || req.Label != "" || req.Group != "" || req.Note != "":
		err = errors.New("无效的设备操作")
	case req.Action == "version" && req.Name == "" && req.LastSeenMS == 0:
		err = h.hostdHub.SetTargetVersion(req.Version)
	case req.Action == "forget" && req.Name != "" && req.LastSeenMS > 0 && req.Version == "":
		err = h.hostdHub.ForgetDevice(req.Name, req.LastSeenMS)
	default:
		err = errors.New("无效的设备操作")
	}
	if err != nil {
		return MCPStatusSnapshot{}, err
	}
	h.hostdChanged()
	return h.mcpStatus(), nil
}

func UpdateDevice(l *Library, req DeviceRequest) (MCPStatusSnapshot, error) {
	return l.host.updateDevice(req)
}

func (h *libraryHost) mcpStatus() MCPStatusSnapshot {
	s := MCPStatusSnapshot{BundledVersion: hostd.Version, MetricHistory: h.data != ""}
	if h.sampleMonitor(&s) && h.ctx != nil {
		h.hostdChanged()
	}
	s.Upgrades = h.upgradeStatus(s)
	if info := h.mcpInfo(); info != nil {
		s.Available, s.Port, s.URL = true, info.Port, info.URL
	}
	return s
}

func MCPStatus(l *Library) MCPStatusSnapshot { return l.host.mcpStatus() }
func HostdHub(l *Library, notify func()) *acp.WSHub {
	l.host.hostdHub.TrackDevices(l.host.data)
	l.host.startMonitor()
	l.host.agentMu.Lock()
	defer l.host.agentMu.Unlock()
	l.host.onHostdChange = notify
	return &l.host.hostdHub
}

func (h *libraryHost) hostdWS() http.Handler {
	h.hostdHub.TrackDevices(h.data)
	h.startMonitor()
	// The HTTP server sets its MCP port and credential while building routes.
	mcp := sync.OnceValue(func() http.Handler {
		mux := http.NewServeMux()
		if info := h.mcpInfo(); info != nil && info.Token != "" {
			mux.Handle("/mcp", dynamicMCPEndpoint(h.activeApp, info.Token, true))
			h.workspaceRoutes(mux)
		}
		return mux
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.hostdHub.ServeWS(cmp.Or(h.ctx, context.Background()), w, r, h.hostdChanged, h.serveRelease, func(ctx context.Context, name string, raw json.RawMessage, emit func(any) error) (any, error) {
			return relayMCP(ctx, mcp(), name, raw, emit)
		})
	})
}

type mcpMachineKey struct{}

type mcpResponse struct {
	Status  int               `json:"status"`
	Headers map[string]string `json:"headers"`
	Body    string            `json:"body"`
}

type mcpWriter struct {
	header http.Header
	status int
	emit   func(any) error
	err    error
	strings.Builder
}

func (w *mcpWriter) Header() http.Header    { return w.header }
func (w *mcpWriter) WriteHeader(status int) { w.status = status }
func (w *mcpWriter) Flush() {
	if w.emit != nil && w.err == nil {
		w.err = w.emit(w.response())
		w.Reset()
	}
}
func (w *mcpWriter) response() mcpResponse {
	out := mcpResponse{Status: w.status, Headers: make(map[string]string), Body: w.String()}
	for _, k := range []string{"content-type", "mcp-session-id", "mcp-protocol-version", "www-authenticate", "cache-control"} {
		if v := w.header.Get(k); v != "" {
			out.Headers[k] = v
		}
	}
	return out
}

// Reverse requests never resolve a URL or reach viewer routes. The client
// passes its own MCP bearer credential, independent of the hostd handshake.
func relayMCP(ctx context.Context, mux http.Handler, machine string, raw json.RawMessage, emit func(any) error) (mcpResponse, error) {
	var in struct {
		Path, Method, Body string
		Headers            map[string]string
	}
	if json.Unmarshal(raw, &in) != nil {
		return mcpResponse{}, errors.New("invalid MCP request")
	}
	if !((in.Method == "GET" || in.Method == "POST" || in.Method == "DELETE") && (in.Path == "/mcp" || in.Path == "/mcp/workspace") ||
		in.Method == "GET" && in.Path == "/mcp/workspace/context") {
		return mcpResponse{Status: 405}, nil
	}
	ctx = context.WithValue(ctx, mcpMachineKey{}, machine)
	req, err := http.NewRequestWithContext(ctx, in.Method, "http://127.0.0.1"+in.Path, strings.NewReader(in.Body))
	if err != nil {
		return mcpResponse{}, err
	}
	for _, k := range []string{"authorization", "content-type", "accept", "last-event-id", "mcp-session-id", "mcp-protocol-version"} {
		if v := in.Headers[k]; v != "" {
			req.Header.Set(k, v)
		}
	}
	w := &mcpWriter{header: make(http.Header), status: 200}
	if in.Method == http.MethodGet && in.Path != "/mcp/workspace/context" {
		w.emit = emit
	}
	mux.ServeHTTP(w, req)
	if w.emit != nil && w.Len() > 0 {
		w.Flush()
	}
	return w.response(), w.err
}
