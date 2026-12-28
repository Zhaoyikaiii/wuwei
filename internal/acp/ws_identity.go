package acp

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

// Name is the immutable routing prefix in existing terminal addresses.
// Label, group and notes are only for the server's device directory.
type DeviceProfile struct {
	DeviceID string `json:"device_id"`
	Name     string `json:"name"`
	Label    string `json:"label,omitempty"`
	Group    string `json:"group,omitempty"`
	Note     string `json:"note,omitempty"`
	Disabled bool   `json:"disabled"`
	PairedMS int64  `json:"paired_ms"`
}

type PairCode struct {
	Name      string `json:"name"`
	Code      string `json:"code"`
	ExpiresMS int64  `json:"expires_ms"`
}

type deviceKey struct {
	DeviceProfile
	Digest string `json:"digest"`
	// Every socket (including signed downloads) shares this generation.
	lease  context.Context
	cancel context.CancelFunc
}

type deviceRegistry struct {
	path    string
	failed  bool
	devices map[string]deviceKey
	codes   map[string]PairCode
}

func (d *deviceRegistry) load(dir string) {
	d.devices = make(map[string]deviceKey)
	d.codes = make(map[string]PairCode)
	if dir == "" {
		return
	}
	d.path = filepath.Join(dir, "hostd-identities.json")
	fi, err := os.Lstat(d.path)
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	d.failed = true
	if err != nil || !fi.Mode().IsRegular() {
		return
	}
	raw, err := os.ReadFile(d.path)
	var keys map[string]deviceKey
	if err != nil || json.Unmarshal(raw, &keys) != nil || keys == nil {
		return
	}
	names := map[string]bool{}
	for id, k := range keys {
		digest, err := hex.DecodeString(k.Digest)
		if err != nil || len(digest) != sha256.Size || id == "" || k.DeviceID != id || !validMachineName(k.Name) || names[k.Name] || k.PairedMS <= 0 {
			return
		}
		names[k.Name] = true
	}
	for id, k := range keys {
		if !k.Disabled {
			k.lease, k.cancel = context.WithCancel(context.Background())
		}
		keys[id] = k
	}
	d.devices = keys
	d.failed = false
}

func (d *deviceRegistry) save(keys map[string]deviceKey) error {
	if d.failed || d.path == "" || writePrivateJSON(d.path, keys) != nil {
		return errors.New("无法保存设备授权")
	}
	d.devices = keys
	return nil
}

func (d *deviceRegistry) list() []DeviceProfile {
	profiles := make([]DeviceProfile, 0, len(d.devices))
	for _, k := range d.devices {
		profiles = append(profiles, k.DeviceProfile)
	}
	slices.SortFunc(profiles, func(a, b DeviceProfile) int { return strings.Compare(a.Name, b.Name) })
	return profiles
}

// Codes are short-lived, never checkpointed and superseded by a new code
// for the same name. Only a successful WS upgrade can redeem a code.
func (h *WSHub) NewPairCode(name string) (PairCode, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := &h.registry
	if d.failed || d.path == "" {
		return PairCode{}, errors.New("设备授权文件不可用")
	}
	if !validMachineName(name) {
		return PairCode{}, errors.New("无效的机器名")
	}
	for _, k := range d.devices {
		if k.Name == name {
			return PairCode{}, errors.New("该机器名已配对")
		}
	}
	now := time.Now()
	for code, p := range d.codes {
		if p.ExpiresMS <= now.UnixMilli() || p.Name == name {
			delete(d.codes, code)
		}
	}
	if len(d.codes) >= 64 {
		return PairCode{}, errors.New("待配对设备过多，请稍后重试")
	}
	p := PairCode{Name: name, Code: rand.Text(), ExpiresMS: now.Add(5 * time.Minute).UnixMilli()}
	d.codes[p.Code] = p
	return p, nil
}

type pairedDevice struct {
	Type       string `json:"type"`
	Version    int    `json:"version"`
	DeviceID   string `json:"device_id"`
	Name       string `json:"name"`
	Credential string `json:"credential"`
}

func credentialDigest(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func (h *WSHub) redeem(code string) (pairedDevice, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := &h.registry
	p, ok := d.codes[code]
	delete(d.codes, code)
	now := time.Now().UnixMilli()
	if !ok || p.ExpiresMS <= now {
		return pairedDevice{}, ErrDeviceChanged
	}
	id := rand.Text()
	credential := id + "." + rand.Text() + rand.Text()
	k := deviceKey{DeviceProfile: DeviceProfile{DeviceID: id, Name: p.Name, PairedMS: now}, Digest: credentialDigest(credential)}
	k.lease, k.cancel = context.WithCancel(context.Background())
	keys := maps.Clone(d.devices)
	keys[id] = k
	if err := d.save(keys); err != nil {
		k.cancel()
		return pairedDevice{}, err
	}
	return pairedDevice{Type: "paired", Version: wsVersion, Name: p.Name, DeviceID: id, Credential: credential}, nil
}

func (h *WSHub) authorize(header string) (deviceKey, string, bool) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	scheme, value, ok := strings.Cut(header, " ")
	if !ok || value == "" || len(value) > 256 || h.registry.failed {
		return deviceKey{}, "", false
	}
	if scheme == "Pair" {
		p, valid := h.registry.codes[value]
		return deviceKey{}, value, valid && p.ExpiresMS > time.Now().UnixMilli()
	}
	id, _, ok := strings.Cut(value, ".")
	if !ok || scheme != "Bearer" {
		return deviceKey{}, "", false
	}
	k, found := h.registry.devices[id]
	return k, "", found && !k.Disabled && subtle.ConstantTimeCompare([]byte(k.Digest), []byte(credentialDigest(value))) == 1
}

func (h *WSHub) acceptDevice(w http.ResponseWriter, r *http.Request, changed func()) (*websocket.Conn, deviceKey) {
	k, code, ok := h.authorize(r.Header.Get("Authorization"))
	if !ok || len(r.Header.Values("Authorization")) != 1 || r.URL.RawQuery != "" {
		w.Header().Set("WWW-Authenticate", "Bearer")
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return nil, deviceKey{}
	}
	// Keep the WebSocket library’s same-origin check. Local reverse proxies may set Origin to the upstream Host.
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return nil, deviceKey{}
	}
	if code == "" {
		return conn, k
	}
	defer conn.CloseNow()
	if pair, err := h.redeem(code); err == nil {
		ctx, cancel := context.WithTimeout(r.Context(), wsDeadline)
		defer cancel()
		_ = wsjson.Write(ctx, conn, pair)
		if changed != nil {
			changed()
		}
	}
	return nil, deviceKey{}
}

func validProfileText(text string, limit int) bool {
	return utf8.RuneCountInString(text) <= limit && strings.IndexFunc(text, unicode.IsControl) < 0
}

func (h *WSHub) pairedMachine(name string) bool {
	if h == nil || name == "" {
		return false
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, k := range h.registry.devices {
		if k.Name == name {
			return true
		}
	}
	return false
}

func (h *WSHub) EditDevice(id, action, label, group, note string) error {
	h.mu.Lock()
	err := h.editDevice(id, action, label, group, note)
	h.mu.Unlock()
	if err == nil && action == "revoke" {
		h.events.removeDevice(id)
		h.history.removeDevice(id)
	}
	return err
}

func (h *WSHub) editDevice(id, action, label, group, note string) error {
	d := &h.registry
	k, ok := d.devices[id]
	if !ok || id == "" {
		return ErrDeviceChanged
	}
	keys := maps.Clone(d.devices)
	switch action {
	case "profile":
		label, group, note = strings.TrimSpace(label), strings.TrimSpace(group), strings.TrimSpace(note)
		if !validProfileText(label, 64) || !validProfileText(group, 48) || !validProfileText(note, 256) {
			return errors.New("设备名称、分组或备注无效")
		}
		k.Label, k.Group, k.Note = label, group, note
		keys[id] = k
	case "disable":
		if k.Disabled {
			return ErrDeviceChanged
		}
		k.Disabled = true
		keys[id] = k
	case "enable":
		if !k.Disabled {
			return ErrDeviceChanged
		}
		k.Disabled = false
		k.lease, k.cancel = context.WithCancel(context.Background())
		keys[id] = k
	case "revoke":
		delete(keys, id)
	default:
		return ErrDeviceChanged
	}
	if err := d.save(keys); err != nil {
		if action == "enable" {
			k.cancel()
		}
		return err
	}
	if action == "disable" || action == "revoke" {
		if k.cancel != nil {
			k.cancel()
		}
		if p := h.peers[k.Name]; p != nil && p.machine.DeviceID == id {
			delete(h.peers, k.Name)
			h.rememberOffline(p.status())
			p.stop()
		}
		if action == "revoke" {
			h.events.forget(k.Name)
		}
	}
	return nil
}
