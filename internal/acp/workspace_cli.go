package acp

import (
	"crypto/sha256"
	_ "embed"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"wuwei.local/app/internal/hostclient"
)

//go:embed workspace_cli.py
var workspaceCLI string

// The files are identical across terminals. Only the environment selects a
// workspace, and the launcher never receives a credential in its arguments.
var windowsCLIDir = sync.OnceValues(func() (string, error) {
	cache, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	return installWindowsCLI(cache)
})

func installWindowsCLI(cache string) (string, error) {
	const shim = "@echo off\r\npython.exe -I \"%%~dp0wuwei_cli.py\" %s \"\" %%*\r\n"
	digest := sha256.Sum256([]byte(workspaceCLI + shim))
	dir := filepath.Join(cache, "Wuwei", "workspace-cli", fmt.Sprintf("%x", digest[:10]))
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(dir, "wuwei_cli.py"), []byte(workspaceCLI), 0600); err != nil {
		return "", err
	}
	for _, name := range []string{"codex", "claude", "agy"} {
		if err := os.WriteFile(filepath.Join(dir, name+".cmd"), []byte(fmt.Sprintf(shim, name)), 0600); err != nil {
			return "", err
		}
	}
	return dir, nil
}

type windowsHostdCLIKey struct{ cache, bin string }

var (
	windowsHostdCLIMu   sync.Mutex
	windowsHostdCLIDirs = make(map[windowsHostdCLIKey]string)
)

func installWindowsHostdCLI(cache, hostdBin string) (string, error) {
	if strings.TrimSpace(hostdBin) == "" || strings.ContainsAny(hostdBin, "\x00\r\n\"%&|<>^!") {
		return "", fmt.Errorf("unsafe wuwei-hostd path for Windows launcher")
	}
	hostdBin = filepath.Clean(hostdBin)
	key := windowsHostdCLIKey{filepath.Clean(cache), hostdBin}
	windowsHostdCLIMu.Lock()
	defer windowsHostdCLIMu.Unlock()
	if dir, ok := windowsHostdCLIDirs[key]; ok {
		return dir, nil
	}

	digest := sha256.New()
	shims := make(map[string][]byte)
	for _, name := range []string{"codex", "claude", "agy"} {
		data := fmt.Appendf(nil, "@echo off\r\n\"%s\" launch --agent %s -- %%*\r\n", hostdBin, name)
		shims[name+".cmd"] = data
		digest.Write(data)
	}
	dir := filepath.Join(cache, "Wuwei", "workspace-hostd", fmt.Sprintf("%x", digest.Sum(nil)[:5]))
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	for file, data := range shims {
		if err := os.WriteFile(filepath.Join(dir, file), data, 0600); err != nil {
			return "", err
		}
	}
	windowsHostdCLIDirs[key] = dir
	return dir, nil
}

func workspaceCommand(command string) string {
	base := strings.ToLower(filepath.Base(command))
	switch filepath.Ext(base) {
	case ".cmd", ".exe", ".ps1", ".bat":
		base = strings.TrimSuffix(base, filepath.Ext(base))
	}
	switch base {
	case "codex", "claude", "agy":
		return base
	}
	return ""
}

func workspaceArgs(params map[string]any) (argv []string, target, name string) {
	argv, _ = params["argv"].([]string)
	if len(argv) > 0 {
		target = argv[0]
		name = workspaceCommand(target)
	}
	return
}

func configureWorkspaceCLI(params map[string]any, env map[string]string) error {
	if runtime.GOOS != "windows" {
		configureUnixWorkspaceCLI(params, env)
		return nil
	}
	argv, target, name := workspaceArgs(params)
	if os.Getenv("WUWEI_HOSTD_DISABLE") != "1" {
		if hostdBin, ok := hostclient.FindBinary(os.Getenv("PATH")); ok {
			// A bundled bin/wuwei-hostd.exe must also work from the terminal's cwd.
			hostdBin, err := filepath.Abs(hostdBin)
			if err != nil {
				return fmt.Errorf("定位 wuwei-hostd: %w", err)
			}
			cache, err := os.UserCacheDir()
			if err != nil {
				return fmt.Errorf("准备工作组 MCP 启动器: %w", err)
			}
			dir, err := installWindowsHostdCLI(cache, hostdBin)
			if err != nil {
				return fmt.Errorf("准备工作组 MCP 启动器: %w", err)
			}
			env["PATH"] = dir + ";" + os.Getenv("PATH")
			if name != "" {
				params["argv"] = append([]string{hostdBin, "launch", "--agent", name, "--target", target, "--"}, argv[1:]...)
			}
			return nil
		}
	}
	dir, err := windowsCLIDir()
	if err != nil {
		return fmt.Errorf("准备工作组 MCP 启动器: %w", err)
	}
	env["PATH"] = dir + ";" + os.Getenv("PATH")
	if name != "" {
		params["argv"] = append([]string{"python.exe", "-I", filepath.Join(dir, "wuwei_cli.py"), name, target}, argv[1:]...)
	}
	return nil
}

func configureUnixWorkspaceCLI(params map[string]any, env map[string]string) {
	argv, target, name := workspaceArgs(params)
	// Leave custom programs and templates untouched.
	if name == "" && len(argv) > 0 {
		switch filepath.Base(target) {
		case "sh", "bash", "zsh", "fish":
		default:
			return
		}
	}
	if os.Getenv("WUWEI_HOSTD_DISABLE") == "1" {
		env["WUWEI_HOSTD_DISABLE"] = "1"
	}
	env["WUWEI_CLI_SOURCE"] = workspaceCLI
	args := []string{"sh", "-c", workspaceShell, "wuwei-shell"}
	if name != "" {
		args = append(args, "agent", name)
	} else if line, ok := params["line"].(string); ok {
		delete(params, "line")
		args = append(args, "line", line)
	} else {
		args = append(args, "shell")
	}
	params["argv"] = append(args, argv...)
}

// The user's normal startup files run before the final PATH prepend. This
// matters when .bashrc or .zshrc adds npm or ~/.local/bin at the front.
//
//go:embed workspace_shell.sh
var workspaceShell string
