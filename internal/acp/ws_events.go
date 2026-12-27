package acp

import (
	"context"
	"encoding/json"
	"sync"

	"google.golang.org/protobuf/proto"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

// The hub assigns a monotonic cursor across daemon restarts. Only the socket
// that supplied an event may attribute it to a machine.
type wsEvents struct {
	mu          sync.Mutex
	next        uint64
	recent      []*hostv2.HostEvent
	subscribers map[chan *hostv2.HostEvent]struct{}
}

func (e *wsEvents) publish(p *wsPeer, raw json.RawMessage) {
	var wire []byte
	ev := new(hostv2.HostEvent)
	if len(raw) > 256<<10 || json.Unmarshal(raw, &wire) != nil || proto.Unmarshal(wire, ev) != nil || !wsLocalAddress.MatchString(ev.AgentId) {
		return
	}
	ev.Machine = p.machine.Name
	ev.AgentId = ev.Machine + "/" + ev.AgentId
	if a := ev.GetLifecycle().GetAgent(); a != nil {
		a.AgentId, a.Address, a.Machine = ev.AgentId, ev.AgentId, ev.Machine
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.next++
	ev.Seq = e.next
	if len(e.recent) == 512 {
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
