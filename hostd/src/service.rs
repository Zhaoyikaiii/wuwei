//! Per-user service for the outbound connector. Herdr cores and terminal
//! holders have a separate lifetime and are never targets of these commands.
use crate::{
    herdr_bridge::Rpc,
    outbox::Outbox,
    ws_client::{self, Hook, Options},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicU16, AtomicU32, AtomicU64, Ordering},
    },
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

pub(crate) fn dir() -> Result<PathBuf, String> {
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

pub(crate) fn write(path: &Path, data: &[u8]) -> Result<(), String> {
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
    /// Disable remote control and MCP relay. Use --collect-only=false locally to restore them.
    #[arg(long, num_args = 0..=1, require_equals = true, default_missing_value = "true")]
    collect_only: Option<bool>,
    /// Share project and repository names, group IDs and session usage with this pairing.
    /// Off for each new pairing. Use --agent-details=false to disable.
    #[arg(long, num_args = 0..=1, require_equals = true, default_missing_value = "true")]
    agent_details: Option<bool>,
}

impl Setup {
    pub async fn resolve(self, managed: bool) -> Result<Options, String> {
        if managed && self.mcp_port == Some(0) {
            return Err("install requires a fixed --mcp-port".into());
        }
        // Herdr may be absent at enrollment. Retry the configured path in the worker.
        let hc = self
            .hc
            .map(|p| std::path::absolute(p).map_err(|_| "cannot locate --hc"))
            .transpose()?;
        let saved = options();
        let collect_only = self
            .collect_only
            .unwrap_or_else(|| saved.as_ref().is_ok_and(|settings| settings.collect_only));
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
            saved?
        };
        opts.authorization()?;
        opts.collect_only = collect_only;
        // Permission belongs to one pairing. Enrollment always starts with it off.
        if let Some(enabled) = self.agent_details {
            opts.agent_details = enabled;
        }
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
            if let Ok(opts) = options()
                && opts.authorization().is_ok()
            {
                let hook = dir()?.join(format!("hostd-hook-{}.json", opts.device_id));
                if hook.exists() {
                    fs::remove_file(hook).map_err(|e| e.to_string())?;
                }
            }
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
                report["collect_only"] = json!(opts.collect_only);
                report["agent_details"] = json!(opts.agent_details);
                report["mcp"] = json!(health.is_some() && !opts.collect_only);
                report["connector"] = json!(health);
                if matches!(action, Action::Doctor) {
                    report["credential_valid"] = json!(opts.authorization().is_ok());
                    report["release_key"] = json!(crate::upgrade::key_ready());
                    report["tools"] = tools();
                }
            }
            println!("{}", serde_json::to_string_pretty(&report).unwrap());
            if matches!(action, Action::Doctor) && !healthy(&report) {
                return Err("connector unhealthy, check wuwei-hostd logs".into());
            }
        }
    }
    Ok(())
}

fn healthy(report: &Value) -> bool {
    let connector = &report["connector"];
    let collector = &connector["collector"];
    report["running"] == true
        && report["credential_valid"] == true
        && connector["ws"] == true
        && connector["herdr"] == true
        // Older workers have no collector fields. An explicit failure is actionable.
        && collector["hook"] != false
        && collector["outbox"] != false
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
    McpUnavailable,
    HookUnavailable,
    OutboxUnavailable,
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
    #[serde(default)]
    pub collector: Value,
}

pub(crate) struct Monitor {
    pub journal: Journal,
    rpc: Mutex<Weak<Rpc>>,
    pub started: Instant,
    pub disconnects: AtomicU32,
    pub outbox: Outbox,
    pub session_hooks: crate::metrics::activity::SessionHooks,
    pub collect_only: bool,
    pub hook: Mutex<Option<Hook>>,
    bound_port: AtomicU16,
    pub resample: tokio::sync::Notify,
    pub last_success_ms: AtomicU64,
    pub failures: AtomicU64,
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
    pub fn new(managed: bool, collect_only: bool, outbox: Outbox) -> Arc<Self> {
        Arc::new(Self {
            journal: Journal::new(managed),
            rpc: Mutex::default(),
            started: Instant::now(),
            disconnects: Default::default(),
            outbox,
            session_hooks: Default::default(),
            collect_only,
            hook: Mutex::default(),
            bound_port: Default::default(),
            resample: Default::default(),
            last_success_ms: Default::default(),
            failures: Default::default(),
        })
    }

    pub fn set_rpc(&self, rpc: Option<&Arc<Rpc>>) {
        let mut current = self.rpc.lock().unwrap();
        if rpc.is_some() || current.strong_count() > 0 {
            *current = rpc.map(Arc::downgrade).unwrap_or_default();
            self.resample.notify_one();
        }
    }

    pub fn rpc(&self) -> Option<Arc<Rpc>> {
        self.rpc.lock().unwrap().upgrade()
    }

    pub fn hc_version(&self) -> String {
        self.rpc()
            .map(|rpc| rpc.version().to_owned())
            .filter(|version| {
                version.len() <= 128
                    && version
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b".+_-".contains(&c))
            })
            .unwrap_or_default()
    }

    pub fn set_bound_port(&self, port: u16) {
        self.bound_port.store(port, Ordering::Relaxed);
        self.resample.notify_one();
    }

    pub fn set_hook(&self, hook: Option<Hook>) {
        *self.hook.lock().unwrap() = hook;
        self.resample.notify_one();
    }

    pub fn hook_ready(&self) -> bool {
        self.hook.lock().unwrap().is_some()
    }

    pub fn bound_port(&self) -> u16 {
        self.bound_port.load(Ordering::Relaxed)
    }

    pub fn mcp_port(&self) -> u16 {
        if self.collect_only {
            0
        } else {
            self.bound_port()
        }
    }

    pub fn collector(&self, herdr: bool) -> Value {
        let stats = self.outbox.stats();
        let port = self.mcp_port();
        json!({
            "herdr":herdr,
            "hc_version":if herdr { self.hc_version() } else { String::new() },
            "mcp":port != 0,
            "mcp_port":port,
            "hook":self.hook_ready(),
            "outbox":self.outbox.available(),
            "collect_only":self.collect_only,
            "last_success_ms":self.last_success_ms.load(Ordering::Relaxed),
            "failures":self.failures.load(Ordering::Relaxed)
                .saturating_add(stats["failures"].as_u64().unwrap_or_default()),
            "pending":stats["pending"],
            "dropped":stats["dropped"],
        })
    }

    pub async fn health(&self, ws: bool) -> Health {
        let herdr = if let Some(rpc) = self.rpc() {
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
            collector: self.collector(herdr),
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
    fn doctor_detects_collector_failures_and_supports_existing_workers() {
        let mut report = json!({"running":true, "credential_valid":true,
            "connector":{"ws":true, "herdr":true}});
        assert!(healthy(&report));
        for field in ["hook", "outbox"] {
            report["connector"]["collector"][field] = json!(false);
            assert!(!healthy(&report));
            report["connector"]["collector"][field] = json!(true);
            assert!(healthy(&report));
        }
        report["connector"]["herdr"] = json!(false);
        assert!(!healthy(&report));
    }

    #[test]
    fn collection_policy_is_optional_and_local() {
        use clap::Parser;
        #[derive(Parser)]
        struct Cli {
            #[command(flatten)]
            setup: Setup,
        }
        for (args, expected) in [
            (vec!["hostd"], None),
            (vec!["hostd", "--collect-only"], Some(true)),
            (vec!["hostd", "--collect-only=false"], Some(false)),
        ] {
            assert_eq!(
                Cli::try_parse_from(args).unwrap().setup.collect_only,
                expected
            );
        }
        for (args, expected) in [
            (vec!["hostd"], None),
            (
                vec!["hostd", "--collect-only", "--agent-details"],
                Some(true),
            ),
            (vec!["hostd", "--agent-details=false"], Some(false)),
        ] {
            assert_eq!(
                Cli::try_parse_from(args).unwrap().setup.agent_details,
                expected
            );
        }
        let legacy = json!({"server":"ws://localhost", "name":"test", "credential":"key", "device_id":"id", "mcp_port":4318, "hc":null});
        let mut opts: Options = serde_json::from_value(legacy.clone()).unwrap();
        assert!(!opts.collect_only);
        assert!(!opts.agent_details);
        assert_eq!(serde_json::to_value(&opts).unwrap(), legacy);
        opts.collect_only = true;
        opts.agent_details = true;
        let saved = serde_json::to_vec(&opts).unwrap();
        let loaded = serde_json::from_slice::<Options>(&saved).unwrap();
        assert!(loaded.collect_only && loaded.agent_details);
    }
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
            collect_only: None,
            agent_details: None,
        };
        assert!(setup.resolve(true).await.err().unwrap().contains("fixed"));
        assert!(
            ws_client::enroll("ws://localhost".into(), "bad", None, 4318, None)
                .await
                .is_err()
        );
    }
}
