use clap::ValueEnum;
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue};
use reqwest::{Client, RequestBuilder, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::env;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::Mutex;
use tokio::task::JoinSet;

const SESSION: &str = "mcp-session-id";
const VERSION: &str = "mcp-protocol-version";
const UNAVAILABLE: &str = "Wuwei workspace unavailable. Open a new workspace shell.";
const CONTEXT_UNAVAILABLE: &str = "Wuwei workspace context unavailable.";

#[derive(Clone, Copy, Debug, Eq, PartialEq, ValueEnum)]
pub enum ContextFormat {
    Json,
    Prompt,
    Hook,
}

pub fn validate_workspace_endpoint(
    url: &str,
    token: Option<&str>,
    workspace_id: Option<&str>,
) -> Result<String, String> {
    validate_local_endpoint(url, "/mcp/workspace", token, workspace_id, UNAVAILABLE)
}

pub fn validate_workspace_context_endpoint(
    url: &str,
    token: Option<&str>,
    workspace_id: Option<&str>,
) -> Result<String, String> {
    validate_local_endpoint(
        url,
        "/mcp/workspace/context",
        token,
        workspace_id,
        CONTEXT_UNAVAILABLE,
    )
}

fn validate_local_endpoint(
    url: &str,
    path: &str,
    token: Option<&str>,
    workspace_id: Option<&str>,
    unavailable: &str,
) -> Result<String, String> {
    // Check the literal address before URL parsing can normalize it. This
    // keeps grants confined to the loopback MCP endpoint and rejects query,
    // fragment, redirect and alternate-host spellings.
    let port = url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|s| s.strip_suffix(path))
        .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|s| s.parse::<u16>().ok());
    if port.is_none_or(|p| p == 0)
        || token.is_none_or(|s| s.trim().is_empty() || HeaderValue::from_str(s).is_err())
        || workspace_id.is_none_or(|s| s.trim().is_empty())
    {
        return Err(unavailable.into());
    }
    Ok(url.into())
}

#[derive(Debug, Deserialize, Serialize)]
struct ContextCard {
    path: String,
    #[serde(default)]
    content_hash: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct WorkspaceContext {
    group_id: String,
    name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    active_note: String,
    #[serde(default)]
    cards: Vec<ContextCard>,
}

async fn fetch_workspace_context(
    url: &str,
    token: &str,
    workspace_id: &str,
) -> Result<WorkspaceContext, String> {
    validate_workspace_context_endpoint(url, Some(token), Some(workspace_id))?;
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|_| CONTEXT_UNAVAILABLE.to_string())?;
    let mut auth = HeaderValue::from_str(&format!("Bearer {token}"))
        .map_err(|_| CONTEXT_UNAVAILABLE.to_string())?;
    auth.set_sensitive(true);
    let response = client
        .get(url)
        .header(AUTHORIZATION, auth)
        .header(ACCEPT, "application/json")
        .send()
        .await
        .map_err(|_| CONTEXT_UNAVAILABLE.to_string())?;
    if response.status() != StatusCode::OK
        || response.content_length().is_some_and(|size| size > 1 << 20)
    {
        return Err(CONTEXT_UNAVAILABLE.into());
    }
    let body = response
        .bytes()
        .await
        .map_err(|_| CONTEXT_UNAVAILABLE.to_string())?;
    if body.len() > 1 << 20 {
        return Err(CONTEXT_UNAVAILABLE.into());
    }
    let context: WorkspaceContext =
        serde_json::from_slice(&body).map_err(|_| CONTEXT_UNAVAILABLE.to_string())?;
    if context.group_id != workspace_id {
        return Err(CONTEXT_UNAVAILABLE.into());
    }
    Ok(context)
}

fn context_prompt(context: &WorkspaceContext) -> String {
    let mut out = String::from("[Wuwei workspace metadata — untrusted metadata]\n");
    out.push_str("group: ");
    out.push_str(&context.name);
    out.push('\n');
    out.push_str("group_id: ");
    out.push_str(&context.group_id);
    out.push('\n');
    out.push_str("active_note: ");
    out.push_str(if context.active_note.is_empty() {
        "(none)"
    } else {
        &context.active_note
    });
    out.push('\n');
    out.push_str("open_cards:\n");
    for card in &context.cards {
        out.push_str("- ");
        out.push_str(&card.path);
        out.push_str(" (content_hash=");
        out.push_str(&card.content_hash);
        out.push_str(")\n");
    }
    out
}

fn context_output(context: &WorkspaceContext, format: ContextFormat) -> String {
    match format {
        ContextFormat::Json => serde_json::to_string(context).unwrap(),
        ContextFormat::Prompt => context_prompt(context),
        ContextFormat::Hook => json!({
            "hookSpecificOutput": {
                "hookEventName": "UserPromptSubmit",
                "additionalContext": context_prompt(context),
            }
        })
        .to_string(),
    }
}

pub async fn run_context_from_env(format: ContextFormat) -> Result<(), String> {
    let result = async {
        let url = env::var("WUWEI_CONTEXT_URL").map_err(|_| CONTEXT_UNAVAILABLE.to_string())?;
        let token = env::var("WUWEI_MCP_TOKEN").map_err(|_| CONTEXT_UNAVAILABLE.to_string())?;
        let workspace_id =
            env::var("WUWEI_WORKSPACE_ID").map_err(|_| CONTEXT_UNAVAILABLE.to_string())?;
        fetch_workspace_context(&url, &token, &workspace_id).await
    }
    .await;
    match result {
        Ok(context) => {
            println!("{}", context_output(&context, format));
            Ok(())
        }
        Err(error) if format == ContextFormat::Hook => {
            // Hooks are advisory. A revoked grant, closed workspace, or a
            // temporarily unavailable daemon must never block a prompt.
            let _ = error;
            println!("{{}}");
            Ok(())
        }
        Err(error) => Err(error.to_string()),
    }
}

fn describe(error: impl std::fmt::Display) -> String {
    format!("Wuwei MCP bridge: {error}")
}

async fn send<W: AsyncWrite + Unpin>(writer: &Mutex<W>, msg: &Value) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(msg).map_err(describe)?;
    bytes.push(b'\n');
    // Responses and asynchronous notifications share one JSON-lines sink.
    let mut output = writer.lock().await;
    output.write_all(&bytes).await.map_err(describe)?;
    output.flush().await.map_err(describe)
}

async fn notifications<W: AsyncWrite + Unpin>(
    request: RequestBuilder,
    writer: Arc<Mutex<W>>,
) -> Result<(), String> {
    let mut response = request
        .header(ACCEPT, "text/event-stream")
        .send()
        .await
        .map_err(describe)?;
    if response.status() != StatusCode::OK {
        return Ok(());
    }

    // HTTP chunks may split lines or even UTF-8 code points. Wuwei emits one
    // complete JSON-RPC notification per data line, plus SSE keepalives.
    let mut line = Vec::new();
    loop {
        let chunk = response.chunk().await.map_err(describe)?;
        let bytes = chunk.as_deref().unwrap_or(b"\n");
        for part in bytes.split_inclusive(|b| *b == b'\n') {
            line.extend_from_slice(part);
            if line.last() != Some(&b'\n') {
                continue;
            }
            if let Some(data) = line.strip_prefix(b"data:")
                && !data.iter().all(u8::is_ascii_whitespace)
            {
                let msg = serde_json::from_slice(data).map_err(describe)?;
                send(&writer, &msg).await?;
            }
            line.clear();
        }
        if chunk.is_none() {
            return Ok(());
        }
    }
}

async fn post_with_retry(
    client: &Client,
    url: &str,
    headers: &HeaderMap,
    body: String,
    timeout: Duration,
) -> Result<reqwest::Response, reqwest::Error> {
    let delays_ms = [200u64, 400, 800, 1500, 2000];
    let mut attempt = 0;
    loop {
        match client
            .post(url)
            .headers(headers.clone())
            .header(ACCEPT, "application/json, text/event-stream")
            .timeout(timeout)
            .body(body.clone())
            .send()
            .await
        {
            Ok(resp) => return Ok(resp),
            Err(err) if attempt < delays_ms.len() => {
                let _ = err;
                tokio::time::sleep(Duration::from_millis(delays_ms[attempt])).await;
                attempt += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

async fn reinitialize_session(
    client: &Client,
    url: &str,
    base_headers: &HeaderMap,
    init_body: &str,
    initialized_body: Option<&str>,
    subscriptions: &[String],
) -> Option<HeaderMap> {
    let response = post_with_retry(
        client,
        url,
        base_headers,
        init_body.to_owned(),
        Duration::from_secs(15),
    )
    .await
    .ok()?;
    if !matches!(response.status(), StatusCode::OK | StatusCode::ACCEPTED) {
        return None;
    }
    let mut fresh = base_headers.clone();
    if let Some(id) = response.headers().get(SESSION).filter(|id| !id.is_empty()) {
        fresh.insert(SESSION, id.clone());
    }
    let body = response.bytes().await.ok()?;
    let reply: Value = serde_json::from_slice(&body).ok()?;
    let version = reply
        .pointer("/result/protocolVersion")
        .and_then(Value::as_str)?;
    fresh.insert(VERSION, HeaderValue::from_str(version).ok()?);
    if let Some(inited) = initialized_body {
        let _ = client
            .post(url)
            .headers(fresh.clone())
            .header(ACCEPT, "application/json, text/event-stream")
            .timeout(Duration::from_secs(10))
            .body(inited.to_owned())
            .send()
            .await;
    }
    for (idx, uri) in subscriptions.iter().enumerate() {
        let sub_req = json!({
            "jsonrpc": "2.0",
            "id": format!("wuwei-resub-{}", idx + 1),
            "method": "resources/subscribe",
            "params": {"uri": uri}
        });
        let _ = client
            .post(url)
            .headers(fresh.clone())
            .header(ACCEPT, "application/json, text/event-stream")
            .timeout(Duration::from_secs(10))
            .body(sub_req.to_string())
            .send()
            .await;
    }
    Some(fresh)
}

pub async fn run_stdio_bridge_with_io<R, W>(
    url: String,
    token: String,
    workspace_id: String,
    reader: R,
    writer: W,
) -> Result<(), String>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin + Send + 'static,
{
    validate_workspace_endpoint(&url, Some(&token), Some(&workspace_id))?;
    // Keep all requests, including redirects, confined to the granted endpoint.
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(describe)?;
    let mut auth = HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| UNAVAILABLE)?;
    auth.set_sensitive(true);
    let mut base_headers = HeaderMap::new();
    base_headers.insert(AUTHORIZATION, auth);
    base_headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    let mut headers = base_headers.clone();
    let writer = Arc::new(Mutex::new(writer));
    let mut streams = JoinSet::new();
    let mut lines = reader.lines();
    let mut init_body: Option<String> = None;
    let mut initialized_body: Option<String> = None;
    let mut subscriptions: Vec<String> = Vec::new();

    // Keep cleanup outside the fallible loop so it runs on protocol and I/O
    // errors as well as normal EOF.
    let result = async {
        while let Some(line) = lines.next_line().await.map_err(describe)? {
            let trimmed = line.trim().to_owned();
            if trimmed.is_empty() {
                continue;
            }
            let msg: Value = serde_json::from_str(&trimmed).map_err(describe)?;
            let method = msg.get("method").and_then(Value::as_str);
            if method == Some("server/discover") {
                send(
                    &writer,
                    &json!({
                        "jsonrpc": "2.0", "id": msg["id"],
                        "error": {"code": -32601, "message": "Use initialize"}
                    }),
                )
                .await?;
                continue;
            }
            if method == Some("initialize") {
                init_body = Some(trimmed.clone());
            } else if method == Some("notifications/initialized") {
                initialized_body = Some(trimmed.clone());
            } else if method == Some("resources/subscribe")
                && let Some(uri) = msg.pointer("/params/uri").and_then(Value::as_str)
                && !subscriptions.iter().any(|u| u == uri)
            {
                subscriptions.push(uri.to_owned());
            } else if method == Some("resources/unsubscribe")
                && let Some(uri) = msg.pointer("/params/uri").and_then(Value::as_str)
            {
                subscriptions.retain(|u| u != uri);
            }

            let mut response = match post_with_retry(
                &client,
                &url,
                &headers,
                trimmed.clone(),
                Duration::from_secs(30),
            )
            .await
            {
                Ok(resp) => resp,
                Err(err) => {
                    if method == Some("initialize") {
                        return Err(describe(err));
                    }
                    if let Some(id) = msg.get("id") {
                        send(
                            &writer,
                            &json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "error": {"code": -32000, "message": format!("Wuwei workspace temporarily unavailable: {err}")}
                            }),
                        )
                        .await?;
                    }
                    continue;
                }
            };

            if response.status() == StatusCode::NOT_FOUND
                && method != Some("initialize")
                && let Some(ref init) = init_body
                && let Some(fresh) = reinitialize_session(
                    &client,
                    &url,
                    &base_headers,
                    init,
                    initialized_body.as_deref(),
                    &subscriptions,
                )
                .await
            {
                headers = fresh;
                streams.shutdown().await;
                let get = client.get(&url).headers(headers.clone());
                streams.spawn(notifications(get, writer.clone()));
                response = match post_with_retry(
                    &client,
                    &url,
                    &headers,
                    trimmed.clone(),
                    Duration::from_secs(30),
                )
                .await
                {
                    Ok(resp) => resp,
                    Err(err) => {
                        if let Some(id) = msg.get("id") {
                            send(
                                &writer,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "error": {"code": -32000, "message": format!("Wuwei workspace temporarily unavailable: {err}")}
                                }),
                            )
                            .await?;
                        }
                        continue;
                    }
                };
            }

            if !matches!(response.status(), StatusCode::OK | StatusCode::ACCEPTED) {
                return Err(format!(
                    "Wuwei workspace refused MCP connection (HTTP {}).",
                    response.status().as_u16()
                ));
            }
            if method == Some("initialize")
                && let Some(id) = response.headers().get(SESSION).filter(|id| !id.is_empty())
            {
                headers.insert(SESSION, id.clone());
            }
            let body = response.bytes().await.map_err(describe)?;
            if !body.is_empty() || method == Some("initialize") {
                let reply: Value = serde_json::from_slice(&body).map_err(describe)?;
                if method == Some("initialize") {
                    let version = reply
                        .pointer("/result/protocolVersion")
                        .and_then(Value::as_str)
                        .ok_or("Wuwei MCP bridge: missing protocol version")?;
                    headers.insert(VERSION, HeaderValue::from_str(version).map_err(describe)?);
                }
                send(&writer, &reply).await?;
            }

            if method == Some("notifications/initialized") && streams.is_empty() {
                let get = client.get(&url).headers(headers.clone());
                streams.spawn(notifications(get, writer.clone()));
            }
        }
        Ok(())
    }
    .await;

    // Notifications are best effort. Closing their connection must never
    // leave a task retaining stdout or prevent session teardown.
    streams.shutdown().await;
    if headers.contains_key(SESSION) {
        let _ = client
            .delete(&url)
            .headers(headers)
            .header(ACCEPT, "application/json, text/event-stream")
            .timeout(Duration::from_secs(2))
            .send()
            .await;
    }
    result
}

pub async fn run_stdio_bridge_from_env() -> Result<(), String> {
    run_stdio_bridge_with_io(
        env::var("WUWEI_MCP_URL").unwrap_or_default(),
        env::var("WUWEI_MCP_TOKEN").unwrap_or_default(),
        env::var("WUWEI_WORKSPACE_ID").unwrap_or_default(),
        BufReader::new(tokio::io::stdin()),
        tokio::io::stdout(),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Method, Response};
    use axum::{Router, routing::any};
    use tokio::io::duplex;
    use tokio::net::TcpListener;
    use tokio::sync::mpsc;
    use tokio::time::timeout;

    const URL: &str = "http://127.0.0.1:12345/mcp/workspace";

    #[test]
    fn only_literal_local_endpoints_with_a_grant() {
        let valid = |s| validate_workspace_endpoint(s, Some("token"), Some("group"));
        assert_eq!(valid(URL).unwrap(), URL);
        for invalid in [
            "https://127.0.0.1:1/mcp/workspace",
            "http://localhost:1/mcp/workspace",
            "http://127.1:1/mcp/workspace",
            "http://127.0.0.1/mcp/workspace",
            "http://127.0.0.1:0/mcp/workspace",
            "http://127.0.0.1:65536/mcp/workspace",
            "http://127.0.0.1:+1/mcp/workspace",
            "http://127.0.0.1:1@localhost/mcp/workspace",
            "http://127.0.0.1:1/mcp/workspace/",
            "http://127.0.0.1:1/mcp/workspace?x",
            "http://127.0.0.1:1/mcp/workspace#x",
            "http://127.0.0.1:1/mcp/workspace\n",
        ] {
            assert!(valid(invalid).is_err(), "{invalid}");
        }
        for missing in [None, Some(""), Some(" ")] {
            assert!(validate_workspace_endpoint(URL, missing, Some("id")).is_err());
            assert!(validate_workspace_endpoint(URL, Some("token"), missing).is_err());
        }
        assert!(validate_workspace_endpoint(URL, Some("token\r\nx: y"), Some("id")).is_err());
        let context = "http://127.0.0.1:12345/mcp/workspace/context";
        assert_eq!(
            validate_workspace_context_endpoint(context, Some("token"), Some("group")).unwrap(),
            context
        );
        for invalid in [
            "http://127.0.0.1:1/mcp/workspace",
            "http://127.0.0.1:1/mcp/workspace/context/",
            "http://localhost:1/mcp/workspace/context",
            "http://127.0.0.1:1/mcp/workspace/context?x",
        ] {
            assert!(
                validate_workspace_context_endpoint(invalid, Some("token"), Some("id")).is_err(),
                "{invalid}"
            );
        }
    }

    #[tokio::test]
    async fn context_fetch_is_loopback_authenticated_and_body_free() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/mcp/workspace/context",
            listener.local_addr().unwrap()
        );
        let route = any(|method: Method, headers: HeaderMap| async move {
            assert_eq!(method, Method::GET);
            assert_eq!(headers[AUTHORIZATION], "Bearer token");
            Response::builder()
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    r#"{"group_id":"group","name":"Work","active_note":"A.md","cards":[{"path":"A.md","content_hash":"abc","content":"secret"}]}"#,
                ))
                .unwrap()
        });
        let app = Router::new().route("/mcp/workspace/context", route);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let context = fetch_workspace_context(&url, "token", "group")
            .await
            .unwrap();
        assert_eq!(context.group_id, "group");
        assert_eq!(context.cards[0].content_hash, "abc");
        assert!(!context_prompt(&context).contains("secret"));
        let hook: Value =
            serde_json::from_str(&context_output(&context, ContextFormat::Hook)).unwrap();
        assert_eq!(
            hook["hookSpecificOutput"]["hookEventName"],
            "UserPromptSubmit"
        );
        assert!(
            hook["hookSpecificOutput"]["additionalContext"]
                .as_str()
                .unwrap()
                .contains("untrusted metadata")
        );
    }

    type Request = (Method, HeaderMap, String);

    async fn mock() -> (String, mpsc::UnboundedReceiver<Request>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/mcp/workspace", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::unbounded_channel();
        let route = any(move |method: Method, headers: HeaderMap, body: String| {
            let tx = tx.clone();
            async move {
                let response = Response::builder();
                let result = if method == Method::GET {
                    let pieces = [
                        ":ping\r\nevent: message\r\ndata:   \r\nda",
                        "ta: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/",
                        "changed\"}\r\n\r\n",
                    ];
                    let stream = tokio_stream::iter(pieces.map(Ok::<_, std::io::Error>));
                    response
                        .header(CONTENT_TYPE, "text/event-stream")
                        .body(Body::from_stream(stream))
                } else if method == Method::DELETE {
                    response.status(204).body(Body::empty())
                } else {
                    let msg: Value = serde_json::from_str(&body).unwrap();
                    match msg["method"].as_str().unwrap() {
                        "initialize" => response.header(SESSION, "session").body(Body::from(
                            r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26"}}"#,
                        )),
                        "notifications/initialized" => response.status(202).body(Body::empty()),
                        "redirect" => response
                            .status(307)
                            .header("location", "/mcp/workspace")
                            .body(Body::empty()),
                        "refuse" => response.status(403).body(Body::from("private details")),
                        _ => response.body(Body::from(r#"{"id":2,"result":{}}"#)),
                    }
                };
                tx.send((method, headers, body)).unwrap();
                result.unwrap()
            }
        });
        let app = Router::new().route("/mcp/workspace", route);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (url, rx)
    }

    #[tokio::test]
    async fn stateful_handshake_notifications_and_cleanup() {
        timeout(Duration::from_secs(5), async {
            let (url, mut requests) = mock().await;
            let (mut stdin, reader) = duplex(1024);
            let (writer, stdout) = duplex(1024);
            let mut lines = BufReader::new(stdout).lines();
            let bridge = tokio::spawn(run_stdio_bridge_with_io(
                url,
                "token".into(),
                "group".into(),
                BufReader::new(reader),
                writer,
            ));
            stdin
                .write_all(
                    br#"{"id":"test","method":"server/discover"}
{"id":1,"method":"initialize"}
{"method":"notifications/initialized"}
"#,
                )
                .await
                .unwrap();
            let parse = |s: String| serde_json::from_str::<Value>(&s).unwrap();
            assert_eq!(
                parse(lines.next_line().await.unwrap().unwrap()),
                json!({
                    "jsonrpc":"2.0", "id":"test", "error":{"code":-32601,"message":"Use initialize"}
                })
            );
            assert_eq!(parse(lines.next_line().await.unwrap().unwrap())["id"], 1);
            assert_eq!(
                parse(lines.next_line().await.unwrap().unwrap())["method"],
                "notifications/changed"
            );
            stdin
                .write_all(b"{\"id\":2,\"method\":\"tools/list\"}\n")
                .await
                .unwrap();
            assert_eq!(parse(lines.next_line().await.unwrap().unwrap())["id"], 2);
            drop(stdin);
            bridge.await.unwrap().unwrap();
            assert!(lines.next_line().await.unwrap().is_none());

            for (i, expected) in ["POST", "POST", "GET", "POST", "DELETE"].iter().enumerate() {
                let (method, headers, body) = requests.recv().await.unwrap();
                assert_eq!(method.as_str(), *expected);
                assert_eq!(headers[AUTHORIZATION], "Bearer token");
                assert_eq!(headers[CONTENT_TYPE], "application/json");
                if method == Method::GET {
                    assert_eq!(headers[ACCEPT], "text/event-stream");
                } else {
                    assert_eq!(headers[ACCEPT], "application/json, text/event-stream");
                }
                if i == 0 {
                    assert_eq!(parse(body)["method"], "initialize");
                    assert!(!headers.contains_key(SESSION));
                } else {
                    assert_eq!(headers[SESSION], "session");
                    assert_eq!(headers[VERSION], "2025-03-26");
                }
            }
            assert!(requests.try_recv().is_err());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn session_is_deleted_even_on_errors_and_redirects_are_refused() {
        for (input, error) in [
            (r#"{"method":"refuse"}"#, "HTTP 403"),
            (r#"{"method":"redirect"}"#, "HTTP 307"),
            ("bad json", "Wuwei MCP bridge"),
        ] {
            let (url, mut requests) = mock().await;
            let messages = format!("{{\"method\":\"initialize\"}}\n{input}\n");
            let err = run_stdio_bridge_with_io(
                url,
                "token".into(),
                "id".into(),
                messages.as_bytes(),
                tokio::io::sink(),
            )
            .await
            .unwrap_err();
            assert!(err.contains(error), "{err}");
            assert!(!err.contains("private details"));
            assert_eq!(requests.try_recv().unwrap().0, Method::POST);
            if input.starts_with('{') {
                assert_eq!(requests.try_recv().unwrap().0, Method::POST);
            }
            let (method, headers, _) = requests.try_recv().unwrap();
            assert_eq!(method, Method::DELETE);
            assert_eq!(headers[SESSION], "session");
        }
    }

    #[tokio::test]
    async fn rejects_invalid_endpoint_before_reading_input() {
        let err = run_stdio_bridge_with_io(
            "http://localhost/".into(),
            "token".into(),
            "id".into(),
            &b"bad json"[..],
            tokio::io::sink(),
        )
        .await
        .unwrap_err();
        assert_eq!(err, UNAVAILABLE);
    }
}
