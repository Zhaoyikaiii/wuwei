use super::*;
use crate::{
    events::EventBus,
    proto::pb::{self, EventSourceLayer as Layer, host_event::Payload},
};
use tokio::time::timeout;

const DEVICE: &str = "abcdefghijklmnopqrstuvwxyz";
const PRIVATE: &str = "doNotKeepThisPrivateValue";

fn tool_event() -> HostEvent {
    HostEvent {
        agent_id: "t1".into(),
        agent_kind: "codex".into(),
        machine: PRIVATE.into(),
        layer: Layer::Hook as i32,
        timestamp_ms: 123456,
        payload: Some(Payload::Tool(pb::ToolActivityEvent {
            phase: "started".into(),
            hook_name: "PreToolUse".into(),
            tool_name: "Read".into(),
            tool_call_id: PRIVATE.into(),
            input_json: PRIVATE.into(),
            output_json: PRIVATE.into(),
            ..Default::default()
        })),
        ..Default::default()
    }
}

async fn read(queue: &Outbox) -> (Pending, HostEvent) {
    let item = timeout(Duration::from_secs(3), queue.next()).await.unwrap();
    let event = HostEvent::decode(STANDARD.decode(&item.data).unwrap().as_slice()).unwrap();
    assert_eq!(event.seq, item.seq);
    assert!(item.data.len() < 256 * 1024);
    (item, event)
}

fn assert_private(dir: &Path) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let bytes = fs::read(&path).unwrap();
        assert!(
            !bytes
                .windows(PRIVATE.len())
                .any(|s| s == PRIVATE.as_bytes())
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(fs::metadata(path).unwrap().mode() & 0o777, 0o600);
        }
    }
}

#[tokio::test]
async fn replay_survives_restart_and_only_exact_head_ack_removes_a_row() {
    let dir = tempfile::tempdir().unwrap();
    let open = || Outbox::open(dir.path(), DEVICE).unwrap();
    let queue = open();
    queue.set_online(true);
    assert!(
        timeout(Duration::from_millis(20), queue.next())
            .await
            .is_err()
    );
    assert_eq!(queue.commit_hook(&tool_event()).await, Ok(1));
    assert_eq!(queue.commit_hook(&tool_event()).await, Ok(2));
    let (first, live) = read(&queue).await;
    assert_eq!(Uuid::parse_str(&first.stream).unwrap().get_version_num(), 4);
    assert_eq!(
        live,
        HostEvent {
            seq: 1,
            ..tool_event()
        }
    );
    assert_private(dir.path());
    assert!(queue.ack("other", 1).await.is_err());
    assert!(queue.ack(&first.stream, 2).await.is_err());
    assert_eq!(read(&queue).await.0.seq, 1);
    drop(queue);

    let queue = open();
    queue.set_online(true);
    assert_eq!(queue.stats()["pending"], 2);
    let (retry, event) = read(&queue).await;
    assert_eq!(retry.stream, first.stream);
    assert_eq!(retry.seq, first.seq);
    assert_eq!(event.timestamp_ms, 123456);
    assert_eq!(event.agent_id, "t1");
    assert_eq!(event.agent_kind, "codex");
    assert_eq!(event.machine, "");
    let Some(Payload::Tool(tool)) = event.payload else {
        panic!("tool expected")
    };
    assert_eq!(tool.tool_name, "Read");
    assert_eq!(tool.phase, "started");
    assert!(
        tool.input_json.is_empty() && tool.output_json.is_empty() && tool.tool_call_id.is_empty()
    );
    queue.ack(&first.stream, 1).await.unwrap();
    assert_eq!(read(&queue).await.0.seq, 2);
    queue.ack(&first.stream, 2).await.unwrap();
    drop(queue);
    let queue = open();
    assert_eq!(queue.stats()["pending"], 0);
    assert_eq!(queue.commit_hook(&tool_event()).await, Ok(3));
    let other = Outbox::open(dir.path(), &"z".repeat(26)).unwrap();
    assert_eq!(other.stats()["pending"], 0);
    assert_eq!(other.commit_hook(&tool_event()).await, Ok(1));
    assert_ne!(read(&other).await.0.stream, first.stream);
}

#[tokio::test]
async fn offline_herdr_and_hook_payloads_keep_only_known_metadata() {
    let dir = tempfile::tempdir().unwrap();
    let queue = Outbox::open(dir.path(), DEVICE).unwrap();
    let bus = EventBus::with_outbox(queue.clone());
    let status = pb::AgentStatus {
        state: "blocked".into(),
        kind: "permission".into(),
        title: PRIVATE.into(),
        message: PRIVATE.into(),
        app: PRIVATE.into(),
        progress: 150,
    };
    let agent = pb::AgentInstance {
        agent_id: PRIVATE.into(),
        address: PRIVATE.into(),
        kind: PRIVATE.into(),
        state: "live".into(),
        argv: vec![PRIVATE.into()],
        labels: [(PRIVATE.into(), PRIVATE.into())].into(),
        cwd: PRIVATE.into(),
        vault_root: PRIVATE.into(),
        title: PRIVATE.into(),
        group_id: PRIVATE.into(),
        name: PRIVATE.into(),
        machine: PRIVATE.into(),
        status: Some(status.clone()),
        ..Default::default()
    };
    for payload in [
        Payload::Lifecycle(pb::AgentLifecycleEvent {
            action: "created".into(),
            agent: Some(agent),
        }),
        Payload::StatusChanged(pb::AgentStatusEvent {
            status: Some(status),
            turn: 7,
            title: PRIVATE.into(),
        }),
    ] {
        bus.publish(HostEvent {
            agent_id: "t2".into(),
            agent_kind: PRIVATE.into(),
            machine: PRIVATE.into(),
            payload: Some(payload),
            layer: Layer::Herdr as i32,
            ..Default::default()
        });
    }
    for hook in ["PermissionRequest", "Stop", "PostToolUse"] {
        bus.publish_hook(
            PRIVATE,
            pb::ReportHookEventRequest {
                hook_name: hook.into(),
                agent_id: "t2".into(),
                agent_kind: PRIVATE.into(),
                tool_name: PRIVATE.into(),
                session_id: PRIVATE.into(),
                message: PRIVATE.into(),
                tool_call_id: PRIVATE.into(),
                input_json: PRIVATE.into(),
                output_json: PRIVATE.into(),
                ..Default::default()
            },
        );
    }
    assert_eq!(queue.commit_hook(&tool_event()).await, Ok(6));
    assert!(bus.recent("", "", 0, 0).is_empty());
    assert_private(dir.path());
    queue.set_online(true);
    for seq in 1..=6 {
        let (item, event) = read(&queue).await;
        assert_eq!(item.seq, seq);
        assert!(event.timestamp_ms > 0);
        assert!(!format!("{event:?}").contains(PRIVATE));
        match (seq, event.payload.unwrap()) {
            (1, Payload::Lifecycle(life)) => {
                assert_eq!(life.action, "created");
                let agent = life.agent.unwrap();
                assert_eq!(agent.agent_id, "t2");
                assert_eq!(agent.status.unwrap().kind, "permission");
                assert!(agent.argv.is_empty() && agent.labels.is_empty());
            }
            (2, Payload::StatusChanged(change)) => {
                assert_eq!(change.turn, 7);
                let status = change.status.unwrap();
                assert_eq!(status.state, "blocked");
                assert_eq!(status.progress, 100);
            }
            (3, Payload::Permission(p)) => assert_eq!(p, Default::default()),
            (4, Payload::Message(m)) => assert_eq!(m.role, "assistant"),
            (5, Payload::Tool(t)) => assert!(t.tool_name.is_empty()),
            (6, Payload::Tool(t)) => assert_eq!(t.tool_name, "Read"),
            _ => panic!("unexpected payload"),
        }
        queue.ack(&item.stream, seq).await.unwrap();
    }
}

#[tokio::test]
async fn rich_copies_are_bounded_to_one_connected_session() {
    let dir = tempfile::tempdir().unwrap();
    let queue = Outbox::open(dir.path(), DEVICE).unwrap();
    queue.set_online(true);
    let mut large = tool_event();
    large.machine = PRIVATE.repeat(MAX_LIVE / PRIVATE.len() + 1);
    queue.commit_hook(&large).await.unwrap();
    let (item, oversized) = read(&queue).await;
    assert!(oversized.machine.is_empty());
    queue.ack(&item.stream, item.seq).await.unwrap();
    for _ in 0..=BUFFER {
        queue.commit_hook(&tool_event()).await.unwrap();
    }
    let (item, evicted) = read(&queue).await;
    assert!(evicted.machine.is_empty());
    queue.ack(&item.stream, item.seq).await.unwrap();
    assert_eq!(read(&queue).await.1.machine, PRIVATE);
    queue.set_online(false);
    queue.set_online(true);
    assert!(read(&queue).await.1.machine.is_empty());
    assert_private(dir.path());
}

#[tokio::test]
async fn collect_only_never_retains_or_forwards_live_copies() {
    let dir = tempfile::tempdir().unwrap();
    let queue = Outbox::open(dir.path(), DEVICE).unwrap();
    queue.set_metadata_only();
    queue.set_online(true);
    queue.commit_hook(&tool_event()).await.unwrap();
    assert!(queue.state.live.lock().unwrap().cache.is_empty());
    assert!(!format!("{:?}", read(&queue).await.1).contains(PRIVATE));
    // An unexpected field from an older database must not bypass this
    // worker's allowlist on replay.
    let db = Connection::open(dir.path().join(format!("hostd-outbox-{DEVICE}.sqlite3"))).unwrap();
    db.execute("UPDATE events SET data=?1", [tool_event().encode_to_vec()])
        .unwrap();
    assert!(!format!("{:?}", read(&queue).await.1).contains(PRIVATE));
}

#[tokio::test]
async fn a_commit_in_flight_at_disconnect_cannot_repopulate_the_live_cache() {
    let dir = tempfile::tempdir().unwrap();
    let queue = Outbox::open(dir.path(), DEVICE).unwrap();
    let db = Connection::open(dir.path().join(format!("hostd-outbox-{DEVICE}.sqlite3"))).unwrap();
    db.execute_batch("BEGIN IMMEDIATE").unwrap();
    queue.set_online(true);
    queue.publish(&tool_event());
    queue.set_online(false);
    queue.set_online(true);
    db.execute_batch("COMMIT").unwrap();
    assert!(read(&queue).await.1.machine.is_empty());
}

#[tokio::test]
async fn limits_refuse_new_rows_and_preserve_accepted_events() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(format!("hostd-outbox-{DEVICE}.sqlite3"));
    // Fill the queue in one transaction so this test needs only a few fsyncs.
    let db = Database::open(&path, DEVICE).unwrap();
    assert!(
        db.conn
            .execute(
                "INSERT INTO events(data) VALUES (zeroblob(?1))",
                [(MAX_ROW + 1) as i64]
            )
            .is_err()
    );
    db.conn
        .execute(
            "WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<?1)
        INSERT INTO events(data) SELECT ?2 FROM ids",
            params![
                MAX_PENDING,
                projection::project(&tool_event()).unwrap().encode_to_vec()
            ],
        )
        .unwrap();
    drop(db);
    let queue = Outbox::open(dir.path(), DEVICE).unwrap();
    assert!(queue.commit_hook(&tool_event()).await.is_err());
    assert_eq!(
        queue.stats(),
        json!({"pending":MAX_PENDING, "dropped":1, "failures":0})
    );
    let (first, _) = read(&queue).await;
    assert_eq!(first.seq, 1);
    queue.ack(&first.stream, first.seq).await.unwrap();
    assert_eq!(
        queue.commit_hook(&tool_event()).await,
        Ok(u64::from(MAX_PENDING) + 1)
    );
}

#[tokio::test]
async fn invalid_paths_and_unavailable_storage_fail_closed() {
    let dir = tempfile::tempdir().unwrap();
    for invalid in [
        "",
        "short",
        "../abcdefghijklmnopqrstuvwxyz",
        &"z".repeat(129),
    ] {
        assert!(Outbox::open(dir.path(), invalid).is_err());
    }
    let path = dir.path().join(format!("hostd-outbox-{DEVICE}.sqlite3"));
    #[cfg(unix)]
    {
        let target = dir.path().join("other");
        fs::write(&target, "untouched").unwrap();
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(Outbox::open(dir.path(), DEVICE).is_err());
        assert_eq!(fs::read_to_string(target).unwrap(), "untouched");
        fs::remove_file(&path).unwrap();
    }
    fs::write(&path, b"not a database").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    }
    assert!(Outbox::open(dir.path(), DEVICE).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"not a database");
    let queue = Outbox::unavailable();
    assert!(!queue.available());
    assert!(queue.commit_hook(&tool_event()).await.is_err());
    assert_eq!(queue.stats(), json!({"pending":0,"dropped":1,"failures":1}));
}
