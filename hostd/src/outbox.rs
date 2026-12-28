//! One FIFO per pairing. Only the projection reaches SQLite. A single worker
//! owns the connection so neither disk I/O nor a busy DB stalls the WS reader.
mod projection;
#[cfg(test)]
mod tests;

use crate::proto::pb::HostEvent;
use base64::{Engine, engine::general_purpose::STANDARD};
use prost::Message;
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    fs,
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::sync::{Notify, mpsc, oneshot};
use uuid::Uuid;

const MAX_PENDING: u32 = 8192;
const MAX_ROW: usize = 1024;
const BUFFER: usize = 64;
// Leave space for the sequence number and JSON envelope under the 256 KiB
// base64 wire limit. Larger events still deliver their durable projection.
const MAX_LIVE: usize = 192 * 1024 - 256;

#[derive(Clone)]
pub(crate) struct Outbox {
    tx: mpsc::Sender<Command>,
    state: Arc<State>,
}

#[derive(Default)]
struct State {
    stream: String,
    pending: AtomicU64,
    dropped: AtomicU64,
    failures: AtomicU64,
    live: Mutex<Live>,
    ready: Notify,
}

// The mutex protects only memory. Never hold it across a database operation.
#[derive(Default)]
struct Live {
    session: u64,
    online: bool,
    metadata_only: bool,
    cache: VecDeque<(u64, Vec<u8>)>,
}

impl Live {
    fn active_session(&self) -> Option<u64> {
        (self.online && !self.metadata_only).then_some(self.session)
    }

    fn remember(&mut self, seq: u64, session: u64, bytes: Vec<u8>) {
        // A commit started on a previous socket can finish after reconnect.
        if self.active_session() == Some(session) {
            if self.cache.len() == BUFFER {
                self.cache.pop_front();
            }
            self.cache.push_back((seq, bytes));
        }
    }
}

pub(crate) struct Pending {
    pub stream: String,
    pub seq: u64,
    pub data: String,
}

type Receipt = oneshot::Sender<Result<u64, ()>>;

enum Command {
    Append {
        projection: Vec<u8>,
        live: Option<(u64, Vec<u8>)>,
        receipt: Option<Receipt>,
    },
    Peek(oneshot::Sender<Result<Pending, ()>>),
    Ack(u64, oneshot::Sender<Result<(), ()>>),
}

impl Outbox {
    pub(crate) fn open(dir: &Path, device_id: &str) -> Result<Self, String> {
        if !(26..=128).contains(&device_id.len())
            || !device_id.bytes().all(|b| b.is_ascii_alphanumeric())
        {
            return Err("invalid outbox device ID".into());
        }
        let path = dir.join(format!("hostd-outbox-{device_id}.sqlite3"));
        let db = Database::open(&path, device_id).map_err(|_| "cannot open event outbox")?;
        let pending: u32 = db
            .conn
            .query_row("SELECT count(*) FROM events", [], |row| row.get(0))
            .map_err(|_| "cannot read event outbox")?;
        let state = Arc::new(State {
            stream: db.stream.clone(),
            pending: AtomicU64::new(pending.into()),
            ..Default::default()
        });
        let (tx, rx) = mpsc::channel(BUFFER);
        let worker = state.clone();
        std::thread::Builder::new()
            .name("hostd-outbox".into())
            .spawn(move || db.run(rx, &worker))
            .map_err(|_| "cannot start event outbox")?;
        Ok(Self { tx, state })
    }

    /// Keep control connections available on storage errors. The closed channel
    /// rejects every write, including Hook requests, until the next startup.
    pub(crate) fn unavailable() -> Self {
        Self {
            tx: mpsc::channel(1).0,
            state: Arc::new(State {
                failures: AtomicU64::new(1),
                ..Default::default()
            }),
        }
    }

    pub(crate) fn available(&self) -> bool {
        !self.tx.is_closed()
    }

    pub(crate) fn set_metadata_only(&self) {
        let mut live = self.state.live.lock().unwrap();
        live.metadata_only = true;
        live.cache.clear();
    }

    pub(crate) fn set_online(&self, online: bool) {
        let mut live = self.state.live.lock().unwrap();
        live.online = online;
        if !online {
            live.session += 1;
            live.cache.clear();
        }
    }

    pub(crate) fn stats(&self) -> Value {
        json!({
            "pending": self.state.pending.load(Ordering::Acquire),
            "dropped": self.state.dropped.load(Ordering::Relaxed),
            "failures": self.state.failures.load(Ordering::Relaxed),
        })
    }

    pub(super) fn publish(&self, event: &HostEvent) {
        self.submit(event, None);
    }

    pub(super) async fn commit_hook(&self, event: &HostEvent) -> Result<u64, ()> {
        let (receipt, result) = oneshot::channel();
        self.submit(event, Some(receipt));
        result.await.unwrap_or(Err(()))
    }

    fn submit(&self, event: &HostEvent, receipt: Option<Receipt>) {
        if let Some(safe) = projection::project(event) {
            let session = self.state.live.lock().unwrap().active_session();
            let live = session
                .filter(|_| event.encoded_len() <= MAX_LIVE)
                .map(|id| (id, event.encode_to_vec()));
            if self
                .tx
                .try_send(Command::Append {
                    projection: safe.encode_to_vec(),
                    live,
                    receipt,
                })
                .is_ok()
            {
                return;
            }
        }
        // Dropping the receipt fails the HTTP request. Do not evict an event we
        // have already acknowledged to its producer.
        self.state.dropped.fetch_add(1, Ordering::Relaxed);
    }

    /// Peeking is cancellation-safe: only ack removes a row. A disconnected
    /// socket can repeat the same stream/sequence after reconnect or restart.
    pub(crate) async fn next(&self) -> Pending {
        loop {
            if self.state.pending.load(Ordering::Acquire) == 0 {
                self.state.ready.notified().await;
                continue;
            }
            let (reply, result) = oneshot::channel();
            if self.tx.send(Command::Peek(reply)).await.is_ok()
                && let Ok(Ok(item)) = result.await
            {
                return item;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }

    pub(crate) async fn ack(&self, stream: &str, seq: u64) -> Result<(), String> {
        if stream != self.state.stream || seq == 0 {
            return Err("invalid outbox acknowledgement".into());
        }
        let (reply, result) = oneshot::channel();
        if self.tx.send(Command::Ack(seq, reply)).await.is_ok()
            && let Ok(Ok(())) = result.await
        {
            return Ok(());
        }
        Err("cannot acknowledge event".into())
    }
}

struct Database {
    conn: Connection,
    stream: String,
}

impl Database {
    fn open(path: &Path, device_id: &str) -> Result<Self, Box<dyn std::error::Error>> {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        if let Err(e) = options.open(path)
            && e.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err(e.into());
        }
        let meta = fs::symlink_metadata(path)?;
        if !meta.is_file() {
            return Err("invalid event database".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.mode() & 0o077 != 0 || meta.nlink() != 1 {
                return Err("unprotected event database".into());
            }
        }
        // Resolve only the directory (e.g. /var on macOS), never the file.
        let path = path
            .parent()
            .ok_or("missing outbox directory")?
            .canonicalize()?
            .join(path.file_name().ok_or("missing outbox name")?);
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        conn.busy_timeout(Duration::from_secs(1))?;
        conn.execute_batch(&format!(
            "PRAGMA journal_mode=DELETE;
             PRAGMA synchronous=FULL;
             PRAGMA max_page_count=4096;
             CREATE TABLE IF NOT EXISTS identity (
                id INTEGER PRIMARY KEY CHECK (id = 1), device TEXT NOT NULL, stream TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS events (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                data BLOB NOT NULL CHECK (length(data) BETWEEN 1 AND {MAX_ROW})
             );"
        ))?;
        conn.execute(
            "INSERT OR IGNORE INTO identity VALUES(1, ?1, ?2)",
            params![device_id, Uuid::new_v4().to_string()],
        )?;
        let stream: String = conn.query_row(
            "SELECT stream FROM identity WHERE id=1 AND device=?1",
            [device_id],
            |row| row.get(0),
        )?;
        if Uuid::parse_str(&stream)?.to_string() != stream {
            return Err("invalid event stream".into());
        }
        Ok(Self { conn, stream })
    }

    fn run(mut self, mut rx: mpsc::Receiver<Command>, state: &State) {
        while let Some(cmd) = rx.blocking_recv() {
            match cmd {
                Command::Append {
                    projection,
                    live,
                    receipt,
                } => {
                    let result = match self.insert(&projection) {
                        Ok(Some(seq)) => {
                            if let Some((session, bytes)) = live {
                                state.live.lock().unwrap().remember(seq, session, bytes);
                            }
                            state.pending.fetch_add(1, Ordering::Release);
                            state.ready.notify_one();
                            Ok(seq)
                        }
                        Ok(None) => Err(()),
                        Err(_) => {
                            state.failures.fetch_add(1, Ordering::Relaxed);
                            Err(())
                        }
                    };
                    if result.is_err() {
                        state.dropped.fetch_add(1, Ordering::Relaxed);
                    }
                    if let Some(receipt) = receipt {
                        let _ = receipt.send(result);
                    }
                }
                Command::Peek(reply) => {
                    let result = self.peek(state).map_err(|_| {
                        state.failures.fetch_add(1, Ordering::Relaxed);
                    });
                    let _ = reply.send(result);
                }
                Command::Ack(seq, reply) => {
                    let result = self
                        .delete(seq)
                        .map(|()| {
                            let mut live = state.live.lock().unwrap();
                            if live.cache.front().is_some_and(|(id, _)| *id == seq) {
                                live.cache.pop_front();
                            }
                            state.pending.fetch_sub(1, Ordering::Release);
                        })
                        .map_err(|_| {
                            state.failures.fetch_add(1, Ordering::Relaxed);
                        });
                    let _ = reply.send(result);
                }
            }
        }
    }

    fn insert(&mut self, data: &[u8]) -> rusqlite::Result<Option<u64>> {
        // The capacity check, sequence allocation and append are one SQLite
        // autocommit transaction. A successful execute has completed the commit.
        let rows = self.conn.execute(
            "INSERT INTO events(data) SELECT ?1 WHERE (SELECT count(*) FROM events) < ?2",
            params![data, MAX_PENDING],
        )?;
        if rows == 0 {
            return Ok(None);
        }
        Ok(Some(self.conn.last_insert_rowid() as u64))
    }

    fn peek(&self, state: &State) -> Result<Pending, Box<dyn std::error::Error>> {
        let (seq, bytes): (i64, Vec<u8>) = self.conn.query_row(
            "SELECT seq,data FROM events ORDER BY seq LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let seq = u64::try_from(seq)?;
        let live = match state.live.lock().unwrap().cache.front() {
            Some((id, live)) if *id == seq => Some(live.clone()),
            _ => None,
        };
        let mut event = match live {
            Some(data) => HostEvent::decode(data.as_slice())?,
            // An earlier hostd build may have used a different allowlist.
            None => projection::project(&HostEvent::decode(bytes.as_slice())?)
                .ok_or("invalid event metadata")?,
        };
        event.seq = seq;
        Ok(Pending {
            stream: self.stream.clone(),
            seq,
            data: STANDARD.encode(event.encode_to_vec()),
        })
    }

    fn delete(&mut self, seq: u64) -> rusqlite::Result<()> {
        let rows = self.conn.execute(
            "DELETE FROM events WHERE seq=?1 AND seq=(SELECT min(seq) FROM events)",
            [seq as i64],
        )?;
        if rows != 1 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        Ok(())
    }
}
