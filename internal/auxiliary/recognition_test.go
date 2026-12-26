package auxiliary

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/zalando/go-keyring"
)

func TestRecognizeImage(t *testing.T) {
	keyring.MockInit()
	root := t.TempDir()
	a := NewAssistant(func() string { return root })
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 20, 12))); err != nil {
		t.Fatal(err)
	}
	data := "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var req struct {
			Model    string
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Model != "vision" || len(req.Messages) != 2 || !strings.Contains(string(req.Messages[0].Content), "LaTeX") {
			t.Error("unexpected vision request")
			w.WriteHeader(400)
			return
		}
		var parts []struct {
			Type  string
			Image struct{ URL string } `json:"image_url"`
		}
		if err := json.Unmarshal(req.Messages[1].Content, &parts); err != nil || len(parts) != 1 || parts[0].Type != "image_url" || parts[0].Image.URL != data {
			t.Error("wrong image")
		}
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"x^2"}}]}`)
	}))
	defer srv.Close()
	saved, err := a.Save(root, srv.URL, "vision", "test-key")
	if err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{"https://example.org", "data:image/png;base64,AQID"} {
		if _, err := a.Recognize(t.Context(), root, saved, "formula", invalid); err == nil {
			t.Fatal("accepted invalid data")
		}
	}
	if _, err := a.Recognize(t.Context(), root, ModelSettings{}, "formula", data); err == nil {
		t.Fatal("unconfirmed model")
	}
	if _, err := a.Recognize(t.Context(), "wrong", saved, "ocr", data); err == nil {
		t.Fatal("wrong vault")
	}
	if _, err := a.Recognize(t.Context(), root, saved, "other", data); err == nil {
		t.Fatal("unknown mode")
	}
	got, err := a.Recognize(t.Context(), root, saved, "formula", data)
	if err != nil || got.Text != "x^2" || calls.Load() != 1 {
		t.Fatal(got, err, calls.Load())
	}
}
