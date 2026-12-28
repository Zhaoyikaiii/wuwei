package personal

import (
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"testing"
)

func TestConfigRoundTrip(t *testing.T) {
	state := filepath.Join(t.TempDir(), "state")
	cfg, err := LoadConfig(state)
	if err != nil || cfg.Models("node").Bot.Provider != "codex" ||
		!slices.Equal(cfg.IgnoredPaths, []string{"local/", "private/"}) {
		t.Fatalf("defaults %+v: %v", cfg, err)
	}
	cfg.IgnoredPaths[0] = "changed"
	next, err := LoadConfig(state)
	if err != nil || next.IgnoredPaths[0] != "local/" {
		t.Fatal("default slices shared")
	}
	cfg = Config{MemoryRoot: t.TempDir(), Machines: map[string]MachineModels{"lab": {Bot: Engine{Provider: "codex", Model: "demo"}, Agent: Engine{Provider: "claude", Model: "work"}}}, AutoSync: true, IgnoredPaths: []string{"profile/hide.md"}}
	if err := SaveConfig(state, cfg); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(state, configFile)
	info, err := os.Stat(file)
	if err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Fatalf("config permissions: %v %v", info, err)
	}
	for _, bad := range []Config{
		{Machines: map[string]MachineModels{"node": {Bot: Engine{Provider: "other"}}}}, {MemoryRoot: "relative"}, {MemoryRoot: file}, {MemoryRoot: filepath.Join(state, "missing")},
		{IgnoredPaths: []string{"../escape"}}, {IgnoredPaths: []string{"C:\\ignored"}}, {IgnoredPaths: []string{"/etc/"}}, {IgnoredPaths: []string{""}},
	} {
		if SaveConfig(state, bad) == nil {
			t.Errorf("invalid config accepted: %+v", bad)
		}
	}
	got, err := LoadConfig(state)
	if err != nil || !reflect.DeepEqual(got, cfg) {
		t.Fatalf("load: %+v %v", got, err)
	}
	put(t, state, configFile, "{")
	if _, err := LoadConfig(state); err == nil {
		t.Fatal("accepted truncated config")
	}
}

func TestConfigRejectsSymlinks(t *testing.T) {
	state := t.TempDir()
	put(t, state, "other.json", "{}")
	if err := os.Symlink("other.json", filepath.Join(state, configFile)); err != nil {
		t.Skip(err)
	}
	if _, err := LoadConfig(state); err == nil {
		t.Fatal("followed config symlink")
	}
	alias := filepath.Join(state, "alias")
	if err := os.Symlink(t.TempDir(), alias); err != nil {
		t.Fatal(err)
	}
	if err := SaveConfig(state, Config{MemoryRoot: alias}); err == nil {
		t.Fatal("bound symlink")
	}
}
