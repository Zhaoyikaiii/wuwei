package wuwei

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"wuwei.local/app/internal/index"
)

func TestCardAnnotations(t *testing.T) {
	const md, pdf = "# Topic\n", "%PDF-1.7\n"
	h := testLibrary(t, map[string]string{"A.md": md, "Book.pdf": pdf}, "", false)
	a, ctx := h.current, t.Context()
	// 同一套接口持久化两种锚点，跨页高亮在阅读器保留矩形，MCP 只需摘录与页码。
	for _, tc := range []struct {
		path, content string
		mark          Annotation
	}{
		{"A.md", md, Annotation{ID: "a", Quote: "Topic", Line: 1}},
		{"Book.pdf", pdf, Annotation{ID: "b", Quote: "Topic", Page: 4, Lines: []float32{4, 20, 25, 35, 38, 5, 10, 10, 15, 16}}},
		{"Book.pdf", pdf, Annotation{ID: "c", Note: "整页批注", Page: 2}},
	} {
		t.Run(tc.path+"-"+tc.mark.ID, func(t *testing.T) {
			empty, err := canvasAnnotations(a, ctx, AnnotationRequest{Path: tc.path})
			if err != nil || len(empty.Items) != 0 {
				t.Fatal(empty, err)
			}
			req := AnnotationRequest{Path: tc.path, Items: []Annotation{tc.mark}, ExpectedHash: empty.Hash}
			saved, err := canvasAnnotations(a, ctx, req)
			if err != nil || saved.Hash == empty.Hash || len(saved.Items) != 1 || len(saved.Items[0].Lines) != len(tc.mark.Lines) {
				t.Fatal(saved, err)
			}
			if _, err := canvasAnnotations(a, ctx, req); err == nil {
				t.Fatal("旧版本覆盖了新标注")
			}
			snap := WorkspaceStateSnapshot{Root: a.root, Groups: []WorkspaceGroupSnapshot{{ID: "read", Selected: true, Cards: []WorkspaceCardSnapshot{{Path: tc.path}}}}}
			if err := h.syncWorkspace(snap); err != nil {
				t.Fatal(err)
			}
			view, err := inspectWorkspace(a, ctx, inspectWorkspaceInput{})
			if err != nil || view.Groups[0].Cards[0].AnnotationCount != 1 {
				t.Fatal(view, err)
			}
			got, err := readGroupAnnotations(a, ctx, groupAnnotationInput{Path: tc.path})
			if err != nil || len(got.Items) != 1 || got.Items[0].ID != tc.mark.ID || len(got.Items[0].Lines) != 0 {
				t.Fatal(got, err)
			}
			if _, err := readGroupAnnotations(a, ctx, groupAnnotationInput{Path: tc.path, GroupID: "other"}); err == nil {
				t.Fatal("跨组读取")
			}
			deleted, err := canvasAnnotations(a, ctx, AnnotationRequest{Path: tc.path, ExpectedHash: saved.Hash, Items: []Annotation{}})
			if err != nil || deleted.Hash == saved.Hash || len(deleted.Items) != 0 || len(deleted.Trash) != len(empty.Trash)+1 {
				t.Fatal(deleted, err)
			}
			delta, err := readCardAnnotations(a, ctx, annotationInput{Path: tc.path, SinceMS: 1, IncludeContext: true})
			if err != nil || len(delta.Deleted) != len(deleted.Trash) || delta.Deleted[len(delta.Deleted)-1].ID != tc.mark.ID || len(delta.Trash) != 0 || len(delta.Items) != 0 {
				t.Fatal(delta, err)
			}
			if data, err := os.ReadFile(filepath.Join(a.root, tc.path)); err != nil || string(data) != tc.content {
				t.Fatal("原文发生变化", err)
			}
		})
	}
	for _, tc := range []struct {
		path string
		mark Annotation
	}{
		{"A.md", Annotation{ID: "a", Page: 1, Note: "wrong anchor"}},
		{"Book.pdf", Annotation{ID: "a", Page: 1, Quote: "broken", Lines: []float32{1, 2}}},
		{"Book.pdf", Annotation{ID: "a", Page: 1, Quote: "broken", Lines: []float32{2, 0, 0, 1, 1}}},
		{"A.md", Annotation{ID: "a", Line: 0, Quote: "bad line"}},
	} {
		if validAnnotations([]Annotation{tc.mark}, tc.path == "Book.pdf") {
			t.Fatal(tc)
		}
	}
}

func TestAnnotationSync(t *testing.T) {
	const path = "A.md"
	folder := t.TempDir()
	newDevice := func() *application { return testLibrary(t, map[string]string{path: "# Topic\n"}, "", false).current }
	left, right := newDevice(), newDevice()
	read := func(a *application) AnnotationSet {
		t.Helper()
		set, err := canvasAnnotations(a, t.Context(), AnnotationRequest{Path: path})
		if err != nil {
			t.Fatal(err)
		}
		return set
	}
	save := func(a *application, items ...Annotation) {
		t.Helper()
		_, err := canvasAnnotations(a, t.Context(), AnnotationRequest{Path: path, ExpectedHash: read(a).Hash, Items: append([]Annotation{}, items...)})
		if err != nil {
			t.Fatal(err)
		}
	}
	syncToFolder := func(a *application) {
		t.Helper()
		if err := a.syncDocument(t.Context(), folder, path, nil); err != nil {
			t.Fatal(err)
		}
	}
	save(left, Annotation{ID: "one", Quote: "Topic", Line: 1, Color: "green"})
	syncToFolder(left)
	syncToFolder(right)
	if got := read(right); len(got.Items) != 1 || got.Items[0].Color != "green" {
		t.Fatal(got)
	}
	one := read(right).Items[0]
	save(right, one, Annotation{ID: "two", Quote: "Topic", Note: "?", Line: 1})
	save(left)
	syncToFolder(left)
	syncToFolder(right)
	syncToFolder(left)
	if got := read(left); len(got.Items) != 1 || got.Items[0].ID != "two" {
		t.Fatal(got)
	}
	two := read(right).Items[0]
	two.Note = "Left"
	save(left, two)
	two.Note = "Right"
	save(right, two)
	syncToFolder(left)
	if err := right.syncDocument(t.Context(), folder, path, nil); err == nil {
		t.Fatal("concurrent edit overwritten")
	}
	syncToFolder(left)
	if read(left).Items[0].Note != "Left" || read(right).Items[0].Note != "Right" {
		t.Fatal("lost edit after conflict")
	}
	save(left)
	syncToFolder(left)
	if err := right.syncDocument(t.Context(), folder, path, nil); err == nil {
		t.Fatal("lost edit after deletion")
	}
	if err := right.syncDocument(t.Context(), folder, path, func(_ string, local, remote *Annotation) (*Annotation, error) { return remote, nil }); err != nil {
		t.Fatal(err)
	}
	if set := read(right); len(set.Items) != 0 || len(set.Trash) != 2 {
		t.Fatal(set)
	}
}
func TestAnnotationPDFMoveAndReplacement(t *testing.T) {
	const path = "Book.pdf"
	data := "%PDF-1.7\n" + strings.Repeat("ab", 4096)
	a := testLibrary(t, map[string]string{path: data}, "", false).current
	open := func(name string) AnnotationSet {
		t.Helper()
		set, err := canvasAnnotations(a, t.Context(), AnnotationRequest{Path: name})
		if err != nil {
			t.Fatal(err)
		}
		return set
	}
	old := open(path)
	if old.SourceHash != fmt.Sprintf("%x", sha256.Sum256([]byte(data))) {
		t.Fatal("PDF digest must include the full document")
	}
	_, err := canvasAnnotations(a, t.Context(), AnnotationRequest{Path: path, ExpectedHash: old.Hash, Items: []Annotation{{ID: "a", Note: "page note", Page: 1}}})
	if err != nil {
		t.Fatal(err)
	}
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(a.root, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("Copy.pdf", data)
	if len(open("Copy.pdf").Items) != 0 {
		t.Fatal("copied document inherited annotations")
	}
	if err := os.Rename(filepath.Join(a.root, path), filepath.Join(a.root, "Moved.pdf")); err != nil {
		t.Fatal(err)
	}
	if moved := open("Moved.pdf"); len(moved.Items) != 1 || moved.Items[0].SourceHash != old.SourceHash {
		t.Fatal(moved)
	}
	write("Moved.pdf", data+"other edition\n")
	if changed := open("Moved.pdf"); len(changed.Items) != 1 || changed.SourceHash == changed.Items[0].SourceHash {
		t.Fatal(changed)
	}
}

func TestAnnotationMoveNote(t *testing.T) {
	const from, to = "A.md", "B.md"
	a := testLibrary(t, map[string]string{from: "# Topic\n"}, "", false).current
	set, err := canvasAnnotations(a, t.Context(), AnnotationRequest{Path: from})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := canvasAnnotations(a, t.Context(), AnnotationRequest{Path: from, ExpectedHash: set.Hash, Items: []Annotation{{ID: "a", Line: 1, Quote: "Topic"}}}); err != nil {
		t.Fatal(err)
	}
	moved, err := moveNote(a, t.Context(), index.ArchiveRequest{Path: from, Destination: to, ExpectedHash: set.SourceHash})
	if err != nil || moved.Path != to {
		t.Fatal(moved, err)
	}
	if after, err := a.loadAnnotations(to); err != nil || len(after.Items) != 1 || after.Items[0].ID != "a" {
		t.Fatal(after, err)
	}
	if before, err := a.loadAnnotations(from); err != nil || len(before.Items) != 0 {
		t.Fatal(before, err)
	}
}
