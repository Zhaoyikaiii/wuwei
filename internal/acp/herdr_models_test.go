package acp

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestHerdrModelsCacheAndForceRefresh(t *testing.T) {
	bin, _ := setupHerdrTestEnv(t, t.TempDir())
	cacheDir := t.TempDir()
	m := NewManager(Options{
		HerdrOnly:     true,
		ModelCacheDir: cacheDir,
		Config: func() Config {
			return Config{Providers: map[string]ProviderConfig{
				"herdr:agy": {Command: bin},
			}}
		},
	})
	defer m.CloseAll()

	var calls atomic.Int32
	installHerdrTestResponder(m, bin, func(_ string, _ json.RawMessage) (any, error) {
		n := calls.Add(1)
		raw := "gemini-4-neon-high\tGemini Neon (High)\n"
		if n > 1 {
			raw += "claude-opus-5-5-high\tClaude Opus 5.5 (High)\n"
		}
		return map[string]any{"code": 0, "stdout": []byte(raw)}, nil
	})

	// First fetch runs CLI once and populates L1 + L2 cache.
	got1, err := m.HerdrModels(t.Context(), "herdr:agy")
	if err != nil || len(got1) != 1 || got1[0].ID != "gemini-4-neon-high" {
		t.Fatalf("first fetch: %v, %v", got1, err)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected 1 CLI call, got %d", calls.Load())
	}

	// Second fetch hits L1 memory cache without calling CLI again.
	got2, err := m.HerdrModels(t.Context(), "herdr:agy")
	if err != nil || !slices.Equal(got2, got1) {
		t.Fatalf("cached fetch: %v, %v", got2, err)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected cache hit with 1 total call, got %d", calls.Load())
	}

	// Providers() immediately surfaces the warmed models inline.
	var found *ProviderInfo
	for _, p := range m.Providers() {
		if p.ID == "herdr:agy" {
			cp := p
			found = &cp
			break
		}
	}
	if found == nil || !slices.Equal(found.Models, got1) || found.ModelsSyncedAt == 0 {
		t.Fatalf("providers missing inline models: %+v", found)
	}

	// Force refresh bypasses TTL and picks up the new model.
	got3, err := m.RefreshHerdrModels(t.Context(), "herdr:agy")
	if err != nil || len(got3) != 2 || got3[1].ID != "claude-opus-5-5-high" {
		t.Fatalf("force refresh: %v, %v", got3, err)
	}
	if calls.Load() != 2 {
		t.Fatalf("expected 2 CLI calls after refresh, got %d", calls.Load())
	}

	// A restarted Manager hydrates L2 disk snapshot immediately on Providers() before any CLI call.
	m2 := NewManager(Options{
		HerdrOnly:     true,
		ModelCacheDir: cacheDir,
		Config: func() Config {
			return Config{Providers: map[string]ProviderConfig{
				"herdr:agy": {Command: bin},
			}}
		},
	})
	defer m2.CloseAll()
	var hydrated *ProviderInfo
	for _, p := range m2.Providers() {
		if p.ID == "herdr:agy" {
			cp := p
			hydrated = &cp
			break
		}
	}
	if hydrated == nil || !slices.Equal(hydrated.Models, got3) {
		t.Fatalf("disk snapshot not hydrated into Providers(): %+v", hydrated)
	}
}

func TestHerdrModelsSingleflightAndWarmup(t *testing.T) {
	bin, _ := setupHerdrTestEnv(t, t.TempDir())
	cacheDir := t.TempDir()
	m := NewManager(Options{
		HerdrOnly:     true,
		ModelCacheDir: cacheDir,
		Config: func() Config {
			return Config{Providers: map[string]ProviderConfig{
				"herdr:agy": {Command: bin},
			}}
		},
	})
	defer m.CloseAll()

	var calls atomic.Int32
	release := make(chan struct{})
	entered := make(chan struct{}, 1)
	installHerdrTestResponder(m, bin, func(_ string, _ json.RawMessage) (any, error) {
		calls.Add(1)
		select {
		case entered <- struct{}{}:
		default:
		}
		<-release
		return map[string]any{"code": 0, "stdout": []byte("m1\tModel One\n")}, nil
	})

	var wg sync.WaitGroup
	results := make([][]ModelChoice, 4)
	errs := make([]error, 4)
	for i := range 4 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			results[idx], errs[idx] = m.HerdrModels(t.Context(), "herdr:agy")
		}(i)
	}
	<-entered
	time.Sleep(25 * time.Millisecond)
	close(release)
	wg.Wait()

	if calls.Load() != 1 {
		t.Fatalf("expected singleflight to dedup 4 concurrent fetches to 1, got %d", calls.Load())
	}
	for i := range 4 {
		if errs[i] != nil || len(results[i]) != 1 || results[i][0].ID != "m1" {
			t.Fatalf("caller %d failed: %v, %v", i, results[i], errs[i])
		}
	}
}

func TestHerdrModelsCodexLocalCacheFastPath(t *testing.T) {
	codexHome := t.TempDir()
	t.Setenv("CODEX_HOME", codexHome)
	payload := `{"models":[{"slug":"gpt-6.3-astra","display_name":"GPT-6.3-Astra","visibility":"list"},{"slug":"hidden-one","visibility":"hide"}]}`
	if err := os.WriteFile(filepath.Join(codexHome, "models_cache.json"), []byte(payload), 0600); err != nil {
		t.Fatal(err)
	}
	models, mtime, ok := readCodexModelsCache()
	if !ok || mtime == 0 || !slices.Equal(models, []ModelChoice{{ID: "gpt-6.3-astra", Name: "GPT-6.3-Astra"}}) {
		t.Fatalf("codex cache fast path: ok=%v mtime=%d models=%v", ok, mtime, models)
	}
}

func TestHerdrModelsForRemoteMachine(t *testing.T) {
	var hub WSHub
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	p := &wsPeer{
		machine:       HerdrMachine{Name: "workspace", State: "connected"},
		canListModels: true,
		ctx:           ctx,
		stop:          cancel,
		queue:         make(chan []byte, 16),
		pending:       make(map[uint64]*wsRequest),
	}
	legacy := &wsPeer{
		machine:       HerdrMachine{Name: "oldbox", State: "connected"},
		canListModels: false,
		ctx:           ctx,
		stop:          cancel,
		queue:         make(chan []byte, 4),
		pending:       make(map[uint64]*wsRequest),
	}
	hub.peers = map[string]*wsPeer{"workspace": p, "oldbox": legacy}

	var calls atomic.Int32
	go func() {
		for raw := range p.queue {
			var req WSFrame
			if json.Unmarshal(raw, &req) != nil || req.Method != "host.models" {
				continue
			}
			n := calls.Add(1)
			payload := `{"models":[{"id":"gpt-6.3-astra","name":"GPT-6.3-Astra"}],"source":"codex_cache"}`
			if n > 1 {
				payload = `{"models":[{"id":"gpt-6.3-astra","name":"GPT-6.3-Astra"},{"id":"gpt-6.4","name":"GPT-6.4"}],"source":"cli"}`
			}
			p.deliver(WSFrame{Type: "res", ID: req.ID, OK: new(true), Data: json.RawMessage(payload)})
		}
	}()

	m := NewManager(Options{HerdrOnly: true, Hub: &hub, ModelCacheDir: t.TempDir()})
	defer m.CloseAll()

	// Unsupported older peer returns explicit hostd upgrade guidance.
	if _, err := m.HerdrModelsForMachine(t.Context(), "oldbox", "herdr:codex", false); err == nil || !strings.Contains(err.Error(), "hostd") {
		t.Fatalf("expected hostd upgrade error, got %v", err)
	}
	// Offline peer returns explicit offline error.
	if _, err := m.HerdrModelsForMachine(t.Context(), "missing", "herdr:codex", false); err == nil || !strings.Contains(err.Error(), "未连接") {
		t.Fatalf("expected offline error, got %v", err)
	}

	// First fetch hits remote peer via host.models and caches result.
	got1, err := m.HerdrModelsForMachine(t.Context(), "workspace", "codex", false)
	if err != nil || len(got1) != 1 || got1[0].ID != "gpt-6.3-astra" {
		t.Fatalf("remote fetch 1: %v %v", got1, err)
	}
	// Second fetch serves from per-machine warm cache without calling peer again.
	got2, err := m.HerdrModelsForMachine(t.Context(), "workspace", "herdr:codex", false)
	if err != nil || !slices.Equal(got2, got1) || calls.Load() != 1 {
		t.Fatalf("remote cache hit failed: %v %v calls=%d", got2, err, calls.Load())
	}
	// Force refresh hits remote peer again.
	got3, err := m.HerdrModelsForMachine(t.Context(), "workspace", "herdr:codex", true)
	if err != nil || len(got3) != 2 || calls.Load() != 2 {
		t.Fatalf("remote refresh failed: %v %v calls=%d", got3, err, calls.Load())
	}
}
