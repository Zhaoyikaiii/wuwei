//! Outbound v1 host relay. One writer owns the socket. Each request owns
//! its cancellable future and, for attach, an independent Herdr viewer.
use crate::proto::pb::{TerminalAttachInit, attach_terminal_response::Frame as Output};
use crate::{
    events::{EventBus, start_hook_http_server},
    herdr_bridge::{self, Rpc, herdr_executable},
    proto::pb,
    service::{self, Event, Monitor},
    ws_mcp,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::{SinkExt, StreamExt};
use prost::Message as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    env,
    net::IpAddr,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::{mpsc, oneshot},
    task::JoinSet,
    time::{Instant, sleep, timeout},
};
use tokio_tungstenite::{
    Connector, connect_async_tls_with_config,
    tungstenite::{
        Message,
        client::IntoClientRequest,
        http::{HeaderValue, header::AUTHORIZATION},
        protocol::WebSocketConfig,
    },
};

const LIMIT: usize = 4 << 20;
const DEADLINE: Duration = Duration::from_secs(5);
const HEARTBEAT: Duration = Duration::from_secs(60);
const METHODS: &[&str] = &[
    "herdr.status",
    "herdr.send",
    "herdr.keys",
    "herdr.attach",
    "herdr.spawn",
    "herdr.kill",
    "herdr.interrupt",
    "herdr.label",
    "herdr.read",
    "host.doctor",
    "host.logs",
    "host.restart",
    "host.tools",
    "host.reports",
    "host.files",
    "host.directories",
    "host.catalog",
    "host.event",
    "mcp.http",
    "herdr.signal",
];

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Options {
    pub(crate) server: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    ca: Option<String>,
    pub(crate) device_id: String,
    pub(crate) name: String,
    pub(crate) credential: String,
    pub(crate) mcp_port: u16,
    pub(crate) hc: Option<PathBuf>,
}

// A private root belongs to one pairing. It never changes system trust,
// and applies to enrollment, control, reconnects and signed downloads alike.
fn connector(server: &str, ca: Option<&str>) -> Result<Option<Connector>, String> {
    use rustls::{
        ClientConfig, RootCertStore,
        pki_types::{CertificateDer, pem::PemObject},
    };
    let Some(pem) = ca else { return Ok(None) };
    if !server.starts_with("wss://") || pem.len() > 16 * 1024 || pem.contains("PRIVATE KEY") {
        return Err("expected a WSS server and a PEM root certificate".into());
    }
    let mut roots = RootCertStore::empty();
    let cert =
        CertificateDer::from_pem_slice(pem.as_bytes()).map_err(|_| "invalid CA certificate")?;
    roots.add(cert).map_err(|_| "invalid CA certificate")?;
    #[expect(
        deprecated,
        reason = "use the same ring provider as the default WS transport"
    )]
    let tls =
        ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(|_| "invalid TLS configuration")?
            .with_root_certificates(roots)
            .with_no_client_auth();
    Ok(Some(Connector::Rustls(Arc::new(tls))))
}

impl Options {
    pub(crate) fn connector(&self) -> Result<Option<Connector>, String> {
        connector(&self.server, self.ca.as_deref())
    }

    pub(crate) fn authorization(&self) -> Result<HeaderValue, String> {
        let Some((id, secret)) = self.credential.split_once('.') else {
            return Err("missing device credential".into());
        };
        if id != self.device_id
            || id.len() < 26
            || secret.len() < 52
            || !id
                .bytes()
                .chain(secret.bytes())
                .all(|v| v.is_ascii_alphanumeric())
        {
            return Err("invalid device credential".into());
        }
        let mut header = HeaderValue::from_str(&format!("Bearer {}", self.credential))
            .map_err(|_| "invalid device credential")?;
        header.set_sensitive(true);
        Ok(header)
    }
}

#[derive(Deserialize)]
struct Enrollment {
    version: u8,
    #[serde(rename = "type")]
    kind: String,
    device_id: String,
    name: String,
    credential: String,
}

pub(crate) async fn enroll(
    server: String,
    code: &str,
    ca_path: Option<&Path>,
    mcp_port: u16,
    hc: Option<PathBuf>,
) -> Result<Options, String> {
    if !(26..=128).contains(&code.len()) || !code.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("invalid pairing code".into());
    }
    let mut req = server
        .as_str()
        .into_client_request()
        .map_err(|_| "invalid server URL")?;
    let mut auth =
        HeaderValue::from_str(&format!("Pair {code}")).map_err(|_| "invalid pairing code")?;
    auth.set_sensitive(true);
    req.headers_mut().insert(AUTHORIZATION, auth);
    let config = WebSocketConfig::default()
        .max_message_size(Some(4096))
        .max_frame_size(Some(4096));
    let ca = ca_path
        .map(|file| std::fs::read_to_string(file).map_err(|_| "cannot read --ca certificate"))
        .transpose()?;
    let tls = connector(&server, ca.as_deref())?;
    let (mut socket, _) = connect_async_tls_with_config(req, Some(config), true, tls)
        .await
        .map_err(|e| match e {
            tokio_tungstenite::tungstenite::Error::Http(response)
                if response.status().as_u16() == 401 =>
            {
                "pairing code expired, invalid or already used"
            }
            _ => "cannot connect to pairing endpoint",
        })?;
    let Some(Ok(Message::Text(raw))) = socket.next().await else {
        return Err("pairing failed, request a new code".into());
    };
    let reply: Enrollment = serde_json::from_str(&raw).map_err(|_| "invalid pairing response")?;
    if reply.version != 1
        || reply.kind != "paired"
        || !valid_name(&reply.name)
        || reply.name.starts_with(['-', '.'])
        || matches!(reply.name.as_str(), "local" | "__local__")
    {
        return Err("invalid pairing response".into());
    }
    let opts = Options {
        server,
        ca,
        device_id: reply.device_id,
        name: reply.name,
        credential: reply.credential,
        mcp_port,
        hc,
    };
    opts.authorization()?;
    Ok(opts)
}

#[derive(Deserialize, Serialize, Debug, PartialEq)]
struct Frame {
    version: u8,
    #[serde(flatten)]
    body: Body,
}
#[derive(Deserialize, Serialize, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Body {
    Hello {
        name: String,
        host: String,
        os: String,
        arch: String,
        hostd_version: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rolled_back: Option<String>,
        hc_version: String,
        mcp_port: u16,
        capabilities: Vec<String>,
    },
    Welcome {
        server_name: String,
        ping_interval_ms: u64,
    },
    Ping,
    Pong,
    Event {
        method: String,
        data: Value,
    },
    Req {
        id: u64,
        method: String,
        params: Value,
    },
    Res {
        id: u64,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        #[serde(default)]
        data: Value,
    },
    StreamInput {
        id: u64,
        data: Value,
    },
    StreamChunk {
        id: u64,
        seq: u64,
        data: Value,
    },
    StreamEnd {
        id: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    Cancel {
        id: u64,
    },
}

fn message(body: Body) -> Result<Message, ()> {
    let frame = Frame { version: 1, body };
    let raw = serde_json::to_string(&frame).map_err(|_| ())?;
    if raw.len() <= LIMIT {
        return Ok(Message::Text(raw.into()));
    }
    // A large catalog or terminal snapshot fails only its own RPC.
    if let Body::Res { id, ok: true, .. } = frame.body {
        return message(Body::Res {
            id,
            ok: false,
            error: Some("hostd response too large".into()),
            data: Value::Null,
        });
    }
    Err(())
}
fn decode(raw: &str) -> Result<Body, ()> {
    match serde_json::from_str(raw) {
        Ok(Frame { version: 1, body }) => Ok(body),
        _ => Err(()),
    }
}

pub(crate) fn server_url(raw: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(raw).map_err(|_| "invalid server URL")?;
    let host = url.host_str().ok_or("missing server host")?;
    let local = host == "localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("do not include credentials, query or fragment in --server".into());
    }
    match url.scheme() {
        "wss" => Ok(url.into()),
        "ws" if local => Ok(url.into()),
        _ => Err("use wss:// (plaintext ws:// requires loopback)".into()),
    }
}
fn valid_name(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}
fn valid_terminal(s: &str) -> bool {
    matches!(s.as_bytes(), [b't',b'1'..=b'9',tail @ ..] if tail.len()<=7 && tail.iter().all(|b|b"0123456789bcdfghjkmnpqrstvwxyz".contains(b)))
}
fn valid_keys(keys: &[String]) -> bool {
    (1..=16).contains(&keys.len())
        && keys.iter().all(|k| {
            matches!(
                k.as_str(),
                "y" | "n"
                    | "enter"
                    | "esc"
                    | "up"
                    | "down"
                    | "left"
                    | "right"
                    | "tab"
                    | "space"
                    | "backspace"
                    | "ctrl+c"
                    | "ctrl+d"
                    | "ctrl+z"
            )
        })
}
fn backoff(attempt: u32) -> Duration {
    Duration::from_secs((1u64 << attempt.min(5)).min(30))
}

fn client_os() -> &'static str {
    // WSL and Windows can report the same hostname on separate connections.
    #[cfg(target_os = "linux")]
    if env::var_os("WSL_DISTRO_NAME").is_some()
        || sysinfo::System::kernel_version()
            .is_ok_and(|v| v.to_ascii_lowercase().contains("microsoft-standard-wsl"))
    {
        return "wsl";
    }
    env::consts::OS
}

pub async fn run(opts: Options, managed: bool, rolled_back: Option<String>) -> Result<(), String> {
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    let monitor = Monitor::new(managed);
    monitor.journal.record(Event::Started);
    let result = tokio::select! {
        result=connect(opts,monitor.clone(),rolled_back)=>result,
        ()=crate::upgrade::watch_install(&exe)=>{
            monitor.journal.record(Event::Installed);
            Ok(())
        },
    };
    monitor.journal.record(if result.is_ok() {
        Event::Restart
    } else {
        Event::StartupFailed
    });
    result
}

async fn connect(
    opts: Options,
    monitor: Arc<Monitor>,
    rolled_back: Option<String>,
) -> Result<(), String> {
    let url = server_url(&opts.server)?;
    let auth = opts.authorization()?;
    let host = sysinfo::System::host_name().unwrap_or_default();
    let tls = opts.connector()?;
    let name = opts.name;
    let updater = crate::upgrade::Updater::new(&url, auth.clone(), tls.clone())
        .ok()
        .map(Arc::new);
    let hc = match opts.hc {
        Some(p) => p,
        None => herdr_executable()?,
    };
    let (mcp_port, relay) = ws_mcp::listen(opts.mcp_port, monitor.clone()).await?;
    monitor.journal.record(Event::Listening);
    eprintln!("hostd {name} MCP listening on 127.0.0.1:{mcp_port}");
    let bus = EventBus::new();
    let (hook, _hook_task) =
        start_hook_http_server(([127, 0, 0, 1], 0).into(), name.clone(), bus.clone()).await?;
    let mut attempt = 0;
    loop {
        let start = Instant::now();
        match Rpc::connect_at(&hc).await {
            Ok(rpc) => {
                *monitor.rpc.lock().unwrap() = Arc::downgrade(&rpc);
                let hello = Body::Hello {
                    name: name.clone(),
                    host: host.clone(),
                    os: client_os().into(),
                    arch: env::consts::ARCH.into(),
                    hostd_version: env!("CARGO_PKG_VERSION").into(),
                    rolled_back: rolled_back.clone(),
                    hc_version: rpc.version().into(),
                    mcp_port,
                    capabilities: METHODS
                        .iter()
                        .copied()
                        .chain(
                            updater
                                .as_ref()
                                .is_some_and(|u| u.ready())
                                .then_some("host.upgrade"),
                        )
                        .map(String::from)
                        .collect(),
                };
                let host = Arc::new(Host {
                    monitor: monitor.clone(),
                    mcp_port,
                    rpc,
                    hook: format!("http://{hook}/hook"),
                    updater: updater.clone(),
                });
                let result =
                    session(&url, auth.clone(), tls.clone(), hello, host, &bus, &relay).await;
                let was_connected = relay.send_replace(None).is_some();
                if result.is_ok()
                    || updater
                        .as_ref()
                        .is_some_and(|u| u.installed.load(std::sync::atomic::Ordering::Acquire))
                {
                    return Ok(());
                }
                if was_connected {
                    monitor
                        .disconnects
                        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    monitor.journal.record(Event::Disconnected);
                }
            }
            Err(e) => {
                monitor.journal.record(Event::HerdrUnavailable);
                eprintln!("Herdr unavailable: {e}");
            }
        }
        if start.elapsed() >= HEARTBEAT {
            attempt = 0
        }
        let delay = backoff(attempt);
        eprintln!("hostd relay disconnected, retrying in {}s", delay.as_secs());
        sleep(delay).await;
        attempt = attempt.saturating_add(1);
    }
}

struct Host {
    monitor: Arc<Monitor>,
    mcp_port: u16,
    updater: Option<Arc<crate::upgrade::Updater>>,
    rpc: Arc<Rpc>,
    hook: String,
}

struct Job {
    cancel: oneshot::Sender<()>,
    input: mpsc::Sender<Value>,
}

fn start_job(
    jobs: &mut JoinSet<u64>,
    host: Arc<Host>,
    tx: mpsc::Sender<Body>,
    id: u64,
    method: String,
    params: Value,
) -> Job {
    let (stop, cancel) = oneshot::channel();
    let (input, rx) = mpsc::channel(32);
    jobs.spawn(async move {
        let result = tokio::select! {
            _ = cancel => Err("cancelled"),
            result = handle(&host, &method, params, id, &tx, rx) => result,
        };
        let reply = if method == "herdr.attach" {
            Body::StreamEnd {
                id,
                error: result.err().map(str::to_string),
            }
        } else {
            match result {
                Ok(data) => Body::Res {
                    id,
                    ok: true,
                    error: None,
                    data,
                },
                Err(e) => Body::Res {
                    id,
                    ok: false,
                    error: Some(e.into()),
                    data: Value::Null,
                },
            }
        };
        let _ = tx.send(reply).await;
        id
    });
    Job {
        cancel: stop,
        input,
    }
}

async fn session(
    url: &str,
    auth: HeaderValue,
    tls: Option<Connector>,
    hello: Body,
    host: Arc<Host>,
    bus: &EventBus,
    relay: &ws_mcp::Relay,
) -> Result<(), ()> {
    let mut request = url.into_client_request().map_err(|_| ())?;
    request.headers_mut().insert(AUTHORIZATION, auth);
    let config = WebSocketConfig::default()
        .max_frame_size(Some(LIMIT))
        .max_message_size(Some(LIMIT));
    let (mut socket, _) = timeout(
        Duration::from_secs(15),
        connect_async_tls_with_config(request, Some(config), true, tls),
    )
    .await
    .map_err(|_| host.monitor.journal.record(Event::ConnectFailed))?
    .map_err(|e| {
        let unauthorized = matches!(&e, tokio_tungstenite::tungstenite::Error::Http(resp)
            if matches!(resp.status().as_u16(), 401 | 403));
        host.monitor.journal.record(if unauthorized {
            Event::AuthenticationFailed
        } else {
            Event::ConnectFailed
        });
        eprintln!("hostd WS handshake: {e}");
    })?;
    timeout(DEADLINE, socket.send(message(hello)?))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())?;
    let Some(Ok(Message::Text(raw))) = timeout(DEADLINE, socket.next()).await.map_err(|_| ())?
    else {
        return Err(());
    };
    if !matches!(
        decode(&raw)?,
        Body::Welcome {
            ping_interval_ms: 20000,
            ..
        }
    ) {
        return Err(());
    }
    let (mut sink, mut source) = socket.split();
    let (tx, mut rx) = mpsc::channel::<Body>(32);
    let mut jobs = JoinSet::new();
    let mut pending = HashMap::<u64, Job>::new();
    let (mcp_tx, mut calls) = mpsc::channel::<ws_mcp::Call>(32);
    relay.send_replace(Some(mcp_tx));
    let mut replies = HashMap::<u64, (mpsc::Sender<Value>, u64)>::new();
    let mut sweep = tokio::time::interval(Duration::from_secs(1));
    let mut next = 0;
    let mut upgrading = None;
    let mut events = bus.subscribe();
    let watch = herdr_bridge::watch(&host.rpc, bus);
    let heartbeat = sleep(HEARTBEAT);
    let samples = crate::metrics::stream(&host.rpc, &host.monitor, |data| {
        let _ = tx.try_send(Body::Event {
            method: "host.metrics".into(),
            data,
        });
    });
    tokio::pin!(heartbeat, watch, samples);
    host.monitor.journal.record(Event::Connected);
    eprintln!("hostd WS connected");
    loop {
        let reply = tokio::select! {
            _ = &mut heartbeat => return Err(()),
            _ = host.rpc.closed() => return Err(()),
            _ = &mut watch => return Err(()),
            _ = &mut samples => return Err(()),
            event = events.recv() => {
                let Ok(event) = event else { continue };
                if !valid_terminal(&event.agent_id) { continue }
                let data = STANDARD.encode(event.encode_to_vec());
                if data.len() + 2 > 256 << 10 { continue }
                Body::Event { method: "host.event".into(), data: Value::String(data) }
            }
            _ = sweep.tick(), if !replies.is_empty() => {
                let Some((&id, _)) = replies.iter().find(|(_, (reply, _))| reply.is_closed()) else { continue };
                replies.remove(&id);
                Body::Cancel { id }
            }
            call = calls.recv() => {
                let call = call.ok_or(())?;
                if replies.len() >= 32 || call.reply.is_closed() { continue }
                next += 1;
                replies.insert(next, (call.reply, 0));
                Body::Req { id: next, method: "mcp.http".into(), params: call.params }
            }
            done = jobs.join_next(), if !jobs.is_empty() => {
                let id = done.ok_or(())?.map_err(|_| ())?;
                pending.remove(&id);
                continue
            }
            outgoing = rx.recv() => outgoing.ok_or(())?,
            input = source.next() => {
                let raw = match input {
                    Some(Ok(Message::Text(raw))) => raw,
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => return Err(()),
                };
                match decode(&raw)? {
                    Body::Ping => {
                        crate::supervisor::confirm(&host.monitor).await?;
                        heartbeat.as_mut().reset(Instant::now() + HEARTBEAT);
                        Body::Pong
                    }
                    Body::Res { id, ok, data, .. } => {
                        if let Some((reply, _)) = replies.remove(&id) && ok {
                            let _ = reply.try_send(data);
                        }
                        continue
                    }
                    Body::StreamChunk { id, seq, data } => {
                        let Some((reply, last)) = replies.get_mut(&id) else { continue };
                        if seq == *last + 1 && reply.try_send(data).is_ok() {
                            *last = seq;
                            continue
                        }
                        replies.remove(&id);
                        Body::Cancel { id }
                    }
                    Body::StreamEnd { id, .. } => {
                        replies.remove(&id);
                        continue
                    }
                    Body::Cancel { id } => {
                        if upgrading == Some(id) {upgrading=None;}
                        if let Some(job) = pending.remove(&id) {
                            let _ = job.cancel.send(());
                        }
                        continue
                    }
                    Body::StreamInput { id, data } => {
                        if let Some(job) = pending.get(&id) && job.input.try_send(data).is_err()
                            && let Some(job) = pending.remove(&id) {
                            let _ = job.cancel.send(());
                        }
                        continue
                    }
                    Body::Req { id, method, params } if id != 0 && !pending.contains_key(&id) => {
                        let upgrade = matches!(method.as_str(), "host.upgrade" | "host.restart");
                        if jobs.len() < 64 && !(upgrade && upgrading.is_some()) {
                            if upgrade { upgrading=Some(id); }
                            let job = start_job(&mut jobs, host.clone(), tx.clone(), id, method, params);
                            pending.insert(id, job);
                            continue
                        }
                        Body::Res { id, ok: false, error: Some("busy".into()), data: Value::Null }
                    }
                    _ => return Err(()),
                }
            }
        };
        let mut restart = false;
        if let Body::Res { id, ok, .. } = &reply
            && upgrading == Some(*id)
        {
            upgrading = None;
            // A successful upgrade has replaced the executable. A successful
            // restart has no side effects until its acknowledgement is sent.
            restart = *ok;
        }
        let is_mcp_call = matches!(reply, Body::Req { .. });
        let frame = match message(reply) {
            Ok(frame) => frame,
            Err(()) if is_mcp_call => {
                // Only incoming loopback calls allocate IDs in this direction.
                replies.remove(&next);
                continue;
            }
            Err(()) => return Err(()),
        };
        timeout(DEADLINE, sink.send(frame))
            .await
            .map_err(|_| ())?
            .map_err(|_| ())?;
        if restart {
            return Ok(());
        }
    }
}

type Reply = Result<Value, &'static str>;

fn checked(params: &Value, t: &Value) -> bool {
    t["address"] == params["terminal"]
        && t["state"] == "live"
        && t["exit_code"].is_null()
        && params["pid"].as_u64().is_some_and(|n| n > 0)
        && params["pid"] == t["pid"]
        && params["created_ms"].as_u64().is_some_and(|n| n > 0)
        && params["created_ms"] == t["created_ms"]
        && params["turn"].as_u64() == Some(t["turn"].as_u64().unwrap_or(0))
        && params["status"] == t["status"]
}

async fn handle(
    host: &Host,
    method: &str,
    params: Value,
    id: u64,
    tx: &mpsc::Sender<Body>,
    input: mpsc::Receiver<Value>,
) -> Reply {
    let rpc = &host.rpc;
    const FAILED: &str = "Herdr RPC failed";
    match method {
        "herdr.status" => {
            let mut list = rpc.snapshot().await.map_err(|_| FAILED)?;
            let terms = list["terminals"].as_array_mut().ok_or(FAILED)?;
            terms.retain(|t| t["address"].as_str().is_some_and(valid_terminal));
            return Ok(list);
        }
        "host.doctor" | "host.logs" | "host.restart" => {
            if !params.as_object().is_some_and(|v| v.is_empty()) {
                return Err("unexpected service parameters");
            }
            let journal = &host.monitor.journal;
            return Ok(match method {
                "host.logs" => json!({"events":journal.tail(60)}),
                "host.restart" => json!({"restarting":true}),
                _ => {
                    let health = service::probe(host.mcp_port)
                        .await
                        .filter(|s| s.pid == std::process::id());
                    let mcp = health.as_ref().is_some_and(|s| s.ws);
                    let health = match health {
                        Some(h) => h,
                        None => host.monitor.health(true).await,
                    };
                    json!({"pid":health.pid,"uptime_sec":health.uptime_sec,"ws":true,"herdr":health.herdr,
                        "mcp":mcp,"release_key":crate::upgrade::key_ready(),"tools":service::tools()})
                }
            });
        }
        "host.upgrade" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Target {
                version: String,
                sha256: String,
            }
            let target: Target =
                serde_json::from_value(params).map_err(|_| "invalid upgrade request")?;
            let updater = host
                .updater
                .as_ref()
                .ok_or("upgrade requires WSS or loopback")?;
            host.monitor.journal.record(Event::Updating);
            let mut seq = 0;
            let result = updater
                .install(Some((&target.version, &target.sha256)), false, |percent| {
                    if tx
                        .try_send(Body::StreamChunk {
                            id,
                            seq: seq + 1,
                            data: json!({"percent":percent}),
                        })
                        .is_ok()
                    {
                        seq += 1;
                    }
                })
                .await;
            host.monitor.journal.record(if result.is_ok() {
                Event::Installed
            } else {
                Event::UpdateFailed
            });
            return Ok(json!({"version":result?}));
        }
        "host.tools" => return tools(params).await,
        "host.directories" => return crate::directories::suggest(params).await,
        "host.files" => return helper(FILES, params, 30).await,
        "host.reports" => return helper(REPORTS, params, 8).await,
        "host.catalog" => {
            let kind = match params["kind"].as_str() {
                Some("skill") => pb::CapabilityKind::Skill,
                Some("mcp") => pb::CapabilityKind::Mcp,
                _ => return Err("invalid capability kind"),
            };
            let data =
                tokio::task::spawn_blocking(move || crate::capabilities::catalog_json(kind, None))
                    .await
                    .map_err(|_| FAILED)?
                    .map_err(|_| FAILED)?;
            return serde_json::from_str(&data).map_err(|_| FAILED);
        }
        "herdr.spawn" => {
            let mut args = spawn_params(params)?;
            args["env"]["WUWEI_HOSTD_HOOK_URL"] = json!(host.hook);
            return rpc.call("terminal.run", args).await.map_err(|_| FAILED);
        }
        _ => {}
    }
    let address = params["terminal"]
        .as_str()
        .filter(|s| valid_terminal(s))
        .ok_or("invalid terminal")?;
    let terminal = json!({"terminal":address});
    if method == "herdr.attach" {
        return attach(rpc, address, &params, id, tx, input).await;
    }
    if params.get("pid").is_some() {
        let t = rpc
            .call("terminal.get", terminal.clone())
            .await
            .map_err(|_| FAILED)?;
        if !checked(&params, &t) {
            return Err("terminal changed");
        }
    }
    let (op, args) = match method {
        "herdr.send" => {
            let text = params["text"]
                .as_str()
                .filter(|s| !s.trim().is_empty() && !s.contains('\0'))
                .ok_or("invalid text")?;
            let force = params["allow_blocked"]
                .as_bool()
                .ok_or("invalid allow_blocked")?;
            if force
                && (params["status"]["state"] != "blocked"
                    || params["status"]["kind"] != "question"
                    || params.get("pid").is_none())
            {
                return Err("unverified question");
            }
            let mut args = json!({"terminal":address,"text":text,"force":force || params["force"]==true,"wait":params["wait"]==true});
            if let Some(seconds) = params["timeout"].as_u64().filter(|s| *s > 0) {
                args["timeout"] = json!(seconds.min(3600))
            }
            ("terminal.send", args)
        }
        "herdr.keys" => {
            let keys: Vec<String> =
                serde_json::from_value(params["keys"].clone()).map_err(|_| "invalid keys")?;
            if !valid_keys(&keys) {
                return Err("invalid keys");
            }
            ("terminal.keys", json!({"terminal":address,"keys":keys}))
        }
        "herdr.signal" => {
            let pid = params["pid"]
                .as_u64()
                .filter(|n| *n > 1)
                .ok_or("missing process")?;
            let signal = match params["signal"].as_str() {
                Some("-STOP") => "-STOP",
                Some("-CONT") => "-CONT",
                _ => return Err("invalid signal"),
            };
            (
                "machine.exec",
                json!({"argv":["/bin/kill",signal,"--",format!("-{pid}")],"timeout":4}),
            )
        }
        "herdr.kill" => ("terminal.kill", terminal),
        "herdr.interrupt" => ("terminal.interrupt", terminal),
        "herdr.read" => (
            "terminal.read",
            json!({"terminal":address,"lines":params["lines"].as_u64().unwrap_or(80).min(2000)}),
        ),
        "herdr.label" => {
            let labels = labels(&params["labels"])?;
            (
                "terminal.label",
                json!({"terminal":address,"labels":labels}),
            )
        }
        _ => return Err("unsupported method"),
    };
    let result = rpc.call(op, args).await.map_err(|_| FAILED)?;
    if op == "terminal.send" {
        return Ok(json!({
        "accepted": result["accepted"] != false,
        "turn":result["wait"]["turn"].as_u64().or_else(||result["turn"].as_u64()).unwrap_or_default(),
        "reply_text":result["reply_text"].as_str().or_else(||result["output"].as_str()).unwrap_or_default(),
        "conversation_id":result["conversation_id"].as_str().unwrap_or_default()
        }));
    }
    Ok(result)
}

fn labels(value: &Value) -> Result<HashMap<String, String>, &'static str> {
    let labels: HashMap<String, String> =
        serde_json::from_value(value.clone()).map_err(|_| "invalid labels")?;
    if labels
        .iter()
        .any(|(k, v)| !k.starts_with("wuwei_") || !valid_name(k) || v.contains('\0'))
    {
        return Err("invalid labels");
    }
    Ok(labels)
}

// Only pass a local argv to terminal.run. In particular, never forward
// line, on, a caller-controlled environment, or an arbitrary shell program.
fn spawn_params(p: Value) -> Reply {
    let mut out = json!({"keep":true,"no_parent":true,"outlive_parent":true});
    if let Some(argv) = p.get("argv") {
        let args: Vec<String> = serde_json::from_value(argv.clone()).map_err(|_| "invalid argv")?;
        if !matches!(
            args.first().map(String::as_str),
            Some("agy" | "codex" | "claude" | "gemini")
        ) || args.iter().any(|arg| arg.contains('\0'))
        {
            return Err("unsupported spawn command");
        }
        out["argv"] = argv.clone();
    }
    if p.get("line").is_some() || p.get("on").is_some() {
        return Err("unsupported spawn parameters");
    }
    if let Some(name) = p.get("name") {
        if !name
            .as_str()
            .is_some_and(|s| valid_name(s) && s.len() <= 32 && !s.starts_with('-'))
        {
            return Err("invalid name");
        }
        out["name"] = name.clone()
    }
    if let Some(cwd) = p.get("cwd") {
        if !cwd
            .as_str()
            .is_some_and(|s| !s.contains('\0') && Path::new(s).is_absolute())
        {
            return Err("invalid cwd");
        }
        out["cwd"] = cwd.clone()
    }
    let mut envs = json!({});
    if let Some(env) = p.get("env") {
        for (key, v) in env.as_object().ok_or("invalid environment")? {
            if !matches!(
                key.as_str(),
                "WUWEI_WORKSPACE_ID"
                    | "WUWEI_MCP_URL"
                    | "WUWEI_MCP_TOKEN"
                    | "WUWEI_CONTEXT_URL"
                    | "WUWEI_CLI_RULES"
                    | "WUWEI_CLI_MODE"
            ) || !v.as_str().is_some_and(|s| !s.contains('\0'))
            {
                return Err("invalid environment");
            }
            envs[key] = v.clone();
        }
    }
    if let Some(value) = p.get("labels") {
        let labels = labels(value)?;
        if let Some(group) = labels.get("wuwei_group") {
            envs["WUWEI_WORKSPACE_ID"] = json!(group)
        }
        out["labels"] = json!(labels)
    }
    if envs.get("WUWEI_CLI_RULES").is_some() || envs.get("WUWEI_MCP_URL").is_some() {
        let exe = env::current_exe().map_err(|_| "missing hostd executable")?;
        if let Some(args) = out["argv"].as_array_mut() {
            if matches!(args[0].as_str(), Some("codex" | "claude" | "agy")) {
                let kind = args[0].clone();
                args.splice(
                    0..1,
                    [
                        json!(exe),
                        json!("launch"),
                        json!("--agent"),
                        kind,
                        json!("--"),
                    ],
                );
            }
        } else {
            #[cfg(unix)]
            {
                envs["WUWEI_CLI_HOSTD"] = json!(exe);
                out["argv"] = json!([
                    "sh",
                    "-c",
                    include_str!("../../internal/acp/workspace_shell.sh"),
                    "wuwei-shell",
                    "shell"
                ]);
            }
            #[cfg(windows)]
            windows_launchers(&mut envs, &exe)?;
        }
    }
    out["env"] = envs;
    Ok(out)
}

#[cfg(windows)]
fn windows_launchers(envs: &mut Value, exe: &Path) -> Result<(), &'static str> {
    let path = exe.to_str().ok_or("invalid hostd path")?;
    if path.contains(['%', '!', '"', '\r', '\n']) {
        return Err("invalid hostd path");
    }
    let dir = PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("no app data")?)
        .join("Wuwei")
        .join("ws-cli");
    std::fs::create_dir_all(&dir).map_err(|_| "cannot create launchers")?;
    for kind in ["codex", "claude", "agy"] {
        let body = format!("@echo off\r\n\"{path}\" launch --agent {kind} -- %*\r\n");
        std::fs::write(dir.join(format!("{kind}.cmd")), body)
            .map_err(|_| "cannot write launchers")?;
    }
    envs["WUWEI_CLI_BIN"] = json!(dir);
    envs["PATH"] = json!(format!(
        "{};{}",
        dir.display(),
        env::var("PATH").unwrap_or_default()
    ));
    Ok(())
}

async fn attach(
    rpc: &Arc<Rpc>,
    address: &str,
    p: &Value,
    id: u64,
    tx: &mpsc::Sender<Body>,
    mut input: mpsc::Receiver<Value>,
) -> Reply {
    let init = TerminalAttachInit {
        agent_id: address.into(),
        observe_only: p["control"] != true,
        cols: p["cols"].as_u64().unwrap_or_default().min(1000) as u32,
        rows: p["rows"].as_u64().unwrap_or_default().min(1000) as u32,
        history_lines: p["history"].as_u64().unwrap_or(300).min(1000) as u32,
    };
    let mut viewer = rpc.attach(init).await.map_err(|_| "attach failed")?;
    let agent = viewer.ready.agent.as_ref().ok_or("missing terminal")?;
    if agent.address != address
        || (p.get("pid").is_some()
            && (agent.pid == 0
                || agent.created_ms == 0
                || p["pid"] != agent.pid
                || p["created_ms"] != agent.created_ms
                || agent.state != "live"
                || agent.has_exit_code))
    {
        return Err("terminal changed");
    }
    let mut seq = 1;
    tx.send(Body::StreamChunk {
        id,
        seq,
        data: json!({"cols":viewer.ready.cols,"rows":viewer.ready.rows,"can_control":agent.controllable}),
    })
    .await
    .map_err(|_| "disconnected")?;
    if viewer.ready.can_control {
        let _ = viewer
            .input
            .send(pb::attach_terminal_request::Frame::Focus(true))
            .await;
    }
    loop {
        let frame = tokio::select! {
            f=viewer.output.recv()=>match f{Some(f)=>f,None=>break},
            data=input.recv(),if viewer.ready.can_control=>{
                use pb::attach_terminal_request::Frame as Input;
                let data=data.ok_or("disconnected")?;
                let frame=if let Some(text)=data["data"].as_str(){
                    let raw=STANDARD.decode(text).map_err(|_|"invalid input")?;
                    if raw.is_empty() || raw.len()>32768{return Err("invalid input length")}
                    Input::InputData(raw)
                }else{
                    let cols=data["cols"].as_u64().filter(|n|(2..=1000).contains(n)).ok_or("invalid size")?;
                    let rows=data["rows"].as_u64().filter(|n|(1..=1000).contains(n)).ok_or("invalid size")?;
                    Input::Resize(pb::TerminalResize{cols:cols as u32,rows:rows as u32})
                };
                viewer.input.send(frame).await.map_err(|_|"terminal closed")?;
                continue
            }
        };
        match frame {
            Output::OutputData(bytes) => {
                for chunk in bytes.chunks(64 << 10) {
                    seq += 1;
                    tx.send(Body::StreamChunk {
                        id,
                        seq,
                        data: json!({"data":STANDARD.encode(chunk)}),
                    })
                    .await
                    .map_err(|_| "disconnected")?;
                }
            }
            Output::Resized(size) => {
                seq += 1;
                tx.send(Body::StreamChunk {
                    id,
                    seq,
                    data: json!({"cols":size.cols,"rows":size.rows}),
                })
                .await
                .map_err(|_| "disconnected")?;
            }
            Output::Closed(_) => break,
            _ => {}
        }
    }
    Ok(Value::Null)
}

const FILES: &str = include_str!("../../internal/wuwei/agent_files.py");
const REPORTS: &str = concat!(
    include_str!("../../internal/acp/session_files.py"),
    "\n",
    include_str!("../../internal/acp/session_report.py")
);

async fn helper(script: &str, params: Value, seconds: u64) -> Reply {
    let raw = run_reader(script, params, seconds, LIMIT - 1024)
        .await
        .map_err(|_| "hostd Python reader failed")?;
    serde_json::from_slice(&raw).map_err(|_| "invalid hostd reader reply")
}

const READER: &str = concat!(
    include_str!("../../internal/acp/session_files.py"),
    "\n",
    include_str!("../../internal/acp/session_tools.py")
);

async fn tools(params: Value) -> Reply {
    if !matches!(
        params["provider"].as_str(),
        Some("codex" | "claude" | "agy" | "bash" | "zsh" | "sh" | "fish")
    ) || params["created_ms"].as_u64().unwrap_or_default() == 0
    {
        return Err("invalid tool request");
    }
    let result = run_reader(READER, params, 2, 512 * 1024).await;
    match result {
        Ok(raw) => serde_json::from_slice(&raw)
            .map(sanitize_tools)
            .map_err(|_| "invalid tool result"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({"tools_issue":"missing"})),
        _ => Ok(json!({"tools_issue":"reader"})),
    }
}

async fn run_reader(
    script: &str,
    params: Value,
    seconds: u64,
    limit: usize,
) -> std::io::Result<Vec<u8>> {
    let mut cmd = Command::new(if cfg!(windows) {
        "python.exe"
    } else {
        "python3"
    });
    cmd.args(["-I", "-X", "utf8", "-c", script]);
    cmd.env_remove("WUWEI_HOSTD_TOKEN")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    timeout(Duration::from_secs(seconds), async {
        let mut child = cmd.spawn()?;
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(params.to_string().as_bytes()).await?;
        drop(stdin);
        let mut raw = Vec::new();
        child
            .stdout
            .take()
            .unwrap()
            .take(limit as u64 + 1)
            .read_to_end(&mut raw)
            .await?;
        if raw.len() > limit || !child.wait().await?.success() {
            return Err(std::io::Error::other("reader failed"));
        }
        Ok(raw)
    })
    .await
    .map_err(std::io::Error::other)?
}

// Only projected tool fields leave the client. Redact any residual credentials.
fn sanitize_tools(mut value: Value) -> Value {
    static SECRET: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
 r#"(?i)authorization|cookie|\b(?:bearer|basic)\s+|(?:api[-_ ]?key|token|password|passwd|secret|credentials?|private[-_ ]?key|密码|密钥|令牌)["']?\s*[:= ,]|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AIza|AKIA|ASIA)[\w.-]{4,}|://[^/\s:@]*:[^/\s@]+@|eyJ[\w-]+\.[\w-]+\.[\w-]+|write_stdin|send_input|send_keys|send_command_input"#).unwrap()
    });
    let mut result = json!({});
    if matches!(
        value["tools_issue"].as_str(),
        Some("unidentified" | "missing" | "reader" | "ambiguous")
    ) {
        result["tools_issue"] = value["tools_issue"].take()
    }
    if matches!(value["provider"].as_str(), Some("codex" | "claude" | "agy")) {
        result["provider"] = value["provider"].take()
    }
    if let Some(calls) = value["tools"].as_array_mut() {
        let mut tools = Vec::new();
        for call in calls.iter_mut().rev().take(40) {
            let mut row = json!({});
            for key in ["call_id", "summary", "args", "output", "name", "state"] {
                if let Some(s) = call[key].as_str() {
                    row[key] = if SECRET.is_match(&s.replace("\\\"", "\"")) {
                        json!("•••")
                    } else {
                        json!(s)
                    };
                }
            }
            for key in ["started_ms", "completed_ms"] {
                if call[key].is_u64() {
                    row[key] = call[key].take()
                }
            }
            tools.push(row)
        }
        tools.reverse();
        result["tools"] = tools.into()
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn server_security() {
        for bad in [
            "ws://example.org/api/hostd/ws",
            "ws://127.0.0.1.example.org",
            "http://localhost",
            "wss://user:secret@example.org",
            "wss://example.org?token=x",
        ] {
            assert!(server_url(bad).is_err())
        }
        for good in [
            "wss://example.org/api/hostd/ws",
            "ws://localhost:8080",
            "ws://127.0.0.2",
            "ws://[::1]",
        ] {
            assert!(server_url(good).is_ok())
        }
        assert!(server_url("ws://example.org").is_err())
    }
    #[test]
    fn addresses_and_keys() {
        assert!(valid_name("yk-3.local_1") && valid_name(&"x".repeat(64)));
        for bad in ["", &"a".repeat(65), "a/b", "a b", "a\n", "机器"] {
            assert!(!valid_name(bad))
        }
        for good in ["t1", "t1b", "t32"] {
            assert!(valid_terminal(good))
        }
        for bad in [
            "t",
            "t0",
            "t1/2",
            "machine/t1",
            "--help",
            "t2;ls",
            "t1a",
            "t1\n",
        ] {
            assert!(!valid_terminal(bad))
        }
        assert!(valid_keys(&["y".into(), "enter".into()]));
        for bad in ["", "-x", "enter;id", "ctrl+c\n", "arbitrary"] {
            assert!(!valid_keys(&[bad.into()]))
        }
        assert!(!valid_keys(&[]));
        assert!(spawn_params(json!({"env":{"WUWEI_HOSTD_TOKEN":"never"}})).is_err());
        let args=spawn_params(json!({"argv":["codex","--","exact ; text"],"env":{"WUWEI_CLI_RULES":"{}","WUWEI_MCP_TOKEN":"private"}})).unwrap();
        assert_eq!(args["argv"][1], "launch");
        assert_eq!(args["argv"][6], "exact ; text");
        assert!(!args["argv"].to_string().contains("private"));
        assert_eq!(args["env"]["WUWEI_MCP_TOKEN"], "private");
        assert!(spawn_params(json!({"line":"echo hello"})).is_err());
        assert!(spawn_params(json!({"argv":["sh","-c","echo hello"]})).is_err());
        assert!(spawn_params(json!({"argv":["codex","--","exact ; text"]})).is_ok());
    }
    #[test]
    fn oversized_response_does_not_close_the_socket() {
        let response = Body::Res {
            id: 7,
            ok: true,
            error: None,
            data: Value::String("z".repeat(LIMIT)),
        };
        let wire = message(response).unwrap().into_text().unwrap();
        assert!(matches!(
            decode(&wire).unwrap(),
            Body::Res {
                id: 7,
                ok: false,
                data: Value::Null,
                ..
            }
        ));
    }
    #[test]
    fn v1_wire_and_backoff() {
        let raw = r#"{"version":1,"type":"req","id":5,"method":"herdr.keys","params":{"terminal":"t1","keys":["enter"]}}"#;
        let req = decode(raw).unwrap();
        assert_eq!(
            message(req)
                .unwrap()
                .into_text()
                .map(|s| decode(&s).unwrap())
                .unwrap(),
            decode(raw).unwrap()
        );
        assert!(decode(r#"{"version":2,"type":"ping"}"#).is_err());
        assert_eq!(STANDARD.encode(b"\x1b[0m"), "G1swbQ==");
        assert_eq!(STANDARD.encode(b"hi"), "aGk=");
        assert_eq!(
            (0..8).map(|n| backoff(n).as_secs()).collect::<Vec<_>>(),
            [1, 2, 4, 8, 16, 30, 30, 30]
        );
    }
    #[test]
    fn prompt_and_tool_guards() {
        let p = json!({"terminal":"t1","pid":42,"created_ms":90,"turn":2,"status":{"state":"blocked","kind":"question","msg":"exact "}});
        let mut t = p.clone();
        t["address"] = json!("t1");
        t["state"] = json!("live");
        assert!(checked(&p, &t));
        t["status"]["msg"] = json!("exact");
        assert!(!checked(&p, &t));
        let out = sanitize_tools(
            json!({"raw":"PRIVATE","tools":[{"name":"ok","args":"token=PRIVATE","output":"Bearer PRIVATE","junk":"PRIVATE"}]}),
        );
        assert!(!out.to_string().contains("PRIVATE"));
    }
    #[tokio::test]
    async fn invalid_tool_identity() {
        assert!(
            tools(json!({"provider":"codex","created_ms":0}))
                .await
                .is_err()
        );
    }
}
