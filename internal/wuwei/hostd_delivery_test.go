package wuwei

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"google.golang.org/protobuf/proto"
	"wuwei.local/app/internal/acp"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

// A collector must enforce its own policy even against a server that ignores
// its advertised capabilities. Withhold the first ACK to model a lost reply.
func TestHostdWSCollectorLostAck(t *testing.T) {
	bin := collectorBinary(t)
	h := testLibrary(t, nil, "", false)
	pair := h.hostdWS()
	ctx, cancel := context.WithTimeout(t.Context(), 18*time.Second)
	conns := make(chan *websocket.Conn)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.Header.Get("Authorization"), "Pair ") {
			pair.ServeHTTP(w, r)
			return
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		select {
		case conns <- conn:
		case <-ctx.Done():
			conn.CloseNow()
		}
	}))
	defer func() {
		cancel()
		srv.Close()
	}()
	stop := runCollector(t, bin, t.TempDir(), "--collect-only", "--agent-details", "--mcp-port", "0", "--hc", buildWuweiHerdrPeer(t),
		"--server", "ws"+strings.TrimPrefix(srv.URL, "http"), "--pair", testPairCode(t, h, "lab"))
	defer stop()

	var conn *websocket.Conn
	var legacySample bool
	read := func() acp.WSFrame {
		t.Helper()
		var f acp.WSFrame
		if err := wsjson.Read(ctx, conn, &f); err != nil {
			t.Fatal(err)
		}
		if f.Method == "host.metrics" {
			var fields map[string]json.RawMessage
			if len(f.Data) > 4096 || json.Unmarshal(f.Data, &fields) != nil || fields["activity"] != nil || fields["cpu"] == nil {
				t.Fatal("sent agent activity to a server without host.metrics.v2")
			}
			legacySample = true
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
	connect := func() {
		t.Helper()
		select {
		case conn = <-conns:
		case <-ctx.Done():
			t.Fatal("collector did not reconnect")
		}
		hello := read()
		if hello.Type != "hello" || !slices.Contains(hello.Capabilities, "host.collect_only") || !slices.Contains(hello.Capabilities, "host.metrics.v2") ||
			!slices.Contains(hello.Capabilities, "host.event.v2") || slices.Contains(hello.Capabilities, "herdr.spawn") || hello.MCPPort != 0 {
			t.Fatal("collector advertised incorrect capabilities")
		}
		write(acp.WSFrame{Type: "welcome", ServerName: "test", PingIntervalMS: 20000, Capabilities: []string{"host.event.v2"}})
		write(acp.WSFrame{Type: "ping"})
	}
	type delivery struct {
		Stream string `json:"stream"`
		Seq    uint64 `json:"seq"`
		Event  []byte `json:"event"`
	}
	next := func() delivery {
		t.Helper()
		for {
			f := read()
			if f.Type == "pong" || f.Method == "host.metrics" {
				continue
			}
			var item delivery
			var event hostv2.HostEvent
			if f.Method != "host.event.v2" || json.Unmarshal(f.Data, &item) != nil || item.Stream == "" || item.Seq == 0 ||
				proto.Unmarshal(item.Event, &event) != nil || event.AgentId == "" {
				t.Fatal("invalid delivery")
			}
			a := event.GetLifecycle().GetAgent()
			if a == nil || a.Cwd != "" || a.Title != "" || len(a.Argv) != 0 || len(a.Labels) != 0 || a.Controllable {
				t.Fatal("expected metadata-only lifecycle event")
			}
			return item
		}
	}
	connect()
	first := next()
	conn.CloseNow()
	connect()
	defer conn.CloseNow()
	retry := next()
	if retry.Stream != first.Stream || retry.Seq != first.Seq || !slices.Equal(retry.Event, first.Event) {
		t.Fatal("collector did not resume with the unconfirmed event")
	}
	for i, method := range []string{"herdr.spawn", "herdr.status", "host.files", "host.directories", "host.restart", "host.upgrade"} {
		id := uint64(i + 1)
		write(acp.WSFrame{Type: "req", Method: method, ID: id, Params: json.RawMessage("{}")})
		f := read()
		for f.Method == "host.metrics" || f.Type == "pong" {
			f = read()
		}
		if f.Type != "res" || f.ID != id || f.OK == nil || *f.OK {
			t.Fatal("collector did not refuse", method)
		}
	}
	write(acp.WSFrame{Type: "event_ack", Stream: retry.Stream, Seq: retry.Seq})
	if second := next(); second.Stream != retry.Stream || second.Seq <= retry.Seq {
		t.Fatal("collector did not advance after ACK")
	}
	for !legacySample {
		read()
	}
}
