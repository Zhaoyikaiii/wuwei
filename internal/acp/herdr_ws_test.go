package acp

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestHerdrFrameQueueCoalescesBurstAndPreservesResizeOrder(t *testing.T) {
	q := newHerdrFrameQueue()
	var wantA, wantB strings.Builder
	for i := range 200 {
		line := fmt.Sprintf("file-%03d.dll\r\n", i)
		wantA.WriteString(line)
		if !q.pushData([]byte(line)) {
			t.Fatalf("pushData failed at %d", i)
		}
	}
	if !q.pushResize(HerdrFrame{Cols: 80, Rows: 24, CanControl: true}) {
		t.Fatal("pushResize 1 failed")
	}
	// Consecutive resize collapses to the latest dimensions.
	if !q.pushResize(HerdrFrame{Cols: 100, Rows: 32, CanControl: true}) {
		t.Fatal("pushResize 2 failed")
	}
	for i := range 100 {
		line := fmt.Sprintf("after-%03d\r\n", i)
		wantB.WriteString(line)
		if !q.pushData([]byte(line)) {
			t.Fatalf("pushData after resize failed at %d", i)
		}
	}
	q.close(nil)

	var gotA, gotB strings.Builder
	var sawResize HerdrFrame
	reads := 0
	for {
		f, ok, done, err := q.pop()
		if err != nil {
			t.Fatalf("unexpected err: %v", err)
		}
		if !ok {
			if !done {
				t.Fatal("expected queue to be done")
			}
			break
		}
		reads++
		if f.Cols > 0 || f.Rows > 0 {
			if sawResize != (HerdrFrame{}) {
				t.Fatalf("expected collapsed resize, got second resize %+v", f)
			}
			sawResize = f
			continue
		}
		raw, err := base64.StdEncoding.DecodeString(f.Data)
		if err != nil {
			t.Fatal(err)
		}
		if sawResize == (HerdrFrame{}) {
			gotA.Write(raw)
		} else {
			gotB.Write(raw)
		}
	}
	if gotA.String() != wantA.String() {
		t.Fatalf("prefix mismatch: got %d bytes want %d", gotA.Len(), wantA.Len())
	}
	if sawResize.Cols != 100 || sawResize.Rows != 32 || !sawResize.CanControl {
		t.Fatalf("unexpected resize frame: %+v", sawResize)
	}
	if gotB.String() != wantB.String() {
		t.Fatalf("suffix mismatch: got %d bytes want %d", gotB.Len(), wantB.Len())
	}
	if reads > 10 {
		t.Fatalf("expected coalesced reads, got %d frames for 300 chunks", reads)
	}
}

func TestHerdrFrameQueueOverflowReportsError(t *testing.T) {
	q := newHerdrFrameQueue()
	block := make([]byte, 512<<10)
	overflowed := false
	for range 16 {
		if !q.pushData(block) {
			overflowed = true
			break
		}
	}
	if !overflowed {
		t.Fatal("expected queue overflow above max bytes")
	}
	_, ok, done, err := q.pop()
	if ok || !done || err == nil {
		t.Fatalf("expected overflow completion error, got ok=%v done=%v err=%v", ok, done, err)
	}
}

func TestHerdrObserverReadCoalescesAndPreservesResizeAndEnd(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	w := &herdrObserver{ctx: ctx, frames: make(chan HerdrFrame, herdrObserverBuffer)}
	for i := range 40 {
		w.frames <- HerdrFrame{Data: base64.StdEncoding.EncodeToString([]byte(fmt.Sprintf("line-%02d\n", i)))}
	}
	w.frames <- HerdrFrame{Cols: 66, Rows: 43, CanControl: true}
	w.frames <- HerdrFrame{Data: base64.StdEncoding.EncodeToString([]byte("prompt> "))}
	close(w.frames)

	f1, err := w.read(ctx)
	if err != nil || f1.Ended {
		t.Fatalf("read 1: %+v %v", f1, err)
	}
	raw1, err := base64.StdEncoding.DecodeString(f1.Data)
	if err != nil {
		t.Fatal(err)
	}
	var want1 strings.Builder
	for i := range 40 {
		fmt.Fprintf(&want1, "line-%02d\n", i)
	}
	if string(raw1) != want1.String() {
		t.Fatalf("read 1 coalesced mismatch: got %d bytes want %d", len(raw1), want1.Len())
	}

	f2, err := w.read(ctx)
	if err != nil || f2.Cols != 66 || f2.Rows != 43 {
		t.Fatalf("read 2 expected resize, got %+v %v", f2, err)
	}

	f3, err := w.read(ctx)
	if err != nil || f3.Ended {
		t.Fatalf("read 3: %+v %v", f3, err)
	}
	raw3, err := base64.StdEncoding.DecodeString(f3.Data)
	if err != nil || string(raw3) != "prompt> " {
		t.Fatalf("read 3 mismatch: %q %v", raw3, err)
	}

	f4, err := w.read(ctx)
	if err != nil || !f4.Ended {
		t.Fatalf("read 4 expected end, got %+v %v", f4, err)
	}
}

func TestWSTerminalWatchSurvivesBurstOutputWithoutDisconnect(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()

	p := &wsPeer{
		machine: HerdrMachine{Name: "windows"},
		ctx:     ctx,
		stop:    cancel,
		queue:   make(chan []byte, 64),
		pending: make(map[uint64]*wsRequest),
	}
	ws := &wsTerminal{peer: p, checked: &herdrTermSnap{Address: "windows/t4g", PID: 48924, CreatedMS: 12345}}
	obs := &herdrObserver{ctx: ctx, frames: make(chan HerdrFrame, herdrObserverBuffer)}

	// Simulate hostd accepting herdr.attach and blasting 300 tiny ConPTY chunks
	// immediately after the initial size frame before the mobile viewer starts reading.
	const chunkCount = 300
	var want strings.Builder
	sentAll := make(chan struct{})
	go func() {
		defer close(sentAll)
		raw := <-p.queue
		var req WSFrame
		if err := json.Unmarshal(raw, &req); err != nil {
			t.Errorf("unmarshal attach req: %v", err)
			return
		}
		initData, _ := json.Marshal(HerdrFrame{Cols: 66, Rows: 43, CanControl: true})
		p.deliver(WSFrame{Type: "stream_chunk", ID: req.ID, Seq: 1, Data: initData})
		for i := range chunkCount {
			text := fmt.Sprintf("la--- 21/12/2026 %04d file-%03d.dll\r\n", i, i)
			want.WriteString(text)
			payload, _ := json.Marshal(HerdrFrame{Data: base64.StdEncoding.EncodeToString([]byte(text))})
			p.deliver(WSFrame{Type: "stream_chunk", ID: req.ID, Seq: uint64(i + 2), Data: payload})
		}
	}()

	size := herdrSize{Cols: 66, Rows: 43}
	frames, watchErr, err := ws.watchWithErr(ctx, ctx, "windows/t4g", obs, &size)
	if err != nil {
		t.Fatalf("watchWithErr: %v", err)
	}
	<-sentAll

	// Forward frames into observer just like observeHerdr does, simulating a slow
	// mobile viewer that only begins reading after the entire burst has arrived.
	go func() {
		defer close(obs.frames)
		for f := range frames {
			select {
			case obs.frames <- f:
			case <-ctx.Done():
				return
			}
		}
		if err := watchErr(); err != nil {
			obs.err = err
		}
	}()

	first, err := obs.read(ctx)
	if err != nil || first.Cols != 66 || first.Rows != 43 || !first.CanControl {
		t.Fatalf("initial frame: %+v %v", first, err)
	}

	var got strings.Builder
	polls := 0
	for got.Len() < want.Len() {
		f, err := obs.read(ctx)
		if err != nil || f.Ended {
			t.Fatalf("disconnected early after %d/%d bytes (polls=%d): frame=%+v err=%v", got.Len(), want.Len(), polls, f, err)
		}
		if f.Data == "" {
			continue
		}
		polls++
		raw, err := base64.StdEncoding.DecodeString(f.Data)
		if err != nil {
			t.Fatal(err)
		}
		got.Write(raw)
	}
	if got.String() != want.String() {
		t.Fatalf("output mismatch: got %d bytes want %d", got.Len(), want.Len())
	}
	if polls >= chunkCount/2 {
		t.Fatalf("expected coalesced HTTP reads, took %d polls for %d chunks", polls, chunkCount)
	}
	// Stream must still be alive (not cancelled/disconnected) after the burst!
	select {
	case raw := <-p.queue:
		t.Fatalf("unexpected outbound frame (stream cancelled?): %s", raw)
	case <-time.After(30 * time.Millisecond):
	}
}
