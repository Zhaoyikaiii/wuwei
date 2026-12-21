package wuwei

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const workspaceGrantsFile = "workspace-grants.json"

type persistedWorkspaceGrant struct {
	Token     string `json:"token"`
	Root      string `json:"root"`
	Group     string `json:"group"`
	Access    string `json:"access,omitempty"`
	Address   string `json:"address,omitempty"`
	CreatedAt string `json:"created_at,omitempty"`
}

type workspaceGrantStore struct {
	mu       sync.Mutex
	modTime  time.Time
	size     int64
	loaded   bool
	byToken  map[string]persistedWorkspaceGrant
	handlers map[string]*shellGrant
}

var workspaceGrantFileMu sync.Mutex

func vaultHash(root string) string {
	if root == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(rootKey(root)))
	return hex.EncodeToString(sum[:8])
}

func (h *libraryHost) workspaceStateDir() string {
	if h.stateDir != "" {
		return h.stateDir
	}
	return h.data
}

func readPersistedGrants(dir string) (map[string]persistedWorkspaceGrant, error) {
	if dir == "" {
		return map[string]persistedWorkspaceGrant{}, nil
	}
	raw, err := os.ReadFile(filepath.Join(dir, workspaceGrantsFile))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return map[string]persistedWorkspaceGrant{}, nil
		}
		return nil, err
	}
	var grants map[string]persistedWorkspaceGrant
	if err := json.Unmarshal(raw, &grants); err != nil || grants == nil {
		return map[string]persistedWorkspaceGrant{}, nil
	}
	return grants, nil
}

func updatePersistedGrants(dir string, mutate func(map[string]persistedWorkspaceGrant)) error {
	if dir == "" {
		return nil
	}
	workspaceGrantFileMu.Lock()
	defer workspaceGrantFileMu.Unlock()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	grants, err := readPersistedGrants(dir)
	if err != nil {
		return err
	}
	mutate(grants)
	data, err := json.Marshal(grants)
	if err != nil {
		return err
	}
	full := filepath.Join(dir, workspaceGrantsFile)
	tmp := full + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	if err := os.Rename(tmp, full); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func (h *libraryHost) savePersistedGrant(g persistedWorkspaceGrant) {
	dir := h.workspaceStateDir()
	if dir == "" || g.Token == "" {
		return
	}
	_ = updatePersistedGrants(dir, func(grants map[string]persistedWorkspaceGrant) {
		if g.Address != "" {
			for tok, existing := range grants {
				if tok != g.Token && existing.Address == g.Address {
					delete(grants, tok)
				}
			}
		}
		grants[g.Token] = g
	})
}

func (h *libraryHost) deletePersistedGrant(token string) {
	dir := h.workspaceStateDir()
	if dir == "" || token == "" {
		return
	}
	_ = updatePersistedGrants(dir, func(grants map[string]persistedWorkspaceGrant) {
		delete(grants, token)
	})
}

func (h *libraryHost) deletePersistedGrantsByAddress(address string) {
	dir := h.workspaceStateDir()
	if dir == "" || address == "" {
		return
	}
	_ = updatePersistedGrants(dir, func(grants map[string]persistedWorkspaceGrant) {
		for tok, existing := range grants {
			if existing.Address == address {
				delete(grants, tok)
			}
		}
	})
}

func (h *libraryHost) prunePersistedGrantsForRoot(root string, validGroups map[string]WorkspaceGroupSnapshot) {
	dir := h.workspaceStateDir()
	if dir == "" || root == "" {
		return
	}
	_ = updatePersistedGrants(dir, func(grants map[string]persistedWorkspaceGrant) {
		for tok, existing := range grants {
			if !sameRoot(existing.Root, root) {
				continue
			}
			if _, ok := validGroups[existing.Group]; !ok {
				delete(grants, tok)
			}
		}
	})
}

func (h *libraryHost) lookupPersistedGrant(a *application, token string) *shellGrant {
	dir := h.workspaceStateDir()
	if dir == "" || a == nil || token == "" {
		return nil
	}
	s := &h.persistedGrants
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked(dir)
	rec, ok := s.byToken[token]
	if !ok || !sameRoot(rec.Root, a.root) || rec.Access == "off" {
		if old := s.handlers[token]; old != nil {
			old.cancel()
			delete(s.handlers, token)
		}
		return nil
	}
	if existing := s.handlers[token]; existing != nil && existing.app == a && existing.ctx.Err() == nil && existing.group == rec.Group && existing.access == rec.Access {
		if rec.Address != "" && existing.address == "" {
			existing.address = rec.Address
		}
		return existing
	}
	if old := s.handlers[token]; old != nil {
		old.cancel()
	}
	ctx, cancel := context.WithCancel(a.ctx)
	ready := make(chan struct{})
	close(ready)
	g := &shellGrant{
		app:       a,
		host:      h,
		group:     rec.Group,
		token:     rec.Token,
		access:    rec.Access,
		address:   rec.Address,
		persisted: true,
		ctx:       ctx,
		cancel:    cancel,
		ready:     ready,
	}
	g.handler = mcp.NewStreamableHTTPHandler(func(r *http.Request) *mcp.Server { return g.server(r.Context()) }, &mcp.StreamableHTTPOptions{SessionTimeout: 2 * time.Hour, JSONResponse: true})
	if s.handlers == nil {
		s.handlers = make(map[string]*shellGrant)
	}
	s.handlers[token] = g
	return g
}

func (s *workspaceGrantStore) reloadLocked(dir string) {
	info, err := os.Stat(filepath.Join(dir, workspaceGrantsFile))
	if err != nil {
		if s.loaded {
			for tok, g := range s.handlers {
				g.cancel()
				delete(s.handlers, tok)
			}
			s.byToken = nil
			s.loaded = false
		}
		return
	}
	if s.loaded && info.ModTime().Equal(s.modTime) && info.Size() == s.size {
		return
	}
	grants, err := readPersistedGrants(dir)
	if err != nil {
		return
	}
	s.byToken = grants
	s.modTime = info.ModTime()
	s.size = info.Size()
	s.loaded = true
	for tok, g := range s.handlers {
		rec, ok := grants[tok]
		if !ok || rec.Access == "off" || rec.Group != g.group || rec.Access != g.access {
			g.cancel()
			delete(s.handlers, tok)
		}
	}
}

func (h *libraryHost) syncPersistedGrantsLocked() {
	dir := h.workspaceStateDir()
	if dir == "" {
		return
	}
	s := &h.persistedGrants
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked(dir)
}

func (h *libraryHost) watchWorkspaceStateDir(ctx context.Context) {
	dir := h.workspaceStateDir()
	if dir == "" {
		return
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return
	}
	watcher, err := fsnotify.NewWatcher()
	if err != nil {
		return
	}
	if err := watcher.Add(dir); err != nil {
		_ = watcher.Close()
		return
	}
	go func() {
		defer watcher.Close()
		for {
			select {
			case <-ctx.Done():
				return
			case ev, ok := <-watcher.Events:
				if !ok {
					return
				}
				base := filepath.Base(ev.Name)
				if base == desktopStateFile || base == workspaceGrantsFile {
					h.syncPersistedGrantsLocked()
					if a, err := h.activeApp(); err == nil {
						a.workspace.signal()
					}
				}
			case _, ok := <-watcher.Errors:
				if !ok {
					return
				}
			}
		}
	}()
}
