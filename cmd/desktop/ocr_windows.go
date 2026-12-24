package main

import (
	"context"
	_ "embed"
	"encoding/base64"
	"errors"
	"image/png"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

//go:embed ocr.ps1
var ocrScript string

// Only a fixed script is executed. The PDF crop travels over stdin and never
// enters a command line, temporary file or external recognition service.
func recognizeCrop(ctx context.Context, data string) (string, error) {
	if len(data) > 20<<20 {
		return "", errors.New("OCR image too large")
	}
	cfg, err := png.DecodeConfig(base64.NewDecoder(base64.StdEncoding, strings.NewReader(data)))
	if err != nil || cfg.Width > 1801 || cfg.Height > 1801 {
		return "", errors.New("Invalid OCR image")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ocrScript)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	cmd.Stdin = strings.NewReader(data)
	out, err := cmd.Output()
	if err != nil {
		return "", errors.New(uiText("Windows 文字识别失败，请检查已安装的 OCR 语言包", "Windows OCR failed. Check installed OCR languages."))
	}
	return strings.TrimSpace(strings.TrimPrefix(string(out), "\uFEFF")), nil
}
