package wuwei

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestDesktopSuggestDirectories(t *testing.T) {
	l := desktopLibrary(t)
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	if err := os.Mkdir(filepath.Join(home, "Work"), 0700); err != nil {
		t.Fatal(err)
	}
	server := ""
	q := DirectoryQuery{Machine: &server, Dir: filepath.FromSlash("~/"), Prefix: "wo"}
	got, err := SuggestDirectories(t.Context(), l, q)
	if err != nil || got.Dir != home || !slices.Equal(got.Names, []string{"Work"}) {
		t.Fatalf("desktop directories %+v %v", got, err)
	}
	q.Machine = nil
	if _, err := SuggestDirectories(t.Context(), l, q); err == nil {
		t.Fatal("missing target defaulted to the server")
	}
}

func TestHostdWSDirectoryHints(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	base := t.TempDir()
	t.Setenv("HOME", base)
	t.Setenv("USERPROFILE", base)
	for _, folder := range []string{"中文", "Example space", ".cache"} {
		if err := os.Mkdir(filepath.Join(base, folder), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(base, "Example.txt"), []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	handler := h.handler("4317", "")
	post := func(body string, code int, names ...string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:4317/api/hostd/directories", strings.NewReader(body))
		req.Header.Set("X-Wuwei-Request", "1")
		resp := httptest.NewRecorder()
		handler.ServeHTTP(resp, req)
		if resp.Code != code {
			t.Fatalf("%s: %d %s", body, resp.Code, resp.Body.String())
		}
		if code == 200 {
			var got DirectoryResult
			if err := json.Unmarshal(resp.Body.Bytes(), &got); err != nil || got.Dir != base || !slices.Equal(got.Names, names) {
				t.Fatalf("unexpected %s", resp.Body.String())
			}
		}
	}
	post(`{"machine":"","dir":"~"}`, 200, "Example space", "中文")
	post(`{"machine":"","dir":"~","prefix":"eX"}`, 200, "Example space")
	post(`{"machine":"","dir":"~","prefix":"."}`, 200, ".cache")
	post(`{"machine":"","dir":"~","prefix":"z"}`, 200)
	post(`{"machine":"","dir":"relative"}`, 400)
	post(`{"dir":"~"}`, 400)
	post(`{"machine":"gone","dir":"~"}`, 400)
	post(`{"machine":"","connected_ms":1,"dir":"~"}`, 400)
	post(`{"machine":"","dir":"~","prefix":"../"}`, 400)
}
