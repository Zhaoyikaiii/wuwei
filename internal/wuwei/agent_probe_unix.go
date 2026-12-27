//go:build !windows

package wuwei

import "os/exec"

func hideProbeWindow(*exec.Cmd) {}
