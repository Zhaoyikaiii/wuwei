//go:build !windows

package main

import (
	"context"
	"errors"
)

func recognizeCrop(context.Context, string) (string, error) {
	return "", errors.New("Windows OCR required")
}
