//go:build !darwin

package pdfocr

import (
	"bytes"
	"context"
	"errors"
	"image/png"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

func recognize(ctx context.Context, raw []byte) ([]Line, error) {
	tool, err := exec.LookPath("tesseract")
	if err != nil {
		return nil, errors.New("本机识别需要安装 Tesseract，也可选择支持图片的辅助模型")
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	langs, _ := exec.CommandContext(ctx, tool, "--list-langs").Output()
	language := "eng"
	if strings.Contains(string(langs), "chi_sim") {
		language = "chi_sim+eng"
	}
	cmd := exec.CommandContext(ctx, tool, "stdin", "stdout", "-l", language, "tsv")
	cmd.Stdin = bytes.NewReader(raw)
	output, err := cmd.Output()
	if err != nil {
		return nil, errors.New("Tesseract 识别失败，请检查语言包")
	}
	var lines []Line
	var previous string
	for row := range strings.SplitSeq(string(output), "\n") {
		cols := strings.SplitN(row, "\t", 12)
		if len(cols) != 12 || cols[0] != "5" || strings.TrimSpace(cols[11]) == "" {
			continue
		}
		number := func(i int) float64 { n, _ := strconv.Atoi(cols[i]); return float64(n) }
		w, h := float64(cfg.Width), float64(cfg.Height)
		key := strings.Join(cols[1:5], "/")
		line := Line{strings.TrimSpace(cols[11]), number(6) / w, number(7) / h, (number(6) + number(8)) / w, (number(7) + number(9)) / h}
		if !line.Valid() {
			continue
		}
		if key == previous {
			prev := &lines[len(lines)-1]
			prev.Text += " " + line.Text
			prev.X0 = min(prev.X0, line.X0)
			prev.X1 = max(prev.X1, line.X1)
			prev.Y0 = min(prev.Y0, line.Y0)
			prev.Y1 = max(prev.Y1, line.Y1)
		} else {
			lines = append(lines, line)
		}
		previous = key
	}
	return lines, nil
}
