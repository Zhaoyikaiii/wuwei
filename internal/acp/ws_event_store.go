package acp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"sync/atomic"

	"google.golang.org/protobuf/proto"
	_ "modernc.org/sqlite"
	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

// One queue normally uses a single stream for its entire lifetime. Keep its
// receipt even after other devices have evicted its last event. Limit the
// number of distinct streams a single credential can create.
const maxDeviceStreams = 64

type wsEventStore struct {
	writer sync.Mutex
	path   string
	db     *sql.DB
	failed atomic.Bool
}

const eventSchema = `
CREATE TABLE IF NOT EXISTS events (
	cursor INTEGER PRIMARY KEY AUTOINCREMENT,
	device TEXT NOT NULL, stream TEXT NOT NULL, seq TEXT NOT NULL,
	metadata BLOB NOT NULL CHECK(length(metadata) BETWEEN 1 AND 1024),
	UNIQUE (device, stream, seq)
);
CREATE TABLE IF NOT EXISTS receipts (
	device TEXT NOT NULL, stream TEXT NOT NULL,
	first TEXT NOT NULL, last TEXT NOT NULL, digest BLOB NOT NULL,
	PRIMARY KEY (device, stream)
) WITHOUT ROWID;`

// TrackDevices runs once before accepting connections. A legacy-only server
// need not create an empty database.
func (e *wsEvents) load(dir string, keys map[string]deviceKey) {
	e.writer.Lock()
	defer e.writer.Unlock()
	e.path = filepath.Join(dir, "hostd-events.sqlite")
	if _, err := os.Lstat(e.path); errors.Is(err, os.ErrNotExist) {
		return
	}
	if err := e.restore(keys); err != nil {
		// Never replace an unreadable journal or start again at cursor zero.
		e.failed.Store(true)
		e.close()
	}
}

func (s *wsEventStore) open() error {
	if s.db != nil {
		return nil
	}
	db, err := openHostDatabase(s.path, eventSchema, 4096)
	s.db = db
	return err
}

// Both journals are private to the server but have independent connections,
// transactions and size limits. Never follow an existing symlink.
func openHostDatabase(name, schema string, pages int) (*sql.DB, error) {
	if name == "" {
		return nil, os.ErrClosed
	}
	path, err := filepath.Abs(name)
	if err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err == nil {
		if err := f.Close(); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() || runtime.GOOS != "windows" && fi.Mode().Perm()&0077 != 0 {
		return nil, errors.New("invalid hostd database")
	}
	p := filepath.ToSlash(path)
	if len(p) > 2 && p[1:3] == ":/" {
		p = "/" + p
	}
	uri := (&url.URL{Scheme: "file", Path: p}).String()
	db, err := sql.Open("sqlite", uri+"?mode=rw&_pragma=busy_timeout(2500)&_pragma=synchronous(FULL)&_pragma=max_page_count("+strconv.Itoa(pages)+")&_txlock=immediate")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func (e *wsEvents) restore(keys map[string]deviceKey) error {
	if err := e.open(); err != nil {
		return err
	}
	// AUTOINCREMENT remembers the cursor even if every device was revoked.
	var next uint64
	if err := e.db.QueryRow("SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='events'), 0)").Scan(&next); err != nil {
		return err
	}
	rows, err := e.db.Query("SELECT cursor, device, metadata FROM events ORDER BY cursor")
	if err != nil {
		return err
	}
	defer rows.Close()
	var recent []*hostv2.HostEvent
	for rows.Next() {
		var cursor uint64
		var id string
		var raw []byte
		if err := rows.Scan(&cursor, &id, &raw); err != nil {
			return err
		}
		k, ok := keys[id]
		if !ok {
			continue
		}
		ev := new(hostv2.HostEvent)
		if cursor > next || len(recent) >= wsEventHistory || proto.Unmarshal(raw, ev) != nil || !wsLocalAddress.MatchString(ev.AgentId) || ev.Payload == nil {
			return errInvalidEvent
		}
		ev = eventMetadata(ev)
		attributeEvent(ev, k.Name, cursor)
		recent = append(recent, ev)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	e.mu.Lock()
	e.next, e.recent = next, recent
	e.mu.Unlock()
	return nil
}

func (s *wsEventStore) close() {
	if s.db != nil {
		s.db.Close()
	}
	s.db, s.path = nil, ""
}

func (h *WSHub) CloseEvents() {
	h.history.close()
	e := &h.events
	e.writer.Lock()
	defer e.writer.Unlock()
	e.close()
}

// Remove the old identity after it has been revoked. Even if cleanup fails,
// restore only reads events belonging to current device IDs.
func (s *wsEventStore) removeDevice(id string) {
	s.writer.Lock()
	defer s.writer.Unlock()
	if s.db == nil {
		return
	}
	if _, err := s.db.Exec("DELETE FROM events WHERE device=?1; DELETE FROM receipts WHERE device=?1", id); err != nil {
		s.failed.Store(true)
	}
}

// record is called under writer. Host sequence numbers are decimal strings
// because SQLite integers cannot represent the upper half of uint64.
func (s *wsEventStore) record(ctx context.Context, id string, in eventEnvelope, ev *hostv2.HostEvent, cursor uint64) (added bool, err error) {
	defer func() {
		if ctx.Err() == nil && !errors.Is(err, errInvalidEvent) {
			s.failed.Store(err != nil)
		}
	}()
	raw, err := proto.Marshal(eventMetadata(ev))
	if err != nil {
		return false, err
	}
	if err := s.open(); err != nil {
		return false, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var first, last uint64
	var previous []byte
	digest := sha256.Sum256(raw)
	seq := strconv.FormatUint(in.Seq, 10)
	err = tx.QueryRowContext(ctx, "SELECT first, last, digest FROM receipts WHERE device=? AND stream=?", id, in.Stream).Scan(&first, &last, &previous)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		var count int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM receipts WHERE device=?", id).Scan(&count); err != nil {
			return false, err
		}
		if count >= maxDeviceStreams {
			return false, errInvalidEvent
		}
		first = in.Seq
	case err != nil:
		return false, err
	case in.Seq == last:
		// Lost ack, possibly followed by a server restart and history eviction.
		if !bytes.Equal(previous, digest[:]) {
			return false, errInvalidEvent
		}
		return false, nil
	case in.Seq < last:
		var old []byte
		err := tx.QueryRowContext(ctx, "SELECT metadata FROM events WHERE device=? AND stream=? AND seq=?", id, in.Stream, seq).Scan(&old)
		if errors.Is(err, sql.ErrNoRows) && in.Seq >= first {
			return false, nil // committed contiguous range, since evicted
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return false, err
		}
		if !bytes.Equal(old, raw) {
			return false, errInvalidEvent
		}
		return false, nil
	case in.Seq != last+1:
		// A bounded client queue can shed old records. A gap is not a receipt.
		first = in.Seq
	}
	if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO receipts VALUES (?,?,?,?,?)", id, in.Stream, strconv.FormatUint(first, 10), seq, digest[:]); err != nil {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO events VALUES (?,?,?,?,?)", cursor, id, in.Stream, seq, raw); err != nil {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM events WHERE cursor <= (SELECT cursor FROM events ORDER BY cursor DESC LIMIT 1 OFFSET ?)", wsEventHistory); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}
