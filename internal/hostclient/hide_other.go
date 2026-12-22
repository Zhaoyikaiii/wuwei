//go:build !windows

package hostclient

import "os/exec"

func hideWindow(*exec.Cmd) {}
