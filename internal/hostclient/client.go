// Package hostclient connects Wuwei to its server-local wuwei-hostd.
package hostclient

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/connectivity"
	"google.golang.org/grpc/credentials/insecure"

	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

type Options struct {
	Addr        string
	Binary      string
	Env         []string // Child environment. A nil slice inherits the parent environment.
	DialTimeout time.Duration
}

type Client struct {
	addr, hookURL string
	conn          *grpc.ClientConn
	raw           hostv2.HostServiceClient
	child         *daemon
	closeOnce     sync.Once
	closeErr      error
}

// FindBinary searches the supplied PATH without changing the process environment.
func FindBinary(pathEnv string) (string, bool) {
	if bin := strings.TrimSpace(os.Getenv("WUWEI_HOSTD_BIN")); bin != "" {
		return lookPath(bin, pathEnv)
	}
	name := "wuwei-hostd"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if exe, err := os.Executable(); err == nil {
		if path, err := exec.LookPath(filepath.Join(filepath.Dir(exe), name)); err == nil {
			return path, true
		}
	}
	if path, err := exec.LookPath(filepath.Join("bin", name)); err == nil {
		return path, true
	}
	return lookPath("wuwei-hostd", pathEnv)
}

func lookPath(name, pathEnv string) (string, bool) {
	if name != filepath.Base(name) || pathEnv == "" || pathEnv == os.Getenv("PATH") {
		path, err := exec.LookPath(name)
		return path, err == nil
	}
	for _, dir := range filepath.SplitList(pathEnv) {
		if filepath.IsAbs(dir) {
			if path, err := exec.LookPath(filepath.Join(dir, name)); err == nil {
				return path, true
			}
		}
	}
	return "", false
}

// Dial bounds both startup and the initial handshake. The caller's context
// controls only this operation, since later RPCs may belong to other requests.
func Dial(ctx context.Context, opts Options) (*Client, error) {
	if opts.DialTimeout <= 0 {
		opts.DialTimeout = 8 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, opts.DialTimeout)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	c := &Client{addr: cmp.Or(strings.TrimSpace(opts.Addr), strings.TrimSpace(os.Getenv("WUWEI_HOSTD_ADDR")))}
	if c.addr == "" {
		if opts.Binary == "" {
			path := os.Getenv("PATH")
			for _, item := range opts.Env {
				key, value, ok := strings.Cut(item, "=")
				if ok && (key == "PATH" || runtime.GOOS == "windows" && strings.EqualFold(key, "PATH")) {
					path = value
				}
			}
			var ok bool
			opts.Binary, ok = FindBinary(path)
			if !ok {
				return nil, errors.New("wuwei-hostd not found (set WUWEI_HOSTD_BIN or WUWEI_HOSTD_ADDR)")
			}
		}
		if err := c.start(ctx, opts); err != nil {
			c.Close()
			return nil, fmt.Errorf("start wuwei-hostd: %w", err)
		}
	}
	addr, err := netip.ParseAddrPort(c.addr)
	if err != nil || !addr.Addr().IsLoopback() {
		c.Close()
		return nil, errors.New("hostd gRPC requires a loopback address. Use connect-ws on other machines")
	}
	conn, err := grpc.NewClient(c.addr, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err == nil {
		c.conn, c.raw = conn, hostv2.NewHostServiceClient(conn)
		var info *hostv2.HostInfo
		info, err = c.GetHostInfo(ctx)
		c.hookURL = cmp.Or(c.hookURL, info.GetHookEndpoint())
	}
	if err != nil {
		c.Close()
		return nil, fmt.Errorf("connect to wuwei-hostd at %s: %w", c.addr, cmp.Or(ctx.Err(), err))
	}
	return c, nil
}

type daemon struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stdout io.ReadCloser
	done   chan struct{}
}

// Retain only a bounded diagnostic even if the daemon logs continuously.
type startupLog struct{ strings.Builder }

func (l *startupLog) Write(p []byte) (int, error) {
	l.Builder.Write(p[:min(len(p), 4096-l.Len())])
	return len(p), nil
}

func (c *Client) start(ctx context.Context, opts Options) error {
	cmd := exec.Command(opts.Binary, "daemon", "--listen", "127.0.0.1:0")
	hideWindow(cmd)
	cmd.Env = opts.Env
	// 私有 hostd 随 stdin 关闭退出。父进程崩溃时，
	// 操作系统也会关闭管道写端，外部地址连接不经过这里。
	cmd.Env = append(cmd.Environ(), "WUWEI_HOSTD_EXIT_ON_EOF=1")
	cmd.WaitDelay = time.Second
	var stderr startupLog
	cmd.Stderr = &stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		_ = in.Close()
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	d := &daemon{cmd: cmd, stdin: in, stdout: out, done: make(chan struct{})}
	c.child = d
	ready := make(chan string, 1)
	go func() {
		defer close(d.done)
		scanner := bufio.NewScanner(out)
		if scanner.Scan() {
			ready <- scanner.Text()
		}
		// Keep draining stdout after readiness so logs cannot stall the child.
		_, _ = io.Copy(io.Discard, out)
		_ = cmd.Wait()
	}()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-d.done:
		return fmt.Errorf("daemon exited before ready (%s): %s", cmd.ProcessState, strings.TrimSpace(stderr.String()))
	case line := <-ready:
		var msg struct {
			Addr    string `json:"addr"`
			HookURL string `json:"hook_url"`
		}
		if json.Unmarshal([]byte(line), &msg) != nil || msg.Addr == "" {
			return errors.New("invalid wuwei-hostd ready message")
		}
		c.addr, c.hookURL = msg.Addr, msg.HookURL
		return nil
	}
}

func (d *daemon) stop() error {
	select {
	case <-d.done:
		return nil
	default:
	}
	_ = d.stdin.Close()
	select {
	case <-d.done:
		return nil
	case <-time.After(time.Second):
	}
	// 对不支持 EOF 的旧版本和无响应进程保留有界强制退出。
	err := d.cmd.Process.Kill()
	_ = d.stdout.Close()
	<-d.done
	if errors.Is(err, os.ErrProcessDone) {
		return nil
	}
	return err
}

// Closed reports permanent shutdown. External daemons can reconnect at the
// same address, but a replacement child must announce a new ephemeral port.
func (c *Client) Closed() bool {
	if c == nil || c.conn == nil || c.conn.GetState() == connectivity.Shutdown {
		return true
	}
	if c.child != nil {
		select {
		case <-c.child.done:
			return true
		default:
		}
	}
	return false
}

func (c *Client) Close() error {
	if c == nil {
		return nil
	}
	c.closeOnce.Do(func() {
		if c.conn != nil {
			c.closeErr = c.conn.Close()
		}
		if c.child != nil {
			c.closeErr = errors.Join(c.closeErr, c.child.stop())
		}
	})
	return c.closeErr
}

func (c *Client) Addr() string {
	if c == nil {
		return ""
	}
	return c.addr
}

func (c *Client) HookURL() string {
	if c == nil {
		return ""
	}
	return c.hookURL
}

func (c *Client) Raw() hostv2.HostServiceClient {
	if c == nil {
		return nil
	}
	return c.raw
}

var errNoClient = errors.New("wuwei-hostd client is unavailable")

func call[Req, Res any](c *Client, ctx context.Context, req *Req, rpc func(hostv2.HostServiceClient, context.Context, *Req, ...grpc.CallOption) (Res, error)) (Res, error) {
	var zero Res
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	if c.Raw() == nil {
		return zero, errNoClient
	}
	if req == nil {
		req = new(Req)
	}
	return rpc(c.raw, ctx, req)
}

func (c *Client) GetHostInfo(ctx context.Context) (*hostv2.HostInfo, error) {
	res, err := call(c, ctx, &hostv2.GetHostInfoRequest{}, hostv2.HostServiceClient.GetHostInfo)
	return res.GetHost(), err
}

func (c *Client) ListMachines(ctx context.Context) ([]*hostv2.MachineInfo, error) {
	res, err := call(c, ctx, &hostv2.ListMachinesRequest{}, hostv2.HostServiceClient.ListMachines)
	return res.GetMachines(), err
}

func (c *Client) ListAgents(ctx context.Context, req *hostv2.ListAgentsRequest) (*hostv2.ListAgentsResponse, error) {
	return call(c, ctx, req, hostv2.HostServiceClient.ListAgents)
}

func (c *Client) GetAgent(ctx context.Context, id string) (*hostv2.AgentInstance, error) {
	res, err := call(c, ctx, &hostv2.GetAgentRequest{AgentId: id}, hostv2.HostServiceClient.GetAgent)
	return res.GetAgent(), err
}

func (c *Client) SpawnAgent(ctx context.Context, req *hostv2.SpawnAgentRequest) (*hostv2.AgentInstance, error) {
	res, err := call(c, ctx, req, hostv2.HostServiceClient.SpawnAgent)
	return res.GetAgent(), err
}

func (c *Client) KillAgent(ctx context.Context, id string) error {
	_, err := call(c, ctx, &hostv2.KillAgentRequest{AgentId: id}, hostv2.HostServiceClient.KillAgent)
	return err
}

func (c *Client) LabelAgent(ctx context.Context, id string, labels map[string]string) (*hostv2.AgentInstance, error) {
	res, err := call(c, ctx, &hostv2.LabelAgentRequest{AgentId: id, Labels: labels}, hostv2.HostServiceClient.LabelAgent)
	return res.GetAgent(), err
}

func (c *Client) SendPrompt(ctx context.Context, req *hostv2.SendPromptRequest) (*hostv2.SendPromptResponse, error) {
	return call(c, ctx, req, hostv2.HostServiceClient.SendPrompt)
}

func (c *Client) SendKeys(ctx context.Context, id string, keys []string) error {
	_, err := call(c, ctx, &hostv2.SendKeysRequest{AgentId: id, Keys: keys}, hostv2.HostServiceClient.SendKeys)
	return err
}

func (c *Client) InterruptAgent(ctx context.Context, id string) error {
	_, err := call(c, ctx, &hostv2.InterruptAgentRequest{AgentId: id}, hostv2.HostServiceClient.InterruptAgent)
	return err
}

func (c *Client) ReadOutput(ctx context.Context, req *hostv2.ReadOutputRequest) (*hostv2.ReadOutputResponse, error) {
	return call(c, ctx, req, hostv2.HostServiceClient.ReadOutput)
}

func (c *Client) RespondPermission(ctx context.Context, req *hostv2.RespondPermissionRequest) error {
	_, err := call(c, ctx, req, hostv2.HostServiceClient.RespondPermission)
	return err
}

func (c *Client) AttachTerminal(ctx context.Context) (hostv2.HostService_AttachTerminalClient, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if c.Raw() == nil {
		return nil, errNoClient
	}
	return c.raw.AttachTerminal(ctx)
}

func (c *Client) SubscribeEvents(ctx context.Context, req *hostv2.SubscribeEventsRequest) (hostv2.HostService_SubscribeEventsClient, error) {
	return call(c, ctx, req, hostv2.HostServiceClient.SubscribeEvents)
}

func (c *Client) ListRecentEvents(ctx context.Context, req *hostv2.ListRecentEventsRequest) (*hostv2.ListRecentEventsResponse, error) {
	return call(c, ctx, req, hostv2.HostServiceClient.ListRecentEvents)
}

func (c *Client) ReportHookEvent(ctx context.Context, req *hostv2.ReportHookEventRequest) error {
	_, err := call(c, ctx, req, hostv2.HostServiceClient.ReportHookEvent)
	return err
}

func (c *Client) DiscoverCapabilities(ctx context.Context, req *hostv2.DiscoverCapabilitiesRequest) (*hostv2.DiscoverCapabilitiesResponse, error) {
	return call(c, ctx, req, hostv2.HostServiceClient.DiscoverCapabilities)
}

func (c *Client) PreviewLaunchPlan(ctx context.Context, req *hostv2.PreviewLaunchPlanRequest) (*hostv2.LaunchPlan, error) {
	res, err := call(c, ctx, req, hostv2.HostServiceClient.PreviewLaunchPlan)
	return res.GetPlan(), err
}
