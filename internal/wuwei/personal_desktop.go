package wuwei

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"path"
	"strings"
)

// The desktop bridge has no listener and never dials a viewer-supplied URL.
// Only the same assistant handlers and validation used on the web are bound.
type PersonalReply struct {
	Status int    `json:"status"`
	Body   string `json:"body"`
}
type personalWriter struct {
	header http.Header
	status int
	strings.Builder
}

func (w *personalWriter) Header() http.Header    { return w.header }
func (w *personalWriter) WriteHeader(status int) { w.status = status }

func (l *Library) Personal(ctx context.Context, method, uri, body string) (PersonalReply, error) {
	u, err := url.ParseRequestURI(uri)
	if err != nil || u.IsAbs() || path.Clean(u.Path) != u.Path || !strings.HasPrefix(u.Path, "/api/personal/") || u.Path == "/api/personal/events" ||
		(method != "GET" && method != "POST" && method != "DELETE") {
		return PersonalReply{}, errors.New("无效的个人助手请求")
	}
	req, err := http.NewRequestWithContext(ctx, method, uri, strings.NewReader(body))
	if err != nil {
		return PersonalReply{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	mux := http.NewServeMux()
	l.host.personalRoutes(mux)
	writer := personalWriter{header: make(http.Header), status: http.StatusOK}
	mux.ServeHTTP(&writer, req)
	return PersonalReply{Status: writer.status, Body: writer.String()}, nil
}

func WatchPersonal(ctx context.Context, l *Library, machine string, emit func(string) error) error {
	h := &l.host
	frame, updates, off, err := h.subscribePersonalRoot(nil, machine)
	if err != nil {
		return err
	}
	defer off()
	if err := emit(frame); err != nil {
		return err
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-h.ctx.Done():
			return nil
		case frame, ok := <-updates:
			if !ok {
				return errors.New("个人助手需要重新连接")
			}
			if err := emit(frame); err != nil {
				return err
			}
		}
	}
}
