package acp

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"sync"

	"google.golang.org/protobuf/proto"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

const (
	wsEventV2      = "host.event.v2"
	wsEventHistory = 512
)

var (
	wsEventStream   = regexp.MustCompile(`^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$`)
	errInvalidEvent = errors.New("invalid hostd event")
)

type eventEnvelope struct {
	Stream string `json:"stream"`
	Seq    uint64 `json:"seq"`
	Event  string `json:"event"`
}

// The hub assigns a monotonic cursor across daemon restarts. Only the socket
// that supplied an event may attribute it to a machine.
type wsEvents struct {
	wsEventStore
	next        uint64
	mu          sync.Mutex
	recent      []*hostv2.HostEvent
	subscribers map[chan *hostv2.HostEvent]struct{}
}

// Keep disk waits off the socket reader, including when other devices are
// backlogged. Store failures withhold the ack without stopping diagnostics.
func (h *WSHub) eventLoop(p *wsPeer, deliveries <-chan json.RawMessage, changed func()) {
	for {
		select {
		case <-p.ctx.Done():
			return
		case data := <-deliveries:
			added, err := h.receiveEvent(p, data, true)
			if errors.Is(err, errInvalidEvent) || errors.Is(err, errWSOffline) {
				p.stop()
				return
			}
			if changed != nil && (added || err != nil) {
				changed()
			}
		}
	}
}

func (h *WSHub) receiveEvent(p *wsPeer, data json.RawMessage, v2 bool) (bool, error) {
	var in eventEnvelope
	if v2 {
		if json.Unmarshal(data, &in) != nil || !wsEventStream.MatchString(in.Stream) || in.Seq == 0 {
			return false, errInvalidEvent
		}
	} else if len(data) > 256<<10 || json.Unmarshal(data, &in.Event) != nil {
		return false, nil
	}
	wire, err := base64.StdEncoding.DecodeString(in.Event)
	ev := new(hostv2.HostEvent)
	if err != nil || proto.Unmarshal(wire, ev) != nil || !wsLocalAddress.MatchString(ev.AgentId) || v2 && ev.Payload == nil {
		if v2 {
			return false, errInvalidEvent
		}
		return false, nil
	}
	if p.machine.CollectOnly {
		ev = eventMetadata(ev)
	}
	added, err := h.acceptEvent(p, in, ev)
	if err == nil && v2 {
		err = p.enqueue(WSFrame{Type: "event_ack", Stream: in.Stream, Seq: in.Seq})
	}
	return added, err
}

// Serialize cursor assignment and publication across sockets. No peer, hub
// or subscriber lock is held during the transaction.
func (h *WSHub) acceptEvent(p *wsPeer, in eventEnvelope, ev *hostv2.HostEvent) (bool, error) {
	e := &h.events
	e.writer.Lock()
	defer e.writer.Unlock()
	m := p.machine
	if h.peer(m.Name) != p || p.ctx.Err() != nil {
		return false, errWSOffline
	}
	if in.Stream != "" {
		added, err := e.record(p.ctx, m.DeviceID, in, ev, e.next+1)
		if err != nil || !added {
			return false, err
		}
	}
	e.next++
	attributeEvent(ev, m.Name, e.next)
	// A revoke can race with commit. Never publish old data under a newly
	// paired device's routing prefix.
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.registry.devices[m.DeviceID].Name != m.Name {
		return false, errWSOffline
	}
	e.publish(ev)
	return true, nil
}

func attributeEvent(ev *hostv2.HostEvent, name string, seq uint64) {
	ev.Machine, ev.Seq = name, seq
	ev.AgentId = name + "/" + ev.AgentId
	if a := ev.GetLifecycle().GetAgent(); a != nil {
		a.AgentId, a.Address, a.Machine = ev.AgentId, ev.AgentId, ev.Machine
	}
}

func (e *wsEvents) publish(ev *hostv2.HostEvent) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.recent) == wsEventHistory {
		e.recent[0] = nil
		e.recent = e.recent[1:]
	}
	e.recent = append(e.recent, ev)
	for ch := range e.subscribers {
		select {
		case ch <- ev:
		default:
			delete(e.subscribers, ch)
			close(ch)
		}
	}
}

func (h *WSHub) HasEvents() bool {
	if h == nil {
		return false
	}
	h.events.mu.Lock()
	defer h.events.mu.Unlock()
	return len(h.events.recent) != 0
}

func (e *wsEvents) forget(name string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.recent = slices.DeleteFunc(e.recent, func(ev *hostv2.HostEvent) bool { return ev.Machine == name })
}

func (e *wsEvents) list(r *hostv2.ListRecentEventsRequest) []*hostv2.HostEvent {
	e.mu.Lock()
	defer e.mu.Unlock()
	var out []*hostv2.HostEvent
	for _, ev := range e.recent {
		if ev.Seq > r.AfterSeq && (r.AgentId == "" || r.AgentId == ev.AgentId) && (r.Machine == "" || r.Machine == ev.Machine) {
			out = append(out, ev)
		}
	}
	if n := int(r.Limit); n > 0 && len(out) > n {
		return out[len(out)-n:]
	}
	return out
}

// Subscribe registers before releasing the replay lock. The viewer tracks
// this cursor independently from the local hostd sequence.
func (h *WSHub) Subscribe(ctx context.Context, after uint64) <-chan *hostv2.HostEvent {
	e := &h.events
	e.mu.Lock()
	ch := make(chan *hostv2.HostEvent, len(e.recent)+64)
	for _, ev := range e.recent {
		if ev.Seq > after {
			ch <- ev
		}
	}
	if e.subscribers == nil {
		e.subscribers = make(map[chan *hostv2.HostEvent]struct{})
	}
	e.subscribers[ch] = struct{}{}
	e.mu.Unlock()
	context.AfterFunc(ctx, func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		if _, ok := e.subscribers[ch]; ok {
			delete(e.subscribers, ch)
			close(ch)
		}
	})
	return ch
}
