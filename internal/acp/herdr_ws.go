package acp

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"sync"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// Select once before checking the terminal. A reconnect must never transfer
// a checked input, even to another socket advertising the same machine name.
type terminalClient interface {
	getTerminal(context.Context, string) (herdrTermSnap, error)
	readTerminal(context.Context, string, int) (string, error)
	killTerminal(context.Context, string) error
	labelTerminal(context.Context, string, map[string]string) (herdrTermSnap, error)
	sendTerminal(context.Context, string, string, bool) error
	pasteAndSend(context.Context, string, HerdrInstance, []string, string) error
	sendKeys(context.Context, string, []string) error
	interruptTerminal(context.Context, string) error
}

func (m *Manager) terminalClient(ctx context.Context, address string) (terminalClient, error) {
	if m.isRetired() {
		return nil, errHerdrRetired
	}
	if name, local, remote := strings.Cut(address, "/"); remote {
		p := m.opts.Hub.executionPeer(name)
		if p == nil || !wsLocalAddress.MatchString(local) {
			return nil, errWSOffline
		}
		return &wsTerminal{peer: p}, nil
	}
	return m.herdrClient(ctx)
}

// Herdr v0.1.23 uses a base-30 suffix. Never accept names, nested addresses,
// or aliases that could resolve to a different terminal.
var wsLocalAddress = regexp.MustCompile(`^t[1-9][0-9bcdfghjkmnpqrstvwxyz]{0,7}$`)

func (p *wsPeer) terminals(ctx context.Context) ([]herdrTermSnap, error) {
	raw, err := p.call(ctx, "herdr.status", struct{}{})
	if err != nil {
		return nil, err
	}
	var list herdrListResult
	if err = json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	out := make([]herdrTermSnap, 0, len(list.Terminals))
	for _, t := range list.Terminals {
		if wsLocalAddress.MatchString(t.Address) {
			t.Address = p.machine.Name + "/" + t.Address
			out = append(out, t)
		}
	}
	return out, nil
}

type wsRoster struct {
	peers []*wsPeer
	lists [][]herdrTermSnap
	wg    sync.WaitGroup
}

// Query all connected clients concurrently with the local core.
func (h *WSHub) collect(ctx context.Context) *wsRoster {
	r := &wsRoster{peers: h.executionPeers()}
	r.lists = make([][]herdrTermSnap, len(r.peers))
	for i, p := range r.peers {
		r.wg.Go(func() {
			read, cancel := context.WithTimeout(ctx, 4*time.Second)
			defer cancel()
			r.lists[i], _ = p.terminals(read)
		})
	}
	return r
}

func (r *wsRoster) merge(list herdrListResult) herdrListResult {
	r.wg.Wait()
	for i, p := range r.peers {
		list.Terminals = append(list.Terminals, r.lists[i]...)
		list.Machines = append(list.Machines, herdrMachineWire{Name: p.machine.Name, State: "connected"})
	}
	return list
}

func (m *Manager) allTerminals(ctx context.Context) (herdrListResult, error) {
	roster := m.opts.Hub.collect(ctx)
	var list herdrListResult
	c, err := m.herdrClient(ctx)
	if err == nil {
		list, err = c.listTerminals(ctx)
	}
	if len(roster.peers) == 0 || m.isRetired() {
		return list, err
	}
	return roster.merge(list), nil
}

type wsTerminal struct {
	peer    *wsPeer
	checked *herdrTermSnap
}

func (c *wsTerminal) getTerminal(ctx context.Context, address string) (herdrTermSnap, error) {
	list, err := c.peer.terminals(ctx)
	if err != nil {
		return herdrTermSnap{}, err
	}
	for _, t := range list {
		if t.Address == address {
			c.checked = &t
			return t, nil
		}
	}
	return herdrTermSnap{}, status.Error(codes.NotFound, "terminal not found")
}

func (c *wsTerminal) params(address string, params map[string]any) (map[string]any, error) {
	if c.peer == nil {
		return nil, errWSOffline
	}
	name, local, ok := strings.Cut(address, "/")
	if !ok || name != c.peer.machine.Name || !wsLocalAddress.MatchString(local) {
		return nil, errInboxChanged
	}
	if params == nil {
		params = map[string]any{}
	}
	params["terminal"] = local
	if t := c.checked; t != nil {
		if t.Address != address {
			return nil, errInboxChanged
		}
		params["pid"], params["created_ms"] = t.PID, t.CreatedMS
		params["turn"], params["status"] = t.Turn, t.Status
	}
	return params, nil
}

func (c *wsTerminal) do(ctx context.Context, method, address string, args map[string]any, out any) error {
	params, err := c.params(address, args)
	if err != nil {
		return err
	}
	raw, err := c.peer.call(ctx, "herdr."+method, params)
	if err != nil || out == nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

func (c *wsTerminal) send(ctx context.Context, address, text string, allowBlocked bool) (uint64, error) {
	var reply struct {
		Accepted *bool  `json:"accepted"`
		Turn     uint64 `json:"turn"`
	}
	err := c.do(ctx, "send", address, map[string]any{"text": text, "allow_blocked": allowBlocked}, &reply)
	if err == nil && reply.Accepted != nil && !*reply.Accepted {
		err = errors.New("终端未接受消息")
	}
	return reply.Turn, err
}

func (c *wsTerminal) sendTerminal(ctx context.Context, address, text string, allowBlocked bool) error {
	_, err := c.send(ctx, address, text, allowBlocked)
	return err
}
func (c *wsTerminal) pasteAndSend(ctx context.Context, address string, _ HerdrInstance, paths []string, text string) error {
	pasteCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	params, err := c.params(address, map[string]any{"control": true, "cols": 0, "rows": 0, "history": 0})
	if err != nil {
		return err
	}
	id, chunks, stop, err := c.peer.openStream(pasteCtx, "herdr.attach", params)
	if err != nil {
		return err
	}
	defer stop()
	var initial HerdrFrame
	select {
	case <-pasteCtx.Done():
		return pasteCtx.Err()
	case raw, ok := <-chunks:
		if !ok || json.Unmarshal(raw, &initial) != nil || !wsSize(initial) {
			return errInboxChanged
		}
		if !initial.CanControl {
			return errors.New("terminal not controllable")
		}
	}
	writer := &wsInput{peer: c.peer, id: id}
	return writeBracketedImagesAndText(pasteCtx, writer.WriteData, paths, text)
}
func (c *wsTerminal) sendKeys(ctx context.Context, address string, keys []string) error {
	return c.do(ctx, "keys", address, map[string]any{"keys": keys}, nil)
}
func (c *wsTerminal) interruptTerminal(ctx context.Context, address string) error {
	return c.do(ctx, "interrupt", address, nil, nil)
}
func (c *wsTerminal) killTerminal(ctx context.Context, address string) error {
	return c.do(ctx, "kill", address, nil, nil)
}
func (c *wsTerminal) readTerminal(ctx context.Context, address string, lines int) (string, error) {
	var out struct {
		Text string `json:"text"`
	}
	err := c.do(ctx, "read", address, map[string]any{"lines": lines}, &out)
	return out.Text, err
}
func (c *wsTerminal) labelTerminal(ctx context.Context, address string, labels map[string]string) (herdrTermSnap, error) {
	var t herdrTermSnap
	err := c.do(ctx, "label", address, map[string]any{"labels": labels}, &t)
	if err == nil && c.peer.machine.Name+"/"+t.Address != address {
		return herdrTermSnap{}, errInboxChanged
	}
	t.Address = address
	return t, err
}

func (p *wsPeer) spawn(ctx context.Context, params map[string]any) (herdrTermSnap, error) {
	var t herdrTermSnap
	raw, err := p.call(ctx, "herdr.spawn", params)
	if err != nil {
		return t, err
	}
	if json.Unmarshal(raw, &t) != nil || !wsLocalAddress.MatchString(t.Address) {
		return herdrTermSnap{}, errors.New("invalid hostd spawn response")
	}
	t.Address = p.machine.Name + "/" + t.Address
	return t, nil
}

const (
	wsStreamChunkBuffer  = 512
	herdrObserverBuffer  = 256
	herdrQueueMaxBytes   = 4 << 20
	herdrQueueMaxResizes = 64
	herdrCoalesceChunk   = 64 << 10
	herdrReadCoalesceMax = 128 << 10
)

type herdrQueuedItem struct {
	data   []byte
	resize *HerdrFrame
}

// herdrFrameQueue coalesces bursts of small PTY chunks into contiguous byte
// slices while preserving FIFO order relative to resize frames and bounding
// memory if a viewer genuinely stalls.
type herdrFrameQueue struct {
	mu      sync.Mutex
	items   []herdrQueuedItem
	bytes   int
	resizes int
	closed  bool
	err     error
	notify  chan struct{}
}

func newHerdrFrameQueue() *herdrFrameQueue {
	return &herdrFrameQueue{notify: make(chan struct{}, 1)}
}

func (q *herdrFrameQueue) signal() {
	select {
	case q.notify <- struct{}{}:
	default:
	}
}

func (q *herdrFrameQueue) pushData(data []byte) bool {
	if len(data) == 0 {
		return true
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.closed {
		return false
	}
	if q.bytes+len(data) > herdrQueueMaxBytes {
		q.items = nil
		q.bytes = 0
		q.resizes = 0
		q.err = errors.New("Herdr 终端输出积压，请重新接入")
		q.closed = true
		q.signal()
		return false
	}
	for len(data) > 0 {
		if n := len(q.items); n > 0 && q.items[n-1].resize == nil && len(q.items[n-1].data) < herdrCoalesceChunk {
			space := herdrCoalesceChunk - len(q.items[n-1].data)
			take := min(space, len(data))
			q.items[n-1].data = append(q.items[n-1].data, data[:take]...)
			q.bytes += take
			data = data[take:]
			continue
		}
		take := min(herdrCoalesceChunk, len(data))
		cp := make([]byte, take)
		copy(cp, data[:take])
		q.items = append(q.items, herdrQueuedItem{data: cp})
		q.bytes += take
		data = data[take:]
	}
	q.signal()
	return true
}

func (q *herdrFrameQueue) pushResize(frame HerdrFrame) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.closed {
		return false
	}
	if n := len(q.items); n > 0 && q.items[n-1].resize != nil {
		f := frame
		q.items[n-1].resize = &f
		q.signal()
		return true
	}
	if q.resizes >= herdrQueueMaxResizes {
		q.items = nil
		q.bytes = 0
		q.resizes = 0
		q.err = errors.New("Herdr 终端输出积压，请重新接入")
		q.closed = true
		q.signal()
		return false
	}
	f := frame
	q.items = append(q.items, herdrQueuedItem{resize: &f})
	q.resizes++
	q.signal()
	return true
}

func (q *herdrFrameQueue) close(err error) {
	q.mu.Lock()
	if err != nil && q.err == nil {
		q.err = err
	}
	q.closed = true
	q.signal()
	q.mu.Unlock()
}

func (q *herdrFrameQueue) pop() (frame HerdrFrame, ok bool, done bool, err error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if len(q.items) == 0 {
		if q.closed {
			return HerdrFrame{}, false, true, q.err
		}
		return HerdrFrame{}, false, false, nil
	}
	head := &q.items[0]
	if head.resize != nil {
		f := *head.resize
		q.items[0] = herdrQueuedItem{}
		q.items = q.items[1:]
		if len(q.items) == 0 {
			q.items = nil
		}
		q.resizes--
		return f, true, false, nil
	}
	n := min(len(head.data), herdrCoalesceChunk)
	chunk := make([]byte, n)
	copy(chunk, head.data[:n])
	if n == len(head.data) {
		q.items[0] = herdrQueuedItem{}
		q.items = q.items[1:]
		if len(q.items) == 0 {
			q.items = nil
		}
	} else {
		head.data = head.data[n:]
	}
	q.bytes -= n
	return HerdrFrame{Data: base64.StdEncoding.EncodeToString(chunk)}, true, false, nil
}

func (q *herdrFrameQueue) streamErr() error {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.err
}

// The first chunk is the size from the actual attachment. The
// daemon checks its PID and creation time before releasing any bytes.
func (c *wsTerminal) watch(ctx, opening context.Context, address string, w *herdrObserver, size *herdrSize) (<-chan HerdrFrame, error) {
	frames, _, err := c.watchWithErr(ctx, opening, address, w, size)
	return frames, err
}

func (c *wsTerminal) watchWithErr(ctx, opening context.Context, address string, w *herdrObserver, size *herdrSize) (<-chan HerdrFrame, func() error, error) {
	args := map[string]any{"history": 300}
	if size != nil {
		args["control"], args["cols"], args["rows"] = true, size.Cols, size.Rows
	}
	params, err := c.params(address, args)
	if err != nil {
		return nil, nil, err
	}
	id, chunks, cancel, err := c.peer.openStream(ctx, "herdr.attach", params)
	if err != nil {
		return nil, nil, err
	}
	var initial HerdrFrame
	select {
	case <-opening.Done():
		cancel()
		return nil, nil, opening.Err()
	case raw, ok := <-chunks:
		if !ok || json.Unmarshal(raw, &initial) != nil || !wsSize(initial) {
			cancel()
			return nil, nil, errInboxChanged
		}
	}
	frames := make(chan HerdrFrame, 32)
	if size != nil {
		if !initial.CanControl {
			cancel()
			return nil, nil, errors.New("当前终端无法接管")
		}
		w.mu.Lock()
		w.control = true
		w.stream = &wsInput{peer: c.peer, id: id}
		w.mu.Unlock()
	}
	frames <- HerdrFrame{Cols: initial.Cols, Rows: initial.Rows, CanControl: w != nil && initial.CanControl}
	q := newHerdrFrameQueue()
	go func() {
		defer cancel()
		defer q.close(nil)
		for raw := range chunks {
			var f HerdrFrame
			if json.Unmarshal(raw, &f) != nil {
				return
			}
			if f.Data != "" {
				decoded, err := base64.StdEncoding.DecodeString(f.Data)
				if err != nil {
					return
				}
				if !q.pushData(decoded) {
					return
				}
			} else if wsSize(f) {
				if !q.pushResize(HerdrFrame{Cols: f.Cols, Rows: f.Rows, CanControl: w != nil && initial.CanControl}) {
					return
				}
			} else {
				return
			}
		}
	}()
	go func() {
		defer close(frames)
		defer cancel()
		for {
			for {
				frame, ok, done, _ := q.pop()
				if ok {
					select {
					case frames <- frame:
					case <-ctx.Done():
						return
					}
					continue
				}
				if done {
					return
				}
				break
			}
			select {
			case <-q.notify:
			case <-ctx.Done():
				return
			}
		}
	}()
	return frames, q.streamErr, nil
}

func wsSize(f HerdrFrame) bool { return f.Cols > 0 && f.Cols <= 1000 && f.Rows > 0 && f.Rows <= 1000 }

// A timed-out launch may have succeeded. Only reap this dispatch on
// the connection it was sent to, never a replacement with the same name.
func (p *wsPeer) cleanupDispatch(name, dispatch string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for {
		list, err := p.terminals(ctx)
		if err != nil {
			return err
		}
		for _, t := range list {
			if t.Name == name && dispatch != "" && t.Labels["wuwei_dispatch"] == dispatch && t.State == "live" {
				return (&wsTerminal{peer: p, checked: &t}).killTerminal(ctx, t.Address)
			}
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(150 * time.Millisecond):
		}
	}
}

type wsInput struct {
	peer *wsPeer
	id   uint64
}

func (st *wsInput) write(frame HerdrFrame) error {
	raw, err := json.Marshal(frame)
	if err != nil {
		return err
	}
	st.peer.mu.Lock()
	defer st.peer.mu.Unlock()
	if st.peer.pending[st.id] == nil {
		return errWSOffline
	}
	return st.peer.enqueue(WSFrame{Type: "stream_input", ID: st.id, Data: raw})
}

func (st *wsInput) Resize(cols, rows uint16) error {
	return st.write(HerdrFrame{Cols: int(cols), Rows: int(rows)})
}

func (st *wsInput) WriteData(data []byte) error {
	return st.write(HerdrFrame{Data: base64.StdEncoding.EncodeToString(data)})
}
