package wuwei

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"wuwei.local/app/internal/acp"
)

type testIdentity struct {
	host *libraryHost
	name string
}

var testCredentials sync.Map

func testPairCode(t *testing.T, h *libraryHost, name string) string {
	t.Helper()
	pair, err := h.createPair(PairRequest{Name: name})
	if err != nil {
		t.Fatal(err)
	}
	return pair.Code
}

func rememberTestKey(t *testing.T, h *libraryHost, name, key string) {
	t.Helper()
	id := testIdentity{h, name}
	testCredentials.Store(id, key)
	t.Cleanup(func() { testCredentials.Delete(id) })
}

func testCredential(t *testing.T, h *libraryHost, name string) string {
	t.Helper()
	if value, ok := testCredentials.Load(testIdentity{h, name}); ok {
		return value.(string)
	}
	code := testPairCode(t, h, name)
	srv := httptest.NewServer(h.hostdWS())
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Pair " + code}}})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	var pair struct{ Type, Name, Credential string }
	if err := wsjson.Read(ctx, conn, &pair); err != nil || pair.Type != "paired" || pair.Name != name || pair.Credential == "" {
		t.Fatal("bad enrollment", err)
	}
	rememberTestKey(t, h, name, pair.Credential)
	return pair.Credential
}

func dialTestHost(t *testing.T, h *libraryHost, name string) *websocket.Conn {
	t.Helper()
	return dialTestVersion(t, h, name, "0.1.0")
}

func dialTestVersion(t *testing.T, h *libraryHost, name, version string) *websocket.Conn {
	t.Helper()
	handler := h.hostdWS()
	done := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		handler.ServeHTTP(w, r)
	}))
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + testCredential(t, h, name)}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.CloseNow(); <-done })
	if err := wsjson.Write(ctx, conn, acp.WSFrame{Version: 1, Type: "hello", Name: name, HostdVersion: version, Capabilities: []string{"host.upgrade"}, HCVersion: "test", OS: "linux", Arch: "x86_64", MCPPort: 4318}); err != nil {
		t.Fatal(err)
	}
	var welcome acp.WSFrame
	if err := wsjson.Read(ctx, conn, &welcome); err != nil || welcome.Type != "welcome" || !h.hostdHub.Online(name) {
		t.Fatal(welcome, err)
	}
	var ping acp.WSFrame
	if err := wsjson.Read(ctx, conn, &ping); err != nil || ping.Type != "ping" {
		t.Fatal("initial heartbeat", ping, err)
	}
	if err := wsjson.Write(ctx, conn, acp.WSFrame{Version: 1, Type: "pong"}); err != nil {
		t.Fatal(err)
	}
	return conn
}

func testWSHost(t *testing.T, h *libraryHost, name string, respond func(acp.WSFrame) any) *websocket.Conn {
	t.Helper()
	conn := dialTestHost(t, h, name)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	t.Cleanup(func() { cancel(); conn.CloseNow(); <-done })
	go func() {
		defer close(done)
		for {
			var f acp.WSFrame
			if wsjson.Read(ctx, conn, &f) != nil {
				return
			}
			reply := acp.WSFrame{Version: 1, Type: "pong"}
			switch f.Type {
			case "req":
				data, err := json.Marshal(respond(f))
				if err != nil {
					t.Error(err)
					return
				}
				reply = acp.WSFrame{Version: 1, Type: "res", ID: f.ID, OK: new(true), Data: data}
			case "ping":
			default:
				continue
			}
			if wsjson.Write(ctx, conn, reply) != nil {
				return
			}
		}
	}()
	return conn
}

func TestHostdWSAccess(t *testing.T) {
	dir := t.TempDir()
	h := &libraryHost{ctx: t.Context(), data: dir}
	stale := testPairCode(t, h, "demo")
	token := testCredential(t, h, "demo")
	if info, err := os.Stat(filepath.Join(dir, "hostd-identities.json")); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Fatal("credential store permissions", err)
	}
	if raw, err := os.ReadFile(filepath.Join(dir, "hostd-identities.json")); err != nil || bytes.Contains(raw, []byte(token)) {
		t.Fatal("plain credential in registry")
	}
	if raw, _ := json.Marshal(h.mcpStatus()); bytes.Contains(raw, []byte(token)) || bytes.Contains(raw, []byte("digest")) {
		t.Fatal("authorization in status")
	}
	ws := h.hostdWS()
	for _, tc := range []struct{ auth, suffix string }{{"", ""}, {"Bearer bad", ""}, {"Pair " + stale, ""}, {"Bearer " + token, "?token=bad"}} {
		r := httptest.NewRequest("GET", "/api/hostd/ws"+tc.suffix, nil)
		r.Header.Set("Authorization", tc.auth)
		rec := httptest.NewRecorder()
		ws.ServeHTTP(rec, r)
		if rec.Code != http.StatusUnauthorized {
			t.Fatal(rec.Code)
		}
	}
}

func TestHostdWSSession(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	conn := dialTestHost(t, h, "demo")
	read := func() acp.WSFrame {
		t.Helper()
		var f acp.WSFrame
		if err := wsjson.Read(ctx, conn, &f); err != nil {
			t.Fatal(err)
		}
		return f
	}
	write := func(f acp.WSFrame) {
		t.Helper()
		f.Version = 1
		if err := wsjson.Write(ctx, conn, f); err != nil {
			t.Fatal(err)
		}
	}
	hub := &h.hostdHub
	result := make(chan bool, 2)
	for _, method := range []string{"one", "two"} {
		go func() {
			raw, err := hub.Call(ctx, "demo", method, nil)
			var reply string
			result <- err == nil && json.Unmarshal(raw, &reply) == nil && reply == method
		}()
	}
	a, b := read(), read()
	for _, f := range []acp.WSFrame{b, a} {
		data, _ := json.Marshal(f.Method)
		write(acp.WSFrame{Type: "res", ID: f.ID, OK: new(true), Data: data})
	}
	if !<-result || !<-result {
		t.Fatal("out of order responses were mixed up")
	}
	stream, closeStream, err := hub.OpenStream(ctx, "demo", "herdr.attach", nil)
	if err != nil {
		t.Fatal(err)
	}
	req := read()
	write(acp.WSFrame{Type: "stream_chunk", ID: req.ID, Seq: 1, Data: json.RawMessage("123")})
	if got := <-stream; string(got) != "123" {
		t.Fatal(string(got))
	}
	closeStream()
	if f := read(); f.Type != "cancel" || f.ID != req.ID {
		t.Fatal(f)
	}
	_, pinned, err := hub.Files("demo")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _, err := pinned(ctx, nil); result <- err != nil }()
	read()
	_ = dialTestHost(t, h, "demo")
	if !<-result || !hub.Online("demo") {
		t.Fatal("replaced socket kept an old request")
	}
	if _, err := pinned(ctx, nil); err == nil || ctx.Err() != nil {
		t.Fatal("stale request routed to another socket", err)
	}
}

func TestHostdWSRust(t *testing.T) {
	bin := os.Getenv("WUWEI_WS_TEST_HOSTD")
	if bin == "" {
		t.Skip("set WUWEI_WS_TEST_HOSTD to the built wuwei-hostd executable")
	}
	h := testLibrary(t, map[string]string{"Note.md": "# Note\n"}, "", false)
	root, home := h.current.root, t.TempDir()
	hc := buildWuweiHerdrPeer(t)
	t.Setenv("WUWEI_HOSTD_DISABLE", "1")
	t.Setenv("WUWEI_HERDR_BIN", filepath.Join(home, "missing"))
	t.Setenv("WUWEI_TEST_HERDR_STATE", home)
	t.Setenv("WUWEI_TEST_HERDR_VAULT", root)
	srv := httptest.NewServer(h.handler("4317", ""))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, bin, "connect-ws", "--hc", hc, "--server", "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/hostd/ws", "--pair", testPairCode(t, h, "demo"), "--mcp-port", "0")
	cmd.Env = append(os.Environ(), "HOME="+home, "USERPROFILE="+home, "CODEX_HOME="+home, "LOCALAPPDATA="+home)
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		cancel()
		_ = cmd.Wait()
		if t.Failed() {
			t.Log(stderr.String())
		}
	}()
	for start := time.Now(); !h.hostdHub.Online("demo"); time.Sleep(20 * time.Millisecond) {
		if time.Since(start) > 7*time.Second {
			t.Fatal("Rust client did not connect")
		}
	}
	status := h.mcpStatus()
	if len(status.Clients) != 1 || !status.Available || status.Clients[0].MCPPort == 0 ||
		status.Clients[0].OS == "" || status.Clients[0].Arch == "" {
		t.Fatalf("status %+v", status)
	}
	m := status.Clients[0]
	if err := os.Mkdir(filepath.Join(home, "Session Directory"), 0700); err != nil {
		t.Fatal(err)
	}
	hints := DirectoryQuery{Machine: &m.Name, ConnectedMS: m.ConnectedMS, Dir: "~", Prefix: "sess"}
	if got, err := h.suggestDirectories(ctx, hints); err != nil || filepath.Clean(got.Dir) != home || len(got.Names) != 1 || got.Names[0] != "Session Directory" {
		t.Fatalf("remote directories %+v %v", got, err)
	}
	hints.ConnectedMS--
	if _, err := h.suggestDirectories(ctx, hints); err == nil {
		t.Fatal("stale connection could browse directories")
	}
	path := filepath.Join(home, ".config", "wuwei", "hostd-service.json")
	if runtime.GOOS == "windows" {
		path = filepath.Join(home, "Wuwei", "hostd-service.json")
	}
	var cfg struct{ Credential string }
	if raw, err := os.ReadFile(path); err != nil || json.Unmarshal(raw, &cfg) != nil || cfg.Credential == "" {
		t.Fatal("missing client credential", err)
	}
	testHostdKey := cfg.Credential
	rememberTestKey(t, h, "demo", testHostdKey)
	for start := time.Now(); ; time.Sleep(25 * time.Millisecond) {
		peers := h.hostdHub.Machines()
		if len(peers) == 1 && peers[0].Metrics != nil && peers[0].Metrics.SampleMS > 0 && peers[0].Metrics.MemoryTotal > 0 && len(peers[0].Metrics.Agents) == 3 {
			break
		}
		if time.Since(start) > 6*time.Second {
			t.Fatal("missing telemetry")
		}
	}
	doctor := ServiceRequest{Name: m.Name, ConnectedMS: m.ConnectedMS, Action: "doctor"}
	report, err := h.service(ctx, doctor)
	if err != nil || !m.CanManage || !report.WS || !report.MCP || !report.Herdr || report.PID <= 0 || report.PID == cmd.Process.Pid {
		t.Fatal("doctor", report, err)
	}
	workerPID := report.PID
	doctor.Action = "logs"
	report, err = h.service(ctx, doctor)
	if err != nil || len(report.Events) < 3 || report.Events[len(report.Events)-1].Event != "connected" {
		t.Fatal("logs", report, err)
	}
	if _, err := h.hostdHub.Call(ctx, m.Name, "host.restart", map[string]string{"command": "ignored"}); err == nil {
		t.Fatal("unexpected restart arguments accepted")
	}
	if runtime.GOOS != "windows" {
		doctor.Action = "restart"
		report, err = h.service(ctx, doctor)
		if err != nil || !report.Restarted {
			t.Fatal("restart", report, err)
		}
		if _, err := h.service(ctx, doctor); err == nil {
			t.Fatal("stale restart accepted")
		}
		status = h.mcpStatus()
		next, err := h.service(ctx, ServiceRequest{Name: m.Name, ConnectedMS: status.Clients[0].ConnectedMS, Action: "doctor"})
		if err != nil || next.PID == workerPID || next.PID == cmd.Process.Pid || !next.WS {
			t.Fatal("expected a new worker under the supervisor", next, err)
		}
	}
	base := status.Clients[0].MCPURL()
	// A probe initiated by the server re-enters it via the same socket while
	// the outer host.files request is pending.
	peer, _, err := h.wsAgentFiles(ctx, "demo")
	if err != nil {
		t.Fatal(err)
	}
	entry := map[string]any{"url": base, "http_headers": map[string]string{"Authorization": "Bearer " + h.mcpInfo().Token}}
	if protocol, err := probeMCP(ctx, entry, peer); err != nil || protocol == "" {
		t.Fatal("client MCP probe", protocol, err)
	}
	checkProbe := func(body string, code int, status string) {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, srv.URL+"/api/mcp/probe", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Wuwei-Request", "1")
		req.Host = "127.0.0.1:4317"
		res, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]string
		if res.StatusCode != code || json.NewDecoder(res.Body).Decode(&out) != nil || out["status"] != status || code == 200 && len(out) != 1 {
			t.Fatalf("MCP probe: HTTP %d, status %q", res.StatusCode, out["status"])
		}
	}
	const probe = `{"machine":"demo","client":"codex"}`
	checkProbe(`{"client":"codex"}`, 400, "")
	checkProbe(`{"machine":"not-connected","client":"codex"}`, 400, "")
	checkProbe(`{"machine":"demo","client":"codex","url":"http://other"}`, 400, "")
	checkProbe(probe, 200, "missing")
	installed, err := h.installHTTPMCP(ctx, "codex", "demo")
	if err != nil || installed.Machine != "demo" || installed.ConfigPath != filepath.Join(home, ".codex", "config.toml") {
		t.Fatal("client config", installed, err)
	}
	checkProbe(probe, 200, "verified")
	// Exercise the bundled skill through the real Rust host.files handler.
	// This process uses a private HOME. No client credentials enter the skill API.
	demo := "demo"
	install := SkillRequest{Action: "install-wuwei", Machine: &demo, Client: "codex", Name: ".codex/skills/wuwei-skill", Expected: "missing"}
	if _, err := h.manageSkills(ctx, install); err != nil {
		t.Fatal("install bundled skill", err)
	}
	preview, err := h.manageSkills(ctx, SkillRequest{Action: "preview", Machine: &demo, Client: "codex", Name: install.Name})
	if err != nil || preview.Preview != string(builtinSkill()[0].Data) {
		t.Fatal("unexpected bundled skill", err)
	}
	config, err := os.ReadFile(installed.ConfigPath)
	if err != nil || !bytes.Contains(config, []byte(base)) || bytes.Contains(config, []byte(testHostdKey)) {
		t.Fatal("invalid client config", err)
	}
	dir := filepath.Join(home, "sessions", "2026", "01", "01")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	logData := `{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"function_call","call_id":"a","name":"exec_command","arguments":{"cmd":"git status","password":"PRIVATE"}}}
{"timestamp":"2026-01-01T00:00:01Z","type":"response_item","payload":{"type":"function_call_output","call_id":"a","output":"ok\nAuthorization: Bearer PRIVATE"}}`
	if err := os.WriteFile(filepath.Join(dir, "rollout-test-"+executionSID+".jsonl"), []byte(logData), 0600); err != nil {
		t.Fatal(err)
	}
	raw, err := h.hostdHub.Call(ctx, "demo", "host.tools", acp.SessionToolRequest{Thread: executionSID, Provider: "codex", Created: 1000})
	if err != nil || bytes.Contains(raw, []byte("PRIVATE")) || !bytes.Contains(raw, []byte("git status")) {
		t.Fatal("tool projection", err)
	}

	mgr := h.ensureAgent()
	items, err := mgr.HerdrInbox(ctx, root)
	if err != nil || len(items) != 2 {
		t.Fatalf("inbox %+v %v", items, err)
	}
	const id = "demo/t13"
	instance := acp.HerdrInstance{PID: 313, CreatedMS: 1234}
	target := acp.HerdrInboxInput{HerdrInstance: instance, Turn: 1, Status: "working"}
	if err := mgr.SendInboxInput(ctx, id, target, "hello", nil); err != nil {
		t.Fatal(err)
	}
	photo := testPhoto(t)
	sendPhoto := func(status int) {
		payload, _ := json.Marshal(map[string]any{"terminal": id, "instance": target, "text": "read", "images": [][]byte{photo}})
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "http://127.0.0.1:4317/api/personal/session-images", bytes.NewReader(payload))
		req.Header.Set("X-Wuwei-Request", "1")
		res := httptest.NewRecorder()
		h.handler("4317", "").ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("photo to hostd %v: %s", res.Code, res.Body.String())
		}
	}
	sendPhoto(200)
	target.PID++
	sendPhoto(400)
	saved, _ := filepath.Glob(filepath.Join(home, chatImagesDir, "*.png"))
	if len(saved) != 1 {
		t.Fatalf("expected one photo on the selected host, got %d", len(saved))
	}
	if data, err := os.ReadFile(saved[0]); err != nil || !bytes.Equal(data, photo) {
		t.Fatal("wrong photo", err)
	}
	if mgr.SendInboxInput(ctx, id, target, "stale", nil) == nil {
		t.Fatal("stale write")
	}
	watch, stop := context.WithCancel(ctx)
	defer stop()
	frames, err := mgr.WatchInboxTerminal(watch, id, instance)
	if err != nil {
		t.Fatal("observe", err)
	}
	if first := <-frames; first.CanControl || first.Cols != 100 {
		t.Fatal(first)
	}
	if second := <-frames; second.Data == "" {
		t.Fatal(second)
	}
	stop()
	if _, err := h.setAgentConfig(acp.Config{Capabilities: []acp.CapabilityRule{{Agent: "codex", Skills: "off"}}}); err != nil {
		t.Fatal(err)
	}
	if err := h.syncWorkspace(WorkspaceStateSnapshot{Available: true, Root: root, Groups: []WorkspaceGroupSnapshot{{ID: "g1", Name: "Group", Selected: true, ActiveNote: "Note.md", Cards: []WorkspaceCardSnapshot{{Path: "Note.md"}}}}, Machines: status.Clients}); err != nil {
		t.Fatal(err)
	}
	term, err := mgr.SpawnHerdr(ctx, acp.SpawnHerdrRequest{Machine: "demo", VaultRoot: root, GroupID: "g1"})
	if err != nil || term.Address != "demo/t9" {
		t.Fatal("spawn", term, err)
	}
	log, err := os.ReadFile(filepath.Join(home, "calls.log"))
	if err != nil {
		t.Fatal(err)
	}
	var run struct{ Env map[string]string }
	for _, line := range strings.Split(string(log), "\n") {
		if raw, ok := strings.CutPrefix(line, "rpc terminal.run "); ok {
			if err := json.Unmarshal([]byte(raw), &run); err != nil {
				t.Fatal(err)
			}
		}
	}
	token := run.Env["WUWEI_MCP_TOKEN"]
	if token == "" || token == h.mcpInfo().Token || run.Env["WUWEI_MCP_URL"] != base+"/workspace" || run.Env["WUWEI_VAULT_ROOT"] != "" || run.Env["WUWEI_CLI_RULES"] == "" || strings.Contains(string(log), testHostdKey) {
		t.Fatal("incorrect client launch environment")
	}
	check := func(want int) {
		t.Helper()
		r, _ := http.NewRequestWithContext(ctx, "GET", base+"/workspace/context", nil)
		r.Header.Set("Authorization", "Bearer "+token)
		res, err := srv.Client().Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("context %d want %d", res.StatusCode, want)
		}
		if want == 200 {
			var view workspaceView
			if json.NewDecoder(res.Body).Decode(&view) != nil || view.Terminal != term.Address || view.ActiveNote != "Note.md" {
				t.Fatal(view)
			}
		}
	}
	check(200)
	mux := http.NewServeMux()
	h.workspaceRoutes(mux)
	req, _ := json.Marshal(map[string]any{"path": "/mcp/workspace/context", "method": "GET", "headers": map[string]string{"authorization": "Bearer " + token}})
	if reply, err := relayMCP(ctx, mux, "other", req, nil); err != nil || reply.Status != 401 {
		t.Fatal("grant used on another host", reply.Status, err)
	}
	for _, cred := range []string{testHostdKey, h.mcpInfo().Token, token} {
		endpoint := base
		if cred == token {
			endpoint += "/workspace"
		}
		updates := make(chan string, 8)
		client := mcp.NewClient(&mcp.Implementation{Name: "ws-test", Version: "1"}, &mcp.ClientOptions{
			ResourceUpdatedHandler: func(_ context.Context, r *mcp.ResourceUpdatedNotificationRequest) {
				select {
				case updates <- r.Params.URI:
				default:
				}
			},
		})
		session, err := client.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: endpoint, HTTPClient: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			r = r.Clone(r.Context())
			r.Header.Set("Authorization", "Bearer "+cred)
			return srv.Client().Transport.RoundTrip(r)
		})}}, nil)
		if cred == testHostdKey {
			if err == nil {
				session.Close()
				t.Fatal("hostd credential opened MCP")
			}
			continue
		}
		if err != nil {
			t.Fatal("MCP handshake", err)
		}
		if cred == token {
			if err := session.Subscribe(ctx, &mcp.SubscribeParams{URI: workspaceURI}); err != nil {
				t.Fatal("subscribe", err)
			}
			if err := h.syncWorkspace(WorkspaceStateSnapshot{Available: true, Root: root, Groups: []WorkspaceGroupSnapshot{{ID: "g1", Name: "Renamed", Selected: true}}}); err != nil {
				t.Fatal(err)
			}
			select {
			case uri := <-updates:
				if uri != workspaceURI {
					t.Fatal(uri)
				}
			case <-time.After(4 * time.Second):
				t.Fatal("no workspace notification over WS")
			}
		}
		reply, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "inspect_workspace"})
		session.Close()
		if err != nil || reply.IsError {
			t.Fatal(reply, err)
		}
	}
	if err := mgr.KillHerdr(ctx, term.Address); err != nil {
		t.Fatal("kill", err)
	}
	check(401)
	replacement := dialTestHost(t, h, "demo")
	replacement.CloseNow()
	for start := time.Now(); ; time.Sleep(30 * time.Millisecond) {
		if time.Since(start) > 5*time.Second {
			t.Fatal("no reconnect after replacement")
		}
		peers := h.hostdHub.Machines()
		if len(peers) == 1 && peers[0].Version != "" && peers[0].HostdVersion == h.mcpStatus().BundledVersion && peers[0].LatencyMS > 0 && peers[0].MCPURL() == base {
			if _, err := h.hostdHub.Call(ctx, "demo", "herdr.status", struct{}{}); err == nil {
				break
			}
		}
	}
}

// Exercise the full PTY path with a private core, socket, config and shell.
func TestHostdWSEmbedded(t *testing.T) {
	bin := os.Getenv("WUWEI_WS_TEST_HOSTD")
	if bin == "" || runtime.GOOS == "windows" {
		t.Skip("set WUWEI_WS_TEST_HOSTD to an embedded Unix hostd build")
	}
	home, err := os.MkdirTemp("/tmp", "ws-test-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(home)
	// launchd may not have access to a macOS checkout on a mounted drive.
	// Run the embedded core from the same private directory as its socket.
	if runtime.GOOS == "darwin" {
		isolated := filepath.Join(home, "wuwei-hostd")
		if err := exec.Command("/bin/cp", bin, isolated).Run(); err != nil {
			t.Fatal(err)
		}
		bin = isolated
	}
	t.Setenv("WUWEI_HOSTD_DISABLE", "1")
	t.Setenv("WUWEI_HERDR_BIN", filepath.Join(home, "no-local-core"))
	h := testLibrary(t, nil, "", false)
	server := httptest.NewServer(h.handler("4317", ""))
	defer server.Close()
	env := []string{"PATH=/usr/bin:/bin", "HOME=" + home, "SHELL=/bin/sh", "TERM=xterm-256color", "HC_SESSION=test", "HC_SOCKET=" + filepath.Join(home, "core.sock"), "XDG_CONFIG_HOME=" + home, "XDG_STATE_HOME=" + home}
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "connect-ws", "--server", "ws"+strings.TrimPrefix(server.URL, "http")+"/api/hostd/ws", "--pair", testPairCode(t, h, "live"), "--mcp-port", "0")
	cmd.Env = env
	cmd.Dir = home
	var log bytes.Buffer
	cmd.Stderr = &log
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		cancel()
		_ = cmd.Wait()
		stopCtx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		shutdown := exec.CommandContext(stopCtx, bin, "hc", "server", "stop")
		shutdown.Env, shutdown.Dir = env, home
		if out, err := shutdown.CombinedOutput(); err != nil {
			t.Errorf("stop private core: %s %v", out, err)
		}
		if t.Failed() {
			t.Log(log.String())
		}
	}()
	for !h.hostdHub.Online("live") {
		select {
		case <-ctx.Done():
			t.Fatal("no connection")
		case <-time.After(25 * time.Millisecond):
		}
	}
	m := h.ensureAgent()
	term, err := m.SpawnHerdr(ctx, acp.SpawnHerdrRequest{Machine: "live", Cwd: home, GroupID: "ws", VaultRoot: h.activeRoot()})
	if err != nil {
		t.Fatal("spawn", err)
	}
	defer m.KillHerdr(t.Context(), term.Address)
	// The phone connects to the selected process before any desktop card
	// exists. Check that the raw input reaches the shell without a submit.
	items, err := m.HerdrInbox(ctx, h.activeRoot())
	if err != nil || len(items) != 1 || items[0].Terminal.Address != term.Address {
		t.Fatalf("inbox: %+v %v", items, err)
	}
	row := items[0]
	shell := func(action, data string) acp.HerdrFrame {
		t.Helper()
		payload, _ := json.Marshal(map[string]any{
			"terminal": term.Address, "watch_id": "phone", "action": action, "cols": 42, "rows": 18,
			"instance": acp.HerdrInboxInput{
				HerdrInstance: acp.HerdrInstance{PID: row.Terminal.PID, CreatedMS: row.CreatedMS},
				Turn:          row.Terminal.Turn, GroupID: row.Terminal.GroupID, Vault: row.Terminal.Vault,
			},
			"data": base64.StdEncoding.EncodeToString([]byte(data)),
		})
		r := httptest.NewRequestWithContext(ctx, "POST", "http://127.0.0.1:4317/api/agent/herdr/shell", bytes.NewReader(payload))
		r.Header.Set("X-Wuwei-Request", "1")
		res := httptest.NewRecorder()
		server.Config.Handler.ServeHTTP(res, r)
		var f acp.HerdrFrame
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &f) != nil || f.Ended != (action == "close") {
			t.Fatalf("shell %s: %d %s", action, res.Code, res.Body.String())
		}
		return f
	}
	if frame := shell("open", ""); !frame.CanControl || frame.Cols != 42 {
		t.Fatal(frame)
	}
	shell("input", "printf '%s%s\\n' 'phone-' ")
	shell("input", "'ok'\r")
	var mobileOutput strings.Builder
	for !strings.Contains(mobileOutput.String(), "phone-ok") {
		data, err := base64.StdEncoding.DecodeString(shell("read", "").Data)
		if err != nil || ctx.Err() != nil {
			t.Fatalf("mobile PTY output: %q %v", mobileOutput.String(), err)
		}
		mobileOutput.Write(data)
	}
	shell("close", "")
	info, err := m.Start(ctx, acp.StartRequest{CardID: "live-card", GroupID: "ws", Terminal: term.Address, Provider: "herdr:terminal"})
	if err != nil {
		t.Fatal("attach to card", err)
	}
	req := acp.HerdrWatchRequest{CardID: info.CardID, Generation: info.Generation, WatchID: "test", Cols: 83, Rows: 24, Control: true}
	step := func(op string) acp.HerdrFrame {
		t.Helper()
		req.Action = op
		f, err := m.WatchHerdr(ctx, req)
		if err != nil {
			t.Fatalf("%s: %v", op, err)
		}
		return f
	}
	if f := step("open"); !f.CanControl {
		t.Fatalf("missing control: %+v", f)
	}
	req.Cols = 94
	step("resize")
	req.Data = base64.StdEncoding.EncodeToString([]byte("printf '%s%s\\n' 'wuwei-' 'ws-ok'\r"))
	step("input")
	var output strings.Builder
	for !strings.Contains(output.String(), "wuwei-ws-ok") {
		f := step("read")
		if f.Ended || ctx.Err() != nil {
			t.Fatalf("no output: %q", output.String())
		}
		b, err := base64.StdEncoding.DecodeString(f.Data)
		if err != nil {
			t.Fatal(err)
		}
		output.Write(b)
	}
	step("close")
}
