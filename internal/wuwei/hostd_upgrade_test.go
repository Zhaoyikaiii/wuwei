package wuwei

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
	"wuwei.local/app/hostd"
	"wuwei.local/app/internal/acp"
)

func publishTestHostd(t *testing.T, h *libraryHost, version, platform, arch string, raw []byte) (hostd.Release, string) {
	t.Helper()
	dir := filepath.Join(h.releaseRoot(), version)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, hostd.Binary(platform, arch))
	if err = os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	release, err := hostd.SignBinary(path, version, priv)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(release)
	if err = os.WriteFile(path+".json", data, 0600); err != nil {
		t.Fatal(err)
	}
	key := base64.StdEncoding.EncodeToString(pub)
	if err = os.WriteFile(filepath.Join(h.releaseRoot(), "release.pub"), []byte(key), 0600); err != nil {
		t.Fatal(err)
	}
	if err = h.hostdHub.SetTargetVersion(version); err != nil {
		t.Fatal(err)
	}
	return release, key
}

func TestHostdWSUpgrade(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	c := testWSHost(t, h, "laptop", func(f acp.WSFrame) any {
		var req map[string]string
		if f.Method != "host.upgrade" || json.Unmarshal(f.Params, &req) != nil || len(req) != 2 || req["version"] != "1.0.1" || len(req["sha256"]) != 64 {
			t.Error(f.Method, "unexpected upgrade parameters")
		}
		return map[string]string{"version": "1.0.1"}
	})
	m := waitForDevice(t, h, true)
	release, _ := publishTestHostd(t, h, "1.0.1", "linux", "x86_64", []byte("hostd"))
	if s := h.mcpStatus().Upgrades[m.Name]; s.Status != "ready" || s.Size != 5 || s.SHA256 != release.SHA256 {
		t.Fatal(s)
	}
	handler := h.handler("4317", "")
	post := func(body any, want int) {
		t.Helper()
		if target, ok := body.(UpgradeTarget); ok {
			body = UpgradeRequest{Devices: []UpgradeTarget{target}}
		}
		payload, _ := json.Marshal(body)
		r := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:4317/api/hostd/upgrade", bytes.NewReader(payload))
		r.Header.Set("X-Wuwei-Request", "1")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	req := UpgradeTarget{Name: m.Name, ConnectedMS: m.ConnectedMS, Version: release.Version, SHA256: release.SHA256}
	bad := req
	bad.SHA256 = "wrong"
	post(bad, 409)
	bad = req
	bad.ConnectedMS++
	post(bad, 409)
	post(map[string]string{"name": "laptop", "url": "https://invalid.invalid/a"}, 400)
	post(UpgradeRequest{}, 409)
	post(UpgradeRequest{Devices: []UpgradeTarget{req, req}}, 409)
	post(UpgradeRequest{Devices: []UpgradeTarget{req, {Name: "gone"}}}, 409)
	if h.mcpStatus().Upgrades[m.Name].Status != "ready" {
		t.Fatal("partial batch was accepted")
	}
	post(req, 202)
	post(req, 409)
	wait := func(want string) {
		t.Helper()
		for start := time.Now(); ; time.Sleep(10 * time.Millisecond) {
			v := h.mcpStatus().Upgrades[m.Name]
			if v.Status == want {
				return
			}
			if time.Since(start) > 3*time.Second {
				t.Fatal(want, v)
			}
		}
	}
	wait("restarting")
	c.CloseNow()
	waitForDevice(t, h, false)
	if s := h.mcpStatus().Upgrades[m.Name]; s.Status != "restarting" {
		t.Fatal(s)
	}
	_ = dialTestVersion(t, h, m.Name, req.Version)
	wait("updated")
	post(req, 409)
}

func TestHostdWSReleaseIntegrity(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	h.hostdHub.TrackDevices(h.data)
	r, _ := publishTestHostd(t, h, "2.3.4", "wsl", "x86_64", []byte("hostd"))
	if _, err := hostd.ReadRelease(h.releaseRoot(), r.Version, "linux", "x86_64"); err != nil {
		t.Fatal(err)
	}
	if _, err := hostd.ReadRelease(h.releaseRoot(), r.Version, "macos", "aarch64"); err == nil {
		t.Fatal("cross-platform release")
	}
	if _, err := hostd.ReadRelease(h.releaseRoot(), "../../outside", "linux", "x86_64"); err == nil {
		t.Fatal("unchecked version")
	}
	path := filepath.Join(h.releaseRoot(), r.Version, r.File)
	r.SHA256 = strings.Repeat("a", 64)
	data, _ := json.Marshal(r)
	if err := os.WriteFile(path+".json", data, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := hostd.ReadRelease(h.releaseRoot(), r.Version, "linux", "x86_64"); err == nil {
		t.Fatal("changed manifest accepted")
	}
}

func TestHostdWSUpgradeCLI(t *testing.T) {
	bin := os.Getenv("WUWEI_WS_TEST_HOSTD")
	if bin == "" || runtime.GOOS == "windows" {
		t.Skip("requires a Unix test hostd")
	}
	h := testLibrary(t, nil, "", false)
	t.Setenv("WUWEI_HOSTD_TOKEN", testHostdKey)
	server := httptest.NewServer(h.hostdWS())
	defer server.Close()
	dir := t.TempDir()
	exe := filepath.Join(dir, "wuwei-hostd")
	before, err := os.ReadFile(bin)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(exe, before, 0700); err != nil {
		t.Fatal(err)
	}
	osName, arch := runtime.GOOS, runtime.GOARCH
	if osName == "darwin" {
		osName = "macos"
	}
	if arch == "arm64" {
		arch = "aarch64"
	} else if arch == "amd64" {
		arch = "x86_64"
	}
	invoke := func(success bool, opts ...string) string {
		t.Helper()
		args := append([]string{"upgrade", "--server", "ws" + strings.TrimPrefix(server.URL, "http") + "/api/hostd/ws"}, opts...)
		out, err := exec.CommandContext(t.Context(), exe, args...).CombinedOutput()
		if (err == nil) != success {
			t.Fatal(err, string(out))
		}
		return string(out)
	}
	payload := []byte("#!/bin/sh\nprintf 'wuwei-hostd 99.3.0\\n'\n#" + strings.Repeat(" ", 600<<10) + "\n")
	publish := func(v string, b []byte) string {
		r, pub := publishTestHostd(t, h, v, osName, arch, b)
		if err := os.WriteFile(filepath.Join(dir, "wuwei-hostd.pub"), []byte(pub), 0600); err != nil {
			t.Fatal(err)
		}
		return filepath.Join(h.releaseRoot(), v, r.File)
	}
	publish("0.0.1", payload)
	if !strings.Contains(invoke(false), "downgrade") {
		t.Fatal("expected downgrade refusal")
	}
	publish("99.2.0", payload)
	if !strings.Contains(invoke(false), "version check") {
		t.Fatal("expected executable check")
	}
	path := publish("99.3.0", payload)
	if !strings.Contains(invoke(true, "--check"), "available") {
		t.Fatal("expected a signed update")
	}
	if err = os.WriteFile(path, bytes.Repeat([]byte("x"), len(payload)), 0600); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(invoke(false), "checksum") {
		t.Fatal("expected checksum failure")
	}
	if now, err := os.ReadFile(exe); err != nil || !bytes.Equal(now, before) {
		t.Fatal("original was altered")
	}
	if err = os.WriteFile(path, payload, 0600); err != nil {
		t.Fatal(err)
	}
	invoke(true)
	if now, err := os.ReadFile(exe); err != nil || !bytes.Equal(now, payload) {
		t.Fatal("upgrade did not install")
	}
	if s := h.mcpStatus(); len(s.Clients)+len(s.Offline) != 0 {
		t.Fatal("download registered a fake machine")
	}
}

// The live connector reports byte progress over its control socket while
// the signed binary arrives over a separate WS connection.
func TestHostdWSRustUpgradeProgress(t *testing.T) {
	bin := os.Getenv("WUWEI_WS_TEST_HOSTD")
	if bin == "" || runtime.GOOS == "windows" {
		t.Skip("requires a Unix test hostd")
	}
	home := t.TempDir()
	exe := filepath.Join(home, "wuwei-hostd")
	original, err := os.ReadFile(bin)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(exe, original, 0700); err != nil {
		t.Fatal(err)
	}
	h := testLibrary(t, nil, "", false)
	t.Setenv("WUWEI_HOSTD_TOKEN", testHostdKey)
	t.Setenv("WUWEI_TEST_HERDR_STATE", home)
	t.Setenv("WUWEI_TEST_HERDR_VAULT", home)
	srv := httptest.NewServer(h.hostdWS())
	defer srv.Close()
	osName, arch := runtime.GOOS, runtime.GOARCH
	if osName == "darwin" {
		osName = "macos"
	}
	if arch == "amd64" {
		arch = "x86_64"
	} else if arch == "arm64" {
		arch = "aarch64"
	}
	payload := []byte("#!/bin/sh\nprintf 'wuwei-hostd 99.3.0\\n'\n#" + strings.Repeat(" ", 2<<20) + "\n")
	release, pub := publishTestHostd(t, h, "99.3.0", osName, arch, payload)
	if err = os.WriteFile(filepath.Join(home, "wuwei-hostd.pub"), []byte(pub), 0600); err != nil {
		t.Fatal(err)
	}
	hc := buildWuweiHerdrPeer(t)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "connect-ws", "--server", "ws"+strings.TrimPrefix(srv.URL, "http"), "--name", "test-progress", "--hc", hc, "--mcp-port", "0")
	cmd.Env = append(os.Environ(), "HOME="+home)
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cancel(); _ = cmd.Wait() }()
	m := waitForDevice(t, h, true)
	var seen []int
	err = h.hostdHub.Upgrade(ctx, m.Name, m.ConnectedMS, release.Version, release.SHA256, func(n int) { seen = append(seen, n) })
	if err != nil || len(seen) < 2 || seen[0] <= 0 || seen[len(seen)-1] != 100 {
		t.Fatal("download progress", seen, err)
	}
	for i := 1; i < len(seen); i++ {
		if seen[i] <= seen[i-1] {
			t.Fatal("non-increasing progress", seen)
		}
	}
	if got, err := os.ReadFile(exe); err != nil || !bytes.Equal(got, payload) {
		t.Fatal("installed image", err)
	}
}
