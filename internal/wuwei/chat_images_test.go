package wuwei

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testPhoto(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 12, 8))); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestChatImages(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	call("init", map[string]any{"dir": t.TempDir(), "bind": true}, http.StatusOK, nil)
	data := testPhoto(t)
	for _, images := range [][][]byte{nil, {data[:len(data)/2]}, {[]byte("not a photo")}, {data, data, data, data}, {make([]byte, 1536<<10+1)}} {
		call("chat-images", map[string]any{"message": "see", "images": images}, 400, nil)
	}
	call("session-images", map[string]any{"text": "stale", "terminal": "t1", "images": [][]byte{data}}, 400, nil)
	call("chat-images", map[string]any{"message": "see", "images": [][]byte{data}, "agent_id": "t1"}, 400, nil)
	var received string
	chatModel(t, h, func(input string) string { received = input; return `{"reply":"read","triggered_skills":[]}` })
	call("chat-images", map[string]any{"message": "see", "images": [][]byte{data}}, 202, nil)
	history := waitChatIdle(t, call)
	if len(history.Messages) != 2 || history.Messages[0].Content != "see" || history.Messages[1].Content != "read" {
		t.Fatalf("image turn: %+v", history)
	}
	home, _ := os.UserHomeDir()
	files, _ := filepath.Glob(filepath.Join(home, chatImagesDir, "*.png"))
	if len(files) != 1 || !strings.Contains(received, filepath.Base(files[0])) || !strings.Contains(received, "image_paths") || strings.Contains(received, base64.StdEncoding.EncodeToString(data)) {
		t.Fatal("only a generated attachment path should be supplied to this turn")
	}
	saved, err := os.ReadFile(files[0])
	if err != nil || !bytes.Equal(saved, data) {
		t.Fatal("image missing", err)
	}
	awaitChat(t, call, map[string]any{"message": "next"}, nil)
	if strings.Contains(received, filepath.Base(files[0])) || strings.Contains(received, "image_paths") {
		t.Fatal("image leaked into another turn")
	}
}
