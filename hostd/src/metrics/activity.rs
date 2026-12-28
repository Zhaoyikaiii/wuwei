//! Build a bounded agent list from a single OS snapshot. Retain only numeric
//! ancestry and the classifier's fixed program names, never process arguments.
use super::{usage::Session, workspace::Workspace};
use crate::{
    discovery::{Agent, classify_process},
    ws_client::valid_terminal,
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use sysinfo::{ProcessStatus, System};

const LIMIT: usize = 64;
const MAX_ANCESTORS: usize = 64;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) struct Identity {
    pub pid: u32,
    pub started_sec: u64,
}

struct Observed {
    id: Identity,
    parent: Option<u32>,
    agent: Option<Agent>,
    uptime_sec: u64,
    cpu: f32,
    memory: u64,
}

#[derive(Default, Clone)]
pub(super) struct Activity {
    rows: Vec<Row>,
    omitted: u32,
}

#[derive(Clone)]
struct Row {
    id: Identity,
    ancestors: Vec<Identity>,
    kind: &'static str,
    uptime_sec: u64,
    cpu: f32,
    memory: u64,
    terminal: Option<String>,
    group_id: Option<String>,
    workspace: Workspace,
}

fn normalize_cpu(percent: f32, cores: usize) -> f32 {
    if percent.is_finite() {
        (percent / cores.max(1) as f32).clamp(0., 100.)
    } else {
        0.
    }
}

pub(super) fn scan(system: &System, agents: &mut Value) -> Activity {
    let cores = system.cpus().len();
    let processes = system.processes().values().filter_map(|p| {
        let pid = p.pid().as_u32();
        if pid <= 1
            || pid == std::process::id()
            || p.thread_kind().is_some()
            || matches!(p.status(), ProcessStatus::Zombie | ProcessStatus::Dead)
        {
            return None;
        }
        let args: Vec<_> = p
            .cmd()
            .iter()
            .take(12)
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        Some(Observed {
            id: Identity {
                pid,
                started_sec: p.start_time(),
            },
            parent: p.parent().map(|pid| pid.as_u32()),
            agent: classify_process(&p.name().to_string_lossy(), &args),
            uptime_sec: p.run_time(),
            cpu: normalize_cpu(p.cpu_usage(), cores),
            memory: p.memory(),
        })
    });
    summarize(processes, agents)
}

fn summarize(processes: impl Iterator<Item = Observed>, agents: &mut Value) -> Activity {
    let table: HashMap<_, _> = processes.map(|p| (p.id.pid, p)).collect();
    let parent = |p: &Observed| {
        let ancestor = table.get(&p.parent?)?;
        (ancestor.id.pid != p.id.pid
            && ancestor.id.started_sec != 0
            && ancestor.id.started_sec <= p.id.started_sec)
            .then_some(ancestor)
    };
    // An npm or shell shim can remain as the direct parent of the native CLI.
    // Count the actual CLI once. Independent child commands add no resource cost.
    let candidates: Vec<_> = table.values().filter_map(|p| Some((p, p.agent?))).collect();
    let wrappers: HashSet<_> = candidates
        .iter()
        .filter_map(|(p, agent)| {
            let ancestor = parent(p)?;
            let launcher = ancestor.agent?;
            (launcher.wrapper && launcher.kind == agent.kind).then_some(ancestor.id)
        })
        .collect();
    let identified = candidates.len().saturating_sub(wrappers.len());
    let mut candidates: Vec<_> = candidates
        .into_iter()
        .filter(|(p, agent)| {
            if wrappers.contains(&p.id) {
                return false;
            }
            if let Some(summary) = agents.get_mut(agent.kind) {
                summary["running"] = json!(summary["running"].as_u64().unwrap_or_default() + 1);
            }
            // A PID alone cannot identify a process across snapshots.
            p.id.started_sec != 0
        })
        .collect();
    candidates.sort_unstable_by(|(a, _), (b, _)| {
        b.cpu
            .total_cmp(&a.cpu)
            .then_with(|| b.memory.cmp(&a.memory))
            .then_with(|| a.id.pid.cmp(&b.id.pid))
    });
    let omitted = identified.saturating_sub(candidates.len().min(LIMIT)) as u32;
    let rows = candidates
        .into_iter()
        .take(LIMIT)
        .map(|(p, agent)| {
            let ancestors = std::iter::successors(Some(p), |item| parent(item))
                .take(MAX_ANCESTORS)
                .map(|item| item.id)
                .collect();
            Row {
                id: p.id,
                ancestors,
                kind: agent.kind,
                uptime_sec: p.uptime_sec,
                cpu: p.cpu,
                memory: p.memory,
                terminal: None,
                group_id: None,
                workspace: Workspace::default(),
            }
        })
        .collect();
    Activity { rows, omitted }
}

fn valid_group(group: &str) -> bool {
    (1..=80).contains(&group.len())
        && group
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}

fn live(snapshot: &Value) -> impl Iterator<Item = &Value> {
    snapshot["terminals"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|t| {
            t["state"] == "live"
                && t["exit_code"].is_null()
                && t["address"].as_str().is_some_and(valid_terminal)
        })
}

impl Activity {
    pub(super) fn associate(&mut self, snapshot: &Value, details: bool) {
        let mut live_pids = HashMap::new();
        for term in live(snapshot) {
            let Some(pid) = term["pid"].as_u64().and_then(|pid| u32::try_from(pid).ok()) else {
                continue;
            };
            live_pids
                .entry(pid)
                .and_modify(|item| *item = None)
                .or_insert(Some(term));
        }
        for row in &mut self.rows {
            let Some((ancestor, Some(term))) = row
                .ancestors
                .iter()
                .find_map(|id| live_pids.get(&id.pid).map(|term| (id, term)))
            else {
                continue;
            };
            // The registry records wall time in milliseconds at launch and
            // sysinfo rounds to whole seconds. Do not bind a recycled PID.
            let created = term["program_started_ms"]
                .as_u64()
                .or_else(|| term["created_ms"].as_u64())
                .unwrap_or_default()
                / 1000;
            if created == 0 || ancestor.started_sec.abs_diff(created) > 5 {
                continue;
            }
            row.terminal = term["address"].as_str().map(str::to_owned);
            if details
                && let Some(group) = term["labels"]["wuwei_group"]
                    .as_str()
                    .filter(|id| valid_group(id))
            {
                row.group_id = Some(group.to_owned());
            }
        }
    }

    pub(super) fn identities(&self) -> Vec<Identity> {
        self.rows.iter().map(|row| row.id).collect()
    }

    pub(super) fn projects(&mut self, names: &HashMap<Identity, Workspace>) -> bool {
        let mut changed = false;
        for row in &mut self.rows {
            let workspace = names.get(&row.id).cloned().unwrap_or_default();
            changed |= row.workspace != workspace;
            row.workspace = workspace;
        }
        changed
    }

    pub(super) fn wire(self, herdr: bool, details: bool, mut usage: Vec<Value>) -> Value {
        if !herdr || !details {
            usage.clear();
        }
        let rows: Vec<_> = self
            .rows
            .into_iter()
            .map(|row| {
                let mut data = json!({
                    "kind":row.kind, "pid":row.id.pid, "started_sec":row.id.started_sec,
                    "uptime_sec":row.uptime_sec, "cpu":row.cpu, "memory":row.memory,
                });
                if herdr && let Some(address) = row.terminal {
                    data["terminal"] = json!(address);
                    if details && let Some(group) = row.group_id {
                        data["group_id"] = json!(group);
                    }
                }
                if details {
                    if let Some(name) = row.workspace.project {
                        data["project"] = json!(name);
                    }
                    if let Some(name) = row.workspace.repo {
                        data["repo"] = json!(name);
                    }
                }
                data
            })
            .collect();
        json!({"details":details, "processes":rows, "omitted":self.omitted, "usage":usage})
    }
}

const HOOK_TTL: Duration = Duration::from_secs(15 * 60);

struct Hint {
    session: Option<Session>,
    received_ms: u64,
    last_seen: Instant,
    process: Option<Identity>,
}

/// Socket-scoped hints from authenticated local Hooks. None means disabled.
#[derive(Clone, Default)]
pub(crate) struct SessionHooks(Arc<Mutex<Option<HashMap<String, Hint>>>>);

impl SessionHooks {
    pub(crate) fn enable(&self, enabled: bool) {
        *self.0.lock().unwrap() = enabled.then(HashMap::new);
    }

    // No disk access or extra sampling here, even for a burst of tool Hooks.
    pub(crate) fn record(&self, address: &str, kind: &str, id: &str, received_ms: u64) {
        let mut guard = self.0.lock().unwrap();
        let Some(hints) = guard.as_mut() else { return };
        if !valid_terminal(address) {
            return;
        }
        let Some(session) = Session::from_parts(kind, id) else {
            return;
        };
        hints.retain(|_, h| h.last_seen.elapsed() < HOOK_TTL);
        if let Some(hint) = hints.get_mut(address) {
            if hint.session == Some(session) {
                hint.last_seen = Instant::now();
            } else {
                // Multiple sessions claim the same terminal. Suppress both.
                hint.session = None;
            }
        } else if hints.len() < LIMIT {
            hints.insert(
                address.to_owned(),
                Hint {
                    session: Some(session),
                    received_ms,
                    last_seen: Instant::now(),
                    process: None,
                },
            );
        }
    }
}

// Private input to the usage reader, never serialized into a wire sample.
pub(super) fn sessions(snapshot: &Value, activity: &Activity, hooks: &SessionHooks) -> Value {
    let mut terminals = BTreeMap::new();
    for term in live(snapshot) {
        let address = term["address"].as_str().unwrap();
        // A present but invalid label, or a duplicate address, forbids fallback.
        terminals
            .entry(address)
            .and_modify(|v| *v = None)
            .or_insert(Some(term));
    }
    let mut bindings: BTreeMap<_, _> = terminals
        .iter()
        .filter_map(|(&address, &term)| {
            let label = term?["labels"]["alma.session"].as_str()?;
            Some((address, Session::parse(label)?))
        })
        .collect();
    let explicit: HashSet<_> = bindings.values().copied().collect();
    if let Some(hints) = hooks.0.lock().unwrap().as_mut() {
        hints.retain(|address, hint| {
            let Some((&address, Some(term))) = terminals.get_key_value(address.as_str()) else {
                return false;
            };
            if term["labels"].get("alma.session").is_some()
                || term["program_started_ms"]
                    .as_u64()
                    .or_else(|| term["created_ms"].as_u64())
                    .is_some_and(|started| started > hint.received_ms)
                || hint.last_seen.elapsed() >= HOOK_TTL
                || activity.omitted != 0
            {
                return false;
            }
            let Some(session) = hint.session else {
                return true;
            };
            // Only rows whose PID ancestry and launch time were verified by
            // associate() have a terminal. Pin the first match across samples.
            let mut rows = activity
                .rows
                .iter()
                .filter(|r| r.terminal.as_deref() == Some(address) && r.kind == session.agent());
            let Some(row) = rows.next() else { return false };
            if rows.next().is_some()
                || row.id.started_sec > hint.received_ms / 1000
                || hint.process.is_some_and(|prior| prior != row.id)
            {
                return false;
            }
            hint.process = Some(row.id);
            if !explicit.contains(&session) {
                bindings.insert(address, session);
            }
            true
        });
    }
    let mut seen = HashSet::new();
    let terms: Vec<_> = bindings
        .into_iter()
        .filter(|(_, session)| seen.insert(*session))
        .take(LIMIT)
        .map(|(address, session)| {
            json!({"address":address,"state":"live","labels":{"alma.session":session.label()}})
        })
        .collect();
    json!({"terminals":terms})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(pid: u32, parent: u32, started_sec: u64, name: &str) -> Observed {
        let args = match name {
            "node" => vec!["node".to_string(), "/private/npm/codex.js".into()],
            _ => vec![name.into(), "PRIVATE_PROMPT".into()],
        };
        Observed {
            id: Identity { pid, started_sec },
            parent: Some(parent),
            agent: classify_process(name, &args),
            cpu: 2.,
            memory: 1024,
            uptime_sec: 9,
        }
    }

    fn snapshot() -> Value {
        json!({"terminals":[{"address":"t9", "pid":20, "created_ms":100100, "state":"live",
            "cwd":"/home/PRIVATE", "title":"PRIVATE", "labels":{"wuwei_group":"group-1",
            "alma.session":"PRIVATE_SESSION", "wuwei_vault":"/vault/PRIVATE"}}]})
    }

    const SESSION: &str = "11111111-2222-4333-8444-555555555555";

    fn unlabeled() -> Value {
        json!({"terminals":[{"address":"t9","state":"live","pid":20,"created_ms":100100}]})
    }

    fn observed_session(processes: Vec<Observed>) -> Activity {
        let mut activity = summarize(
            std::iter::once(process(20, 1, 100, "bash")).chain(processes),
            &mut json!({}),
        );
        activity.associate(&unlabeled(), true);
        activity
    }

    #[test]
    fn hooks_only_bind_during_a_negotiated_connection_and_never_override_labels() {
        let hooks = SessionHooks::default();
        let activity = observed_session(vec![process(21, 20, 105, "claude")]);
        let lookup = |snapshot: &Value| sessions(snapshot, &activity, &hooks)["terminals"].clone();
        let record = || hooks.record("t9", "claude-code", SESSION, 110000);
        record();
        hooks.enable(true);
        assert_eq!(lookup(&unlabeled()), json!([]));
        record();
        assert_eq!(
            lookup(&unlabeled())[0]["labels"]["alma.session"],
            format!("claude:id:{SESSION}")
        );
        hooks.enable(false);
        hooks.enable(true);
        assert_eq!(lookup(&unlabeled()), json!([]));
        record();
        assert_eq!(lookup(&snapshot()), json!([])); // invalid label
        record();
        let mut direct = snapshot();
        direct["terminals"][0]["labels"]["alma.session"] = json!(format!("codex:id:{SESSION}"));
        assert_eq!(
            lookup(&direct)[0]["labels"]["alma.session"],
            format!("codex:id:{SESSION}")
        );
        assert_eq!(lookup(&unlabeled()), json!([]));
    }

    #[test]
    fn hooks_require_one_matching_process_alive_at_receipt_and_reject_reuse() {
        let hooks = SessionHooks::default();
        let lookup =
            |activity: Activity| sessions(&unlabeled(), &activity, &hooks)["terminals"].clone();
        let codex = |start| process(21, 20, start, "codex");
        let record = || hooks.record("t9", "codex", SESSION, 110000);
        hooks.enable(true);
        for processes in [
            vec![codex(111)],
            vec![process(21, 20, 105, "claude")],
            vec![codex(105), process(22, 20, 105, "codex")],
            vec![process(21, 1, 105, "codex")],
        ] {
            record();
            assert_eq!(lookup(observed_session(processes)), json!([]));
        }
        record();
        assert_eq!(
            lookup(observed_session(vec![codex(105)]))
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(lookup(observed_session(vec![codex(106)])), json!([]));
        record();
        hooks.record("t9", "codex", &uuid::Uuid::new_v4().to_string(), 110100);
        assert_eq!(lookup(observed_session(vec![codex(105)])), json!([]));
    }

    #[test]
    fn hook_memory_is_bounded_and_only_accepts_supported_identifiers() {
        let hooks = SessionHooks::default();
        hooks.enable(true);
        for (address, kind, id) in [
            ("other/t1", "codex", SESSION),
            ("t2", "agy", SESSION),
            ("t3", "claude", "../outside"),
            ("t4", "codex", "00000000000000000000000000000000"),
        ] {
            hooks.record(address, kind, id, 110000);
        }
        assert!(hooks.0.lock().unwrap().as_ref().unwrap().is_empty());
        for i in 1..=LIMIT + 10 {
            hooks.record(&format!("t{i}"), "codex", SESSION, 110000);
        }
        assert_eq!(hooks.0.lock().unwrap().as_ref().unwrap().len(), LIMIT);
    }

    #[test]
    fn wrappers_are_not_billed_twice_and_unmanaged_agents_still_appear() {
        let mut agents = json!({"codex":{}, "claude":{}, "agy":{}});
        let mut activity = summarize(
            [
                process(20, 1, 100, "bash"),
                process(21, 20, 105, "node"),
                process(22, 21, 106, "codex"),
                process(23, 22, 107, "git"),
                process(24, 1, 108, "gemini"),
            ]
            .into_iter(),
            &mut agents,
        );
        assert_eq!(agents["codex"]["running"], 1);
        assert!(agents.get("gemini").is_none());
        activity.associate(&snapshot(), true);
        let id = activity.identities()[0];
        let names = Workspace {
            project: Some("项目 1".into()),
            repo: Some("Repo".into()),
        };
        let reused = Identity {
            pid: 24,
            started_sec: 2,
        };
        activity.projects(&HashMap::from([(id, names.clone()), (reused, names)]));
        let usage = vec![json!({"terminal":"t9","tokens":200})];
        let basic = activity.clone().wire(true, false, usage.clone());
        assert_eq!(
            basic["processes"][0],
            json!({"kind":"codex","pid":22,"started_sec":106,
            "uptime_sec":9,"memory":1024,"cpu":2.0,"terminal":"t9"})
        );
        assert_eq!(basic["processes"].as_array().unwrap().len(), 2);
        assert_eq!(basic["processes"][1]["kind"], "gemini");
        assert_eq!(basic["usage"], json!([]));
        let offline = activity.clone().wire(false, true, usage.clone());
        assert!(offline["processes"][0].get("terminal").is_none());
        assert!(offline["processes"][0].get("group_id").is_none());
        assert_eq!(offline["usage"], json!([]));
        let detailed = activity.wire(true, true, usage);
        assert_eq!(detailed["processes"][0]["group_id"], "group-1");
        assert_eq!(detailed["processes"][0]["project"], "项目 1");
        assert_eq!(detailed["processes"][0]["repo"], "Repo");
        assert!(detailed["processes"][1].get("project").is_none());
        assert_eq!(detailed["usage"][0]["tokens"], 200);
        assert!(!detailed.to_string().contains("PRIVATE"));
    }

    #[test]
    fn association_rejects_stale_ambiguous_and_unsafe_terminals() {
        let tree = |started| {
            summarize(
                [
                    process(20, 1, started, "sh"),
                    process(21, 20, 105, "claude"),
                ]
                .into_iter(),
                &mut json!({}),
            )
        };
        for (key, bad) in [
            ("address", json!("other/t1")),
            ("state", json!("finished")),
            ("created_ms", json!(0)),
            ("created_ms", json!(50000)),
            ("exit_code", json!(1)),
        ] {
            let mut snapshot = snapshot();
            snapshot["terminals"][0][key] = bad;
            let mut activity = tree(100);
            activity.associate(&snapshot, true);
            assert!(activity.rows[0].terminal.is_none());
        }
        let mut duplicate = snapshot();
        duplicate["terminals"]
            .as_array_mut()
            .unwrap()
            .push(snapshot()["terminals"][0].clone());
        let mut activity = tree(100);
        activity.associate(&duplicate, true);
        assert!(activity.rows[0].terminal.is_none());
        let mut recycled = tree(106);
        recycled.associate(
            &json!({"terminals":[{"pid":20,"created_ms":106000,"state":"live","address":"t1"}]}),
            true,
        );
        assert!(recycled.rows[0].terminal.is_none());
        for bad in ["", "path/name", "a:b", "中文", "a\n", &"x".repeat(81)] {
            assert!(!valid_group(bad));
        }
        assert!(valid_group(&"x".repeat(80)));
    }

    #[test]
    fn busiest_64_are_reported_and_totals_include_the_rest() {
        let mut agents = json!({"agy":{}});
        let activity = summarize(
            (2..70).map(|pid| {
                let mut proc = process(pid, 1, 100, "agy");
                proc.cpu = if pid == 2 { 9. } else { 1. };
                proc.memory = u64::from(pid);
                proc
            }),
            &mut agents,
        )
        .wire(false, false, vec![]);
        assert_eq!(activity["processes"].as_array().unwrap().len(), 64);
        assert_eq!(activity["processes"][0]["pid"], 2);
        assert_eq!(activity["processes"][1]["pid"], 69);
        assert_eq!(activity["omitted"], 4);
        assert_eq!(agents["agy"]["running"], 68);
        assert_eq!(normalize_cpu(200., 8), 25.);
        assert_eq!(normalize_cpu(500., 2), 100.);
        assert_eq!(normalize_cpu(f32::NAN, 0), 0.);
    }

    #[test]
    fn hidden_start_time_does_not_produce_an_ambiguous_identity() {
        let mut agents = json!({"codex":{}});
        let activity = summarize([process(30, 1, 0, "codex")].into_iter(), &mut agents);
        assert!(activity.rows.is_empty());
        assert_eq!(activity.omitted, 1);
        assert_eq!(agents["codex"]["running"], 1);
    }
}
