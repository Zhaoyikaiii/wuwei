package wuwei

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"wuwei.local/app/internal/acp"
)

// MCPTunnelStatus describes a single managed remote SSH reverse tunnel exposing
// Wuwei's local HTTP MCP endpoint on a remote host's loopback interface.
type MCPTunnelStatus struct {
	Name          string `json:"name"`
	Target        string `json:"target"`
	Enabled       bool   `json:"enabled"`
	LocalPort     int    `json:"local_port"`
	RemotePort    int    `json:"remote_port"`
	State         string `json:"state"` // "connected" | "connecting" | "reconnecting" | "disabled" | "error"
	External      bool   `json:"external,omitempty"`
	Error         string `json:"error,omitempty"`
	ConnectedAt   string `json:"connected_at,omitempty"`
	LastCheckedAt string `json:"last_checked_at,omitempty"`
	Attempts      int    `json:"attempts,omitempty"`
}

// MCPStatusSnapshot aggregates local HTTP MCP availability and all managed
// remote MCP reverse tunnels for live UI display.
type MCPStatusSnapshot struct {
	Available bool              `json:"available"`
	URL       string            `json:"url,omitempty"`
	Port      int               `json:"port,omitempty"`
	Token     string            `json:"token,omitempty"`
	VaultRoot string            `json:"vault_root,omitempty"`
	Tunnels   []MCPTunnelStatus `json:"tunnels"`
}

type persistedTunnelConfig struct {
	Name       string `json:"name"`
	Target     string `json:"target"`
	Enabled    bool   `json:"enabled"`
	RemotePort int    `json:"remote_port,omitempty"`
}

type persistedTunnelFile struct {
	Tunnels []persistedTunnelConfig `json:"tunnels"`
}

type managedTunnelHandle interface {
	Wait() error
	Kill()
	Stderr() string
}

type mcpTunnelRunner interface {
	ResolveOptions(ctx context.Context, target string) ([]string, error)
	StartForward(ctx context.Context, target string, options []string, localPort, remotePort int) (managedTunnelHandle, error)
	ProbeRemote(ctx context.Context, target string, options []string, remotePort int, wantHash string) bool
}

type sshTunnelHandle struct {
	cmd    *exec.Cmd
	stderr *limitedBuffer
	cancel context.CancelFunc
}

func (h *sshTunnelHandle) Wait() error { return h.cmd.Wait() }
func (h *sshTunnelHandle) Kill()       { h.cancel() }
func (h *sshTunnelHandle) Stderr() string {
	return strings.TrimSpace(h.stderr.String())
}

type limitedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
	max int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.max <= 0 {
		b.max = 4096
	}
	if b.buf.Len() < b.max {
		remain := b.max - b.buf.Len()
		if len(p) > remain {
			_, _ = b.buf.Write(p[:remain])
		} else {
			_, _ = b.buf.Write(p)
		}
	}
	return len(p), nil
}

func (b *limitedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

type sshMCPTunnelRunner struct{}

func (sshMCPTunnelRunner) ResolveOptions(ctx context.Context, target string) ([]string, error) {
	if !sshWorkspaceTarget.MatchString(target) {
		return nil, fmt.Errorf("无效的 SSH 目标 %q", target)
	}
	resolveCtx, done := context.WithTimeout(ctx, 5*time.Second)
	defer done()
	lookup := exec.CommandContext(resolveCtx, "ssh", "-G", "--", target)
	hideWorkspaceSSH(lookup)
	cfg, err := lookup.Output()
	if err != nil {
		return nil, fmt.Errorf("无法解析 SSH 目标 %s: %w", target, err)
	}
	return workspaceSSHOptions(string(cfg)), nil
}

func (sshMCPTunnelRunner) StartForward(ctx context.Context, target string, options []string, localPort, remotePort int) (managedTunnelHandle, error) {
	runCtx, cancel := context.WithCancel(ctx)
	args := []string{
		"-NT", "-S", "none",
		"-o", "BatchMode=yes",
		"-o", "StrictHostKeyChecking=yes",
		"-o", "ForwardAgent=no",
		"-o", "ForwardX11=no",
		"-o", "ConnectTimeout=8",
		"-o", "ServerAliveInterval=15",
		"-o", "ServerAliveCountMax=3",
		"-o", "ExitOnForwardFailure=yes",
		"-o", "LogLevel=ERROR",
	}
	args = append(args, options...)
	args = append(args, "-R", fmt.Sprintf("127.0.0.1:%d:127.0.0.1:%d", remotePort, localPort), "--", target)
	cmd := exec.CommandContext(runCtx, "ssh", args...)
	hideWorkspaceSSH(cmd)
	stderr := &limitedBuffer{max: 4096}
	cmd.Stderr = stderr
	if err := cmd.Start(); err != nil {
		cancel()
		return nil, err
	}
	return &sshTunnelHandle{cmd: cmd, stderr: stderr, cancel: cancel}, nil
}

func (sshMCPTunnelRunner) ProbeRemote(ctx context.Context, target string, options []string, remotePort int, wantHash string) bool {
	return probeRemotePersistentMCP(ctx, target, options, remotePort, wantHash)
}

type tunnelWorker struct {
	entry     MCPTunnelStatus
	cancel    context.CancelFunc
	reconnect chan struct{}
	done      chan struct{}
}

type mcpTunnelManager struct {
	ctx        context.Context
	stateDir   string
	localPort  func() int
	vaultHash  func() string
	runner     mcpTunnelRunner
	probeEvery time.Duration
	settleWait time.Duration
	backoffs   []time.Duration

	mu        sync.Mutex
	workers   map[string]*tunnelWorker
	order     []string
	observers []func()
	loaded    bool
}

func newMCPTunnelManager(ctx context.Context, stateDir string, localPort func() int, vaultHash func() string) *mcpTunnelManager {
	if ctx == nil {
		ctx = context.Background()
	}
	return &mcpTunnelManager{
		ctx:        ctx,
		stateDir:   stateDir,
		localPort:  localPort,
		vaultHash:  vaultHash,
		runner:     sshMCPTunnelRunner{},
		probeEvery: 30 * time.Second,
		settleWait: 1200 * time.Millisecond,
		backoffs:   []time.Duration{2 * time.Second, 5 * time.Second, 10 * time.Second, 20 * time.Second, 30 * time.Second},
		workers:    make(map[string]*tunnelWorker),
	}
}

func (m *mcpTunnelManager) configPath() string {
	if strings.TrimSpace(m.stateDir) == "" {
		return ""
	}
	return filepath.Join(m.stateDir, "mcp-tunnels.json")
}

func (m *mcpTunnelManager) loadLocked() {
	if m.loaded {
		return
	}
	m.loaded = true
	path := m.configPath()
	if path == "" {
		return
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var cfg persistedTunnelFile
	if json.Unmarshal(raw, &cfg) != nil {
		return
	}
	for _, item := range cfg.Tunnels {
		name := strings.TrimSpace(item.Name)
		target := cmp.Or(strings.TrimSpace(item.Target), name)
		if name == "" || !sshWorkspaceTarget.MatchString(target) {
			continue
		}
		m.upsertLocked(name, target, item.Enabled, item.RemotePort, false)
	}
}

func (m *mcpTunnelManager) saveLocked() {
	path := m.configPath()
	if path == "" {
		return
	}
	out := persistedTunnelFile{Tunnels: make([]persistedTunnelConfig, 0, len(m.order))}
	for _, name := range m.order {
		w, ok := m.workers[name]
		if !ok {
			continue
		}
		out.Tunnels = append(out.Tunnels, persistedTunnelConfig{
			Name:       w.entry.Name,
			Target:     w.entry.Target,
			Enabled:    w.entry.Enabled,
			RemotePort: w.entry.RemotePort,
		})
	}
	raw, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0600); err != nil {
		return
	}
	_ = os.Rename(tmp, path)
}

func (m *mcpTunnelManager) addObserver(fn func()) {
	if fn == nil {
		return
	}
	m.mu.Lock()
	m.observers = append(m.observers, fn)
	m.mu.Unlock()
}

func (m *mcpTunnelManager) notify() {
	m.mu.Lock()
	obs := slices.Clone(m.observers)
	m.mu.Unlock()
	for _, fn := range obs {
		fn()
	}
}

func (m *mcpTunnelManager) StartPersisted() {
	m.mu.Lock()
	m.loadLocked()
	m.mu.Unlock()
}

// SyncMachines aligns managed MCP tunnels with Herdr's configured remote SSH
// machines. Newly discovered SSH machines default to enabled so remote agents
// work out of the box, while explicit user disablement persists across restarts.
func (m *mcpTunnelManager) SyncMachines(machines []acp.HerdrMachine) {
	m.mu.Lock()
	m.loadLocked()
	changed := false
	for _, machine := range machines {
		if machine.Local || machine.Via || machine.Temporary {
			continue
		}
		name := strings.TrimSpace(machine.Name)
		target := cmp.Or(strings.TrimSpace(machine.Target), name)
		if name == "" || !sshWorkspaceTarget.MatchString(target) {
			continue
		}
		if existing, ok := m.workers[name]; ok {
			if existing.entry.Target != target {
				m.upsertLocked(name, target, existing.entry.Enabled, existing.entry.RemotePort, false)
				changed = true
			}
			continue
		}
		m.upsertLocked(name, target, true, 0, false)
		changed = true
	}
	if changed {
		m.saveLocked()
	}
	m.mu.Unlock()
	if changed {
		m.notify()
	}
}

func (m *mcpTunnelManager) SetTunnel(name, target string, enabled bool, remotePort int) error {
	name = strings.TrimSpace(name)
	target = cmp.Or(strings.TrimSpace(target), name)
	if name == "" {
		return errors.New("机器名称不能为空")
	}
	if !sshWorkspaceTarget.MatchString(target) {
		return fmt.Errorf("无效的 SSH 目标 %q", target)
	}
	if remotePort < 0 || remotePort > 65535 {
		return errors.New("远端端口无效")
	}
	m.mu.Lock()
	m.loadLocked()
	if remotePort == 0 {
		if existing, ok := m.workers[name]; ok && existing.entry.RemotePort > 0 {
			remotePort = existing.entry.RemotePort
		}
	}
	m.upsertLocked(name, target, enabled, remotePort, true)
	m.saveLocked()
	m.mu.Unlock()
	m.notify()
	return nil
}

func (m *mcpTunnelManager) RemoveTunnel(name string) {
	name = strings.TrimSpace(name)
	if name == "" {
		return
	}
	m.mu.Lock()
	m.loadLocked()
	w, ok := m.workers[name]
	if !ok {
		m.mu.Unlock()
		return
	}
	if w.cancel != nil {
		w.cancel()
	}
	delete(m.workers, name)
	m.order = slices.DeleteFunc(m.order, func(s string) bool { return s == name })
	m.saveLocked()
	m.mu.Unlock()
	m.notify()
}

func (m *mcpTunnelManager) Reconnect(name string) error {
	name = strings.TrimSpace(name)
	m.mu.Lock()
	m.loadLocked()
	if name == "" {
		for _, w := range m.workers {
			if w.entry.Enabled && w.reconnect != nil {
				select {
				case w.reconnect <- struct{}{}:
				default:
				}
			}
		}
		m.mu.Unlock()
		return nil
	}
	w, ok := m.workers[name]
	if !ok {
		m.mu.Unlock()
		return fmt.Errorf("未找到远端隧道 %q", name)
	}
	if !w.entry.Enabled {
		m.upsertLocked(w.entry.Name, w.entry.Target, true, w.entry.RemotePort, true)
		m.saveLocked()
		m.mu.Unlock()
		m.notify()
		return nil
	}
	if w.reconnect != nil {
		select {
		case w.reconnect <- struct{}{}:
		default:
		}
	}
	m.mu.Unlock()
	return nil
}

func (m *mcpTunnelManager) Statuses() []MCPTunnelStatus {
	m.mu.Lock()
	m.loadLocked()
	localPort := m.effectiveLocalPort()
	res := make([]MCPTunnelStatus, 0, len(m.order))
	for _, name := range m.order {
		w, ok := m.workers[name]
		if !ok {
			continue
		}
		st := w.entry
		st.LocalPort = localPort
		if st.RemotePort <= 0 {
			st.RemotePort = defaultRemotePort(localPort)
		}
		res = append(res, st)
	}
	m.mu.Unlock()
	return res
}

func (m *mcpTunnelManager) Close() {
	m.mu.Lock()
	workers := make([]*tunnelWorker, 0, len(m.workers))
	for _, w := range m.workers {
		if w.cancel != nil {
			w.cancel()
		}
		workers = append(workers, w)
	}
	m.mu.Unlock()
	for _, w := range workers {
		if w.done != nil {
			select {
			case <-w.done:
			case <-time.After(2 * time.Second):
			}
		}
	}
}

func (m *mcpTunnelManager) effectiveLocalPort() int {
	if m.localPort != nil {
		if p := m.localPort(); p > 0 {
			return p
		}
	}
	return defaultMCPPort()
}

func defaultRemotePort(localPort int) int {
	if localPort > 0 {
		return localPort
	}
	return defaultMCPPort()
}

func (m *mcpTunnelManager) upsertLocked(name, target string, enabled bool, remotePort int, restart bool) {
	localPort := m.effectiveLocalPort()
	if remotePort <= 0 {
		remotePort = defaultRemotePort(localPort)
	}
	existing, ok := m.workers[name]
	if ok {
		same := existing.entry.Target == target &&
			existing.entry.Enabled == enabled &&
			existing.entry.RemotePort == remotePort
		if same && !restart {
			return
		}
		if existing.cancel != nil {
			existing.cancel()
		}
	} else {
		m.order = append(m.order, name)
	}

	state := "disabled"
	if enabled {
		state = "connecting"
	}
	w := &tunnelWorker{
		entry: MCPTunnelStatus{
			Name:       name,
			Target:     target,
			Enabled:    enabled,
			LocalPort:  localPort,
			RemotePort: remotePort,
			State:      state,
		},
	}
	if enabled && m.ctx.Err() == nil {
		wCtx, cancel := context.WithCancel(m.ctx)
		w.cancel = cancel
		w.reconnect = make(chan struct{}, 1)
		w.done = make(chan struct{})
		m.workers[name] = w
		go m.runWorker(wCtx, w)
		return
	}
	m.workers[name] = w
}

func (m *mcpTunnelManager) updateWorker(w *tunnelWorker, mutate func(*MCPTunnelStatus)) {
	m.mu.Lock()
	cur, ok := m.workers[w.entry.Name]
	if !ok || cur != w {
		m.mu.Unlock()
		return
	}
	before := w.entry
	mutate(&w.entry)
	changed := w.entry != before
	m.mu.Unlock()
	if changed {
		m.notify()
	}
}

func (m *mcpTunnelManager) backoffDelay(attempt int) time.Duration {
	if len(m.backoffs) == 0 {
		return 5 * time.Second
	}
	idx := attempt - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(m.backoffs) {
		idx = len(m.backoffs) - 1
	}
	return m.backoffs[idx]
}

func (m *mcpTunnelManager) runWorker(ctx context.Context, w *tunnelWorker) {
	defer close(w.done)
	target := w.entry.Target
	remotePort := w.entry.RemotePort
	attempts := 0

	waitRetry := func(delay time.Duration) bool {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return false
		case <-w.reconnect:
			attempts = 0
			return true
		case <-timer.C:
			return true
		}
	}

	for {
		if ctx.Err() != nil {
			return
		}
		localPort := m.effectiveLocalPort()
		if localPort <= 0 {
			attempts++
			m.updateWorker(w, func(s *MCPTunnelStatus) {
				s.State = "reconnecting"
				s.External = false
				s.Error = "本地 MCP 服务未监听"
				s.Attempts = attempts
				s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
			})
			if !waitRetry(m.backoffDelay(attempts)) {
				return
			}
			continue
		}

		// Ensure local MCP port is actually accepting TCP connections before dialing SSH.
		if conn, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", localPort), 500*time.Millisecond); err != nil {
			attempts++
			m.updateWorker(w, func(s *MCPTunnelStatus) {
				s.LocalPort = localPort
				s.State = "reconnecting"
				s.External = false
				s.Error = fmt.Sprintf("本地 MCP 端口 %d 不可达", localPort)
				s.Attempts = attempts
				s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
			})
			if !waitRetry(m.backoffDelay(attempts)) {
				return
			}
			continue
		} else {
			_ = conn.Close()
		}

		m.updateWorker(w, func(s *MCPTunnelStatus) {
			s.LocalPort = localPort
			if attempts == 0 {
				s.State = "connecting"
			} else {
				s.State = "reconnecting"
			}
			s.External = false
		})

		options, err := m.runner.ResolveOptions(ctx, target)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			attempts++
			m.updateWorker(w, func(s *MCPTunnelStatus) {
				s.State = "error"
				s.External = false
				s.Error = err.Error()
				s.Attempts = attempts
				s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
			})
			if !waitRetry(m.backoffDelay(attempts)) {
				return
			}
			continue
		}

		wantHash := ""
		if m.vaultHash != nil {
			wantHash = m.vaultHash()
		}

		handle, err := m.runner.StartForward(ctx, target, options, localPort, remotePort)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			attempts++
			m.updateWorker(w, func(s *MCPTunnelStatus) {
				s.State = "error"
				s.External = false
				s.Error = fmt.Sprintf("启动 SSH 隧道失败: %v", err)
				s.Attempts = attempts
				s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
			})
			if !waitRetry(m.backoffDelay(attempts)) {
				return
			}
			continue
		}

		exited := make(chan error, 1)
		go func() { exited <- handle.Wait() }()

		// Wait briefly for SSH authentication and remote port binding to settle.
		settled := false
		settleTimer := time.NewTimer(m.settleWait)
		select {
		case <-ctx.Done():
			settleTimer.Stop()
			handle.Kill()
			<-exited
			return
		case <-w.reconnect:
			settleTimer.Stop()
			handle.Kill()
			<-exited
			attempts = 0
			continue
		case err = <-exited:
			settleTimer.Stop()
			// If remote port is already served by an external persistent Wuwei MCP
			// daemon (e.g. headless wuwei mcp), treat it as connected externally
			// and keep watching it instead of fighting over the port.
			if m.runner.ProbeRemote(ctx, target, options, remotePort, wantHash) {
				attempts = 0
				now := time.Now().UTC().Format(time.RFC3339)
				m.updateWorker(w, func(s *MCPTunnelStatus) {
					s.LocalPort = localPort
					s.State = "connected"
					s.External = true
					s.Error = ""
					s.Attempts = 0
					if s.ConnectedAt == "" {
						s.ConnectedAt = now
					}
					s.LastCheckedAt = now
				})
				m.watchExternal(ctx, w, target, options, remotePort)
				continue
			}
			attempts++
			msg := compactSSHError(handle.Stderr(), err)
			state := "reconnecting"
			if attempts >= 2 {
				state = "error"
			}
			m.updateWorker(w, func(s *MCPTunnelStatus) {
				s.LocalPort = localPort
				s.State = state
				s.External = false
				s.Error = msg
				s.Attempts = attempts
				s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
			})
			if !waitRetry(m.backoffDelay(attempts)) {
				return
			}
			continue
		case <-settleTimer.C:
			settled = true
		}

		if !settled {
			continue
		}

		// Verify remote endpoint actually answers Wuwei MCP headers.
		probeOK := m.runner.ProbeRemote(ctx, target, options, remotePort, wantHash)
		if !probeOK {
			// Give slow links one more chance before recycling.
			select {
			case <-ctx.Done():
				handle.Kill()
				<-exited
				return
			case err = <-exited:
				attempts++
				m.updateWorker(w, func(s *MCPTunnelStatus) {
					s.State = "error"
					s.External = false
					s.Error = compactSSHError(handle.Stderr(), err)
					s.Attempts = attempts
					s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
				})
				if !waitRetry(m.backoffDelay(attempts)) {
					return
				}
				continue
			case <-time.After(1500 * time.Millisecond):
				probeOK = m.runner.ProbeRemote(ctx, target, options, remotePort, wantHash)
			}
		}

		if !probeOK {
			handle.Kill()
			waitErr := <-exited
			attempts++
			msg := compactSSHError(handle.Stderr(), waitErr)
			if msg == "" || strings.Contains(msg, "killed") {
				msg = fmt.Sprintf("远端 127.0.0.1:%d 探活失败", remotePort)
			}
			m.updateWorker(w, func(s *MCPTunnelStatus) {
				s.State = "error"
				s.External = false
				s.Error = msg
				s.Attempts = attempts
				s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
			})
			if !waitRetry(m.backoffDelay(attempts)) {
				return
			}
			continue
		}

		attempts = 0
		now := time.Now().UTC().Format(time.RFC3339)
		m.updateWorker(w, func(s *MCPTunnelStatus) {
			s.LocalPort = localPort
			s.State = "connected"
			s.External = false
			s.Error = ""
			s.Attempts = 0
			s.ConnectedAt = now
			s.LastCheckedAt = now
		})

		// Keep monitoring until process exits, manual reconnect requested, or 2 consecutive health probes fail.
		probeTicker := time.NewTicker(m.probeEvery)
		failedProbes := 0
	monitor:
		for {
			select {
			case <-ctx.Done():
				probeTicker.Stop()
				handle.Kill()
				<-exited
				return
			case <-w.reconnect:
				probeTicker.Stop()
				handle.Kill()
				<-exited
				attempts = 0
				break monitor
			case err = <-exited:
				probeTicker.Stop()
				attempts++
				m.updateWorker(w, func(s *MCPTunnelStatus) {
					s.State = "reconnecting"
					s.External = false
					s.Error = compactSSHError(handle.Stderr(), err)
					s.Attempts = attempts
					s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
				})
				if !waitRetry(m.backoffDelay(attempts)) {
					return
				}
				break monitor
			case <-probeTicker.C:
				curHash := ""
				if m.vaultHash != nil {
					curHash = m.vaultHash()
				}
				if m.runner.ProbeRemote(ctx, target, options, remotePort, curHash) {
					failedProbes = 0
					m.updateWorker(w, func(s *MCPTunnelStatus) {
						s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
					})
					continue
				}
				failedProbes++
				if failedProbes >= 2 {
					probeTicker.Stop()
					handle.Kill()
					<-exited
					attempts++
					m.updateWorker(w, func(s *MCPTunnelStatus) {
						s.State = "reconnecting"
						s.External = false
						s.Error = fmt.Sprintf("远端 127.0.0.1:%d 健康检查失败，正在重连", remotePort)
						s.Attempts = attempts
						s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
					})
					if !waitRetry(m.backoffDelay(attempts)) {
						return
					}
					break monitor
				}
			}
		}
	}
}

func (m *mcpTunnelManager) watchExternal(ctx context.Context, w *tunnelWorker, target string, options []string, remotePort int) {
	interval := m.probeEvery / 2
	if interval < 2*time.Second {
		interval = 2 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-w.reconnect:
			return
		case <-ticker.C:
			curHash := ""
			if m.vaultHash != nil {
				curHash = m.vaultHash()
			}
			if m.runner.ProbeRemote(ctx, target, options, remotePort, curHash) {
				m.updateWorker(w, func(s *MCPTunnelStatus) {
					s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
				})
				continue
			}
			m.updateWorker(w, func(s *MCPTunnelStatus) {
				s.State = "reconnecting"
				s.External = false
				s.Error = "外部隧道已断开，正在接管重连"
				s.LastCheckedAt = time.Now().UTC().Format(time.RFC3339)
			})
			return
		}
	}
}

func compactSSHError(stderr string, err error) string {
	for _, line := range strings.Split(stderr, "\n") {
		line = strings.TrimSpace(line)
		if line != "" {
			return line
		}
	}
	if err != nil {
		return err.Error()
	}
	return "SSH 反向隧道已断开"
}

// Public Library bridge helpers for Desktop (MyGo) and HTTP APIs.

func (h *libraryHost) ensureMCPTunnels() *mcpTunnelManager {
	h.agentMu.Lock()
	defer h.agentMu.Unlock()
	if h.mcpTunnels == nil {
		ctx := h.ctx
		if ctx == nil {
			ctx = context.Background()
		}
		h.mcpTunnels = newMCPTunnelManager(
			ctx,
			h.workspaceStateDir(),
			func() int {
				h.agentMu.Lock()
				p := h.mcpPort
				h.agentMu.Unlock()
				return p
			},
			func() string {
				if root := h.activeRoot(); root != "" {
					return vaultHash(root)
				}
				return ""
			},
		)
		h.mcpTunnels.addObserver(func() {
			snap := h.mcpTunnelSnapshot()
			h.mu.RLock()
			cur := h.current
			h.mu.RUnlock()
			if cur != nil {
				cur.broadcastSSE("mcp_tunnel", snap)
			}
			h.agentMu.Lock()
			obs := slices.Clone(h.mcpTunnelObs)
			h.agentMu.Unlock()
			for _, fn := range obs {
				fn(snap)
			}
		})
	}
	return h.mcpTunnels
}

func (h *libraryHost) enableMCPTunnels() *mcpTunnelManager {
	h.agentMu.Lock()
	h.mcpTunnelsActive = true
	h.agentMu.Unlock()
	tm := h.ensureMCPTunnels()
	tm.StartPersisted()
	return tm
}

func (h *libraryHost) syncMCPMachinesIfActive(machines []acp.HerdrMachine) {
	h.agentMu.Lock()
	active := h.mcpTunnelsActive
	h.agentMu.Unlock()
	if !active {
		return
	}
	h.ensureMCPTunnels().SyncMachines(machines)
}

func (h *libraryHost) removeMCPTunnelIfActive(name string) {
	h.agentMu.Lock()
	active := h.mcpTunnelsActive
	h.agentMu.Unlock()
	if !active {
		return
	}
	h.ensureMCPTunnels().RemoveTunnel(name)
}

func (h *libraryHost) mcpTunnelSnapshot() MCPStatusSnapshot {
	info := h.mcpInfoFor(h.activeRoot())
	snap := MCPStatusSnapshot{Tunnels: []MCPTunnelStatus{}}
	if info != nil {
		snap.Available = true
		snap.URL = info.URL
		snap.Port = info.Port
		snap.Token = info.Token
		snap.VaultRoot = info.VaultRoot
	}
	if t := h.ensureMCPTunnels().Statuses(); len(t) > 0 {
		snap.Tunnels = t
	}
	return snap
}

func StartMCPTunnels(l *Library) {
	if l == nil {
		return
	}
	l.host.ensureMCPTunnels().StartPersisted()
}

func SyncMCPMachines(l *Library, machines []acp.HerdrMachine) {
	if l == nil {
		return
	}
	l.host.ensureMCPTunnels().SyncMachines(machines)
}

func MCPTunnels(l *Library) MCPStatusSnapshot {
	if l == nil {
		return MCPStatusSnapshot{Tunnels: []MCPTunnelStatus{}}
	}
	return l.host.mcpTunnelSnapshot()
}

func SetMCPTunnel(l *Library, name, target string, enabled bool, remotePort int) (MCPStatusSnapshot, error) {
	if l == nil {
		return MCPStatusSnapshot{Tunnels: []MCPTunnelStatus{}}, errors.New("library unavailable")
	}
	if err := l.host.ensureMCPTunnels().SetTunnel(name, target, enabled, remotePort); err != nil {
		return l.host.mcpTunnelSnapshot(), err
	}
	return l.host.mcpTunnelSnapshot(), nil
}

func RemoveMCPTunnel(l *Library, name string) {
	if l == nil {
		return
	}
	l.host.ensureMCPTunnels().RemoveTunnel(name)
}

func ReconnectMCPTunnel(l *Library, name string) (MCPStatusSnapshot, error) {
	if l == nil {
		return MCPStatusSnapshot{Tunnels: []MCPTunnelStatus{}}, errors.New("library unavailable")
	}
	if err := l.host.ensureMCPTunnels().Reconnect(name); err != nil {
		return l.host.mcpTunnelSnapshot(), err
	}
	return l.host.mcpTunnelSnapshot(), nil
}

func ObserveMCPTunnels(l *Library, fn func(MCPStatusSnapshot)) {
	if l == nil || fn == nil {
		return
	}
	l.host.agentMu.Lock()
	l.host.mcpTunnelObs = append(l.host.mcpTunnelObs, fn)
	l.host.agentMu.Unlock()
}
