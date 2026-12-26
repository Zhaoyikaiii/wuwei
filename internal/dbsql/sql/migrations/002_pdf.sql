-- This derived cache can be added to existing vaults without rebuilding notes or vectors.
CREATE TABLE IF NOT EXISTS pdf_books (
    path TEXT PRIMARY KEY, version TEXT NOT NULL, pages INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pdf_pages (
    id INTEGER PRIMARY KEY, path TEXT NOT NULL REFERENCES pdf_books(path) ON DELETE CASCADE,
    page INTEGER NOT NULL, body TEXT NOT NULL, ocr TEXT NOT NULL DEFAULT '', UNIQUE(path, page)
);
CREATE VIRTUAL TABLE IF NOT EXISTS pdf_fts USING fts5(body, content='pdf_pages', content_rowid='id', tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS pdf_insert AFTER INSERT ON pdf_pages BEGIN
    INSERT INTO pdf_fts(rowid,body) VALUES(new.id,new.body);
END;
CREATE TRIGGER IF NOT EXISTS pdf_delete AFTER DELETE ON pdf_pages BEGIN
    INSERT INTO pdf_fts(pdf_fts,rowid,body) VALUES('delete',old.id,old.body);
END;
