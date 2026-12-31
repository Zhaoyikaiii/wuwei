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

func TestSessionMessageImages(t *testing.T) {
	const first = "CQIUX6EM2KYHCDLPWIFWUV7KUL.jpeg"
	const second = "JMGNPIRGRVZOQK74A57454UUUM.jpeg"
	const tag = `<image name="[Image #1]" path="/data/tmp/codex-clipboard-9C8tm5.jpeg">` + "\n\n</image>\n\n"
	const uploads = "/root/.wuwei/chat-images/" + first + " /root/.wuwei/chat-images/" + second
	raw := tag + "[Image #1] 这里我没有全选的按钮\n" + uploads
	msg := executionMessage{Role: "user", Text: raw, At: 2000}
	sessionMessageImages(&msg)
	if msg.Text != "这里我没有全选的按钮" || strings.Join(msg.ImageFiles, " ") != first+" "+second {
		t.Fatalf("expected caption and ordered uploads, got %+v", msg)
	}
	// Live Codex transcripts can omit the quotes around the image name.
	unquoted := executionMessage{Role: "user", Text: strings.Replace(raw, `name="[Image #1]"`, `name=[Image #1]`, 1)}
	sessionMessageImages(&unquoted)
	if unquoted.Text != msg.Text || strings.Join(unquoted.ImageFiles, " ") != first+" "+second {
		t.Fatalf("unquoted image name: %+v", unquoted)
	}
	windows := executionMessage{Role: "user", Text: "截图\r\n" + `C:\Users\Ada Lee\.wuwei\chat-images\` + first}
	sessionMessageImages(&windows)
	if windows.Text != "截图" || len(windows.ImageFiles) != 1 || windows.ImageFiles[0] != first {
		t.Fatalf("Windows upload: %+v", windows)
	}
	for _, m := range []executionMessage{
		{Role: "assistant", Text: raw},
		{Role: "user", Text: "请看 /tmp/example.png\n[Image #1] 这是文档示例"},
		{Role: "user", Text: "/root/.wuwei/chat-images/../../private.png"},
		{Role: "user", Text: "<image name=\"[Image #1]\" path=\"/etc/other\"></image>"},
	} {
		before := m.Text
		sessionMessageImages(&m)
		if m.Text != before || len(m.ImageFiles) != 0 {
			t.Fatalf("unexpected rewrite: %+v", m)
		}
	}
	duplicate := executionMessage{At: 2100, Role: "user", Text: tag + "[Image #1] " + msg.Text}
	merged := mergeExecutionMessages([]executionMessage{duplicate}, []executionMessage{msg}, 1000)
	merged = reconcileRecordedInputs(merged, []recordedInput{{At: 2150, Text: msg.Text, ImageFiles: []string{first, second}}}, 1000, true)
	if len(merged) != 1 || merged[0].Text != msg.Text || len(merged[0].ImageFiles) != 2 {
		t.Fatalf("duplicate delivery: %+v", merged)
	}
}
