package auxiliary

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zalando/go-keyring"
)

func TestVaultStorageAndSwitch(t *testing.T) {
	keyring.MockInit()
	first, second := t.TempDir(), t.TempDir()
	active := first
	a := NewAssistant(func() string { return active })
	if _, err := a.Settings(""); err == nil {
		t.Fatal("empty vault accepted")
	}
	if _, err := a.Settings(first); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(first, ".wuwei")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("viewing settings created files")
	}
	const base = "https://provider.example/v1"
	const secret = "secret-first"
	saved, err := a.Save(first, base, "example-model", secret)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(first, ".wuwei", "auxiliary", modelFile)
	data, err := os.ReadFile(path)
	if err != nil || len(data) == 0 || bytes.Contains(data, []byte(secret)) || bytes.Contains(data, []byte(base)) ||
		bytes.Contains(data, []byte(saved.Model)) {
		t.Fatal("missing or unencrypted credential file")
	}
	if key, err := keyring.Get(service, vaultAccount(first)); err != nil || strings.Contains(key, secret) {
		t.Fatal("expected only a wrapping key in system storage")
	}
	active = second
	if _, err := a.Save(first, base, "model", "replacement"); err == nil {
		t.Fatal("stale save succeeded")
	}
	if err := a.Clear(first); err == nil {
		t.Fatal("stale removal succeeded")
	}
	if _, err := a.Run(t.Context(), first, saved, "translate", "en", "selection"); err == nil || !strings.Contains(err.Error(), "切换") {
		t.Fatal("stale text action accepted")
	}
	if s, err := a.Settings(second); err != nil || s.Configured || s.Legacy {
		t.Fatal("credentials leaked from the previous vault")
	}
	if _, err := a.Save(second, base, "example-model", ""); err == nil {
		t.Fatal("reused a key from another vault")
	}
	if _, err := a.Save(second, base, "example-model", "secret-second"); err != nil {
		t.Fatal(err)
	}
	secondPath := filepath.Join(second, ".wuwei", "auxiliary", modelFile)
	if err := os.WriteFile(secondPath, data, 0600); err != nil {
		t.Fatal(err)
	}
	if s, err := a.Settings(second); err != nil || !s.Locked || s.Configured {
		t.Fatal("accepted a copied file from another vault")
	}
	if err := a.Clear(second); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(secondPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("removal left the encrypted file")
	}
	if _, err := keyring.Get(service, vaultAccount(second)); !errors.Is(err, keyring.ErrNotFound) {
		t.Fatal("removal left the system key")
	}
	active = first
	if s, err := a.Settings(first); err != nil || s != saved {
		t.Fatal("changes to the second vault affected the first")
	}
	keyring.MockInit()
	if s, err := a.Settings(first); err != nil || !s.Locked || s.Configured {
		t.Fatal("missing system key should require recovery")
	}
}

func TestLegacyImportIsExplicit(t *testing.T) {
	keyring.MockInit()
	root := t.TempDir()
	a := NewAssistant(func() string { return root })
	const old = `{"base_url":"https://provider.example/v1","model":"previous","key":"previous-secret"}`
	if err := keyring.Set(service, account, old); err != nil {
		t.Fatal(err)
	}
	if s, err := a.Settings(root); err != nil || s != (ModelSettings{Legacy: true}) {
		t.Fatal("legacy key should be available only for manual import")
	}
	if _, err := a.Save(root, "https://provider.example/v1", "new", ""); err == nil {
		t.Fatal("legacy key reused without explicit import")
	}
	if s, err := a.ImportLegacy(root); err != nil || s.Model != "previous" || !s.Configured {
		t.Fatal("legacy import failed")
	}
	if _, err := a.ImportLegacy(root); err == nil {
		t.Fatal("overwrote existing vault configuration")
	}
	if err := a.Clear(root); err != nil {
		t.Fatal(err)
	}
	if raw, err := keyring.Get(service, account); err != nil || raw != old {
		t.Fatal("removing a vault credential altered the original")
	}
}

func TestVaultGitIgnore(t *testing.T) {
	keyring.MockInit()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("Git unavailable")
	}
	root := t.TempDir()
	git := func(args ...string) string {
		cmd := exec.Command("git", args...)
		cmd.Dir = root
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
		return string(out)
	}
	git("init", "-q")
	a := NewAssistant(func() string { return root })
	if _, err := a.Save(root, "https://provider.example/v1", "model", "secret"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".wuwei", "auxiliary", ".model-test.tmp"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	git("add", "-A")
	if out := git("ls-files"); out != "" {
		t.Fatalf("Git included auxiliary credentials: %s", out)
	}
}

func TestRejectLinksAndUnavailableKeyring(t *testing.T) {
	keyring.MockInitWithError(errors.New("private service failure"))
	root := t.TempDir()
	a := NewAssistant(func() string { return root })
	if _, err := a.Save(root, "https://provider.example/v1", "model", "secret"); !errors.Is(err, errKeyring) {
		t.Fatal("expected safe keyring error")
	}
	keyring.MockInit()
	target := filepath.Join(t.TempDir(), "outside")
	if err := os.WriteFile(target, []byte("unchanged"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(root, ".wuwei", "auxiliary", modelFile)); err != nil {
		t.Skip("symlinks unavailable")
	}
	if _, err := a.Save(root, "https://provider.example/v1", "model", "secret"); !errors.Is(err, errVaultPath) {
		t.Fatal("accepted a symlink as vault credential storage")
	}
	if err := a.Clear(root); !errors.Is(err, errVaultPath) {
		t.Fatal("removed a symlink")
	}
	if data, err := os.ReadFile(target); err != nil || string(data) != "unchanged" {
		t.Fatal("modified another file")
	}
}
