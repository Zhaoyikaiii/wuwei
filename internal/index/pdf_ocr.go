package index

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"

	"wuwei.local/app/internal/pdfocr"
)

type PDFLayer struct {
	Page  int           `json:"page"`
	Lines []pdfocr.Line `json:"lines"`
}

func deleteOCRPage(ctx context.Context, tx *sql.Tx, path string, page int) error {
	_, err := tx.ExecContext(ctx, "DELETE FROM pdf_pages WHERE path=? AND page=? AND ocr<>''", path, page)
	return err
}

// Only empty pages get a local text layer. Never replace native PDF text.
// OCR shares the derived index's lifetime and is discarded on version change.
func (s *Store) saveOCR(ctx context.Context, req PDFIndexRequest) error {
	if req.From < 1 || req.From > 1000000 || len(req.Lines) > 5000 {
		return ErrInvalidEdit
	}
	var text []string
	for _, line := range req.Lines {
		if !line.Valid() {
			return ErrInvalidEdit
		}
		text = append(text, line.Text)
	}
	data, err := json.Marshal(req.Lines)
	if err != nil || len(data) > 2<<20 {
		return ErrInvalidEdit
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// A PDF opened directly after being added can precede its background scan.
	if _, err := tx.ExecContext(ctx, "INSERT INTO pdf_books(path,version) VALUES(?,?) ON CONFLICT(path) DO NOTHING", req.Path, req.Version); err != nil {
		return err
	}
	var version string
	var pages int
	var complete bool
	if err = tx.QueryRowContext(ctx, "SELECT version,pages,complete FROM pdf_books WHERE path=?", req.Path).Scan(&version, &pages, &complete); err != nil {
		return err
	}
	if version != req.Version || (complete && req.From > pages) {
		return ErrInvalidEdit
	}
	if err = deleteOCRPage(ctx, tx, req.Path, req.From); err != nil {
		return err
	}
	if len(text) > 0 {
		body := strings.Join(strings.Fields(strings.Join(text, " ")), " ")
		if _, err = tx.ExecContext(ctx, "INSERT INTO pdf_pages(path,page,body,ocr) VALUES(?,?,?,?)", req.Path, req.From, body, string(data)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) readOCR(ctx context.Context, req PDFIndexRequest) ([]PDFLayer, error) {
	rows, err := s.readDB.QueryContext(ctx, "SELECT page,ocr FROM pdf_pages JOIN pdf_books USING(path) WHERE path=? AND version=? AND ocr<>''", req.Path, req.Version)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var layers []PDFLayer
	for rows.Next() {
		var l PDFLayer
		var data string
		if err := rows.Scan(&l.Page, &data); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(data), &l.Lines); err != nil {
			return nil, err
		}
		layers = append(layers, l)
	}
	return layers, rows.Err()
}
