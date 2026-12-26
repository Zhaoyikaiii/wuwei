// Package pdfocr reads local images. Coordinates use a top-left origin,
// normalized to the image dimensions so the reader can restore them at any zoom.
package pdfocr

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image/png"
	"strings"
)

type Line struct {
	Text string  `json:"text"`
	X0   float64 `json:"x0"`
	Y0   float64 `json:"y0"`
	X1   float64 `json:"x1"`
	Y1   float64 `json:"y1"`
}

func (l Line) Valid() bool {
	return strings.TrimSpace(l.Text) != "" && l.X0 >= 0 && l.Y0 >= 0 && l.X1 <= 1 && l.Y1 <= 1 && l.X0 < l.X1 && l.Y0 < l.Y1
}

func Decode(url string) ([]byte, error) {
	data, ok := strings.CutPrefix(url, "data:image/png;base64,")
	if !ok || len(data) > 24<<20 {
		return nil, errors.New("无效的 PNG 图像")
	}
	raw, err := base64.StdEncoding.DecodeString(data)
	cfg, e := png.DecodeConfig(bytes.NewReader(raw))
	if err != nil || e != nil || cfg.Width > 2050 || cfg.Height > 2050 {
		return nil, errors.New("请缩小 PDF 识别区域")
	}
	return raw, nil
}

func Read(ctx context.Context, raw []byte) ([]Line, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	lines, err := recognize(ctx, raw)
	if err != nil {
		return nil, err
	}
	out := lines[:0]
	for _, l := range lines {
		if l.Valid() {
			out = append(out, l)
		}
	}
	if len(out) == 0 {
		return nil, errors.New("未识别到文字，请重新框选")
	}
	return out, ctx.Err()
}
