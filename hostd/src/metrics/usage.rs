//! Opt-in, local-only session totals. Called on a blocking worker after
//! negotiation. The wire projection is built from scratch in Summary::row.
#[cfg(test)]
mod tests;

use crate::ws_client::valid_terminal;
use regex::Regex;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    env,
    fs::{self, File, Metadata},
    io::{BufRead, BufReader, Read},
    path::{Component, Path, PathBuf},
    sync::LazyLock,
    time::{Duration, Instant, SystemTime},
};
use uuid::Uuid;

const REFRESH: Duration = Duration::from_secs(30);
const MAX_SESSIONS: usize = 64;
const MAX_ENTRIES: usize = 16_384;
const MAX_FILE: u64 = 32 << 20;
const MAX_SAMPLE: u64 = 64 << 20;
const MAX_LINE: u64 = 1 << 20;
const MAX_RECORDS: usize = 100_000;
const MAX_TOKENS: u64 = (1 << 53) - 1;
const MAX_DURATION_MS: u64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Kind {
    Codex,
    Claude,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) struct Session {
    kind: Kind,
    id: Uuid,
}

impl Session {
    pub(super) fn parse(label: &str) -> Option<Self> {
        if label.len() > 64 {
            return None;
        }
        let (kind, id) = label.split_once(":id:")?;
        Self::from_parts(kind, id)
    }

    pub(super) fn from_parts(kind: &str, id: &str) -> Option<Self> {
        if id.len() != 36 {
            return None;
        }
        let kind = match kind {
            "codex" => Kind::Codex,
            "claude" | "claude-code" => Kind::Claude,
            _ => return None,
        };
        let uuid = Uuid::try_parse(id).ok()?;
        id.eq_ignore_ascii_case(&uuid.to_string())
            .then_some(Self { kind, id: uuid })
    }

    pub(super) fn agent(self) -> &'static str {
        self.kind.name()
    }

    pub(super) fn label(self) -> String {
        format!("{}:id:{}", self.agent(), self.id)
    }
}

fn bindings(snapshot: &Value) -> Vec<(&str, Session)> {
    let mut terminals = BTreeMap::new();
    for t in snapshot["terminals"].as_array().into_iter().flatten() {
        let Some(address) = t["address"].as_str().filter(|s| valid_terminal(s)) else {
            continue;
        };
        if t["state"] != "live" || !t["exit_code"].is_null() {
            continue;
        }
        let session = t["labels"]["alma.session"]
            .as_str()
            .and_then(Session::parse);
        // Reject conflicting bindings. A resumed session may have several live
        // terminals; assign it once, independently of snapshot order.
        terminals
            .entry(address)
            .and_modify(|old| {
                if *old != session {
                    *old = None;
                }
            })
            .or_insert(session);
    }
    let mut seen = HashSet::new();
    terminals
        .into_iter()
        .filter_map(|(addr, id)| {
            let session = id?;
            seen.insert(session).then_some((addr, session))
        })
        .take(MAX_SESSIONS)
        .collect()
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
        }
    }

    fn root(self) -> Option<PathBuf> {
        let (var, default, child) = match self {
            Self::Codex => ("CODEX_HOME", ".codex", "sessions"),
            Self::Claude => ("CLAUDE_CONFIG_DIR", ".claude", "projects"),
        };
        let base = env::var_os(var)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| env::home_dir().map(|home| home.join(default)))?;
        Some(base.join(child))
    }

    fn file_id(self, name: &str) -> Option<Uuid> {
        let stem = name.strip_suffix(".jsonl")?;
        let id = match self {
            Self::Codex => {
                let rest = stem.strip_prefix("rollout-")?;
                let (prefix, id) = rest.split_at_checked(rest.len().checked_sub(36)?)?;
                prefix.ends_with('-').then_some(id)?
            }
            Self::Claude => stem,
        };
        let uuid = Uuid::try_parse(id).ok()?;
        (uuid.to_string() == id).then_some(uuid)
    }

    fn model(self, value: &Value) -> Option<String> {
        // Keep this allowlist in sync with internal/acp/ws_metrics.go.
        static CODEX: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(
                r"^(?:(?:gpt-|codex-)[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}|o[1-9][a-zA-Z0-9._-]{0,60})$",
            )
            .unwrap()
        });
        static CLAUDE: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"^claude-[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}$").unwrap());
        let model = value.as_str().filter(|s| s.len() <= 64)?;
        let valid = match self {
            Self::Codex => CODEX.is_match(model),
            Self::Claude => CLAUDE.is_match(model),
        };
        valid.then(|| model.to_owned())
    }
}

fn link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Also exclude junctions and other reparse points.
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

fn checked_root(root: &Path) -> Option<PathBuf> {
    if !root.is_absolute() || root.components().any(|c| c == Component::ParentDir) {
        return None;
    }
    for dir in root.ancestors() {
        // Standard macOS temporary directories use these system aliases.
        #[cfg(target_os = "macos")]
        if dir == Path::new("/var") || dir == Path::new("/tmp") {
            continue;
        }
        let meta = fs::symlink_metadata(dir).ok()?;
        if !meta.is_dir() || link(&meta) {
            return None;
        }
    }
    root.canonicalize().ok()
}

// Walk each provider tree once for all linked IDs. An incomplete search
// cannot prove a match is unique, so discard that provider's entire result.
fn locate(
    kind: Kind,
    root: &Path,
    wanted: &HashSet<Uuid>,
) -> Option<HashMap<Uuid, Option<PathBuf>>> {
    let mut stack = vec![(checked_root(root)?, 0)];
    let mut left = MAX_ENTRIES;
    let mut found = HashMap::new();
    while let Some((dir, depth)) = stack.pop() {
        if dir.canonicalize().ok()? != dir {
            return None;
        }
        for entry in fs::read_dir(dir).ok()? {
            left = left.checked_sub(1)?;
            let entry = entry.ok()?;
            let ty = entry.file_type().ok()?;
            if ty.is_dir() && (kind == Kind::Codex || depth == 0) {
                if depth >= 5 {
                    return None;
                }
                if !link(&entry.metadata().ok()?) {
                    stack.push((entry.path(), depth + 1));
                }
            } else if ty.is_file()
                && (kind == Kind::Codex || depth == 1)
                && let Some(id) = entry.file_name().to_str().and_then(|n| kind.file_id(n))
                && wanted.contains(&id)
            {
                found
                    .entry(id)
                    .and_modify(|v| *v = None)
                    .or_insert_with(|| Some(entry.path()));
            }
        }
    }
    Some(found)
}

#[derive(PartialEq, Eq)]
struct Stamp {
    modified: SystemTime,
    length: u64,
    #[cfg(unix)]
    file_id: (u64, u64),
}

fn stamp(meta: Metadata) -> Option<Stamp> {
    if !meta.is_file() || link(&meta) || meta.len() > MAX_FILE {
        return None;
    }
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    #[cfg(unix)]
    if meta.nlink() != 1 {
        return None;
    }
    Some(Stamp {
        modified: meta.modified().ok()?,
        length: meta.len(),
        #[cfg(unix)]
        file_id: (meta.dev(), meta.ino()),
    })
}

struct Entry {
    path: PathBuf,
    stamp: Stamp,
    summary: Summary,
}

#[derive(Default)]
pub(super) struct Reader {
    last: Option<Instant>,
    cache: HashMap<Session, Entry>,
}

impl Reader {
    pub(super) fn sample(&mut self, snapshot: &Value) -> Vec<Value> {
        self.sample_at(snapshot, Instant::now(), Kind::root)
    }

    fn sample_at(
        &mut self,
        snapshot: &Value,
        now: Instant,
        root: impl Fn(Kind) -> Option<PathBuf>,
    ) -> Vec<Value> {
        let active = bindings(snapshot);
        self.cache
            .retain(|id, _| active.iter().any(|(_, s)| id == s));
        if !active.is_empty()
            && self
                .last
                .is_none_or(|last| now.duration_since(last) >= REFRESH)
        {
            self.last = Some(now);
            let mut budget = MAX_SAMPLE;
            let mut fresh = HashMap::new();
            for kind in [Kind::Codex, Kind::Claude] {
                let wanted: HashSet<_> = active
                    .iter()
                    .filter(|(_, s)| s.kind == kind)
                    .map(|(_, s)| s.id)
                    .collect();
                if wanted.is_empty() {
                    continue;
                }
                let Some(files) = root(kind).and_then(|path| locate(kind, &path, &wanted)) else {
                    continue;
                };
                for (id, path) in files {
                    let Some(path) = path else { continue };
                    let session = Session { kind, id };
                    if let Some(entry) = self.load(session, path, &mut budget) {
                        fresh.insert(session, entry);
                    }
                }
            }
            self.cache = fresh;
        }
        active
            .into_iter()
            .filter_map(|(addr, session)| self.cache.get(&session)?.summary.row(addr, session.kind))
            .collect()
    }

    fn load(&mut self, session: Session, path: PathBuf, left: &mut u64) -> Option<Entry> {
        let before = stamp(fs::symlink_metadata(&path).ok()?)?;
        if path.canonicalize().ok()? != path {
            return None;
        }
        if let Some(entry) = self.cache.remove(&session)
            && entry.path == path
            && entry.stamp == before
        {
            return Some(entry);
        }
        *left = left.checked_sub(before.length)?;
        let file = File::open(&path).ok()?;
        if stamp(file.metadata().ok()?)? != before || path.canonicalize().ok()? != path {
            return None;
        }
        let summary = read((&file).take(before.length), session)?;
        if stamp(file.metadata().ok()?)? != before {
            return None;
        }
        Some(Entry {
            path,
            stamp: before,
            summary,
        })
    }
}

// Only report disjoint billing categories. The aggregate remains useful when
// the provider omits a category or the session used more than one model.
#[derive(Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
struct Breakdown {
    input: u64,
    cached_input: u64,
    cache_write: u64,
    output: u64,
}

impl Breakdown {
    fn codex(usage: &Value) -> Option<Self> {
        let cached_input = usage["cached_input_tokens"].as_u64()?;
        // Cached input is included in input_tokens, and reasoning tokens
        // are already part of output_tokens.
        let input = usage["input_tokens"].as_u64()?.checked_sub(cached_input)?;
        let output = usage["output_tokens"].as_u64()?;
        if let Some(reasoning) = usage.get("reasoning_output_tokens")
            && reasoning.as_u64()? > output
        {
            return None;
        }
        Some(Self {
            input,
            cached_input,
            cache_write: 0,
            output,
        })
    }

    fn claude(usage: &Value) -> Option<Self> {
        let parts = Self {
            input: usage["input_tokens"].as_u64()?,
            cached_input: usage["cache_read_input_tokens"].as_u64()?,
            cache_write: usage["cache_creation_input_tokens"].as_u64()?,
            output: usage["output_tokens"].as_u64()?,
        };
        if let Some(total) = usage.get("total_tokens")
            && total.as_u64()? != parts.total()?
        {
            return None;
        }
        Some(parts)
    }

    fn total(self) -> Option<u64> {
        self.input
            .checked_add(self.cached_input)?
            .checked_add(self.cache_write)?
            .checked_add(self.output)
    }

    fn add(self, other: Self) -> Option<Self> {
        Some(Self {
            input: self.input.checked_add(other.input)?,
            cached_input: self.cached_input.checked_add(other.cached_input)?,
            cache_write: self.cache_write.checked_add(other.cache_write)?,
            output: self.output.checked_add(other.output)?,
        })
    }
}

#[derive(Clone, Copy)]
struct Count {
    total: u64,
    breakdown: Option<Breakdown>,
}

impl Count {
    // Streaming updates may repeat one message. Select the same record for
    // both total and components, never independent maxima per category.
    fn keep_max(&mut self, next: Self) {
        if next.total > self.total {
            *self = next;
        } else if next.total == self.total && next.breakdown != self.breakdown {
            self.breakdown = None;
        }
    }
}

#[derive(Default)]
struct Summary {
    count: Option<Count>,
    model: Option<String>,
    last_task_ms: Option<u64>,
}

impl Summary {
    fn row(&self, terminal: &str, kind: Kind) -> Option<Value> {
        if self.count.is_none() && self.model.is_none() && self.last_task_ms.is_none() {
            return None;
        }
        let mut row = json!({"terminal":terminal, "kind":kind.name()});
        if let Some(count) = self.count {
            row["tokens"] = json!(count.total);
            if let Some(parts) = count.breakdown {
                row["breakdown"] = json!(parts);
            }
        }
        if let Some(v) = &self.model {
            row["model"] = json!(v);
        }
        if let Some(v) = self.last_task_ms {
            row["last_task_ms"] = json!(v);
        }
        Some(row)
    }
}

fn duration(event: &Value) -> Option<u64> {
    let ms = if let Some(ms) = event.get("duration_ms").or_else(|| event.get("durationMs")) {
        ms.as_u64()?
    } else {
        let d = &event["duration"];
        let secs = d["secs"].as_u64()?;
        let nanos = d["nanos"].as_u64().filter(|&n| n < 1_000_000_000)?;
        secs.checked_mul(1000)?.checked_add(nanos / 1_000_000)?
    };
    (ms <= MAX_DURATION_MS).then_some(ms)
}

fn claude_count(usage: &Value) -> Option<u64> {
    let mut tokens: Option<u64> = None;
    for key in [
        "input_tokens",
        "output_tokens",
        "cache_creation_input_tokens",
        "cache_read_input_tokens",
    ] {
        if let Some(value) = usage.get(key) {
            tokens = Some(tokens.unwrap_or_default().checked_add(value.as_u64()?)?);
        }
    }
    tokens
}

#[derive(Default)]
struct Totals {
    summary: Summary,
    invalid_tokens: bool,
    uncertain_model: bool,
    messages: HashMap<String, Count>,
}

impl Totals {
    fn observe_model(&mut self, kind: Kind, value: &Value) {
        let model = kind.model(value);
        self.uncertain_model |=
            model.is_none() || (self.summary.model.is_some() && self.summary.model != model);
        self.summary.model = model;
    }

    fn codex_count(&mut self, payload: &Value) {
        let info = &payload["info"];
        let usage = &info["total_token_usage"];
        let Some(value) = usage.get("total_tokens") else {
            return;
        };
        let Some(total) = value.as_u64() else {
            self.invalid_tokens = true;
            return;
        };
        // A later turn_context cannot establish the owner of earlier usage.
        // Conflicting per-event model identifiers invalidate attribution too.
        self.uncertain_model |= self.summary.model.is_none()
            || [payload, info, usage]
                .into_iter()
                .filter_map(|source| source.get("model"))
                .any(|model| model.as_str() != self.summary.model.as_deref());
        let count = Count {
            total,
            breakdown: Breakdown::codex(usage),
        };
        self.summary.count.get_or_insert(count).keep_max(count);
    }

    fn codex(&mut self, event: &Value, id: &str) -> Option<()> {
        let payload = &event["payload"];
        match event["type"].as_str() {
            Some("session_meta") if payload["id"] != id => return None,
            Some("turn_context") => {
                if let Some(model) = payload.get("model") {
                    self.observe_model(Kind::Codex, model);
                } else {
                    self.uncertain_model = true;
                }
            }
            Some("event_msg") => match payload["type"].as_str() {
                Some("token_count") => self.codex_count(payload),
                Some("task_complete" | "turn_duration") => {
                    self.summary.last_task_ms = duration(payload)
                }
                _ => {}
            },
            _ => {}
        }
        Some(())
    }

    fn claude(&mut self, event: &Value, id: &str) -> Option<()> {
        if event.get("isSidechain").is_some_and(|side| side != false) {
            return Some(());
        }
        if event.get("sessionId").is_some_and(|sid| sid != id) {
            return None;
        }
        match event["type"].as_str() {
            Some("system") if event["subtype"] == "turn_duration" => {
                self.summary.last_task_ms = duration(event);
            }
            Some("assistant") => {
                let message = &event["message"];
                if let Some(model) = message.get("model") {
                    self.observe_model(Kind::Claude, model);
                }
                if let Some(usage) = message.get("usage").filter(|v| !v.is_null()) {
                    let key = message["id"]
                        .as_str()
                        .filter(|id| !id.is_empty())
                        .or_else(|| event["uuid"].as_str())
                        .filter(|id| (1..=256).contains(&id.len()));
                    if let (Some(key), Some(total)) = (key, claude_count(usage)) {
                        if self.messages.len() >= 32_768 && !self.messages.contains_key(key) {
                            return None;
                        }
                        // A previous assistant message's model cannot identify
                        // the owner of this message's token counters.
                        let breakdown = message.get("model").and_then(|_| Breakdown::claude(usage));
                        let count = Count { total, breakdown };
                        self.messages
                            .entry(key.to_owned())
                            .and_modify(|old| old.keep_max(count))
                            .or_insert(count);
                    } else {
                        self.invalid_tokens = true;
                    }
                }
            }
            _ => {}
        }
        Some(())
    }

    fn finish(mut self) -> Summary {
        if !self.messages.is_empty() {
            let mut rows = self.messages.into_values();
            self.summary.count = rows.try_fold(
                Count {
                    total: 0,
                    breakdown: Some(Breakdown::default()),
                },
                |sum, row| {
                    Some(Count {
                        total: sum.total.checked_add(row.total)?,
                        breakdown: sum.breakdown.zip(row.breakdown).and_then(|(a, b)| a.add(b)),
                    })
                },
            );
        }
        self.summary.count = self
            .summary
            .count
            .filter(|c| !self.invalid_tokens && c.total <= MAX_TOKENS);
        if let Some(count) = &mut self.summary.count
            && (self.uncertain_model
                || self.summary.model.is_none()
                || count.breakdown.and_then(Breakdown::total) != Some(count.total))
        {
            count.breakdown = None;
        }
        self.summary
    }
}

fn read(input: impl Read, session: Session) -> Option<Summary> {
    let mut input = BufReader::new(input);
    let mut line = Vec::new();
    let id = session.id.to_string();
    let mut totals = Totals::default();
    for n_line in 0..=MAX_RECORDS {
        line.clear();
        let n = (&mut input)
            .take(MAX_LINE + 1)
            .read_until(b'\n', &mut line)
            .ok()?;
        if n == 0 {
            break;
        }
        if n_line == MAX_RECORDS || n as u64 > MAX_LINE {
            return None;
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let event: Value = match serde_json::from_slice(&line) {
            Ok(value) => value,
            // An active session may be in the middle of appending a record.
            Err(e) if e.is_eof() && !line.ends_with(b"\n") => break,
            Err(_) => return None,
        };
        match session.kind {
            Kind::Codex => totals.codex(&event, &id)?,
            Kind::Claude => totals.claude(&event, &id)?,
        }
    }
    Some(totals.finish())
}
