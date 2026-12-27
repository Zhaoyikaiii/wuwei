package hostd

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/mod/semver"
)

const MaxBinarySize = 128 << 20

// Signed separately for each platform. Changing any field invalidates the signature.
type Release struct {
	Version   string `json:"version"`
	File      string `json:"file"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
	Signature string `json:"signature"`
}

func (r Release) message() []byte {
	return fmt.Appendf(nil, "wuwei-hostd-v1\n%s\n%s\n%d\n%s\n", r.Version, r.File, r.Size, r.SHA256)
}

func Binary(system, arch string) string {
	switch system + "/" + arch {
	case "macos/aarch64":
		return "wuwei-hostd-darwin-arm64"
	case "macos/x86_64":
		return "wuwei-hostd-darwin-x86_64"
	case "linux/x86_64", "wsl/x86_64":
		return "wuwei-hostd-linux-x86_64"
	case "linux/aarch64", "wsl/aarch64":
		return "wuwei-hostd-linux-aarch64"
	case "windows/x86_64":
		return "wuwei-hostd-windows-x86_64.exe"
	}
	return ""
}

func SignBinary(file, version string, key ed25519.PrivateKey) (Release, error) {
	f, err := os.Open(file)
	if err != nil {
		return Release{}, err
	}
	defer f.Close()
	hash := sha256.New()
	n, err := io.Copy(hash, io.LimitReader(f, MaxBinarySize+1))
	if err != nil {
		return Release{}, err
	}
	if n < 1 || n > MaxBinarySize || !semver.IsValid("v"+version) {
		return Release{}, errors.New("invalid release")
	}
	r := Release{Version: version, File: filepath.Base(file), Size: n, SHA256: hex.EncodeToString(hash.Sum(nil))}
	r.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(key, r.message()))
	return r, nil
}

// Only a locally published, signed release for the requested platform can be
// served. The client independently checks the signature and hashes the stream.
func ReadRelease(root, version, system, arch string) (Release, error) {
	file := Binary(system, arch)
	invalid := errors.New("no signed hostd release for this platform and version")
	if root == "" || file == "" || !semver.IsValid("v"+version) || len(version) > 128 {
		return Release{}, invalid
	}
	base := filepath.Join(root, version, file)
	pub, err := os.ReadFile(filepath.Join(root, "release.pub"))
	if err != nil {
		return Release{}, invalid
	}
	key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(pub)))
	if err != nil || len(key) != ed25519.PublicKeySize {
		return Release{}, invalid
	}
	var r Release
	raw, err := os.ReadFile(base + ".json")
	if err != nil || len(raw) > 4096 || json.Unmarshal(raw, &r) != nil || r.File != file || r.Version != version || r.Size <= 0 || r.Size > MaxBinarySize || len(r.SHA256) != 64 {
		return Release{}, invalid
	}
	sig, err := base64.StdEncoding.DecodeString(r.Signature)
	if err != nil || !ed25519.Verify(key, r.message(), sig) {
		return Release{}, invalid
	}
	fi, err := os.Lstat(base)
	if err != nil || !fi.Mode().IsRegular() || fi.Size() != r.Size {
		return Release{}, invalid
	}
	return r, nil
}
