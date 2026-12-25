package auxiliary

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/zalando/go-keyring"
)

func TestDesktopActions(t *testing.T) {
	// Never read or replace the developer's actual OS credentials in tests.
	keyring.MockInit()
	root := t.TempDir()
	a := NewAssistant(func() string { return root })
	const selection = "Only this **Markdown** selection."
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		i := int(calls.Add(1)) - 1
		if r.Method != "POST" || r.URL.Path != "/v1/chat/completions" || r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer test-secret" {
			t.Error("missing authorization")
		}
		var req struct {
			Model    string
			Messages []struct{ Role, Content string }
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Messages) != 2 ||
			req.Messages[0].Role != "system" || req.Messages[1].Role != "user" {
			t.Error("expected a system instruction and one user message")
			w.WriteHeader(400)
			return
		}
		if i == 0 {
			if req.Model != "probe" || req.Messages[1].Content != "Test" {
				t.Error("connection test must use only the draft and a fixed message")
			}
		} else {
			wants := []string{"Simplified Chinese", "Japanese", "Polish", "Summarize"}
			if req.Model != "saved" || req.Messages[1].Content != selection || i > len(wants) || !strings.Contains(req.Messages[0].Content, wants[i-1]) {
				t.Errorf("invalid action %d", i)
			}
		}
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"仅翻译选区。"},"finish_reason":"stop"}]}`)
	}))
	defer server.Close()
	url := server.URL + "/v1"
	if err := a.TestConnection(t.Context(), root, url+"/chat/completions", "probe", "test-secret"); err != nil {
		t.Fatal(err)
	}
	if saved, err := a.Settings(root); err != nil || saved.Configured {
		t.Fatal("probe persisted settings")
	}
	if _, err := a.Save(root, url+"/", "first", "initial-key"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Save(root, url, "rotated", "test-secret"); err != nil {
		t.Fatal(err)
	}
	saved, err := a.Save(root, url, "saved", "")
	if err != nil || saved != (ModelSettings{BaseURL: url, Model: "saved", Configured: true}) {
		t.Fatalf("model update: %v %v", saved, err)
	}
	wire, err := json.Marshal(saved)
	if err != nil || strings.Contains(string(wire), "secret") || strings.Contains(string(wire), "key") {
		t.Error("settings exposed a credential")
	}
	reopened := NewAssistant(func() string { return root })
	if s, err := reopened.Settings(root); err != nil || s != saved {
		t.Error("settings did not survive reopening")
	}
	for _, action := range [][2]string{{"translate", "zh-CN"}, {"translate", "ja"}, {"polish", ""}, {"summarize", ""}} {
		if got, err := reopened.Run(t.Context(), root, saved, action[0], action[1], selection); err != nil || got != "仅翻译选区。" {
			t.Errorf("%s: %q %v", action[0], got, err)
		}
	}
	if _, err := a.Save(root, url, "changed", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.Run(t.Context(), root, saved, "translate", "en", selection); err == nil || calls.Load() != 5 {
		t.Error("sent text after the destination changed")
	}
	if err := a.Clear(root); err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.Run(t.Context(), root, saved, "translate", "en", selection); err == nil || calls.Load() != 5 {
		t.Error("cleared credentials still usable")
	}
}

func TestListModels(t *testing.T) {
	keyring.MockInit()
	const catalog = `{"data":[{"id":"zeta"},{"id":" alpha "},{"id":"zeta"},{"id":""}]}`
	const first = `{"data":[{"id":"a/b+"}],"has_more":true,"last_id":"a/b+"}`
	// 所有请求只发到测试服务。首次填写、重用密钥和替换密钥都不应写入配置。
	for _, tc := range []struct {
		name, key, body string
		saved           bool
		status          int
		want            []string
	}{
		{"首次加载并去重排序", "draft-key", catalog, false, 200, []string{"alpha", "zeta"}},
		{"复用同一地址的密钥", "", catalog, true, 200, []string{"alpha", "zeta"}},
		{"新密钥覆盖旧密钥并翻页", "draft-key", first, true, 200, []string{"a/b+", "second"}},
		{"空列表", "draft-key", `{"data":[]}`, false, 200, nil},
		{"缺少模型标识", "draft-key", `{"data":[{}]}`, false, 200, nil},
		{"分页缺少游标", "draft-key", `{"data":[{"id":"one"}],"has_more":true}`, false, 200, nil},
		{"无效响应", "draft-key", "draft-key", false, 200, nil},
		{"鉴权失败", "draft-key", "draft-key", false, 401, nil},
		{"禁止重定向", "draft-key", "draft-key", false, 307, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			a := NewAssistant(func() string { return root })
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.URL.Path != "/v1/models" || r.ContentLength != 0 {
					t.Errorf("unexpected model request %s %s", r.Method, r.URL)
				}
				key := tc.key
				if key == "" {
					key = "saved-key"
				}
				if r.Header.Get("Authorization") != "Bearer "+key {
					t.Error("wrong credential")
				}
				if r.URL.RawQuery != "" {
					if r.URL.Query().Get("after") != "a/b+" {
						t.Error("incorrect cursor")
					}
					_, _ = io.WriteString(w, `{"data":[{"id":"second"}]}`)
					return
				}
				w.Header().Set("Location", "/other")
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			base := server.URL + "/v1"
			if tc.saved {
				if _, err := a.Save(root, base, "previous", "saved-key"); err != nil {
					t.Fatal(err)
				}
			}
			got, err := a.ListModels(t.Context(), root, base+"/chat/completions/", tc.key)
			if !slices.Equal(got, tc.want) || (err != nil) != (tc.want == nil) {
				t.Fatalf("models = %v, err = %v", got, err)
			}
			if err != nil && strings.Contains(err.Error(), "draft-key") {
				t.Error("leaked provider response")
			}
			c, err := readCredential(root)
			if err != nil || (tc.saved && (c.Model != "previous" || c.Key != "saved-key")) || (!tc.saved && c.Key != "") {
				t.Error("listing persisted draft settings")
			}
		})
	}
}

func TestRejectUnsafeConfigurationAndInput(t *testing.T) {
	keyring.MockInit()
	root := t.TempDir()
	a := NewAssistant(func() string { return root })
	saved, err := a.Save(root, "https://example.org/v1", "model", "test-secret")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range [][3]string{
		{"http://example.org/v1", "model", "key"},
		{"https://name:password@example.org", "model", "key"},
		{"https://example.org?key=abc", "model", "key"},
		{"https://example.org/v2", "model", ""},
		{"https://other.example.org/v1", "model", ""},
		{"https://example.org/v1", "", "key"},
		{"https://example.org/v1", "model", "key\nextra"},
	} {
		if _, err := a.Save(root, tc[0], tc[1], tc[2]); err == nil {
			t.Errorf("accepted invalid configuration %s", tc[0])
		}
	}
	for _, base := range []string{"https://other.example.org/v1", "https://example.org/v2"} {
		if _, err := a.ListModels(t.Context(), root, base, ""); err == nil || !strings.Contains(err.Error(), "API Key") {
			t.Fatal("list reused an existing credential at another base URL")
		}
	}
	if err := a.TestConnection(t.Context(), root, "https://other.example.org", "model", ""); err == nil || !strings.Contains(err.Error(), "API Key") {
		t.Fatal("probe reused an existing credential at another base URL")
	}
	for _, tc := range [][3]string{{"translate", "en", " "}, {"translate", "en", strings.Repeat("字", 16001)}, {"translate", "invalid", "text"}, {"unknown", "en", "text"}} {
		if _, err := a.Run(t.Context(), root, saved, tc[0], tc[1], tc[2]); err == nil {
			t.Error("accepted invalid input")
		}
	}
	if saved, err := a.Settings(root); err != nil || saved.BaseURL != "https://example.org/v1" || saved.Model != "model" {
		t.Error("invalid settings overwrote saved configuration")
	}
}

func TestProviderErrorsStayPrivate(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
	}{
		{401, "test-secret"}, {429, "private text"}, {200, "invalid"},
		{200, `{"choices":[]}`}, {200, `{"choices":[{"message":{"content":""}}]}`},
		{200, `{"choices":[{"finish_reason":"length","message":{"content":"partial"}}]}`},
		{307, "redirect"},
	} {
		t.Run(fmt.Sprint(tc.status), func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/chat/completions" {
					t.Error("unexpected redirect")
				}
				w.Header().Set("Location", "/other")
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer s.Close()
			c := credential{s.URL, "model", "test-secret"}
			text, err := c.complete(t.Context(), "instruction", "private text")
			if text != "" || err == nil || strings.Contains(err.Error(), "test-secret") || strings.Contains(err.Error(), "private text") {
				t.Error("invalid or sensitive response returned to renderer")
			}
		})
	}
}
