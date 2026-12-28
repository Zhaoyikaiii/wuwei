//! Collect aggregate process counts only. Never run a discovered executable,
//! send command lines, or block the WS reader on OS queries.
use crate::{discovery::classify_agent_process, herdr_bridge::Rpc, service::Monitor};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    sync::{Arc, atomic::Ordering},
    time::Duration,
};
use sysinfo::{
    Disks, Pid, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System, UpdateKind,
};
use tokio::time::{sleep, timeout};

fn version(name: &str, bin: &Path) -> Option<String> {
    let real = fs::canonicalize(bin).ok()?;
    let dir = real.parent()?;
    let parse = |s: &str| semver::Version::parse(s).ok().map(|v| v.to_string());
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

fn terminals(snapshot: Value) -> Option<Value> {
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

fn collect(sys: &mut System) -> Value {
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
    for proc in sys.processes().values() {
        if proc.thread_kind().is_some()
            || matches!(proc.status(), ProcessStatus::Zombie | ProcessStatus::Dead)
        {
            continue;
        }
        let args: Vec<_> = proc
            .cmd()
            .iter()
            .take(12)
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        if let Some(name) = classify_agent_process(&proc.name().to_string_lossy(), &args)
            && let Some(agent) = agents.get_mut(name)
        {
            agent["running"] = json!(agent["running"].as_u64().unwrap_or(0) + 1);
        }
    }
    json!({
        "cpu":sys.global_cpu_usage().clamp(0.,100.),"cores":cores,
        "memory_used":sys.used_memory(),"memory_total":sys.total_memory(),
        "disk_free":free,"disk_total":total,"host_uptime":System::uptime().unwrap_or_default(),
        "hostd_cpu":me.map_or(0.,|p|(p.cpu_usage()/cores as f32).clamp(0.,100.)),
        "hostd_memory":me.map_or(0,|p|p.memory()), "agents":agents
    })
}

pub(crate) async fn stream(rpc: &Arc<Rpc>, monitor: &Monitor, send: impl Fn(Value)) {
    let mut sys = None;
    loop {
        let work = tokio::task::spawn_blocking(move || {
            let mut sys = match sys {
                Some(s) => s,
                None => {
                    let mut s = System::new().ok()?;
                    refresh(&mut s);
                    std::thread::sleep(
                        sysinfo::MINIMUM_CPU_UPDATE_INTERVAL + Duration::from_millis(100),
                    );
                    s
                }
            };
            let sample = collect(&mut sys);
            Some((sys, sample))
        });
        if let Ok(Some((system, mut sample))) = work.await {
            sys = Some(system);
            if let Ok(Ok(snapshot)) = timeout(Duration::from_secs(2), rpc.snapshot()).await {
                sample["terminals"] = json!(terminals(snapshot));
            }
            sample["uptime"] = json!(monitor.started.elapsed().as_secs());
            sample["disconnects"] = json!(monitor.disconnects.load(Ordering::Relaxed));
            send(sample);
        } else {
            sys = None;
        }
        sleep(Duration::from_secs(10)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn aggregate_without_terminal_content() {
        let s = json!({"terminals":[{"state":"live","title":"private"},{"state":"finished","exit_code":1},{"status":{"state":"error"}}]});
        assert_eq!(terminals(s), Some(json!({"live":2,"errors":2})));
        assert_eq!(terminals(Value::Null), None);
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
