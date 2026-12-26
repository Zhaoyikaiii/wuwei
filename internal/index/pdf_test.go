package index

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"wuwei.local/app/internal/pdfocr"
)

func TestPDFReferenceBatches(t *testing.T) {
	s, root := fixture(t)
	write(t, root, "a.md", "# First\n"+strings.Repeat("a", 512<<10))
	write(t, root, "b.MD", "# Second\n[Book](/Book.pdf#page=2)")
	write(t, root, "hidden.md", "# Hidden")
	syncNow(t, s, root)
	write(t, root, schemaFilename, "ignore: {paths: ['hidden.md']}\n")
	req := PDFIndexRequest{Action: "references", Paths: []string{"deleted.md", "a.md", "../unsafe.md", "hidden.md", "b.MD"}}
	first, err := s.PDFIndex(t.Context(), root, req)
	if err != nil || first.Next != 2 || len(first.Notes) != 1 || first.Notes[0].Title != "First" {
		t.Fatalf("first batch: next %d, notes %d, err %v", first.Next, len(first.Notes), err)
	}
	req.Paths = req.Paths[first.Next:]
	last, err := s.PDFIndex(t.Context(), root, req)
	if err != nil || last.Next != 0 || len(last.Notes) != 1 || last.Notes[0].Path != "b.MD" || !strings.Contains(last.Notes[0].Content, "#page=2") {
		t.Fatalf("last batch: next %d, notes %d, err %v", last.Next, len(last.Notes), err)
	}
	req.Paths = make([]string, 33)
	if _, err := s.PDFIndex(t.Context(), root, req); err == nil {
		t.Fatal("oversized batch accepted")
	}
}

func TestPDFIndex(t *testing.T) {
	s, root := fixture(t)
	run := func(req PDFIndexRequest) PDFIndexResult {
		t.Helper()
		result, err := s.PDFIndex(t.Context(), root, req)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	scan := func() []PDFJob { return run(PDFIndexRequest{Action: "scan"}).Jobs }
	search := func(q string) []PDFHit { return run(PDFIndexRequest{Action: "search", Query: q}).Hits }
	write(t, root, schemaFilename, "ignore: {paths: ['private/**']}\n")
	write(t, root, "private/a.pdf", "%PDF-1.7\n")
	write(t, root, "books/My Book.PDF", "%PDF-1.7\n")
	_ = os.Symlink(filepath.Join(root, "books/My Book.PDF"), filepath.Join(root, "link.pdf"))
	jobs := scan()
	if len(jobs) != 1 || jobs[0].From != 1 || len(search("my book")) != 1 {
		t.Fatal(jobs)
	}
	job := jobs[0]
	req := PDFIndexRequest{Action: "write", Path: job.Path, Version: job.Version, From: 1, Pages: []string{"", "第一章\nTensor   network \"A\""}}
	run(req)
	if _, err := s.PDFIndex(t.Context(), root, req); err == nil {
		t.Fatal("replayed batch accepted")
	}
	if jobs = scan(); len(jobs) != 1 || jobs[0].From != 3 {
		t.Fatal(jobs)
	}
	req.From = 3
	req.Complete = true
	req.Pages = []string{"last page"}
	run(req)
	if len(scan()) > 0 {
		t.Fatal("completed book queued twice")
	}
	for _, q := range []string{"第一章", "一章", "章", "TENSOR NETWORK", "work \"A\"", "sor"} {
		if hits := search(q); len(hits) != 1 || hits[0].Page != 2 || hits[0].Path != job.Path {
			t.Errorf("%s: %+v", q, hits)
		}
	}
	if len(search("last")) != 1 || len(search("network OR nope")) != 0 {
		t.Fatal("bad literal search")
	}
	write(t, root, job.Path, "%PDF-1.7\nnew edition")
	if len(search("tensor")) != 0 {
		t.Fatal("stale result")
	}
	if jobs = scan(); len(jobs) != 1 || jobs[0].From != 1 {
		t.Fatal(jobs)
	}
	req.From = 1
	if _, err := s.PDFIndex(t.Context(), root, req); err == nil {
		t.Fatal("accepted stale version")
	}
	req.Version = jobs[0].Version
	run(req)
	write(t, root, schemaFilename, "ignore: {paths: ['books/**', 'private/**']}\n")
	if len(search("last")) > 0 || len(scan()) > 0 {
		t.Fatal("ignored book visible")
	}
	var count int
	if err := s.db.QueryRow("SELECT count(*) FROM pdf_fts WHERE pdf_fts MATCH 'last'").Scan(&count); err != nil || count != 0 {
		t.Fatal("stale index", err, count)
	}
}

func TestPDFScanLayer(t *testing.T) {
	root, db := t.TempDir(), filepath.Join(t.TempDir(), "cache.db")
	open := func() *Store {
		t.Helper()
		s, err := Open(db)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	s := open()
	t.Cleanup(func() { s.Close() })
	write(t, root, "scan.pdf", "%PDF-1.7\nscan")
	run := func(req PDFIndexRequest) PDFIndexResult {
		t.Helper()
		result, err := s.PDFIndex(t.Context(), root, req)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	info, err := os.Stat(filepath.Join(root, "scan.pdf"))
	if err != nil {
		t.Fatal(err)
	}
	req := PDFIndexRequest{Action: "save-ocr", Path: "scan.pdf", Version: pdfVersion(info), From: 1, Lines: []pdfocr.Line{{Text: "Visible OCR", X1: 1, Y1: 0.2}}}
	run(req)
	job := run(PDFIndexRequest{Action: "scan"}).Jobs[0]
	read := PDFIndexRequest{Action: "read-ocr", Path: job.Path, Version: job.Version}
	search := PDFIndexRequest{Action: "search", Query: "visible"}
	run(PDFIndexRequest{Action: "write", Path: job.Path, Version: job.Version, From: 1, Pages: []string{"", "page two"}, Complete: true})
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = open()
	if len(run(PDFIndexRequest{Action: "scan"}).Jobs) != 0 {
		t.Fatal("finished PDF queued after restart")
	}
	layers := run(read).Layers
	if len(run(search).Hits) != 1 || len(layers) != 1 || layers[0].Lines[0].Text != "Visible OCR" {
		t.Fatal("lost OCR")
	}
	req.Lines[0].Text = "Changed"
	run(req)
	if len(run(search).Hits) != 0 {
		t.Fatal("stale FTS entry")
	}
	req.Lines = nil
	run(req)
	if len(run(read).Layers) != 0 {
		t.Fatal("failed to delete OCR")
	}
	req.From = 3
	req.Lines = []pdfocr.Line{{Text: "hello", X1: 1, Y1: 1}}
	if _, err := s.PDFIndex(t.Context(), root, req); err == nil {
		t.Fatal("saved a layer beyond the last page")
	}
	req.From = 2
	if _, err := s.PDFIndex(t.Context(), root, req); err == nil {
		t.Fatal("overwrote text layer")
	}
	req.From = 1
	run(req)
	write(t, root, job.Path, "%PDF-1.7\nreplacement")
	if _, err := s.PDFIndex(t.Context(), root, read); err == nil {
		t.Fatal("stale OCR")
	}
}
