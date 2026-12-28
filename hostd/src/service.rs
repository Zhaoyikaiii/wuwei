//! Per-user service for the outbound connector. Herdr cores and terminal
//! holders have a separate lifetime and are never targets of these commands.
use crate::{
    herdr_bridge::Rpc,
    ws_client::{self, Options},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[cfg_attr(target_os = "macos", path = "service/launchd.rs")]
#[cfg_attr(target_os = "linux", path = "service/systemd.rs")]
#[cfg_attr(windows, path = "service/windows.rs")]
mod platform;

#[derive(clap::Subcommand)]
pub enum Action {
    /// Register and start this executable as a per-user WS client. Pair once with --server and --pair.
    Install(Setup),
    /// Pair with a server without starting the service.
    Pair(Setup),
    /// Start the registered WS client.
    Start,
    /// Stop the WS client. Terminals stay running.
    Stop,
    /// Restart the WS client. Terminals stay running.
    Restart,
    /// Show service registration, process state and connectivity.
    Status,
    /// Check the running connector, Herdr, MCP, release key and available tools.
    Doctor,
    /// Show recent connection and update events (no terminal data).
    Logs {
        #[arg(long,default_value_t=40,value_parser=clap::value_parser!(u16).range(1..=200))]
        lines: u16,
    },
    /// Remove the per-user service and its settings. Removes the local device credential.
    Uninstall,
}

fn dir() -> Result<PathBuf, String> {
    #[cfg(windows)]
    let path = env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("Wuwei"));
    #[cfg(unix)]
    let path = env::home_dir().map(|p| p.join(".config/wuwei"));
    path.filter(|p| p.is_absolute())
        .ok_or("cannot locate the user configuration directory".into())
}

pub(crate) fn supervisor_lock() -> Result<fs::File, String> {
    let file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir()?.join("hostd-supervisor.lock"))
        .map_err(|e| e.to_string())?;
    file.try_lock()
        .map_err(|_| "hostd supervisor already running")?;
    Ok(file)
}

fn write(path: &Path, data: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("invalid destination")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(data).map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

fn command(cmd: &mut Command) -> Result<String, String> {
    let out = cmd
        .output()
        .map_err(|e| format!("{}: {e}", platform::NAME))?;
    if !out.status.success() {
        return Err(format!(
            "{}: {} {}",
            platform::NAME,
            out.status,
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

const CONFIG: &str = "hostd-service.json";
pub fn options() -> Result<Options, String> {
    let data = fs::read(dir()?.join(CONFIG)).map_err(|_| "run wuwei-hostd install first")?;
    serde_json::from_slice(&data).map_err(|_| "invalid service settings, run install again".into())
}

#[derive(clap::Args)]
pub struct Setup {
    /// WSS endpoint. Omit with --pair omitted to reuse an existing pairing.
    #[arg(long, requires = "pair")]
    server: Option<String>,
    /// Single-use code from Devices. Use - to read it from stdin.
    #[arg(long, requires = "server")]
    pair: Option<String>,
    /// Trust only this PEM root for a direct WSS connection.
    #[arg(long, requires = "pair")]
    ca: Option<PathBuf>,
    /// Local MCP port. Defaults to 4318. Use 0 only in the foreground.
    #[arg(long)]
    mcp_port: Option<u16>,
    #[arg(long)]
    hc: Option<PathBuf>,
}

impl Setup {
    pub async fn resolve(self, managed: bool) -> Result<Options, String> {
        if managed && self.mcp_port == Some(0) {
            return Err("install requires a fixed --mcp-port".into());
        }
        let hc = self
            .hc
            .map(|p| fs::canonicalize(p).map_err(|_| "cannot locate --hc"))
            .transpose()?;
        let mut opts = if let (Some(server), Some(mut code)) = (self.server, self.pair) {
            let server = ws_client::server_url(&server)?;
            if code == "-" {
                code.clear();
                std::io::stdin()
                    .read_line(&mut code)
                    .map_err(|_| "cannot read pairing code")?;
            }
            tokio::time::timeout(
                Duration::from_secs(20),
                ws_client::enroll(
                    server,
                    code.trim(),
                    self.ca.as_deref(),
                    self.mcp_port.unwrap_or(4318),
                    hc.clone(),
                ),
            )
            .await
            .map_err(|_| "pairing timed out")??
        } else {
            options()?
        };
        opts.authorization()?;
        if let Some(port) = self.mcp_port {
            opts.mcp_port = port;
        }
        if managed && opts.mcp_port == 0 {
            return Err("install requires a fixed --mcp-port".into());
        }
        if hc.is_some() {
            opts.hc = hc;
        }
        let path = dir()?.join(CONFIG);
        let data = serde_json::to_vec_pretty(&opts).map_err(|e| e.to_string())?;
        if fs::read(&path).ok().as_ref() != Some(&data) {
            write(&path, &data)?;
        }
        Ok(opts)
    }
}

pub async fn manage(action: Action) -> Result<(), String> {
    let config = dir()?.join(CONFIG);
    match action {
        Action::Pair(setup) => {
            if setup.pair.is_none() {
                return Err("pair requires --server and --pair".into());
            }
            let opts = setup.resolve(false).await?;
            println!("Paired {} ({})", opts.name, opts.device_id);
        }
        Action::Install(setup) => {
            let opts = setup.resolve(true).await?;
            let exe = env::current_exe().map_err(|e| e.to_string())?;
            let guard = crate::supervisor::install(&exe)?;
            platform::install(&guard)?;
            println!(
                "Installed and started {} service for {}",
                platform::NAME,
                opts.name
            );
        }
        Action::Uninstall => {
            platform::uninstall()?;
            crate::supervisor::uninstall(&env::current_exe().map_err(|e| e.to_string())?)?;
            if config.exists() {
                fs::remove_file(config).map_err(|e| e.to_string())?;
            }
            println!("Removed {} service", platform::NAME);
        }
        Action::Logs { lines } => {
            let log = Journal::new(true);
            for event in log.tail(lines as usize) {
                println!("{}", json!(event));
            }
        }
        Action::Start | Action::Restart | Action::Stop => {
            if !matches!(action, Action::Stop) {
                options()?;
            }
            platform::control(match action {
                Action::Start => "start",
                Action::Stop => "stop",
                _ => "restart",
            })?;
        }
        Action::Status | Action::Doctor => {
            let opts = options().ok();
            let running = platform::running()?;
            let mut report = json!({"manager":platform::NAME,"configured":opts.is_some(),"running":running,
                "version":env!("CARGO_PKG_VERSION"),"name":opts.as_ref().map(|o|&o.name),"device_id":opts.as_ref().map(|o|&o.device_id),
                "mcp_port":opts.as_ref().map(|o|o.mcp_port)});
            if let Some(opts) = opts {
                let health = probe(opts.mcp_port).await;
                report["mcp"] = json!(health.is_some());
                report["connector"] = json!(health);
                if matches!(action, Action::Doctor) {
                    report["credential_valid"] = json!(opts.authorization().is_ok());
                    report["release_key"] = json!(crate::upgrade::key_ready());
                    report["tools"] = tools();
                }
            }
            println!("{}", serde_json::to_string_pretty(&report).unwrap());
            if matches!(action, Action::Doctor)
                && (!running
                    || report["credential_valid"] != true
                    || report["connector"]["ws"] != true
                    || report["connector"]["herdr"] != true)
            {
                return Err("connector unhealthy, check wuwei-hostd logs".into());
            }
        }
    }
    Ok(())
}

pub(crate) fn tools() -> Value {
    let mut values = json!({});
    for name in ["git", "python3", "node", "codex", "claude", "agy"] {
        values[name] = json!(
            which::which(name).is_ok() || name == "python3" && which::which("python").is_ok()
        );
    }
    values
}

// Only these events may cross the wire. Never record error strings, URLs,
// environment contents, terminal data, command lines or authentication headers.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Event {
    Started,
    Listening,
    HerdrUnavailable,
    Connected,
    Disconnected,
    AuthenticationFailed,
    ConnectFailed,
    Restart,
    Updating,
    UpdateFailed,
    Installed,
    StartupFailed,
    UpdateConfirmed,
    RolledBack,
    BackgroundReady,
    BackgroundFailed,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Entry {
    time_ms: u64,
    event: Event,
}

const MAX_LOG: usize = 200;
pub(crate) struct Journal {
    path: Option<PathBuf>,
    events: Mutex<VecDeque<Entry>>,
}

impl Journal {
    pub fn new(managed: bool) -> Self {
        Self::open(if managed {
            dir().ok().map(|d| d.join("hostd-events.json"))
        } else {
            None
        })
    }
    fn open(path: Option<PathBuf>) -> Self {
        let mut events: VecDeque<Entry> = path
            .as_ref()
            .and_then(|p| {
                if fs::metadata(p).ok()?.len() > 32768 {
                    return None;
                }
                serde_json::from_slice(&fs::read(p).ok()?).ok()
            })
            .unwrap_or_default();
        events.truncate(MAX_LOG);
        Self {
            path,
            events: Mutex::new(events),
        }
    }
    pub fn record(&self, event: Event) {
        let mut entries = self.events.lock().unwrap();
        if entries.len() == MAX_LOG {
            entries.pop_front();
        }
        entries.push_back(Entry {
            time_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            event,
        });
        if let Some(path) = &self.path
            && let Ok(data) = serde_json::to_vec(&*entries)
        {
            let _ = write(path, &data);
        }
    }
    pub fn tail(&self, count: usize) -> Vec<Entry> {
        let entries = self.events.lock().unwrap();
        entries
            .iter()
            .skip(entries.len().saturating_sub(count))
            .cloned()
            .collect()
    }
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Health {
    pub pid: u32,
    pub uptime_sec: u64,
    pub ws: bool,
    pub herdr: bool,
}

pub(crate) struct Monitor {
    pub journal: Journal,
    pub rpc: Mutex<Weak<Rpc>>,
    pub started: Instant,
    pub disconnects: std::sync::atomic::AtomicU32,
}

// Only managed, confirmed upgrades may refresh their existing login task.
// Keep Task Scheduler off the WS heartbeat path.
#[cfg(windows)]
pub(crate) fn refresh_task(monitor: &Arc<Monitor>) {
    if monitor.journal.path.is_none() {
        return;
    }
    let monitor = Arc::clone(monitor);
    tokio::task::spawn_blocking(move || {
        monitor.journal.record(if platform::refresh().is_ok() {
            Event::BackgroundReady
        } else {
            Event::BackgroundFailed
        });
    });
}

impl Monitor {
    pub fn new(managed: bool) -> Arc<Self> {
        Arc::new(Self {
            journal: Journal::new(managed),
            rpc: Mutex::default(),
            started: Instant::now(),
            disconnects: Default::default(),
        })
    }
    pub async fn health(&self, ws: bool) -> Health {
        let rpc = self.rpc.lock().unwrap().upgrade();
        let herdr = if let Some(rpc) = rpc {
            matches!(
                tokio::time::timeout(Duration::from_secs(2), rpc.snapshot()).await,
                Ok(Ok(_))
            )
        } else {
            false
        };
        Health {
            pid: std::process::id(),
            uptime_sec: self.started.elapsed().as_secs(),
            ws,
            herdr,
        }
    }
}

// Never forward credentials or follow redirects from a process occupying the port.
pub(crate) async fn probe(port: u16) -> Option<Health> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3))
        .build()
        .ok()?;
    let response = client
        .get(format!("http://127.0.0.1:{port}/health/hostd"))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    if response.content_length()? > 1024 {
        return None;
    }
    response.json().await.ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_journal_has_no_free_form_text() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.json");
        fs::write(&path, br#"[{"event":"not a real event","time_ms":1}]"#).unwrap();
        let log = Journal::open(Some(path.clone()));
        assert!(log.tail(3).is_empty());
        for _ in 0..MAX_LOG + 1 {
            log.record(Event::Started);
        }
        log.record(Event::Connected);
        let log = Journal::open(Some(path));
        assert_eq!(log.tail(999).len(), MAX_LOG);
        assert!(matches!(log.tail(1)[0].event, Event::Connected));
    }
    #[tokio::test]
    async fn install_requires_a_fixed_port_before_enrollment() {
        let setup = Setup {
            server: Some("ws://localhost/ws".into()),
            pair: Some("bad".into()),
            ca: None,
            mcp_port: Some(0),
            hc: None,
        };
        assert!(setup.resolve(true).await.err().unwrap().contains("fixed"));
        assert!(
            ws_client::enroll("ws://localhost".into(), "bad", None, 4318, None)
                .await
                .is_err()
        );
    }
}
