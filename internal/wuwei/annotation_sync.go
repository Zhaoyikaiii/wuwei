package wuwei

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"

	"wuwei.local/app/internal/index"
)

// Wuwei can rewrite links as part of a move, so the old and new hashes may
// differ. Use the actual move result, including for legacy path-only marks.
func (a *application) relocateAnnotations(move index.ArchiveResult) error {
	annotationMu.Lock()
	defer annotationMu.Unlock()
	dest := filepath.Join(a.root, filepath.FromSlash(move.Path))
	err := filepath.WalkDir(dest, func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		suffix := filepath.ToSlash(strings.TrimPrefix(file, dest))
		from, to := move.SourcePath+suffix, move.Path+suffix
		src, dst := a.annotationFile(from), a.annotationFile(to)
		if _, err := os.Stat(src); errors.Is(err, fs.ErrNotExist) {
			return nil
		} else if err != nil {
			return err
		}
		if _, err := os.Stat(dst); err == nil {
			return fmt.Errorf("%s 已有标注，保留两份数据", to)
		} else if !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if err := os.Rename(src, dst); err != nil {
			return err
		}
		set, err := a.loadAnnotations(to)
		if err != nil {
			return err
		}
		for _, m := range slices.Concat(set.Items, set.Trash) {
			if len(m.SourceHash) == 64 && strings.Trim(m.SourceHash, "0123456789abcdef") == "" {
				return writeAnnotationFile(a.originFile(m.SourceHash), []byte(to))
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("文档已移动，迁移标注失败: %w", err)
	}
	return nil
}

// The chosen folder is the transport. A local baseline distinguishes remote
// deletion from an item this device has never uploaded. Conflicts keep both files intact.
type annotationBundle struct {
	Path  string       `json:"path"`
	Items []Annotation `json:"items"`
}

func readBundle(file, path string) ([]Annotation, error) {
	info, err := os.Lstat(file)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > 16<<20 {
		return nil, index.ErrInvalidEdit
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	var bundle annotationBundle
	if err = json.Unmarshal(data, &bundle); err != nil {
		return nil, err
	}
	if bundle.Path != path || bundle.Items == nil || !validAnnotations(bundle.Items, strings.EqualFold(filepath.Ext(path), ".pdf")) {
		return nil, index.ErrInvalidEdit
	}
	for _, m := range bundle.Items {
		if m.DeletedAt != 0 {
			return nil, index.ErrInvalidEdit
		}
	}
	return bundle.Items, nil
}

type ResolveAnnotation func(path string, local, remote *Annotation) (*Annotation, error)

func mergeMarks(path string, base, local, other []Annotation, resolve ResolveAnnotation) ([]Annotation, error) {
	ids := map[string]bool{}
	lookup := func(items []Annotation) map[string]*Annotation {
		byID := map[string]*Annotation{}
		for i := range items {
			m := &items[i]
			byID[m.ID] = m
			ids[m.ID] = true
		}
		return byID
	}
	before, here, there := lookup(base), lookup(local), lookup(other)
	merged := []Annotation{}
	for id := range ids {
		a, b := here[id], there[id]
		if !reflect.DeepEqual(a, b) {
			if reflect.DeepEqual(a, before[id]) {
				a = b
			} else if !reflect.DeepEqual(b, before[id]) {
				if resolve == nil {
					return nil, errors.New("同一标注在两端均有更改，已停止同步该文档")
				}
				var err error
				a, err = resolve(path, a, b)
				if err != nil {
					return nil, err
				}
			}
		}
		if a != nil {
			merged = append(merged, *a)
		}
	}
	top := func(m Annotation) float32 {
		if len(m.Lines) == 0 {
			return 0
		}
		return m.Lines[2]
	}
	slices.SortFunc(merged, func(a, b Annotation) int {
		return cmp.Or(cmp.Compare(a.Line, b.Line), cmp.Compare(a.Page, b.Page), cmp.Compare(a.Offset, b.Offset), cmp.Compare(top(a), top(b)), strings.Compare(a.ID, b.ID))
	})
	return merged, nil
}

func (a *application) syncDocument(ctx context.Context, folder, path string, resolve ResolveAnnotation) error {
	set, err := canvasAnnotations(a, ctx, AnnotationRequest{Path: path})
	if err != nil {
		return err
	}
	key := fmt.Sprintf("wuwei-%x.json", sha256.Sum256([]byte(path)))
	remote := filepath.Join(folder, key)
	baseline := filepath.Join(a.dataDir, "annotation-sync", vaultHash(a.root), vaultHash(folder), key)
	other, err := readBundle(remote, path)
	if err != nil {
		return err
	}
	base, err := readBundle(baseline, path)
	if err != nil {
		return err
	}
	// A missing sync file can also mean the provider hasn't finished downloading.
	// Only an explicit empty list represents deletion of all annotations.
	if other == nil && base != nil {
		return errors.New("同步文件缺失，请等待同步目录更新")
	}
	if other == nil && len(set.Items) == 0 {
		return nil
	}
	merged, err := mergeMarks(path, base, set.Items, other, resolve)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(annotationBundle{Path: path, Items: merged})
	if err != nil {
		return err
	}
	if len(raw) > 16<<20 {
		return index.ErrInvalidEdit
	}
	annotationMu.Lock()
	defer annotationMu.Unlock()
	latest, err := a.loadAnnotations(path)
	if err != nil {
		return err
	}
	check, err := readBundle(remote, path)
	if err != nil {
		return err
	}
	if set.Hash != latest.Hash || !reflect.DeepEqual(other, check) {
		return errors.New("同步期间标注已更改，请重新同步")
	}
	if !reflect.DeepEqual(merged, other) {
		if err := writeAnnotationFile(remote, raw); err != nil {
			return err
		}
	}
	if !reflect.DeepEqual(merged, set.Items) {
		if err := a.saveAnnotations(set, merged); err != nil {
			return err
		}
		a.workspace.signal()
	}
	return writeAnnotationFile(baseline, raw)
}

func SyncAnnotations(l *Library, ctx context.Context, root string, paths []string, folder string, resolve ResolveAnnotation) error {
	_, err := workspaceCall(l, ctx, root, func(a *application, ctx context.Context) (struct{}, error) {
		var failures []error
		for _, path := range paths {
			if ctx.Err() != nil {
				return struct{}{}, ctx.Err()
			}
			if err := a.syncDocument(ctx, folder, path, resolve); err != nil {
				failures = append(failures, fmt.Errorf("%s: %w", path, err))
			}
		}
		return struct{}{}, errors.Join(failures...)
	})
	return err
}
