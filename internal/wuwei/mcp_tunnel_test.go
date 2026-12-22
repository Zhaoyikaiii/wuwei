package wuwei

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"wuwei.local/app/internal/acp"
)

type fakeTunnelHandle struct {
	release chan struct{}
	once    sync.Once
	stderr  string
	err     error
}

func newFakeTunnelHandle(stderr string, err error) *fakeTunnelHandle {
	return &fakeTunnelHandle{release: make(chan struct{}), stderr: stderr, err: err}
}

func (f *fakeTunnelHandle) Wait() error {
	<-f.release
	return f.err
}

func (f *fakeTunnelHandle) Kill() {
	f.once.Do(func() { close(f.release) })
}

func (f *fakeTunnelHandle) Stderr() string { return f.stderr }

type fakeMCPTunnelRunner struct {
	mu           sync.Mutex
	startCount   atomic.Int32
	probeOK      atomic.Bool
	externalMode atomic.Bool
	startErr     error
	handles      []*fakeTunnelHandle
}

func (r *fakeMCPTunnelRunner) ResolveOptions(_ context.Context, _ string) ([]string, error) {
	return []string{"-F", "none", "-o", "hostname=example.test"}, nil
}

func (r *fakeMCPTunnelRunner) StartForward(_ context.Context, _ string, _ []string, _, _ int) (managedTunnelHandle, error) {
	r.startCount.Add(1)
	if r.startErr != nil {
		return nil, r.startErr
	}
	if r.externalMode.Load() {
		h := newFakeTunnelHandle("Warning: remote port forwarding failed for listen port 4318", errors.New("exit status 255"))
		h.Kill()
		return h, nil
	}
	h := newFakeTunnelHandle("", errors.New("disconnected"))
	r.mu.Lock()
	r.handles = append(r.handles, h)
	r.mu.Unlock()
	return h, nil
}

func (r *fakeMCPTunnelRunner) ProbeRemote(_ context.Context, _ string, _ []string, _ int, _ string) bool {
	return r.probeOK.Load()
}

func waitTunnelState(t *testing.T, mgr *mcpTunnelManager, name, want string, timeout time.Duration) MCPTunnelStatus {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		for _, st := range mgr.Statuses() {
			if st.Name == name && st.State == want {
				return st
			}
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for tunnel %q state=%q, got=%+v", name, want, mgr.Statuses())
	return MCPTunnelStatus{}
}

func TestMCPTunnelManagerLifecyclePersistenceAndExternalFallback(t *testing.T) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	localPort := ln.Addr().(*net.TCPAddr).Port

	stateDir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	runner := &fakeMCPTunnelRunner{}
	runner.probeOK.Store(true)

	mgr := newMCPTunnelManager(ctx, stateDir, func() int { return localPort }, func() string { return "hash-1" })
	mgr.runner = runner
	mgr.settleWait = 20 * time.Millisecond
	mgr.probeEvery = 80 * time.Millisecond
	mgr.backoffs = []time.Duration{20 * time.Millisecond}

	var notifications atomic.Int32
	mgr.addObserver(func() { notifications.Add(1) })

	// SyncMachines auto-enables SSH remote machines and ignores local/via/temporary ones.
	mgr.SyncMachines([]acp.HerdrMachine{
		{Name: "local", Local: true},
		{Name: "wsl", Via: true},
		{Name: "tmp", Temporary: true, Target: "tmp"},
		{Name: "workspace", Target: "workspace", State: "connected"},
	})

	st := waitTunnelState(t, mgr, "workspace", "connected", 2*time.Second)
	if st.External || st.LocalPort != localPort || st.RemotePort != localPort {
		t.Fatalf("unexpected connected tunnel status: %+v", st)
	}
	if notifications.Load() == 0 {
		t.Fatal("expected observer notification on tunnel state change")
	}

	// Verify persistence file written.
	if _, err := os.Stat(filepath.Join(stateDir, "mcp-tunnels.json")); err != nil {
		t.Fatalf("expected mcp-tunnels.json to be persisted: %v", err)
	}

	// Disable tunnel and ensure it stays disabled across SyncMachines.
	if err := mgr.SetTunnel("workspace", "workspace", false, 0); err != nil {
		t.Fatal(err)
	}
	st = waitTunnelState(t, mgr, "workspace", "disabled", time.Second)
	mgr.SyncMachines([]acp.HerdrMachine{{Name: "workspace", Target: "workspace", State: "connected"}})
	if got := mgr.Statuses(); len(got) != 1 || got[0].Enabled || got[0].State != "disabled" {
		t.Fatalf("expected disabled preference to persist across SyncMachines, got %+v", got)
	}

	// Simulate an already-running external daemon occupying remote port 4318.
	runner.externalMode.Store(true)
	if err := mgr.SetTunnel("workspace", "workspace", true, 0); err != nil {
		t.Fatal(err)
	}
	st = waitTunnelState(t, mgr, "workspace", "connected", 2*time.Second)
	if !st.External {
		t.Fatalf("expected external tunnel detection, got %+v", st)
	}

	// When external daemon disappears, manager should take over cleanly.
	runner.externalMode.Store(false)
	runner.probeOK.Store(false)
	time.Sleep(120 * time.Millisecond)
	runner.probeOK.Store(true)
	if err := mgr.Reconnect("workspace"); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		got := mgr.Statuses()
		if len(got) == 1 && got[0].State == "connected" && !got[0].External {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if got := mgr.Statuses(); len(got) != 1 || got[0].State != "connected" || got[0].External {
		t.Fatalf("expected managed takeover after external tunnel drop, got %+v", got)
	}

	mgr.Close()

	// Fresh manager reloads persisted enabled tunnel automatically.
	ctx2, cancel2 := context.WithCancel(context.Background())
	defer cancel2()
	mgr2 := newMCPTunnelManager(ctx2, stateDir, func() int { return localPort }, func() string { return "hash-1" })
	mgr2.runner = runner
	mgr2.settleWait = 20 * time.Millisecond
	mgr2.StartPersisted()
	st2 := waitTunnelState(t, mgr2, "workspace", "connected", 2*time.Second)
	if st2.Name != "workspace" {
		t.Fatalf("expected reloaded tunnel workspace, got %+v", st2)
	}
	mgr2.Close()
}
