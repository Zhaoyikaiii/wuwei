// Wuwei's client window uses the server's viewer and has no local library or native bindings.
package main

import (
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/egoist/mygo"
)

func serverOrigin() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, "Wuwei", "server.txt")
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return origin(strings.TrimSpace(string(raw)))
}

func origin(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
		(u.EscapedPath() != "" && u.EscapedPath() != "/") || strings.ContainsAny(raw, "?#\\") {
		return "", fmt.Errorf("请在 Wuwei/server.txt 中填写服务器的 HTTPS 地址")
	}
	return "https://" + u.Host + "/", nil
}

// WebView2 reports a failed navigation before it opens the sign-in prompt.
// A modal retry dialog at that point would block the native prompt.
func isAuthChallenge(goos string, code int) bool {
	const (
		webView2ServerAuth = 17 // HTTP 401
		webView2ProxyAuth  = 18 // HTTP 407
	)
	return goos == "windows" && (code == webView2ServerAuth || code == webView2ProxyAuth)
}

func clientWindow(server string) *mygo.Window {
	w := mygo.NewWindow(mygo.WindowOptions{
		Title: "Wuwei", URL: server, StateKey: "client",
		Width: 1440, Height: 920, MinWidth: 880, MinHeight: 560,
		Page: mygo.PageOptions{Untrusted: true},
	})
	w.Page().SetWindowOpenHandler(func(r mygo.WindowOpenRequest) *mygo.WindowOptions {
		if u, err := url.Parse(r.URL); r.UserInitiated && err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" {
			go mygo.Shell.OpenExternal(r.URL)
		}
		return nil
	})
	w.Page().OnDidFailLoad(func(e *mygo.LoadError) {
		if isAuthChallenge(runtime.GOOS, e.Code) {
			return
		}
		go func() {
			result, err := mygo.Dialog.Message(mygo.MessageOptions{
				Parent: w, Title: "Wuwei", Message: "无法连接 Wuwei 服务器",
				Detail: server + "\n" + e.Description, Buttons: []string{"重试", "关闭"}, CancelButton: 1,
			})
			if w.IsDestroyed() {
				return
			}
			if err == nil && result.Button == 0 {
				_ = w.Page().LoadURL(server)
			} else {
				w.Close()
			}
		}()
	})
	return w
}

func main() {
	app := mygo.App
	app.SetName("Wuwei")
	if !app.RequestSingleInstanceLock() {
		return
	}
	var w *mygo.Window
	app.OnSecondInstance(func(_ []string, _ string) {
		if w != nil && !w.IsDestroyed() {
			if w.IsMinimized() {
				w.Restore()
			}
			w.Show()
			w.Focus()
		}
	})
	app.OnReady(func() {
		server, err := serverOrigin()
		if err != nil {
			go func() {
				mygo.Dialog.Error("无法读取 Wuwei 服务器地址", err.Error())
				app.Quit()
			}()
			return
		}
		w = clientWindow(server)
	})
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
