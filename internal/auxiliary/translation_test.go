package auxiliary

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

type publicTransport func(*http.Request) (*http.Response, error)

func (fn publicTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestPublicTranslation(t *testing.T) {
	a := NewAssistant(func() string { return "vault" })
	text := "private & ? # + / 中文"
	for _, tc := range []struct {
		name, root, source, text string
		status                   int
		body, want               string
	}{
		{"select only", "vault", "en", text, 200, "{\"responseStatus\":200,\"responseData\":{\"translatedText\":\"译文\"}}", "译文"},
		{"network", "vault", "en", text, -1, "", ""},
		{"rate limit", "vault", "en", text, 429, text, ""},
		{"redirect", "vault", "en", text, 302, text, ""},
		{"quota", "vault", "en", text, 200, "{\"quotaFinished\":true,\"responseStatus\":429,\"responseData\":{\"translatedText\":\"quota\"}}", ""},
		{"bad response", "vault", "en", text, 200, text, ""},
		{"empty", "vault", "en", text, 200, "{\"responseStatus\":200}", ""},
		{"same language", "vault", "zh-CN", text, 0, "", ""},
		{"invalid language", "vault", "bad", text, 0, "", ""},
		{"switched vault", "other", "en", text, 0, "", ""},
		// 以 UTF-8 字节计算。未通过校验时不向外部发送任何内容。
		{"limit", "vault", "en", strings.Repeat("中", 166) + "ab", 200, "{\"responseStatus\":200,\"responseData\":{\"translatedText\":\"ok\"}}", "ok"},
		{"too long", "vault", "en", strings.Repeat("中", 167), 0, "", ""},
		{"blank", "vault", "en", " ", 0, "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			old := client.Transport
			t.Cleanup(func() { client.Transport = old })
			client.Transport = publicTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				q := r.URL.Query()
				if r.Method != "GET" || r.URL.Scheme != "https" || r.URL.Host != "api.mymemory.translated.net" || r.URL.Path != "/get" ||
					r.Header.Get("Authorization") != "" || len(q) != 2 || q.Get("q") != tc.text || q.Get("langpair") != "en|zh-CN" {
					t.Fatal("unexpected public request")
				}
				if tc.status < 0 {
					return nil, errors.New(text)
				}
				return &http.Response{StatusCode: tc.status, Header: http.Header{"Location": {"https://example.org/"}}, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})
			got, err := a.TranslatePublic(t.Context(), tc.root, tc.source, "zh-CN", tc.text)
			if (tc.status == 0) != (calls == 0) || calls > 1 || got != tc.want || (err == nil) != (tc.want != "") {
				t.Fatalf("calls=%d got=%q err=%v", calls, got, err)
			}
			if err != nil && (strings.Contains(err.Error(), "private") || strings.Contains(err.Error(), "q=")) {
				t.Error("error echoed selection")
			}
		})
	}
}
