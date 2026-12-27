package index

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"wuwei.local/app/internal/pdfocr"
)

// The desktop and web renderers use the same Darkline text extractor. The vault
// owns the index and checks the file version again before accepting each batch.
type PDFIndexRequest struct {
	Lines    []pdfocr.Line `json:"lines,omitempty"`
	Paths    []string      `json:"paths,omitempty"`
	Action   string        `json:"action"`
	Path     string        `json:"path,omitempty"`
	Version  string        `json:"version,omitempty"`
	From     int           `json:"from,omitempty"`
	Pages    []string      `json:"pages,omitempty"`
	Complete bool          `json:"complete,omitempty"`
	Query    string        `json:"query,omitempty"`
}

type PDFJob struct {
	Path    string `json:"path"`
	Version string `json:"version"`
	From    int    `json:"from"`
}

type PDFHit struct {
	Path    string `json:"path"`
	Page    int    `json:"page,omitempty"`
	Snippet string `json:"snippet,omitempty"`
}

type PDFReferenceNote struct {
	Path    string `json:"path"`
	Title   string `json:"title"`
	Content string `json:"content"`
}

type PDFIndexResult struct {
	Notes  []PDFReferenceNote `json:"notes,omitempty"`
	Next   int                `json:"next,omitempty"`
	Layers []PDFLayer         `json:"layers,omitempty"`
	Jobs   []PDFJob           `json:"jobs,omitempty"`
	Hits   []PDFHit           `json:"hits,omitempty"`
}

func (s *Store) PDFIndex(ctx context.Context, root string, req PDFIndexRequest) (PDFIndexResult, error) {
	return withVault(root, func(dir *os.Root, rules *Schema) (res PDFIndexResult, err error) {
		switch req.Action {
		case "references":
			return s.pdfReferenceNotes(ctx, rules, req.Paths)
		case "read-ocr", "save-ocr":
			if !matchesPDF(dir, rules, req.Path, req.Version) {
				return res, ErrInvalidEdit
			}
			if req.Action == "read-ocr" {
				res.Layers, err = s.readOCR(ctx, req)
			} else {
				err = s.saveOCR(ctx, req)
			}
		case "scan":
			res.Jobs, err = s.scanPDFs(ctx, dir, rules)
		case "write":
			err = s.writePDFPages(ctx, dir, rules, req)
		case "search":
			res.Hits, err = s.searchPDFs(ctx, dir, rules, req.Query)
		default:
			err = ErrInvalidEdit
		}
		return
	})
}

// The Markdown parser only needs the title and source. Avoid loading link
// metadata and opening a separate transaction and RPC for every grep hit.
func (s *Store) pdfReferenceNotes(ctx context.Context, rules *Schema, paths []string) (PDFIndexResult, error) {
	var res PDFIndexResult
	if len(paths) == 0 || len(paths) > 32 {
		return res, ErrInvalidEdit
	}
	tx, err := s.readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return res, err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, "SELECT title, content FROM notes WHERE path = ?")
	if err != nil {
		return res, err
	}
	defer stmt.Close()
	size := 0
	for i, name := range paths {
		if size >= 512<<10 {
			res.Next = i
			break
		}
		if !validEntry(name) || rules.IsIgnored(name) || !strings.EqualFold(path.Ext(name), ".md") {
			continue
		}
		n := PDFReferenceNote{Path: name}
		err := stmt.QueryRowContext(ctx, name).Scan(&n.Title, &n.Content)
		if errors.Is(err, sql.ErrNoRows) {
			continue // Removed between the search and the batch read.
		}
		if err != nil {
			return PDFIndexResult{}, err
		}
		size += len(n.Content)
		res.Notes = append(res.Notes, n)
	}
	return res, tx.Commit()
}

// On filesystems without a reliable change timestamp, a same-size edit
// with a restored mtime must invalidate both the page index and chunk reads.
func pdfVersion(v fileVersion, f io.ReaderAt) (string, error) {
	version := fmt.Sprintf("%d/%d/%d", v.size, v.mtimeNsec, v.ctimeNsec)
	if v.ctimeNsec != 0 {
		return version, nil
	}
	h := sha256.New()
	n, err := io.Copy(h, io.NewSectionReader(f, 0, v.size+1))
	if err != nil {
		return "", err
	}
	if n != v.size {
		return "", ErrInvalidEdit
	}
	return fmt.Sprintf("%s/%x", version, h.Sum(nil)), nil
}

func pdfPathVersion(dir *os.Root, p string, info fs.FileInfo) (string, error) {
	v := versionOf(info)
	if v.ctimeNsec != 0 {
		return pdfVersion(v, nil)
	}
	f, err := dir.Open(filepath.FromSlash(p))
	if err != nil {
		return "", err
	}
	defer f.Close()
	return pdfVersion(v, f)
}

func matchesPDF(dir *os.Root, rules *Schema, p, version string) bool {
	if !validEntry(p) || rules.IsIgnored(p) || !strings.EqualFold(path.Ext(p), ".pdf") {
		return false
	}
	info, ok, err := regularNoteInfo(dir, p)
	if err != nil || !ok || info.Size() > 128<<20 {
		return false
	}
	current, err := pdfPathVersion(dir, p, info)
	return err == nil && current == version
}

func (s *Store) scanPDFs(ctx context.Context, dir *os.Root, rules *Schema) ([]PDFJob, error) {
	files := map[string]string{}
	err := fs.WalkDir(dir.FS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if p == "." {
			return nil
		}
		if rules.IsIgnored(p) || !validEntry(p) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() || !strings.EqualFold(path.Ext(p), ".pdf") {
			return nil
		}
		info, err := d.Info()
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if info.Mode().IsRegular() && info.Size() > 0 && info.Size() <= 128<<20 {
			files[p], err = pdfPathVersion(dir, p, info)
			return err
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, "SELECT path,version,pages,complete FROM pdf_books")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var removed []string
	var pending []PDFJob
	for rows.Next() {
		var p, v string
		var n int
		var done bool
		if err := rows.Scan(&p, &v, &n, &done); err != nil {
			return nil, err
		}
		if files[p] != v {
			removed = append(removed, p)
			continue
		}
		delete(files, p)
		if !done {
			pending = append(pending, PDFJob{p, v, n + 1})
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, p := range removed {
		if _, err := tx.ExecContext(ctx, "DELETE FROM pdf_books WHERE path=?", p); err != nil {
			return nil, err
		}
	}
	for p, v := range files {
		if _, err := tx.ExecContext(ctx, "INSERT INTO pdf_books(path,version) VALUES (?,?)", p, v); err != nil {
			return nil, err
		}
		pending = append(pending, PDFJob{p, v, 1})
	}
	slices.SortFunc(pending, func(a, b PDFJob) int { return strings.Compare(a.Path, b.Path) })
	return pending, tx.Commit()
}

func (s *Store) writePDFPages(ctx context.Context, dir *os.Root, rules *Schema, req PDFIndexRequest) error {
	if req.From < 1 || req.From > 1000000 || len(req.Pages) == 0 || len(req.Pages) > 64 || !matchesPDF(dir, rules, req.Path, req.Version) {
		return ErrInvalidEdit
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Compare-and-swap the checkpoint. Interrupted jobs resume on a page boundary.
	row, err := tx.ExecContext(ctx, "UPDATE pdf_books SET pages=pages+?,complete=? WHERE path=? AND version=? AND pages=? AND complete=0", len(req.Pages), req.Complete, req.Path, req.Version, req.From-1)
	if err != nil {
		return err
	}
	if n, err := row.RowsAffected(); err != nil || n != 1 {
		return ErrInvalidEdit
	}
	stmt, err := tx.PrepareContext(ctx, "INSERT INTO pdf_pages(path,page,body) VALUES(?,?,?)")
	if err != nil {
		return err
	}
	defer stmt.Close()
	for i, page := range req.Pages {
		if len(page) > 2<<20 {
			return ErrInvalidEdit
		}
		text := strings.Join(strings.Fields(strings.ReplaceAll(page, "\x00", " ")), " ")
		if text == "" {
			continue
		}
		// FTS has insert/delete triggers. Explicitly remove any early
		// OCR layer before inserting native text in the same transaction.
		if err := deleteOCRPage(ctx, tx, req.Path, req.From+i); err != nil {
			return err
		}
		if _, err := stmt.ExecContext(ctx, req.Path, req.From+i, text); err != nil {
			return err
		}
	}
	if req.Complete {
		if _, err := tx.ExecContext(ctx, "DELETE FROM pdf_pages WHERE path=? AND page>? AND ocr<>''", req.Path, req.From+len(req.Pages)-1); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) searchPDFs(ctx context.Context, dir *os.Root, rules *Schema, query string) ([]PDFHit, error) {
	q := strings.ToLower(strings.Join(strings.Fields(query), " "))
	if q == "" || len(q) > 4000 || strings.ContainsRune(q, 0) {
		return nil, ErrInvalidEdit
	}
	// FTS5 trigrams support literal substring matches across scripts. Short queries
	// (in particular two-character Chinese words) need a substring scan.
	var hits []PDFHit
	checked := map[string]bool{}
	collect := func(rows *sql.Rows, err error) error {
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() && len(hits) < 80 {
			var p, v, body string
			var page int
			if err := rows.Scan(&p, &v, &page, &body); err != nil {
				return err
			}
			if page == 0 && !strings.Contains(strings.ToLower(p), q) {
				continue
			}
			valid, seen := checked[p]
			if !seen {
				valid = matchesPDF(dir, rules, p, v)
				checked[p] = valid
			}
			if !valid {
				continue
			}
			hit := PDFHit{Path: p, Page: page}
			if page != 0 {
				lower := strings.ToLower(body)
				at := strings.Index(lower, q)
				if at < 0 {
					continue
				}
				pos := utf8.RuneCountInString(lower[:at])
				chars := []rune(body)
				start, end := max(0, pos-42), min(len(chars), pos+utf8.RuneCountInString(q)+70)
				hit.Snippet = iff(start > 0, "…", "") + string(chars[start:end]) + iff(end < len(chars), "…", "")
			}
			hits = append(hits, hit)
		}
		return rows.Err()
	}
	if err := collect(s.readDB.QueryContext(ctx, "SELECT path,version,0,'' FROM pdf_books ORDER BY path")); err != nil {
		return nil, err
	}
	if len(hits) == 80 {
		return hits, nil
	}
	const base = "SELECT b.path,b.version,p.page,p.body FROM pdf_pages p JOIN pdf_books b ON p.path=b.path"
	if utf8.RuneCountInString(q) < 3 {
		// For uncased scripts such as Chinese, filter in SQLite before fetching
		// page bodies and checking file metadata. SQLite lower() is ASCII-only.
		if strings.ToUpper(q) == q {
			err := collect(s.readDB.QueryContext(ctx, base+" WHERE instr(p.body,?)>0", q))
			return hits, err
		}
		err := collect(s.readDB.QueryContext(ctx, base))
		return hits, err
	}
	phrase := "\"" + strings.ReplaceAll(q, "\"", "\"\"") + "\""
	err := collect(s.readDB.QueryContext(ctx, base+" JOIN pdf_fts ON pdf_fts.rowid=p.id WHERE pdf_fts MATCH ?", phrase))
	return hits, err
}
