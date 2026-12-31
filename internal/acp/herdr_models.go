package acp

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	modelCatalogTTL     = 15 * time.Minute
	modelWarmupCooldown = 30 * time.Second
	modelSnapshotFile   = "agent-models.json"
)

type cachedModelCatalog struct {
	Provider      string        `json:"provider"`
	Command       string        `json:"command,omitempty"`
	Models        []ModelChoice `json:"models"`
	SyncedAt      int64         `json:"synced_at"`
	Source        string        `json:"source,omitempty"`
	CodexMtimeSec int64         `json:"codex_mtime_sec,omitempty"`
}

type modelFlight struct {
	done   chan struct{}
	models []ModelChoice
	err    error
}

type modelSnapshotDisk struct {
	Version int                           `json:"version"`
	Entries map[string]cachedModelCatalog `json:"entries"`
}

func normalizeModelProvider(provider string) (id, cli string, ok bool) {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "herdr:agy", "agy", "antigravity":
		return "herdr:agy", "agy", true
	case "herdr:codex", "codex":
		return "herdr:codex", "codex", true
	default:
		return "", "", false
	}
}

func normalizeModelMachine(machine string) string {
	m := strings.TrimSpace(machine)
	switch m {
	case "", "local", "__local__", "*":
		return ""
	default:
		return m
	}
}

func modelCacheKey(machine, providerID string) string {
	if machine == "" {
		return providerID
	}
	return machine + "/" + providerID
}

func modelCatalogArgs(provider string) ([]string, bool) {
	switch provider {
	case "herdr:agy":
		return []string{"models"}, true
	case "herdr:codex":
		return []string{"debug", "models"}, true
	default:
		return nil, false
	}
}

// HerdrModels returns the pre-warmed or freshly queried model list for a
// supported local Herdr CLI agent without starting a conversation or sending
// vault prompts or MCP credentials.
func (m *Manager) HerdrModels(ctx context.Context, provider string) ([]ModelChoice, error) {
	return m.HerdrModelsForMachine(ctx, "", provider, false)
}

// RefreshHerdrModels forces a fresh local catalog read from the agent's model
// command (bypassing the warm TTL) and updates both memory and disk snapshots.
func (m *Manager) RefreshHerdrModels(ctx context.Context, provider string) ([]ModelChoice, error) {
	return m.HerdrModelsForMachine(ctx, "", provider, true)
}

// HerdrModelsForMachine returns the pre-warmed or freshly queried model list
// for either the local host (machine == "" / "local") or a connected remote
// wuwei-hostd peer machine.
func (m *Manager) HerdrModelsForMachine(ctx context.Context, machine, provider string, force bool) ([]ModelChoice, error) {
	providerID, cli, ok := normalizeModelProvider(provider)
	if !ok {
		return nil, errors.New("该智能体不支持列出模型")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	machine = normalizeModelMachine(machine)
	if machine == "" {
		return m.herdrModels(ctx, providerID, force)
	}
	return m.herdrModelsForRemoteMachine(ctx, machine, providerID, cli, force)
}

// HerdrModelsMeta inspects the cached local catalog metadata without spawning a CLI.
func (m *Manager) HerdrModelsMeta(provider string) (models []ModelChoice, syncedAt int64, source string, ok bool) {
	return m.HerdrModelsMetaForMachine("", provider)
}

// HerdrModelsMetaForMachine inspects cached catalog metadata for a local or remote machine.
func (m *Manager) HerdrModelsMetaForMachine(machine, provider string) (models []ModelChoice, syncedAt int64, source string, ok bool) {
	providerID, _, valid := normalizeModelProvider(provider)
	if !valid {
		return nil, 0, "", false
	}
	key := modelCacheKey(normalizeModelMachine(machine), providerID)
	m.modelsMu.Lock()
	defer m.modelsMu.Unlock()
	m.loadModelDiskLocked()
	entry, found := m.modelCache[key]
	if !found || len(entry.Models) == 0 {
		return nil, 0, "", false
	}
	return slices.Clone(entry.Models), entry.SyncedAt, entry.Source, true
}

// WarmupModels hydrates the local disk snapshot and asynchronously refreshes
// available local and connected remote CLI model catalogs in the background.
func (m *Manager) WarmupModels() {
	if m.isRetired() || strings.TrimSpace(m.opts.ModelCacheDir) == "" {
		return
	}
	m.modelsMu.Lock()
	m.loadModelDiskLocked()
	now := time.Now()
	if !m.modelWarmupAt.IsZero() && now.Sub(m.modelWarmupAt) < modelWarmupCooldown {
		m.modelsMu.Unlock()
		return
	}
	m.modelWarmupAt = now
	m.modelsMu.Unlock()

	go func() {
		if m.isRetired() {
			return
		}
		providers := m.listHerdrProviders()
		for _, p := range providers {
			if !p.Available {
				continue
			}
			if _, ok := modelCatalogArgs(p.ID); !ok {
				continue
			}
			provider := p
			go func() {
				ctx, cancel := context.WithTimeout(m.lifetime, 20*time.Second)
				defer cancel()
				_, _ = m.herdrModelsForProvider(ctx, provider, false)
			}()
		}
		if m.opts.Hub != nil {
			for _, machine := range m.opts.Hub.ModelCapableMachines() {
				m.WarmupMachineModels(machine)
			}
		}
	}()
}

// WarmupMachineModels asynchronously pre-warms codex and agy model catalogs
// for a connected remote hostd peer machine.
func (m *Manager) WarmupMachineModels(machine string) {
	machine = normalizeModelMachine(machine)
	if machine == "" || m.isRetired() || m.opts.Hub == nil {
		return
	}
	for _, providerID := range []string{"herdr:codex", "herdr:agy"} {
		pid := providerID
		go func() {
			ctx, cancel := context.WithTimeout(m.lifetime, 20*time.Second)
			defer cancel()
			_, _ = m.HerdrModelsForMachine(ctx, machine, pid, false)
		}()
	}
}

func (m *Manager) listHerdrProviders() []ProviderInfo {
	cfg, pathEnv := m.config(), enrichedPath(os.Getenv("PATH"))
	hcBin, ok := findHerdr(pathEnv)
	if !ok {
		return nil
	}
	return herdrProviders(hcBin, cfg, pathEnv)
}

func (m *Manager) attachCachedModels(providers []ProviderInfo) {
	m.modelsMu.Lock()
	defer m.modelsMu.Unlock()
	m.loadModelDiskLocked()
	for i := range providers {
		p := &providers[i]
		if !p.Available {
			continue
		}
		entry, ok := m.modelCache[p.ID]
		if !ok || len(entry.Models) == 0 {
			continue
		}
		if entry.Command != "" && p.Command != "" && entry.Command != p.Command {
			continue
		}
		p.Models = slices.Clone(entry.Models)
		p.ModelsSyncedAt = entry.SyncedAt
	}
}

func (m *Manager) herdrModels(ctx context.Context, provider string, force bool) ([]ModelChoice, error) {
	if _, ok := modelCatalogArgs(provider); !ok {
		return nil, errors.New("该智能体不支持列出模型")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	for _, p := range m.listHerdrProviders() {
		if p.ID != provider || !p.Available {
			continue
		}
		return m.herdrModelsForProvider(ctx, p, force)
	}
	return nil, errors.New("Herdr 智能体不可用")
}

func (m *Manager) herdrModelsForRemoteMachine(ctx context.Context, machine, providerID, cli string, force bool) ([]ModelChoice, error) {
	if m.opts.Hub == nil {
		return nil, errors.New("远端主机连接不可用")
	}
	key := modelCacheKey(machine, providerID)
	now := time.Now()
	m.modelsMu.Lock()
	m.loadModelDiskLocked()
	if !force {
		if entry, hit := m.modelCache[key]; hit && len(entry.Models) > 0 &&
			entry.Source != "snapshot" &&
			now.Sub(time.UnixMilli(entry.SyncedAt)) < modelCatalogTTL {
			models := slices.Clone(entry.Models)
			m.modelsMu.Unlock()
			return models, nil
		}
	}
	if flight, busy := m.modelFlights[key]; busy && !force {
		m.modelsMu.Unlock()
		select {
		case <-flight.done:
			return slices.Clone(flight.models), flight.err
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	flight := &modelFlight{done: make(chan struct{})}
	if m.modelFlights == nil {
		m.modelFlights = make(map[string]*modelFlight)
	}
	m.modelFlights[key] = flight
	m.modelsMu.Unlock()

	execCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	models, source, err := m.opts.Hub.Models(execCtx, machine, cli, force)
	cancel()

	m.modelsMu.Lock()
	if err == nil && len(models) > 0 {
		if m.modelCache == nil {
			m.modelCache = make(map[string]cachedModelCatalog)
		}
		m.modelCache[key] = cachedModelCatalog{
			Provider: key,
			Models:   slices.Clone(models),
			SyncedAt: time.Now().UnixMilli(),
			Source:   source,
		}
		m.saveModelDiskLocked()
	}
	flight.models, flight.err = slices.Clone(models), err
	if m.modelFlights[key] == flight {
		delete(m.modelFlights, key)
	}
	close(flight.done)
	m.modelsMu.Unlock()

	return models, err
}

func (m *Manager) herdrModelsForProvider(ctx context.Context, p ProviderInfo, force bool) ([]ModelChoice, error) {
	args, ok := modelCatalogArgs(p.ID)
	if !ok {
		return nil, errors.New("该智能体不支持列出模型")
	}
	now := time.Now()
	m.modelsMu.Lock()
	m.loadModelDiskLocked()
	if !force {
		if entry, hit := m.modelCache[p.ID]; hit && len(entry.Models) > 0 &&
			(entry.Command == "" || entry.Command == p.Command) &&
			entry.Source != "snapshot" &&
			now.Sub(time.UnixMilli(entry.SyncedAt)) < modelCatalogTTL {
			// For Codex local cache reads, re-check file mtime so updates are seen immediately.
			if p.ID != "herdr:codex" || entry.Source != "codex_cache" || codexCacheMtime() == entry.CodexMtimeSec {
				models := slices.Clone(entry.Models)
				m.modelsMu.Unlock()
				return models, nil
			}
		}
	}
	if flight, busy := m.modelFlights[p.ID]; busy && !force {
		m.modelsMu.Unlock()
		select {
		case <-flight.done:
			return slices.Clone(flight.models), flight.err
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	flight := &modelFlight{done: make(chan struct{})}
	if m.modelFlights == nil {
		m.modelFlights = make(map[string]*modelFlight)
	}
	m.modelFlights[p.ID] = flight
	m.modelsMu.Unlock()

	models, source, mtimeSec, err := m.fetchHerdrModels(ctx, p, args, force)

	m.modelsMu.Lock()
	if err == nil && len(models) > 0 {
		if m.modelCache == nil {
			m.modelCache = make(map[string]cachedModelCatalog)
		}
		m.modelCache[p.ID] = cachedModelCatalog{
			Provider:      p.ID,
			Command:       p.Command,
			Models:        slices.Clone(models),
			SyncedAt:      time.Now().UnixMilli(),
			Source:        source,
			CodexMtimeSec: mtimeSec,
		}
		m.saveModelDiskLocked()
	}
	flight.models, flight.err = slices.Clone(models), err
	if m.modelFlights[p.ID] == flight {
		delete(m.modelFlights, p.ID)
	}
	close(flight.done)
	m.modelsMu.Unlock()

	return models, err
}

func (m *Manager) fetchHerdrModels(ctx context.Context, p ProviderInfo, args []string, force bool) ([]ModelChoice, string, int64, error) {
	// Zero-subprocess fast path for local Codex installations when caching is active.
	if !force && p.ID == "herdr:codex" && p.CustomCommand == "" && strings.TrimSpace(m.opts.ModelCacheDir) != "" {
		if models, mtime, ok := readCodexModelsCache(); ok {
			return models, "codex_cache", mtime, nil
		}
	}
	execCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	client, err := m.herdrClient(execCtx)
	if err != nil {
		return nil, "", 0, err
	}
	params := map[string]any{"argv": append([]string{p.Command}, args...), "timeout": 15}
	var result herdrExecResult
	if err := client.call(execCtx, "machine.exec", params, &result); err != nil {
		return nil, "", 0, err
	}
	raw, err := result.reply()
	if err != nil {
		return nil, "", 0, err
	}
	models, err := parseHerdrModels(p.ID, raw)
	if err != nil {
		return nil, "", 0, err
	}
	return models, "cli", 0, nil
}

func codexModelsCachePath() (string, bool) {
	home := strings.TrimSpace(os.Getenv("CODEX_HOME"))
	if home == "" {
		dir, err := os.UserHomeDir()
		if err != nil || dir == "" {
			return "", false
		}
		home = filepath.Join(dir, ".codex")
	}
	path := filepath.Join(home, "models_cache.json")
	if !filepath.IsAbs(path) {
		return "", false
	}
	return path, true
}

func codexCacheMtime() int64 {
	path, ok := codexModelsCachePath()
	if !ok {
		return 0
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return 0
	}
	return info.ModTime().Unix()
}

func readCodexModelsCache() ([]ModelChoice, int64, bool) {
	path, ok := codexModelsCachePath()
	if !ok {
		return nil, 0, false
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > 8*1024*1024 {
		return nil, 0, false
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, 0, false
	}
	models, err := parseHerdrModels("herdr:codex", string(raw))
	if err != nil || len(models) == 0 {
		return nil, 0, false
	}
	return models, info.ModTime().Unix(), true
}

func (m *Manager) modelSnapshotPath() string {
	dir := strings.TrimSpace(m.opts.ModelCacheDir)
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, modelSnapshotFile)
}

func (m *Manager) loadModelDiskLocked() {
	if m.modelDiskLoaded {
		return
	}
	m.modelDiskLoaded = true
	path := m.modelSnapshotPath()
	if path == "" {
		return
	}
	raw, err := os.ReadFile(path)
	if err != nil || len(raw) == 0 {
		return
	}
	var snap modelSnapshotDisk
	if json.Unmarshal(raw, &snap) != nil || len(snap.Entries) == 0 {
		return
	}
	if m.modelCache == nil {
		m.modelCache = make(map[string]cachedModelCatalog, len(snap.Entries))
	}
	for id, entry := range snap.Entries {
		if _, exists := m.modelCache[id]; exists || len(entry.Models) == 0 {
			continue
		}
		valid := make([]ModelChoice, 0, len(entry.Models))
		for _, item := range entry.Models {
			if herdrModelID.MatchString(item.ID) {
				valid = append(valid, ModelChoice{ID: item.ID, Name: firstNonEmpty(strings.TrimSpace(item.Name), item.ID)})
			}
		}
		if len(valid) == 0 {
			continue
		}
		entry.Provider = id
		entry.Models = valid
		entry.Source = "snapshot"
		m.modelCache[id] = entry
	}
}

func (m *Manager) saveModelDiskLocked() {
	path := m.modelSnapshotPath()
	if path == "" || len(m.modelCache) == 0 {
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return
	}
	snap := modelSnapshotDisk{Version: 1, Entries: m.modelCache}
	raw, err := json.Marshal(snap)
	if err != nil {
		return
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), "agent-models-*.tmp")
	if err != nil {
		return
	}
	tmpName := tmp.Name()
	if _, err := tmp.Write(raw); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return
	}
	if err := os.Rename(tmpName, path); err != nil {
		_ = os.Remove(tmpName)
	}
}
