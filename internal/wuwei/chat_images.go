package wuwei

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"wuwei.local/app/internal/acp"
)

var imageBody = requestBody{7 << 20, "图片请求格式错误", true}

type chatImage struct {
	data []byte
	ext  string
}

// The browser resizes and normalizes photos. Never trust a supplied path,
// filename, MIME type or dimensions, even when the sender is the desktop app.
func checkChatImages(raw [][]byte) ([]chatImage, error) {
	if len(raw) == 0 || len(raw) > 3 {
		return nil, errors.New("每次可发送 1 至 3 张图片")
	}
	result := make([]chatImage, 0, len(raw))
	for _, data := range raw {
		if len(data) > 1536<<10 {
			return nil, errors.New("单张图片不能超过 1.5 MB")
		}
		cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil || (format != "jpeg" && format != "png") || cfg.Width > 2560 || cfg.Height > 2560 || cfg.Width < 1 || cfg.Height < 1 {
			return nil, errors.New("请上传有效的 JPEG 或 PNG 图片")
		}
		if _, _, err = image.Decode(bytes.NewReader(data)); err != nil {
			return nil, errors.New("图片文件已损坏")
		}
		result = append(result, chatImage{data, "." + format})
	}
	return result, nil
}

const chatImagesDir = ".wuwei/chat-images"

func storeChatImages(images []chatImage, write remoteFiles) ([]string, error) {
	var home string
	var root *os.Root
	var err error
	if write == nil {
		home, err = os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		root, err = os.OpenRoot(home)
		if err != nil {
			return nil, err
		}
		defer root.Close()
		if err = root.MkdirAll(chatImagesDir, 0700); err != nil {
			return nil, err
		}
	}
	names := make([]string, 0, len(images))
	for _, img := range images {
		name := chatImagesDir + "/" + rand.Text() + img.ext
		if write != nil {
			reply, err := write(fileOp{Action: "write", Path: name, Version: "missing", Data: img.data})
			if err != nil {
				return nil, err
			}
			if !strings.HasSuffix(strings.ReplaceAll(reply.Path, `\`, "/"), "/"+name) || strings.ContainsAny(reply.Path, "\r\n\x00") {
				return nil, errors.New("目标机器未确认图片路径")
			}
			names = append(names, reply.Path)
		} else {
			f, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
			if err != nil {
				return nil, err
			}
			_, err = f.Write(img.data)
			if err = errors.Join(err, f.Close()); err != nil {
				root.Remove(name)
				return nil, err
			}
			names = append(names, filepath.Join(home, name))
		}
	}
	return names, nil
}

func (h *libraryHost) sessionImages(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Terminal string              `json:"terminal"`
		Instance acp.HerdrInboxInput `json:"instance"`
		Text     string              `json:"text"`
		Images   [][]byte            `json:"images"`
	}
	if !imageBody.decode(w, r, &req) {
		return
	}
	images, err := checkChatImages(req.Images)
	if err != nil {
		apiError(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 105*time.Second)
	defer cancel()
	var names []string
	err = h.ensureAgent().SendInboxImages(ctx, req.Terminal, req.Instance, req.Text, func(call acp.InboxFileCall) ([]string, error) {
		var write remoteFiles
		if call != nil {
			write = func(op fileOp) (fileReply, error) {
				var reply fileReply
				raw, err := call(op)
				if err == nil {
					err = json.Unmarshal(raw, &reply)
				}
				return reply, err
			}
		}
		paths, err := storeChatImages(images, write)
		for _, path := range paths {
			names = append(names, filepath.Base(strings.ReplaceAll(path, "\\", "/")))
		}
		return paths, err
	})
	if err != nil {
		apiError(w, http.StatusBadRequest, err)
		return
	}
	note := strings.TrimSpace(req.Text)
	if note == "" && len(images) > 0 {
		note = fmt.Sprintf("附图 %d 张", len(images))
	}
	h.recordedInputs.record(req.Terminal, req.Instance.PID, req.Instance.CreatedMS, note, req.Instance.Turn, req.Instance.Status, names...)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// Codex can echo an empty clipboard tag, an image marker and the original
// Wuwei upload path. Only the opaque upload name can identify an attachment.
// Never open a clipboard path or other filesystem path from conversation text.
var (
	clipboardTag = regexp.MustCompile(`^<image name=(?:"\[Image #[0-9]+\]"|\[Image #[0-9]+\]) path="[^"\r\n]*[/\\]codex-clipboard-[\w-]+\.(?:png|jpe?g)">\s*</image>\s*`)
	imageMarker  = regexp.MustCompile(`^\[Image #[0-9]+\]\s*`)
	uploadName   = regexp.MustCompile(`^[A-Z2-7]{26}\.(?:jpeg|png)$`)
	uploadPath   = regexp.MustCompile(`^(?:[A-Za-z]:)?[/\\][^\r\n]*?[/\\]\.wuwei[/\\]chat-images[/\\]([A-Z2-7]{26}\.(?:jpeg|png))(?:\s+|$)`)
)

func sessionMessageImages(m *executionMessage) {
	if m.Role != "user" || len(m.ImageFiles) > 0 {
		return
	}
	body := strings.TrimSpace(m.Text)
	tags := 0
	for tags < 3 && clipboardTag.MatchString(body) {
		body = clipboardTag.ReplaceAllString(body, "")
		tags++
	}
	// Paths are pasted on their own line, including when several were sent.
	lines := strings.Split(body, "\n")
	for len(lines) > 0 && len(m.ImageFiles) < 3 {
		line := strings.TrimSpace(lines[len(lines)-1])
		var names []string
		for len(names) < 3 {
			match := uploadPath.FindStringSubmatch(line)
			if match == nil {
				break
			}
			names = append(names, match[1])
			line = strings.TrimPrefix(line, match[0])
		}
		if len(names) == 0 || line != "" || len(names)+len(m.ImageFiles) > 3 {
			break
		}
		m.ImageFiles = append(names, m.ImageFiles...)
		lines = lines[:len(lines)-1]
	}
	count := max(tags, len(m.ImageFiles))
	if count == 0 {
		return
	}
	body = strings.TrimSpace(strings.Join(lines, "\n"))
	for range count {
		body = imageMarker.ReplaceAllString(body, "")
	}
	if body == "" || len(m.ImageFiles) == 0 {
		body = strings.TrimSpace(body + fmt.Sprintf("\n附图 %d 张", count))
	}
	m.Text = body
}

func (h *libraryHost) sessionImage(ctx context.Context, w http.ResponseWriter, r *http.Request, agent agentSummary, messages []executionMessage) {
	query := r.URL.Query()
	name := query.Get("image")
	created, err := strconv.ParseUint(query.Get("created_ms"), 10, 64)
	if err != nil || !agent.Herdr || created == 0 || created != agent.Created || !uploadName.MatchString(name) ||
		!slices.ContainsFunc(messages, func(m executionMessage) bool {
			return m.Role == "user" && slices.Contains(m.ImageFiles, name)
		}) {
		http.NotFound(w, r)
		return
	}
	var data []byte
	if machine, _, remote := strings.Cut(agent.ID, "/"); remote {
		if machine == agent.Machine && toolMachine.MatchString(machine) {
			if read, _, err := h.wsAgentFiles(ctx, machine); err == nil {
				if file, err := read(fileOp{Action: "read", Path: chatImagesDir + "/" + name}); err == nil {
					data = file.Data
				}
			}
		}
	} else if home, err := os.UserHomeDir(); err == nil {
		if root, err := os.OpenRoot(filepath.Join(home, chatImagesDir)); err == nil {
			defer root.Close()
			if f, err := root.Open(name); err == nil {
				defer f.Close()
				if stat, err := f.Stat(); err == nil && stat.Mode().IsRegular() {
					data, _ = io.ReadAll(io.LimitReader(f, (1536<<10)+1))
				}
			}
		}
	}
	if _, err := checkChatImages([][]byte{data}); err != nil {
		http.NotFound(w, r)
		return
	}
	writeJSON(w, http.StatusOK, data)
}
