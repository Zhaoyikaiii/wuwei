package wuwei

import (
	"archive/zip"
	"bytes"
	"cmp"
	"crypto/sha256"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/mod/semver"
	"wuwei.local/app/hostd"
)

var installerPlatforms = map[string]struct{ system, arch string }{
	"macos-arm64": {"macos", "aarch64"},
	"macos-x64":   {"macos", "x86_64"},
	"linux-arm64": {"linux", "aarch64"},
	"linux-x64":   {"linux", "x86_64"},
	"windows-x64": {"windows", "x86_64"},
}

type HostdInstallers struct {
	Version              string   `json:"version"`
	Platforms            []string `json:"platforms"`
	SupportsCollectOnly  bool     `json:"supports_collect_only,omitempty"`
	SupportsAgentDetails bool     `json:"supports_agent_details,omitempty"`
	DirectServer         string   `json:"direct_server,omitempty"`
	DirectCA             bool     `json:"direct_ca,omitempty"`
}

// Only the administrator's endpoint serves bootstrap files. A separate proxy
// may expose the authenticated WS route alone on a non-tailnet interface.
func (h *libraryHost) directEndpoint() (string, []byte) {
	if h.data == "" {
		return "", nil
	}
	raw, err := os.ReadFile(filepath.Join(h.data, "hostd-direct.json"))
	var cfg struct {
		Server string `json:"server"`
		CA     bool   `json:"ca"`
	}
	if err != nil || json.Unmarshal(raw, &cfg) != nil {
		return "", nil
	}
	u, err := url.Parse(cfg.Server)
	if err != nil || u.Scheme != "wss" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.EscapedPath() != "/api/hostd/ws" {
		return "", nil
	}
	if !cfg.CA {
		return u.String(), nil
	}
	raw, err = os.ReadFile(filepath.Join(h.data, "hostd-direct.pem"))
	if err != nil || len(raw) > 16<<10 {
		return "", nil
	}
	block, rest := pem.Decode(raw)
	if block == nil || block.Type != "CERTIFICATE" || len(bytes.TrimSpace(rest)) != 0 {
		return "", nil
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil || !cert.IsCA {
		return "", nil
	}
	return u.String(), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Raw})
}

func (h *libraryHost) installerVersion() string {
	h.hostdHub.TrackDevices(h.data)
	return cmp.Or(h.hostdHub.DeviceSnapshot().Target, hostd.Version)
}

func (h *libraryHost) installers() HostdInstallers {
	addr, ca := h.directEndpoint()
	info := HostdInstallers{Version: h.installerVersion(), Platforms: []string{}, DirectServer: addr, DirectCA: len(ca) > 0}
	info.SupportsCollectOnly = semver.Compare("v"+info.Version, "v0.1.7") >= 0
	info.SupportsAgentDetails = semver.Compare("v"+info.Version, "v0.1.8") >= 0
	for id, platform := range installerPlatforms {
		if _, err := hostd.ReadRelease(h.releaseRoot(), info.Version, platform.system, platform.arch); err == nil {
			info.Platforms = append(info.Platforms, id)
		}
	}
	slices.Sort(info.Platforms)
	return info
}

func Installers(l *Library) HostdInstallers { return l.host.installers() }

func (h *libraryHost) downloadHostd(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	id := req.PathValue("platform")
	platform, ok := installerPlatforms[id]
	if !ok {
		http.NotFound(w, req)
		return
	}
	root, version := h.releaseRoot(), h.installerVersion()
	r, err := hostd.ReadRelease(root, version, platform.system, platform.arch)
	if err != nil {
		http.NotFound(w, req)
		return
	}
	f, err := os.Open(filepath.Join(root, version, r.File))
	if err != nil {
		http.NotFound(w, req)
		return
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, r.Size+1))
	if err != nil || int64(len(data)) != r.Size || fmt.Sprintf("%x", sha256.Sum256(data)) != r.SHA256 {
		http.Error(w, "installer checksum failed", http.StatusInternalServerError)
		return
	}
	key, err := os.ReadFile(filepath.Join(root, "release.pub"))
	if err != nil {
		http.NotFound(w, req)
		return
	}
	exe := "wuwei-hostd"
	if strings.HasSuffix(r.File, ".exe") {
		exe += ".exe"
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="wuwei-hostd-%s-%s.zip"`, version, id))
	z := zip.NewWriter(w)
	add := func(name string, mode os.FileMode, data []byte) error {
		hdr := &zip.FileHeader{Name: name, Method: zip.Store}
		hdr.SetMode(mode)
		out, err := z.CreateHeader(hdr)
		if err != nil {
			return err
		}
		_, err = out.Write(data)
		return err
	}
	if add(exe, 0755, data) != nil || add("wuwei-hostd.pub", 0644, key) != nil {
		return
	}
	if _, ca := h.directEndpoint(); len(ca) > 0 && add("wuwei-hostd-ca.pem", 0644, ca) != nil {
		return
	}
	_ = z.Close()
}
