//! Keep only aggregate machine data and a bounded list of agent identities.
//! Directory and session lookups require both local consent and a v2 peer.
pub(crate) mod activity;
mod usage;
mod workspace;

use crate::{events::now_ms, herdr_bridge::Rpc, service::Monitor};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::Path,
    sync::{Arc, Weak, atomic::Ordering},
    time::Duration,
};
use sysinfo::{Disks, Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tokio::{
    sync::watch,
    task::JoinSet,
    time::{Instant, sleep, timeout},
};

fn version(name: &str, bin: &Path) -> Option<String> {
    let real = fs::canonicalize(bin).ok()?;
    let dir = real.parent()?;
    let parse = |s: &str| {
        (s.len() <= 48)
            .then_some(s)
            .and_then(|v| semver::Version::parse(v).ok())
            .map(|v| v.to_string())
    };
    if let Some(parent) = dir.parent() {
        if dir.ends_with("versions") {
            return parse(real.file_name()?.to_str()?);
        }
        if dir.ends_with("bin") && parent.parent()?.ends_with("releases") {
            return parse(parent.file_name()?.to_str()?.split('-').next()?);
        }
    }
    let package = match name {
        "codex" => "@openai/codex",
        "claude" => "@anthropic-ai/claude-code",
        _ => return None,
    };
    for path in [
        dir.join("package.json"),
        dir.join("../package.json"),
        dir.join("node_modules").join(package).join("package.json"),
    ] {
        if fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= 128 * 1024)
            && let Ok(bytes) = fs::read(path)
            && let Ok(meta) = serde_json::from_slice::<Value>(&bytes)
            && meta["name"] == package
        {
            return parse(meta["version"].as_str()?);
        }
    }
    None
}

fn terminals(snapshot: &Value) -> Option<Value> {
    let mut live = 0;
    let mut errors = 0;
    for term in snapshot["terminals"].as_array()? {
        if term["state"] != "finished" {
            live += 1;
        }
        let status = term["status"]["state"]
            .as_str()
            .or_else(|| term["status"].as_str());
        if matches!(status, Some("error" | "failed"))
            || term["exit_code"].as_i64().is_some_and(|code| code != 0)
        {
            errors += 1;
        }
    }
    Some(json!({"live":live,"errors":errors}))
}

fn refresh(sys: &mut System) {
    sys.refresh_cpu_usage();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_memory()
            .with_cpu()
            .with_cmd(UpdateKind::OnlyIfNotSet),
    );
}

fn collect(sys: &mut System) -> (Value, activity::Activity) {
    refresh(sys);
    sys.refresh_memory();
    let cores = sys.cpus().len().max(1);
    let me = sys.process(Pid::from_u32(std::process::id()));
    let (free, total) = std::env::home_dir()
        .and_then(|home| {
            let disks = Disks::new_with_refreshed_list().ok()?;
            let disk = disks
                .iter()
                .filter(|d| home.starts_with(d.mount_point()))
                .max_by_key(|d| d.mount_point().as_os_str().len())?;
            Some((disk.available_space(), disk.total_space()))
        })
        .unwrap_or_default();
    let mut agents = json!({});
    for name in ["codex", "claude", "agy"] {
        let path = which::which(name).ok();
        let v = path
            .as_deref()
            .and_then(|p| version(name, p))
            .unwrap_or_default();
        agents[name] = json!({"installed":path.is_some(),"version":v,"running":0});
    }
    let activity = activity::scan(sys, &mut agents);
    let data = json!({
        "cpu":sys.global_cpu_usage().clamp(0.,100.),"cores":cores,
        "memory_used":sys.used_memory(),"memory_total":sys.total_memory(),
        "disk_free":free,"disk_total":total,"host_uptime":System::uptime().unwrap_or_default(),
        "hostd_cpu":me.map_or(0.,|p|(p.cpu_usage()/cores as f32).clamp(0.,100.)),
        "hostd_memory":me.map_or(0,|p|p.memory()), "agents":agents
    });
    (data, activity)
}

async fn terminal_snapshot(
    monitor: &Monitor,
    failed: &mut Weak<Rpc>,
) -> Option<(Weak<Rpc>, Value)> {
    let rpc = monitor.rpc()?;
    if let Ok(Ok(snapshot)) = timeout(Duration::from_secs(2), rpc.snapshot()).await {
        *failed = Weak::new();
        return Some((Arc::downgrade(&rpc), snapshot));
    }
    // A stalled pipe may never close on its own. Retry after two consecutive
    // failed probes of this connection, never a new replacement connection.
    let current = Arc::downgrade(&rpc);
    if Weak::ptr_eq(&current, failed) {
        rpc.retire();
    }
    *failed = current;
    monitor.failures.fetch_add(1, Ordering::Relaxed);
    None
}

#[derive(Clone, Default)]
pub(crate) struct Sample {
    data: Value,
    activity: activity::Activity,
    source: Weak<Rpc>,
    usage: Vec<Value>,
}

struct Extra {
    projects: HashMap<activity::Identity, workspace::Workspace>,
    sessions: Value,
    source: Weak<Rpc>,
    usage: Vec<Value>,
    sampled: Instant,
}

impl Extra {
    fn matches(&self, sample: &Sample, sessions: &Value) -> bool {
        self.source.ptr_eq(&sample.source) && self.sessions == *sessions
    }

    fn apply(&self, sample: &mut Sample, sessions: &Value) -> bool {
        // Refreshes run independently. Only join the result to the same process
        // identity or to the same live terminal/session bindings on this core.
        if self.sampled.elapsed() > Duration::from_secs(30) {
            return false;
        }
        let mut changed = sample.activity.projects(&self.projects);
        if self.matches(sample, sessions) && sample.usage != self.usage {
            sample.usage.clone_from(&self.usage);
            changed = true;
        }
        changed
    }
}

// A slow drive may keep one worker occupied, but cannot delay the next machine
// sample or cause more workers to pile up. No raw paths enter the WS channel.
#[derive(Default)]
struct Details {
    jobs: JoinSet<(usage::Reader, Extra)>,
    reader: Option<usage::Reader>,
    cached: Option<Extra>,
}

impl Details {
    fn request(&mut self, sample: &mut Sample, sessions: &Value, allowed: watch::Receiver<bool>) {
        if let Some(previous) = &self.cached {
            previous.apply(sample, sessions);
        }
        if !self.jobs.is_empty() {
            return;
        }
        let ids = sample.activity.identities();
        let source = sample.source.clone();
        let sessions = sessions.clone();
        let mut reader = self.reader.take().unwrap_or_default();
        self.jobs.spawn_blocking(move || {
            // A slow cwd lookup can outlive the negotiated socket. Never start
            // a new session read on the strength of an expired grant.
            let current = || *allowed.borrow() && matches!(allowed.has_changed(), Ok(false));
            let extra = Extra {
                sampled: Instant::now(),
                projects: if current() {
                    workspace::lookup(&ids)
                } else {
                    HashMap::new()
                },
                usage: if current() && source.strong_count() > 0 {
                    reader.sample(&sessions)
                } else {
                    reader = usage::Reader::default();
                    Vec::new()
                },
                source,
                sessions,
            };
            (reader, extra)
        });
    }
}

fn machine_sample(sys: Option<System>) -> Option<(System, Value, activity::Activity)> {
    let mut sys = match sys {
        Some(s) => s,
        None => {
            let mut s = System::new().ok()?;
            refresh(&mut s);
            std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL + Duration::from_millis(100));
            s
        }
    };
    let (data, activity) = collect(&mut sys);
    data["memory_total"]
        .as_u64()
        .is_some_and(|total| total != 0)
        .then_some((sys, data, activity))
}

// Keep sampling through service outages. Only the newest machine sample is
// useful after reconnect, and it must never share the durable event queue.
pub(crate) async fn stream(
    monitor: &Monitor,
    latest: watch::Sender<Option<Sample>>,
    mut allowed: watch::Receiver<bool>,
) {
    let mut sys = None;
    let mut failed = Weak::new();
    let mut details = Details::default();
    loop {
        let work = tokio::task::spawn_blocking(move || machine_sample(sys));
        let (machine, terminal) = tokio::join!(work, terminal_snapshot(monitor, &mut failed));
        let mut sample = Sample::default();
        if let Ok(Some((system, data, activity))) = machine {
            sys = Some(system);
            monitor.last_success_ms.store(now_ms(), Ordering::Relaxed);
            sample.activity = activity;
            sample.data = data;
        } else {
            sys = None;
            monitor.failures.fetch_add(1, Ordering::Relaxed);
        }
        let enabled = *allowed.borrow_and_update();
        let mut sessions = Value::Null;
        if let Some((source, snapshot)) = terminal
            && sample.data.is_object()
        {
            sample.source = source;
            sample.data["terminals"] = json!(terminals(&snapshot));
            sample.activity.associate(&snapshot, enabled);
            if enabled {
                sessions = activity::sessions(&snapshot, &sample.activity, &monitor.session_hooks);
            }
        }
        if !enabled {
            details.cached = None;
            details.reader = None;
        } else if sample.data.is_object() {
            details.request(&mut sample, &sessions, allowed.clone());
        }
        // A failed read must not refresh the server timestamp or extend an
        // alert with an old value. Let the previous sample age out in the UI.
        latest.send_replace(sample.data.is_object().then(|| sample.clone()));

        let interval = sleep(Duration::from_secs(10));
        tokio::pin!(interval);
        loop {
            tokio::select! {
                () = &mut interval => break,
                () = monitor.resample.notified() => break,
                change = allowed.changed() => {
                    if change.is_err() { return; }
                    break;
                }
                result = details.jobs.join_next(), if !details.jobs.is_empty() => {
                    let Some(Ok((reader, extra))) = result else {
                        monitor.failures.fetch_add(1, Ordering::Relaxed);
                        continue;
                    };
                    if enabled && matches!(allowed.has_changed(), Ok(false)) && sample.data.is_object() {
                        let retry = !extra.matches(&sample, &sessions);
                        if extra.apply(&mut sample, &sessions) {
                            latest.send_replace(Some(sample.clone()));
                        }
                        details.cached = Some(extra);
                        details.reader = Some(reader);
                        if retry {
                            details.request(&mut sample, &sessions, allowed.clone());
                        }
                    }
                }
            }
        }
    }
}

pub(crate) fn report(monitor: &Monitor, sample: Sample, negotiated: bool, details: bool) -> Value {
    let mut data = sample.data;
    let herdr = monitor
        .rpc()
        .is_some_and(|rpc| sample.source.ptr_eq(&Arc::downgrade(&rpc)))
        && data["terminals"].is_object();
    if !herdr {
        data.as_object_mut().unwrap().remove("terminals");
    }
    data["uptime"] = json!(monitor.started.elapsed().as_secs());
    data["disconnects"] = json!(monitor.disconnects.load(Ordering::Relaxed));
    data["collector"] = monitor.collector(herdr);
    if negotiated {
        data["activity"] = sample.activity.wire(herdr, details, sample.usage);
    }
    data
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn slow_optional_reads_do_not_accumulate_jobs() {
        let (_permit, allowed) = watch::channel(true);
        let mut details = Details::default();
        details.jobs.spawn(std::future::pending());
        let mut sample = Sample::default();
        for _ in 0..10 {
            details.request(&mut sample, &Value::Null, allowed.clone());
        }
        assert_eq!(details.jobs.len(), 1);
        details.jobs.shutdown().await;
    }

    #[test]
    fn stale_usage_is_not_joined_to_a_new_session() {
        let mut sample = Sample::default();
        let previous = json!({"terminals":[{"address":"t9","labels":{"alma.session":"previous"}}]});
        let extra = Extra {
            projects: HashMap::new(),
            source: Weak::new(),
            sessions: previous.clone(),
            usage: vec![json!({"terminal":"t9","tokens":99})],
            sampled: Instant::now(),
        };
        let mut replaced = previous.clone();
        replaced["terminals"][0]["labels"]["alma.session"] = json!("current");
        extra.apply(&mut sample, &replaced);
        assert!(sample.usage.is_empty());
        extra.apply(&mut sample, &previous);
        assert_eq!(sample.usage[0]["tokens"], 99);
    }

    #[test]
    fn negotiated_activity_is_absent_on_legacy_sockets() {
        let monitor = Monitor::new(false, true, crate::outbox::Outbox::unavailable());
        let sample = Sample {
            data: json!({"agents":{"codex":{},"claude":{},"agy":{}}}),
            usage: vec![json!({"terminal":"t1","tokens":42})],
            ..Default::default()
        };
        let old = report(&monitor, sample.clone(), false, true);
        assert!(old.get("activity").is_none());
        assert_eq!(old["agents"].as_object().unwrap().len(), 3);
        assert!(old.to_string().len() < 4096);
        let new = report(&monitor, sample, true, false);
        assert_eq!(
            new["activity"],
            json!({"details":false,"processes":[],"omitted":0,"usage":[]})
        );
    }

    #[test]
    fn reconnect_updates_health_without_replaying_stale_terminal_counts() {
        let monitor = Monitor::new(false, false, crate::outbox::Outbox::unavailable());
        monitor.failures.store(2, Ordering::Relaxed);
        monitor.last_success_ms.store(1234, Ordering::Relaxed);
        monitor.set_bound_port(4300);
        let data = report(
            &monitor,
            Sample {
                data: json!({"cpu":10,"terminals":{"live":1}}),
                ..Default::default()
            },
            false,
            true,
        );
        assert!(data.get("activity").is_none());
        assert_eq!(data["cpu"], 10);
        assert!(data.get("terminals").is_none());
        assert_eq!(data["collector"]["herdr"], false);
        assert_eq!(data["collector"]["hook"], false);
        assert_eq!(data["collector"]["outbox"], false);
        assert_eq!(data["collector"]["mcp"], true);
        assert_eq!(data["collector"]["mcp_port"], 4300);
        assert_eq!(data["collector"]["last_success_ms"], 1234);
        assert_eq!(data["collector"]["failures"], 3);
    }
    #[test]
    fn aggregate_without_terminal_content() {
        let s = json!({"terminals":[{"state":"live","title":"private"},{"state":"finished","exit_code":1},{"status":{"state":"error"}}]});
        assert_eq!(terminals(&s), Some(json!({"live":2,"errors":2})));
        assert_eq!(terminals(&Value::Null), None);
    }
    #[test]
    fn only_use_matching_package_versions() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("codex");
        fs::write(&exe, "").unwrap();
        fs::write(
            dir.path().join("package.json"),
            r#"{"name":"@openai/codex","version":"1.2.3"}"#,
        )
        .unwrap();
        assert_eq!(version("codex", &exe).as_deref(), Some("1.2.3"));
        assert_eq!(version("claude", &exe), None);
    }
}
