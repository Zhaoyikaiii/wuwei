package index

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

type VaultReview struct {
	Isolated       []string    `json:"isolated"`
	Broken         []LinkIssue `json:"broken"`
	Duplicates     [][]string  `json:"duplicates"`
	IsolatedTotal  int         `json:"isolated_total"`
	BrokenTotal    int         `json:"broken_total"`
	DuplicateTotal int         `json:"duplicate_total"`
}

// 只在用户检查时查询已有摘要，不读取全部笔记正文。
func (s *Store) ReviewVault(ctx context.Context, root string) (VaultReview, error) {
	const limit = 500
	d, err := s.DiagnoseVault(ctx, root, DiagnoseRequest{Limit: limit})
	if err != nil {
		return VaultReview{}, err
	}
	r := VaultReview{Isolated: []string{}, Broken: d.LinkIssues.Items, Duplicates: [][]string{}, IsolatedTotal: d.IsolatedNotes.Total, BrokenTotal: d.LinkIssues.Total}
	for _, n := range d.IsolatedNotes.Items {
		r.Isolated = append(r.Isolated, n.Path)
	}
	rows, err := s.readDB.QueryContext(ctx, `SELECT content_hash,path FROM notes WHERE content_hash IN (SELECT content_hash FROM notes GROUP BY content_hash HAVING count(*)>1) ORDER BY content_hash,path`)
	if err != nil {
		return VaultReview{}, err
	}
	defer rows.Close()
	last := ""
	for rows.Next() {
		var hash, p string
		if err := rows.Scan(&hash, &p); err != nil {
			return VaultReview{}, err
		}
		if hash != last || r.DuplicateTotal == 0 {
			r.DuplicateTotal++
			last = hash
			if r.DuplicateTotal <= limit {
				r.Duplicates = append(r.Duplicates, []string{})
			}
		}
		if r.DuplicateTotal <= limit {
			i := r.DuplicateTotal - 1
			r.Duplicates[i] = append(r.Duplicates[i], p)
		}
	}
	return r, rows.Err()
}

type TrashedNote struct {
	ID       string `json:"id"`
	Path     string `json:"path"`
	Modified int64  `json:"modified"`
}

func trashPath(id string) string {
	bucket, p, ok := strings.Cut(id, "/")
	if !ok || bucket == "" || !fs.ValidPath(id) || strings.ContainsAny(id, "\\:") || validateNotePath(p) != nil {
		return ""
	}
	return p
}
func TrashList(ctx context.Context, root string) ([]TrashedNote, error) {
	dir, err := os.OpenRoot(root)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	notes := []TrashedNote{}
	err = fs.WalkDir(dir.FS(), ".trash", func(name string, d fs.DirEntry, err error) error {
		if name == ".trash" && errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		id := strings.TrimPrefix(name, ".trash/")
		p := trashPath(id)
		if p == "" || !d.Type().IsRegular() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		notes = append(notes, TrashedNote{id, p, info.ModTime().UnixMilli()})
		return nil
	})
	return notes, err
}

// 只允许预览库内回收站的普通 Markdown。恢复走 CreateNote，不覆盖同名文件。
func TrashPreview(root, id string) (string, error) {
	if trashPath(id) == "" {
		return "", ErrInvalidEdit
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		return "", err
	}
	defer dir.Close()
	p := ".trash/" + id
	if ok, err := regularNote(dir, p); err != nil || !ok {
		return "", ErrInvalidEdit
	}
	data, err := dir.ReadFile(filepath.FromSlash(p))
	if err != nil {
		return "", err
	}
	if !utf8.Valid(data) {
		return "", ErrInvalidEdit
	}
	return string(data), nil
}
