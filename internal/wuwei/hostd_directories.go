package wuwei

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type DirectoryQuery struct {
	Machine     *string `json:"machine"`
	ConnectedMS int64   `json:"connected_ms"`
	Dir         string  `json:"dir"`
	Prefix      string  `json:"prefix"`
}

type DirectoryResult struct {
	Dir   string   `json:"dir"`
	Names []string `json:"names"`
	More  bool     `json:"more"`
}

const directoryLimit = 32

func (h *libraryHost) directoryHints(w http.ResponseWriter, r *http.Request) {
	var req DirectoryQuery
	if !agentBody.decode(w, r, &req) {
		return
	}
	result, err := h.suggestDirectories(r.Context(), req)
	if err != nil {
		apiError(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func SuggestDirectories(ctx context.Context, l *Library, q DirectoryQuery) (DirectoryResult, error) {
	return l.host.suggestDirectories(ctx, q)
}

func (h *libraryHost) suggestDirectories(ctx context.Context, q DirectoryQuery) (DirectoryResult, error) {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	var result DirectoryResult
	if q.Machine == nil || strings.TrimSpace(*q.Machine) != *q.Machine || q.Dir == "" || len(q.Dir) > 4096 ||
		len(q.Prefix) > 1024 || strings.ContainsAny(q.Prefix, "/\\") || strings.IndexFunc(q.Dir+q.Prefix, unicode.IsControl) != -1 {
		return result, errors.New("无效的目录查询")
	}
	if *q.Machine == "" && q.ConnectedMS == 0 {
		return localDirectoryHints(ctx, q.Dir, q.Prefix)
	}
	raw, err := h.hostdHub.Directories(ctx, *q.Machine, q.ConnectedMS, q.Dir, q.Prefix)
	if err != nil {
		return result, err
	}
	if len(raw) > 128<<10 || json.Unmarshal(raw, &result) != nil || result.Dir == "" || len(result.Dir) > 8192 ||
		strings.IndexFunc(result.Dir, unicode.IsControl) != -1 || result.Names == nil || len(result.Names) > directoryLimit {
		return DirectoryResult{}, errors.New("无效的目录提示")
	}
	for _, name := range result.Names {
		if name == "" || name == "." || name == ".." || len(name) > 1024 || strings.ContainsAny(name, "/\\") ||
			strings.IndexFunc(name, unicode.IsControl) != -1 {
			return DirectoryResult{}, errors.New("无效的目录名")
		}
	}
	return result, nil
}

// Resolve only explicit server requests here. A disconnected device must never
// expose a different machine's directories.
func localDirectoryHints(ctx context.Context, dir, prefix string) (DirectoryResult, error) {
	result := DirectoryResult{Names: []string{}}
	unavailable := errors.New("无法读取该目录")
	if slash := filepath.ToSlash(dir); slash == "~" || strings.HasPrefix(slash, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return result, unavailable
		}
		dir = filepath.Join(home, strings.TrimPrefix(slash[1:], "/"))
	}
	if !filepath.IsAbs(dir) || strings.HasPrefix(dir, `\\`) {
		return result, unavailable
	}
	result.Dir = filepath.Clean(dir)
	if info, err := os.Stat(result.Dir); err != nil || !info.IsDir() {
		return result, unavailable
	}
	base, err := os.Open(result.Dir)
	if err != nil {
		return result, unavailable
	}
	defer base.Close()
	prefix = strings.ToLower(prefix)
	for seen := 0; ; {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		entries, err := base.ReadDir(128)
		if err == io.EOF {
			break
		}
		if err != nil {
			return result, unavailable
		}
		seen += len(entries)
		for _, entry := range entries {
			name := entry.Name()
			if !entry.IsDir() || !utf8.ValidString(name) || strings.IndexFunc(name, unicode.IsControl) != -1 ||
				(strings.HasPrefix(name, ".") && !strings.HasPrefix(prefix, ".")) || !strings.HasPrefix(strings.ToLower(name), prefix) {
				continue
			}
			result.Names = append(result.Names, name)
		}
		if seen >= 8192 {
			result.More = true
			break
		}
	}
	slices.SortFunc(result.Names, func(a, b string) int { return strings.Compare(strings.ToLower(a), strings.ToLower(b)) })
	if len(result.Names) > directoryLimit {
		result.Names = result.Names[:directoryLimit]
		result.More = true
	}
	return result, nil
}
