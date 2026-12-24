package wuwei

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"wuwei.local/app/internal/index"
)

type AnnotationReply struct {
	ID        string `json:"id"`
	Question  string `json:"question"`
	Answer    string `json:"answer"`
	CreatedAt int64  `json:"created_at"`
}

// Quotes and notes belong to a vault document, independently of its cards.
// Line is the Markdown block's first source line, offset counts rendered UTF-16
// units within it. PDF lines are [page, x0, y0, x1, y1] in page coordinates.
type Annotation struct {
	DeletedAt  int64             `json:"deleted_at,omitempty"`
	Replies    []AnnotationReply `json:"replies,omitempty"`
	Knowledge  string            `json:"knowledge,omitempty"`
	ReviewAt   int64             `json:"review_at,omitempty"`
	Area       bool              `json:"area,omitempty"`
	ID         string            `json:"id"`
	Quote      string            `json:"quote"`
	Note       string            `json:"note"`
	Line       int               `json:"line,omitempty"`
	Offset     int               `json:"offset,omitempty"`
	Page       int               `json:"page,omitempty"`
	Lines      []float32         `json:"lines,omitempty"`
	Color      string            `json:"color,omitempty"`
	Resolved   bool              `json:"resolved,omitempty"`
	Context    string            `json:"context,omitempty"`
	CreatedAt  int64             `json:"created_at,omitempty"`
	UpdatedAt  int64             `json:"updated_at,omitempty"`
	SourceHash string            `json:"source_hash,omitempty"`
}

type AnnotationDeletion struct {
	ID        string `json:"id"`
	DeletedAt int64  `json:"deleted_at"`
}
type AnnotationSet struct {
	Trash      []Annotation         `json:"trash,omitempty"`
	Deleted    []AnnotationDeletion `json:"deleted,omitempty"`
	Path       string               `json:"path"`
	Hash       string               `json:"hash"`
	Items      []Annotation         `json:"items"`
	SourceHash string               `json:"source_hash,omitempty"`
}

type AnnotationRequest struct {
	Path         string       `json:"path"`
	ExpectedHash string       `json:"expected_hash,omitempty"`
	Items        []Annotation `json:"items,omitempty"`
}

func validAnnotations(items []Annotation, pdf bool) bool {
	ids := make(map[string]bool)
	for _, m := range items {
		if m.ID == "" || ids[m.ID] || strings.TrimSpace(m.Note) == "" && strings.TrimSpace(m.Quote) == "" {
			return false
		}
		ids[m.ID] = true
		if m.DeletedAt < 0 || m.ReviewAt < 0 || m.Area && (!pdf || len(m.Lines) != 5) {
			return false
		}
		if m.Knowledge != "" && (!fs.ValidPath(m.Knowledge) || strings.Contains(m.Knowledge, "\\") || !strings.EqualFold(filepath.Ext(m.Knowledge), ".md")) {
			return false
		}
		for _, r := range m.Replies {
			if r.ID == "" || strings.TrimSpace(r.Answer) == "" || r.CreatedAt < 0 {
				return false
			}
		}
		switch m.Color {
		case "", "yellow", "orange", "green", "blue":
		default:
			return false
		}
		if m.CreatedAt < 0 || m.UpdatedAt < m.CreatedAt || len(m.Context) > 8192 {
			return false
		}
		if !pdf {
			if m.Line < 1 || m.Offset < 0 || m.Page != 0 || len(m.Lines) != 0 || strings.TrimSpace(m.Quote) == "" {
				return false
			}
			continue
		}
		if m.Page < 1 || m.Line != 0 || m.Offset != 0 || len(m.Lines)%5 != 0 || (len(m.Lines) == 0) != (m.Quote == "") {
			return false
		}
		for i := 0; i < len(m.Lines); i += 5 {
			r := m.Lines[i : i+5]
			if r[0] != float32(int(r[0])) || int(r[0]) < m.Page || i == 0 && int(r[0]) != m.Page || r[3] <= r[1] || r[4] <= r[2] {
				return false
			}
		}
	}
	return true
}

func (a *application) annotationFile(path string) string {
	return filepath.Join(a.dataDir, "annotations", vaultHash(a.root), fmt.Sprintf("%x.json", sha256.Sum256([]byte(path))))
}

func (a *application) loadAnnotations(path string) (AnnotationSet, error) {
	set := AnnotationSet{Path: path, Items: []Annotation{}}
	raw, err := os.ReadFile(a.annotationFile(path))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return set, err
	}
	if err == nil {
		if err := json.Unmarshal(raw, &set.Items); err != nil {
			return set, err
		}
		if set.Items == nil || !validAnnotations(set.Items, strings.EqualFold(filepath.Ext(path), ".pdf")) {
			return set, errors.New("标注数据无效")
		}
	}
	for _, m := range set.Items {
		if m.DeletedAt > 0 {
			set.Trash = append(set.Trash, m)
		}
	}
	set.Items = slices.DeleteFunc(set.Items, func(m Annotation) bool { return m.DeletedAt > 0 })
	set.Hash = fmt.Sprintf("%x", sha256.Sum256(raw))
	return set, nil
}

var annotationMu sync.Mutex

func (a *application) annotationSource(ctx context.Context, path string) (string, error) {
	if !fs.ValidPath(path) || strings.Contains(path, "\\") || a.dataDir == "" {
		return "", index.ErrInvalidEdit
	}
	if strings.EqualFold(filepath.Ext(path), ".pdf") {
		return index.PDFHash(ctx, a.root, path)
	}
	db, _ := a.store.Databases()
	var hash string
	err := db.QueryRowContext(ctx, "SELECT content_hash FROM notes WHERE path=?", path).Scan(&hash)
	return hash, err
}

func writeAnnotationFile(file string, raw []byte) error {
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(file), ".marks-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, writeErr := tmp.Write(raw)
	if err := errors.Join(writeErr, tmp.Close()); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), file)
}

// A document may be moved outside Wuwei. Only relocate an exact content
// match when the previous path has disappeared. Copies retain separate marks.
func (a *application) originFile(hash string) string {
	return filepath.Join(a.dataDir, "annotations", vaultHash(a.root), "sources", hash)
}

func (a *application) recoverMovedMarks(path, hash string) (bool, error) {
	raw, err := os.ReadFile(a.originFile(hash))
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	from := string(raw)
	if from == path || !fs.ValidPath(from) || strings.Contains(from, "\\") || !strings.EqualFold(filepath.Ext(from), filepath.Ext(path)) {
		return false, nil
	}
	if _, err := os.Lstat(filepath.Join(a.root, filepath.FromSlash(from))); err == nil {
		return false, nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return false, err
	}
	old, err := a.loadAnnotations(from)
	if err != nil {
		return false, err
	}
	if !slices.ContainsFunc(slices.Concat(old.Items, old.Trash), func(m Annotation) bool { return m.SourceHash == hash }) {
		return false, nil
	}
	if err := os.Rename(a.annotationFile(from), a.annotationFile(path)); err != nil {
		return false, err
	}
	return true, writeAnnotationFile(a.originFile(hash), []byte(path))
}

// The same atomic replacement persists live marks and the local recycle bin.
// Deleted text never leaves this device in a sync bundle or an MCP reply.
func (a *application) saveAnnotations(set AnnotationSet, items []Annotation) error {
	file := a.annotationFile(set.Path)
	live := make(map[string]bool, len(items))
	for _, m := range items {
		if m.DeletedAt != 0 {
			return index.ErrInvalidEdit
		}
		live[m.ID] = true
	}
	all := slices.Clone(items)
	for _, m := range set.Trash {
		if !live[m.ID] {
			all = append(all, m)
		}
	}
	now := time.Now().UnixMilli()
	for _, m := range set.Items {
		if !live[m.ID] {
			m.DeletedAt = now
			all = append(all, m)
		}
	}
	if len(all) == 0 {
		return nil
	}
	raw, err := json.Marshal(all)
	if err != nil {
		return err
	}
	if err := writeAnnotationFile(a.originFile(set.SourceHash), []byte(set.Path)); err != nil {
		return err
	}
	return writeAnnotationFile(file, raw)
}

func canvasAnnotations(a *application, ctx context.Context, req AnnotationRequest) (AnnotationSet, error) {
	hash, err := a.annotationSource(ctx, req.Path)
	if err != nil {
		return AnnotationSet{}, err
	}
	pdf := strings.EqualFold(filepath.Ext(req.Path), ".pdf")
	annotationMu.Lock()
	defer annotationMu.Unlock()
	old, err := a.loadAnnotations(req.Path)
	if err != nil {
		return AnnotationSet{}, err
	}
	old.SourceHash = hash
	if req.ExpectedHash == "" {
		if req.Items != nil {
			return AnnotationSet{}, index.ErrInvalidEdit
		}
		if len(old.Items) == 0 && len(old.Trash) == 0 {
			moved, err := a.recoverMovedMarks(req.Path, hash)
			if err != nil || !moved {
				return old, err
			}
			a.workspace.signal()
			old, err = a.loadAnnotations(req.Path)
			old.SourceHash = hash
		}
		return old, err
	}
	if req.Items == nil || !validAnnotations(req.Items, pdf) {
		return AnnotationSet{}, index.ErrInvalidEdit
	}
	if req.ExpectedHash != old.Hash {
		return AnnotationSet{}, errors.New("标注已在其他窗口更改，请重新打开卡片")
	}
	for i := range req.Items {
		if req.Items[i].SourceHash == "" {
			req.Items[i].SourceHash = hash
		}
	}
	if err := a.saveAnnotations(old, req.Items); err != nil {
		return AnnotationSet{}, err
	}
	a.workspace.signal()
	saved, err := a.loadAnnotations(req.Path)
	saved.SourceHash = hash
	return saved, err
}

func (l *Library) Annotations(ctx context.Context, root string, req AnnotationRequest) (AnnotationSet, error) {
	return workspaceCall(l, ctx, root, func(a *application, ctx context.Context) (AnnotationSet, error) {
		return canvasAnnotations(a, ctx, req)
	})
}

// Snapshots, prompts and subscriptions carry only counts and revision hashes.
// The read tool checks membership again before returning any quoted text.
func (a *application) annotationSummary(c *WorkspaceCardSnapshot) error {
	set, err := a.loadAnnotations(c.Path)
	if err != nil {
		return err
	}
	c.AnnotationCount = len(set.Items)
	c.AnnotationHash = ""
	if len(set.Items)+len(set.Trash) > 0 {
		c.AnnotationHash = set.Hash
	}
	return nil
}

type annotationInput struct {
	Path           string `json:"path" jsonschema:"Exact path of an open Markdown or PDF card from inspect_workspace"`
	SinceMS        int64  `json:"since_ms,omitempty" jsonschema:"Read changes after this Unix millisecond timestamp, including deleted IDs. Omit for all."`
	IncludeContext bool   `json:"include_context,omitempty" jsonschema:"Include saved surrounding text when available. The ellipsis stands for the quote."`
}
type groupAnnotationInput struct {
	Path           string `json:"path" jsonschema:"Exact path from inspect_workspace"`
	GroupID        string `json:"group_id,omitempty" jsonschema:"Workspace group ID. Defaults to the selected group."`
	SinceMS        int64  `json:"since_ms,omitempty" jsonschema:"Read changes after this Unix millisecond timestamp, including deleted IDs."`
	IncludeContext bool   `json:"include_context,omitempty" jsonschema:"Include saved surrounding text when available."`
}

func readCardAnnotations(a *application, ctx context.Context, in annotationInput) (AnnotationSet, error) {
	hash, err := a.annotationSource(ctx, in.Path)
	if err != nil {
		return AnnotationSet{}, errWorkspace
	}
	set, err := a.loadAnnotations(in.Path)
	set.SourceHash = hash
	if err != nil {
		return AnnotationSet{}, errWorkspace
	}
	if in.SinceMS > 0 {
		for _, m := range set.Trash {
			if m.DeletedAt > in.SinceMS {
				set.Deleted = append(set.Deleted, AnnotationDeletion{m.ID, m.DeletedAt})
			}
		}
	}
	set.Trash = nil
	// Rendering geometry is private to the viewer.
	if in.SinceMS > 0 {
		set.Items = slices.DeleteFunc(set.Items, func(m Annotation) bool { return m.UpdatedAt <= in.SinceMS })
	}
	for i := range set.Items {
		set.Items[i].Lines = nil
		if !in.IncludeContext {
			set.Items[i].Context = ""
		}
	}
	return set, nil
}

func readGroupAnnotations(a *application, ctx context.Context, in groupAnnotationInput) (AnnotationSet, error) {
	snap, err := ReadWorkspaceState(a.dataDir, a.root)
	if err != nil {
		return AnnotationSet{}, err
	}
	for _, group := range snap.Groups {
		if (in.GroupID == "" && group.Selected) || (in.GroupID != "" && group.ID == in.GroupID) {
			for _, card := range group.Cards {
				if card.Path == in.Path {
					return readCardAnnotations(a, ctx, annotationInput{Path: in.Path, SinceMS: in.SinceMS, IncludeContext: in.IncludeContext})
				}
			}
		}
	}
	return AnnotationSet{}, errWorkspace
}
