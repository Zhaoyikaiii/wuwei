package acp

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestPairingCodeIsSingleUse(t *testing.T) {
	d := t.TempDir()
	h := new(WSHub)
	h.TrackDevices(d)
	for _, name := range []string{"", "local", "__local__", "-shell", "../x", "host;id"} {
		if _, err := h.NewPairCode(name); err == nil {
			t.Fatal("invalid name", name)
		}
	}
	p, _ := h.NewPairCode("test")
	p.ExpiresMS = time.Now().Add(-time.Second).UnixMilli()
	h.registry.codes[p.Code] = p
	if _, err := h.redeem(p.Code); err == nil {
		t.Fatal("expired code accepted")
	}
	p, _ = h.NewPairCode("test")
	var success atomic.Int32
	var wg sync.WaitGroup
	for range 10 {
		wg.Go(func() {
			if _, err := h.redeem(p.Code); err == nil {
				success.Add(1)
			}
		})
	}
	wg.Wait()
	if success.Load() != 1 {
		t.Fatal("redeemed", success.Load())
	}
	if _, err := h.NewPairCode("test"); err == nil {
		t.Fatal("paired name reused")
	}
	if _, _, ok := h.authorize("Pair " + p.Code); ok {
		t.Fatal("code reused")
	}
	if err := os.WriteFile(filepath.Join(d, "hostd-identities.json"), []byte("corrupt"), 0600); err != nil {
		t.Fatal(err)
	}
	restarted := new(WSHub)
	restarted.TrackDevices(d)
	if _, err := restarted.NewPairCode("test"); err == nil || !restarted.DeviceSnapshot().Warning {
		t.Fatal("corrupt registry allowed write")
	}
}

func TestDeviceLeaseIsolation(t *testing.T) {
	d := t.TempDir()
	h := new(WSHub)
	h.TrackDevices(d)
	register := func(name string) pairedDevice {
		code, _ := h.NewPairCode(name)
		key, err := h.redeem(code.Code)
		if err != nil {
			t.Fatal(err)
		}
		return key
	}
	one, two := register("one"), register("two")
	auth := func(who pairedDevice, want bool) deviceKey {
		k, _, ok := h.authorize("Bearer " + who.Credential)
		if ok != want {
			t.Fatal(who.Name, ok)
		}
		return k
	}
	edit := func(action string) {
		if err := h.EditDevice(one.DeviceID, action, "desk", "home", "test"); err != nil {
			t.Fatal(err)
		}
	}
	edit("profile")
	h = new(WSHub)
	h.TrackDevices(d)
	a, b := auth(one, true), auth(two, true)
	if a.Label != "desk" || a.Group != "home" || a.Note != "test" || a.Name != "one" {
		t.Fatal("profile persistence")
	}
	edit("disable")
	auth(one, false)
	auth(two, true)
	if a.lease.Err() == nil || b.lease.Err() != nil {
		t.Fatal("wrong cancellation")
	}
	edit("enable")
	a = auth(one, true)
	if a.lease.Err() != nil {
		t.Fatal("no fresh lease")
	}
	edit("revoke")
	auth(one, false)
	if a.lease.Err() == nil {
		t.Fatal("not revoked")
	}
	if register("one").DeviceID == one.DeviceID {
		t.Fatal("reused id")
	}
	auth(one, false)
	if err := h.EditDevice(one.DeviceID, "disable", "", "", ""); err == nil {
		t.Fatal("stale action")
	}
}

func TestHostMetricsAreEphemeral(t *testing.T) {
	peer := new(wsPeer)
	now := time.Now()
	m := HostMetrics{Cores: 4, MemoryTotal: 1024, Agents: map[string]AgentStats{"codex": {}, "claude": {}, "agy": {}}}
	send := func() { raw, _ := json.Marshal(m); peer.receiveMetrics(now, raw) }
	send()
	sample := peer.metrics.Load()
	if sample == nil || sample.SampleMS != now.UnixMilli() {
		t.Fatal("missing server timestamp")
	}
	m.CPU = 101
	send()
	m.CPU = 5
	m.Agents["agy"] = AgentStats{Version: "/private/path"}
	send()
	if peer.metrics.Load() != sample || offlineMachine(HerdrMachine{Metrics: sample}).Metrics != nil {
		t.Fatal("bad or stale sample")
	}
}
