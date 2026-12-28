use super::*;

const SID: &str = "00000000-aaaa-bbbb-cccc-444444444444";
const OTHER: &str = "00000000-aaaa-bbbb-cccc-555555555555";

fn terminal(address: &str, kind: &str, id: &str) -> Value {
    json!({"address":address, "state":"live",
        "labels":{"alma.session":format!("{kind}:id:{id}"), "private":"never export"}})
}

fn write(root: &Path, path: &str, data: &str) -> PathBuf {
    let file = root.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(&file, data).unwrap();
    file
}

fn sessions(root: &Path, snapshot: &Value) -> Vec<Value> {
    Reader::default().sample_at(snapshot, Instant::now(), |kind| {
        Some(root.join(match kind {
            Kind::Codex => "sessions",
            Kind::Claude => "projects",
        }))
    })
}

fn row(kind: Kind, bytes: &[u8]) -> Option<Value> {
    let session = Session {
        kind,
        id: Uuid::parse_str(SID).unwrap(),
    };
    read(bytes, session)?.row("t1", kind)
}

fn usage(kind: Kind, events: &[Value]) -> Value {
    let lines = events
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    row(kind, lines.as_bytes()).unwrap()
}

fn context(model: &str) -> Value {
    json!({"type":"turn_context", "payload":{"model":model, "cwd":"private"}})
}

fn cumulative(counts: Value) -> Value {
    json!({"type":"event_msg", "payload":{"type":"token_count", "info":{
        "total_token_usage":counts, "last_token_usage":{"total_tokens":1}
    }}})
}

fn assistant(id: &str, model: &str, counts: Value) -> Value {
    json!({"type":"assistant","message":{
        "id":id, "model":model, "usage":counts, "content":[{"text":"private"}]
    }})
}

#[test]
fn codex_cost_categories_exclude_cached_input_and_never_double_count_reasoning() {
    let counts = cumulative(
        json!({"total_tokens":100,"input_tokens":88,"cached_input_tokens":58,
        "output_tokens":12,"reasoning_output_tokens":9,"private":"not a counter"}),
    );
    let result = usage(
        Kind::Codex,
        &[
            context("gpt-5.1"),
            cumulative(
                json!({"total_tokens":10,"input_tokens":8,"cached_input_tokens":3,"output_tokens":2}),
            ),
            counts.clone(),
            counts,
            json!({"type":"event_msg","payload":{"type":"task_complete","duration_ms":123}}),
        ],
    );
    assert_eq!(
        result,
        json!({"terminal":"t1","kind":"codex","model":"gpt-5.1","tokens":100,
        "last_task_ms":123,"breakdown":{"input":30,"cached_input":58,"cache_write":0,"output":12}})
    );
    let exact = usage(
        Kind::Codex,
        &[
            context("o3"),
            cumulative(
                json!({"total_tokens":MAX_TOKENS,"input_tokens":MAX_TOKENS-1,
            "cached_input_tokens":MAX_TOKENS-2,"output_tokens":1}),
            ),
        ],
    );
    assert_eq!(
        exact["breakdown"],
        json!({"input":1,"cached_input":MAX_TOKENS-2,"cache_write":0,"output":1})
    );
}

#[test]
fn codex_missing_or_inconsistent_splits_leave_the_total_intact() {
    for counts in [
        json!({"input_tokens":8,"output_tokens":2}),
        json!({"input_tokens":8,"cached_input_tokens":9,"output_tokens":2}),
        json!({"input_tokens":8,"cached_input_tokens":0,"output_tokens":3}),
        json!({"input_tokens":8,"cached_input_tokens":1.5,"output_tokens":2}),
        json!({"input_tokens":8,"cached_input_tokens":0,"output_tokens":2,"reasoning_output_tokens":3}),
        json!({"input_tokens":u64::MAX,"cached_input_tokens":0,"output_tokens":11}),
    ] {
        let mut counts = counts;
        counts["total_tokens"] = json!(10);
        let result = usage(Kind::Codex, &[context("gpt-5"), cumulative(counts)]);
        assert_eq!(
            result,
            json!({"terminal":"t1","kind":"codex","model":"gpt-5","tokens":10})
        );
    }
}

#[test]
fn codex_never_prices_unattributed_or_mixed_turns_as_the_last_model() {
    let counts = cumulative(
        json!({"total_tokens":15,"input_tokens":10,"cached_input_tokens":0,"output_tokens":5}),
    );
    let mut conflicting = counts.clone();
    conflicting["payload"]["info"]["model"] = json!("gpt-5-mini");
    for events in [
        vec![context("gpt-5"), conflicting],
        vec![counts.clone(), context("gpt-5"), counts.clone()],
        vec![context("o3"), counts.clone(), context("gpt-5")],
        vec![
            context("gpt-5"),
            counts.clone(),
            context("o3"),
            context("gpt-5"),
            counts.clone(),
        ],
        vec![context("private/path"), context("gpt-5"), counts],
    ] {
        let result = usage(Kind::Codex, &events);
        assert_eq!(
            result,
            json!({"terminal":"t1","kind":"codex","model":"gpt-5","tokens":15})
        );
    }
}

#[test]
fn claude_breakdown_uses_the_highest_complete_message_snapshot_once() {
    let a = assistant(
        "private-id",
        "claude-opus",
        json!({
            "input_tokens":7,"cache_read_input_tokens":2,"cache_creation_input_tokens":1,"output_tokens":9
        }),
    );
    let mut b = assistant(
        "unused",
        "claude-opus",
        json!({
            "input_tokens":1,"cache_read_input_tokens":20,"cache_creation_input_tokens":4,"output_tokens":0
        }),
    );
    b["message"].as_object_mut().unwrap().remove("id");
    b["uuid"] = json!(SID);
    let mut sidechain = a.clone();
    sidechain["isSidechain"] = json!(true);
    sidechain["message"]["model"] = json!("claude-other");
    let result = usage(
        Kind::Claude,
        &[
            assistant(
                "private-id",
                "claude-opus",
                json!({
                    "input_tokens":8,"cache_read_input_tokens":3,"cache_creation_input_tokens":2,"output_tokens":1
                }),
            ),
            a.clone(),
            a,
            b.clone(),
            b,
            sidechain,
        ],
    );
    assert_eq!(
        result,
        json!({"terminal":"t1","kind":"claude","tokens":44,"model":"claude-opus",
            "breakdown":{"input":8,"cached_input":22,"cache_write":5,"output":9}
        })
    );
}

#[test]
fn claude_requires_all_four_explicit_counts_and_one_model_per_billed_message() {
    let zero = json!({"input_tokens":0,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":0});
    let result = usage(Kind::Claude, &[assistant("a", "claude-opus", zero.clone())]);
    assert_eq!(
        result["breakdown"],
        json!({"input":0,"cached_input":0,"cache_write":0,"output":0})
    );
    for field in zero.as_object().unwrap().keys() {
        let mut partial = zero.clone();
        partial.as_object_mut().unwrap().remove(field);
        let result = usage(Kind::Claude, &[assistant("a", "claude-opus", partial)]);
        assert_eq!(result["tokens"], 0);
        assert!(result.get("breakdown").is_none());
    }
    let mut bill = zero.clone();
    bill["input_tokens"] = json!(5);
    let a = assistant("a", "claude-opus", bill.clone());
    let mut missing = assistant("b", "claude-opus", bill.clone());
    missing["message"].as_object_mut().unwrap().remove("model");
    let mut conflicting = zero;
    conflicting["output_tokens"] = json!(5);
    let mut wrong_sum = bill.clone();
    wrong_sum["total_tokens"] = json!(9);
    for (other, total) in [
        (missing, 10),
        (assistant("b", "claude-opus", wrong_sum), 10),
        (assistant("b", "claude-sonnet", bill), 10),
        (assistant("a", "claude-opus", conflicting), 5),
    ] {
        let result = usage(Kind::Claude, &[a.clone(), other]);
        assert_eq!(result["tokens"], total);
        assert!(result.get("breakdown").is_none());
    }
}

#[test]
fn exact_bindings_deduplicate_resumed_sessions_and_only_export_totals() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        &format!("sessions/2026/12/23/rollout-date-{SID}.jsonl"),
        r#"{"type":"session_meta","payload":{"id":"00000000-aaaa-bbbb-cccc-444444444444","cwd":"private"}}
{"type":"turn_context","payload":{"model":"codex-mini"}}
{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":40}}}}
{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":72}}}}
{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":35}}}}
{"type":"event_msg","payload":{"type":"turn_duration","duration_ms":30}}
{"type":"event_msg","payload":{"type":"task_complete","duration_ms":1500,"last_agent_message":"private"}}
{"type":"turn_context","payload":{"model":"gpt-5.3-codex","cwd":"private"}}
{"type":"event_msg","payload":{"type":"exec_command_end","duration_ms":765,"command":"private"}}
{"type":"event_msg","payload":{"type":"token_count""#,
    );
    write(
        root,
        &format!("projects/secret-path/{OTHER}.jsonl"),
        r#"{"type":"assistant","message":{"id":"a","usage":{"input_tokens":10,"output_tokens":12},"content":[{"type":"thinking","thinking":"private"}]}}
{"type":"assistant","message":{"id":"a","model":"claude-sonnet-4-5","usage":{"input_tokens":10,"output_tokens":16,"cache_read_input_tokens":2}}}
{"type":"assistant","uuid":"b","message":{"usage":{"input_tokens":1,"output_tokens":3,"cache_creation_input_tokens":2}}}
{"type":"system","subtype":"turn_duration","durationMs":875}
{"type":"assistant","isSidechain":true,"message":{"id":"c","model":"claude-other","usage":{"input_tokens":2000}}}
{"type":"system","isSidechain":true,"subtype":"turn_duration","durationMs":999}
{"type":"user","message":{"model":"claude-private","content":"private"}}"#,
    );
    let snapshot = json!({"terminals":[
        terminal("t2", "codex", SID), terminal("t1", "codex", &SID.to_uppercase()),
        terminal("t3", "claude-code", OTHER), terminal("t4", "claude", OTHER)
    ]});
    assert_eq!(
        sessions(root, &snapshot),
        vec![
            json!({"terminal":"t1","kind":"codex","tokens":72,"model":"gpt-5.3-codex","last_task_ms":1500}),
            json!({"terminal":"t3","kind":"claude","tokens":34,"model":"claude-sonnet-4-5","last_task_ms":875}),
        ]
    );
}

#[test]
fn no_guessing_from_invalid_or_conflicting_labels() {
    let mut finished = terminal("t1", "codex", SID);
    finished["state"] = json!("finished");
    let snapshot = json!({"terminals":[
        finished, terminal("other/t1", "codex", SID), terminal("t0", "codex", SID),
        terminal("t2", "codex", "../unsafe"), terminal("t3", "agy", SID),
        terminal("t4", "codex", SID), terminal("t4", "claude", OTHER),
        terminal("t5", "codex", &SID.replace('-', "")),
        {"address":"t6","state":"live","labels":{"other":SID},"title":SID},
    ]});
    let rows = Reader::default().sample_at(&snapshot, Instant::now(), |_| panic!("unexpected IO"));
    assert!(rows.is_empty());
    let terminals: Vec<_> = (1..=80)
        .map(|n| terminal(&format!("t{n}"), "codex", &Uuid::new_v4().to_string()))
        .collect();
    assert_eq!(
        bindings(&json!({"terminals":terminals})).len(),
        MAX_SESSIONS
    );
}

#[test]
fn refresh_and_rebind_never_attribute_a_stale_session_to_another_terminal() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let file = write(
        root,
        &format!("rollout-date-{SID}.jsonl"),
        r#"{"type":"turn_context","payload":{"model":"o3"}}"#,
    );
    let mut reader = Reader::default();
    let snapshot = json!({"terminals":[terminal("t1", "codex", SID)]});
    let now = Instant::now();
    let roots = |_| Some(root.to_owned());
    assert_eq!(reader.sample_at(&snapshot, now, roots)[0]["model"], "o3");
    fs::write(
        &file,
        r#"{"type":"turn_context","payload":{"model":"gpt-5"}}"#,
    )
    .unwrap();
    assert_eq!(
        reader.sample_at(&snapshot, now, |_| panic!("too frequent"))[0]["model"],
        "o3"
    );
    assert_eq!(
        reader.sample_at(&snapshot, now + REFRESH, roots)[0]["model"],
        "gpt-5"
    );
    let rebound = json!({"terminals":[terminal("t1", "codex", OTHER)]});
    assert!(reader.sample_at(&rebound, now + REFRESH, roots).is_empty());
    assert!(
        reader
            .sample_at(&rebound, now + 2 * REFRESH, roots)
            .is_empty()
    );
    fs::remove_file(file).unwrap();
    assert!(
        reader
            .sample_at(&snapshot, now + 3 * REFRESH, roots)
            .is_empty()
    );
}

#[test]
fn missing_ambiguous_and_mismatched_sessions_are_omitted() {
    let dir = tempfile::tempdir().unwrap();
    let snapshot =
        json!({"terminals":[terminal("t1", "codex", SID),terminal("t2", "claude", OTHER)]});
    let root = dir.path();
    let a = r#"{"type":"turn_context","payload":{"model":"gpt-5"}}"#;
    let b = r#"{"type":"assistant","message":{"model":"claude-opus"}}"#;
    write(root, &format!("sessions/not-rollout-{SID}.jsonl"), a);
    write(root, &format!("projects/{OTHER}.jsonl"), b);
    write(root, &format!("projects/a/subagents/{OTHER}.jsonl"), b);
    assert!(sessions(root, &snapshot).is_empty());
    for prefix in ["one", "two"] {
        write(
            root,
            &format!("sessions/{prefix}/rollout-data-{SID}.jsonl"),
            a,
        );
        write(root, &format!("projects/{prefix}/{OTHER}.jsonl"), b);
    }
    assert!(sessions(root, &snapshot).is_empty());
    assert!(
        row(
            Kind::Codex,
            br#"{"type":"session_meta","payload":{"id":"other"}}
{"type":"turn_context","payload":{"model":"gpt-5"}}"#
        )
        .is_none()
    );
    assert!(
        row(
            Kind::Claude,
            br#"{"type":"assistant","sessionId":"other","message":{"model":"claude-opus"}}"#
        )
        .is_none()
    );
}

#[cfg(unix)]
#[test]
fn refuse_file_directory_root_and_hard_link_aliases() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let snapshot = json!({"terminals":[terminal("t1", "codex", SID)]});
    let name = format!("rollout-date-{SID}.jsonl");
    let real = write(
        root,
        &format!("outside/{name}"),
        r#"{"type":"turn_context","payload":{"model":"gpt-5"}}"#,
    );
    let folder = root.join("sessions");
    symlink(root.join("outside"), &folder).unwrap();
    assert!(sessions(root, &snapshot).is_empty());
    fs::remove_file(&folder).unwrap();
    fs::create_dir(&folder).unwrap();
    symlink(&real, folder.join(&name)).unwrap();
    symlink(root.join("outside"), folder.join("alias")).unwrap();
    assert!(sessions(root, &snapshot).is_empty());
    fs::remove_file(folder.join(&name)).unwrap();
    fs::hard_link(real, folder.join(&name)).unwrap();
    assert!(sessions(root, &snapshot).is_empty());
}

#[test]
fn unsupported_or_oversize_data_cannot_create_partial_totals() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let file = write(root, &format!("sessions/rollout-date-{SID}.jsonl"), "");
    File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_len(MAX_FILE + 1)
        .unwrap();
    let snapshot = json!({"terminals":[terminal("t1", "codex", SID)]});
    assert!(sessions(root, &snapshot).is_empty());
    let valid = r#"{"type":"turn_context","payload":{"model":"o3"}}"#;
    let oversized = format!("{valid}\n{}", " ".repeat(MAX_LINE as usize + 1));
    assert!(row(Kind::Codex, oversized.as_bytes()).is_none());
    assert!(row(Kind::Codex, format!("{valid}\nbroken\n").as_bytes()).is_none());
    assert!(
        row(
            Kind::Claude,
            br#"{"type":"assistant","message":{"usage":{"input_tokens":2}}}"#
        )
        .is_none()
    );
    for model in [
        "gpt-key/secret",
        "gpt- invalid",
        "gpt-",
        "claude-opus",
        "o0",
        &"gpt-".repeat(17),
    ] {
        assert!(Kind::Codex.model(&json!(model)).is_none());
    }
    assert!(Kind::Claude.model(&json!("gpt-5")).is_none());
    assert!(Kind::Codex.model(&json!("o4-mini")).is_some());
}

#[test]
fn limits_abort_incomplete_searches_and_partial_log_reads() {
    let dir = tempfile::tempdir().unwrap();
    let valid = r#"{"type":"turn_context","payload":{"model":"o3"}}"#;
    let path = write(
        dir.path(),
        &format!("sessions/rollout-test-{SID}.jsonl"),
        valid,
    );
    let session = Session::parse(&format!("codex:id:{SID}")).unwrap();
    let mut budget = valid.len() as u64 - 1;
    assert!(
        Reader::default()
            .load(session, path.canonicalize().unwrap(), &mut budget)
            .is_none()
    );
    let snapshot = json!({"terminals":[terminal("t1", "codex", SID)]});
    write(
        dir.path(),
        &format!("sessions/a/b/c/d/e/f/rollout-another-{SID}.jsonl"),
        valid,
    );
    assert!(sessions(dir.path(), &snapshot).is_empty());
    assert!(
        row(
            Kind::Codex,
            format!("{}{valid}", "\n".repeat(MAX_RECORDS)).as_bytes()
        )
        .is_none()
    );
}

#[test]
fn codex_structured_turn_duration_rejects_invalid_nanoseconds_and_overflow() {
    let data = br#"{"type":"event_msg","payload":{"type":"turn_duration","duration":{"secs":1,"nanos":234567890}}}
{"type":"event_msg","payload":{"type":"task_started","duration_ms":9999}}"#;
    assert_eq!(row(Kind::Codex, data).unwrap()["last_task_ms"], 1234);
    for d in [
        json!({"secs":1,"nanos":1_000_000_000}),
        json!({"secs":u64::MAX,"nanos":0}),
    ] {
        assert_eq!(duration(&json!({"duration":d})), None);
    }
}

#[test]
fn distinguish_explicit_zero_missing_and_out_of_range_values() {
    let zero = row(
        Kind::Claude,
        br#"{"type":"assistant","message":{"id":"a","usage":{"input_tokens":0}}}
{"type":"system","subtype":"turn_duration","durationMs":0}"#,
    )
    .unwrap();
    assert_eq!(
        zero,
        json!({"terminal":"t1","kind":"claude","tokens":0,"last_task_ms":0})
    );
    let max = row(Kind::Codex, br#"{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":9007199254740991}}}}
{"type":"event_msg","payload":{"type":"task_complete","duration_ms":604800000}}"#).unwrap();
    assert_eq!(
        max,
        json!({"terminal":"t1","kind":"codex","tokens":MAX_TOKENS,"last_task_ms":MAX_DURATION_MS})
    );
    let invalid = row(Kind::Claude, br#"{"type":"assistant","message":{"id":"a","model":"claude-opus","usage":{"input_tokens":9007199254740991}}}
{"type":"assistant","message":{"id":"b","usage":{"output_tokens":1}}}
{"type":"system","subtype":"turn_duration","durationMs":604800001}"#).unwrap();
    assert_eq!(
        invalid,
        json!({"terminal":"t1","kind":"claude","model":"claude-opus"})
    );
    assert!(row(Kind::Claude, br#"{"type":"assistant","message":{"id":"c","usage":{"input_tokens":18446744073709551615,"output_tokens":2}}}"#).is_none());
}
