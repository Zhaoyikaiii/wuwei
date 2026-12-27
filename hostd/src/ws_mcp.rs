//! Streamable HTTP on loopback. Resource subscriptions and finite responses
//! share the outbound socket. Never queue a write for a later connection.
use axum::{
    Router,
    extract::State,
    http::{HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use tokio::{
    net::TcpListener,
    sync::{mpsc, watch},
    time::{Duration, timeout},
};

pub(crate) struct Call {
    pub params: Value,
    pub reply: mpsc::Sender<Value>,
}

pub(crate) type Relay = watch::Sender<Option<mpsc::Sender<Call>>>;

pub(crate) async fn listen(
    port: u16,
    monitor: std::sync::Arc<crate::service::Monitor>,
) -> Result<(u16, Relay), String> {
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|e| format!("cannot bind MCP loopback port {port}: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (tx, rx) = watch::channel(None);
    let router = Router::new().route("/health/hostd", axum::routing::get(move |headers:HeaderMap, State(rx): State<watch::Receiver<Option<mpsc::Sender<Call>>>>| async move {
        if headers.contains_key("origin") { return Err(StatusCode::FORBIDDEN); }
        let connected=rx.borrow().is_some();
        Ok(axum::Json(monitor.health(connected).await))
    })).fallback(forward).with_state(rx);
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    Ok((port, tx))
}

async fn forward(
    State(relay): State<watch::Receiver<Option<mpsc::Sender<Call>>>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: String,
) -> Result<Response, StatusCode> {
    if headers.contains_key("origin") || uri.query().is_some() {
        return Err(StatusCode::FORBIDDEN);
    }
    if !matches!(
        (method.as_str(), uri.path()),
        ("GET", "/mcp/workspace/context") | ("GET" | "POST" | "DELETE", "/mcp" | "/mcp/workspace")
    ) {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    let tx = relay
        .borrow()
        .clone()
        .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    let mut allowed = json!({});
    for key in [
        "authorization",
        "last-event-id",
        "content-type",
        "accept",
        "mcp-session-id",
        "mcp-protocol-version",
    ] {
        if let Some(v) = headers.get(key).and_then(|v| v.to_str().ok()) {
            allowed[key] = json!(v)
        }
    }
    let (reply, mut rx) = mpsc::channel(16);
    let params = json!({"method":method.as_str(),"path":uri.path(),"headers":allowed,"body":body});
    tx.try_send(Call { params, reply })
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let data = timeout(Duration::from_secs(90), rx.recv())
        .await
        .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
        .ok_or(StatusCode::BAD_GATEWAY)?;
    let status = data["status"]
        .as_u64()
        .and_then(|s| u16::try_from(s).ok())
        .and_then(|s| StatusCode::from_u16(s).ok())
        .ok_or(StatusCode::BAD_GATEWAY)?;
    use futures_util::{StreamExt, stream};
    let first = data["body"].as_str().unwrap_or_default().to_owned();
    let chunks = stream::once(async move { first });
    let rest = tokio_stream::wrappers::ReceiverStream::new(rx)
        .map(|v| v["body"].as_str().unwrap_or_default().to_owned());
    let body =
        axum::body::Body::from_stream(chunks.chain(rest).map(Ok::<_, std::convert::Infallible>));
    let mut res = (status, body).into_response();
    for key in [
        "content-type",
        "mcp-session-id",
        "mcp-protocol-version",
        "www-authenticate",
        "cache-control",
    ] {
        if let Some(v) = data["headers"][key].as_str().and_then(|v| v.parse().ok()) {
            res.headers_mut().insert(key, v);
        }
    }
    Ok(res)
}
