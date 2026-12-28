package wuwei

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"wuwei.local/app/internal/acp"
)

func TestHostdCollectionInstallerVersions(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	for _, tc := range []struct {
		version            string
		collector, details bool
	}{{"0.1.6", false, false}, {"0.1.7-rc.1", false, false}, {"0.1.7", true, false},
		{"0.1.8-rc.1", true, false}, {"0.1.8", true, true}, {"0.2.0", true, true}} {
		if _, err := h.updateDevice(DeviceRequest{Action: "version", Version: tc.version}); err != nil {
			t.Fatal(err)
		}
		if info := h.installers(); info.Version != tc.version || info.SupportsCollectOnly != tc.collector || info.SupportsAgentDetails != tc.details {
			t.Fatalf("unexpected installer capabilities for %s: %+v", tc.version, info)
		}
	}
}

func TestHostdWSRevokeOnline(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	c := dialTestHost(t, h, "desk")
	a := waitForDevice(t, h, true)
	if a.DeviceID == "" {
		t.Fatal("missing identity")
	}
	dialTestHost(t, h, "other")
	srv := httptest.NewServer(h.hostdWS())
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	dial := func() (*websocket.Conn, *http.Response, error) {
		return websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + testCredential(t, h, "desk")}}})
	}
	forged, _, err := dial()
	if err != nil {
		t.Fatal(err)
	}
	defer forged.CloseNow()
	if err := wsjson.Write(ctx, forged, acp.WSFrame{Type: "hello", Version: 1, Name: "other"}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := forged.Read(ctx); err == nil {
		t.Fatal("impersonation")
	}
	for _, action := range []string{"disable", "enable", "revoke"} {
		if _, err := h.updateDevice(DeviceRequest{Action: action, DeviceID: a.DeviceID}); err != nil {
			t.Fatal(err)
		}
		if action == "enable" {
			c = dialTestHost(t, h, "desk")
			continue
		}
		if _, _, err := c.Read(ctx); err == nil || ctx.Err() != nil || h.hostdHub.Online("desk") || !h.hostdHub.Online("other") {
			t.Fatal("unexpected disconnect", action, err)
		}
		if _, res, err := dial(); err == nil || res == nil || res.StatusCode != 401 {
			t.Fatal("reconnect after", action)
		}
	}
}

func TestHostdWSPairAndDownload(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	api := h.handler("4317", "")
	call := func(path, body string, header bool) *httptest.ResponseRecorder {
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r := httptest.NewRequest(method, "http://127.0.0.1:4317/api/hostd/"+path, strings.NewReader(body))
		if header {
			r.Header.Set("X-Wuwei-Request", "1")
		}
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		return w
	}
	if call("pair", `{"name":"box"}`, false).Code != 403 {
		t.Fatal("missing request guard")
	}
	rec := call("pair", `{"name":"box"}`, true)
	var p acp.PairCode
	if rec.Code != 200 || rec.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(rec.Body.Bytes(), &p) != nil || len(p.Code) < 26 {
		t.Fatal("pair request", rec.Code)
	}
	raw := []byte("fake binary")
	r, key := publishTestHostd(t, h, "1.2.3", "linux", "x86_64", raw)
	cfg := filepath.Join(h.data, "hostd-direct.json")
	if err := os.WriteFile(cfg, []byte(`{"server":"wss://192.0.2.1/api/hostd/ws","ca":true}`), 0600); err != nil {
		t.Fatal(err)
	}
	if h.installers().DirectServer != "" {
		t.Fatal("missing CA ignored")
	}
	if err := os.WriteFile(cfg, []byte(`{"server":"wss://example.com/api/hostd/ws"}`), 0600); err != nil {
		t.Fatal(err)
	}
	info := h.installers()
	if info.DirectServer == "" || !info.SupportsCollectOnly || len(info.Platforms) != 1 || info.Platforms[0] != "linux-x64" {
		t.Fatal(info)
	}
	if call("download/unknown", "", false).Code != 404 {
		t.Fatal("unknown platform accepted")
	}
	file := call("download/linux-x64", "", false)
	z, err := zip.NewReader(bytes.NewReader(file.Body.Bytes()), int64(file.Body.Len()))
	if file.Code != 200 || err != nil || len(z.File) != 2 {
		t.Fatal("installer", file.Code, err)
	}
	for name, want := range map[string]string{"wuwei-hostd": string(raw), "wuwei-hostd.pub": key} {
		f, err := z.Open(name)
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(f)
		f.Close()
		if err != nil || string(data) != want {
			t.Fatal("unexpected installer contents")
		}
	}
	if err := os.WriteFile(filepath.Join(h.releaseRoot(), r.Version, r.File), bytes.Repeat([]byte("x"), len(raw)), 0600); err != nil {
		t.Fatal(err)
	}
	if call("download/linux-x64", "", false).Code != 500 {
		t.Fatal("corrupt release served")
	}
}
