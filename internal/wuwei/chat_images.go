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
	"net/http"
	"os"
	"path/filepath"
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
	err = h.ensureAgent().SendInboxImages(ctx, req.Terminal, req.Instance, req.Text, func(call acp.InboxFileCall) (string, error) {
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
		if err != nil {
			return "", err
		}
		data, err := json.Marshal(paths)
		return string(data), err
	})
	if err != nil {
		apiError(w, http.StatusBadRequest, err)
		return
	}
	note := strings.TrimSpace(req.Text)
	if len(images) > 0 {
		label := fmt.Sprintf("附图 %d 张", len(images))
		if note != "" {
			note += "\n" + label
		} else {
			note = label
		}
	}
	h.recordedInputs.record(req.Terminal, req.Instance.PID, req.Instance.CreatedMS, note)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
