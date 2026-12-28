//! Streamable HTTP on loopback. Resource subscriptions and finite responses
//! share the outbound socket. Never queue a write for a later connection.
use crate::service::{Event, Monitor};
use axum::{
    Router,
    extract::State,
    http::{HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::{
    net::Ipv4Addr,
    sync::{Arc, atomic::Ordering},
};
use tokio::{
    net::TcpListener,
    sync::{mpsc, watch},
    time::{Duration, sleep, timeout},
};

pub(crate) struct Call {
    pub params: Value,
    pub reply: mpsc::Sender<Value>,
}

pub(crate) type Relay = watch::Sender<Option<mpsc::Sender<Call>>>;

type Connection = watch::Receiver<Option<mpsc::Sender<Call>>>;

async fn health(
    headers: HeaderMap,
    monitor: Arc<Monitor>,
    relay: Connection,
) -> Result<axum::Json<crate::service::Health>, StatusCode> {
    if headers.contains_key("origin") {
        return Err(StatusCode::FORBIDDEN);
    }
    let connected = relay.borrow().is_some();
    Ok(axum::Json(monitor.health(connected).await))
}

fn router(monitor: Arc<Monitor>, relay: Connection) -> Router {
    let collect_only = monitor.collect_only;
    let app = Router::new().route(
        "/health/hostd",
        axum::routing::get(move |headers: HeaderMap, State(rx): State<Connection>| {
            health(headers, monitor, rx)
        }),
    );
    if collect_only {
        app.fallback(|| async { StatusCode::FORBIDDEN })
            .with_state(relay)
    } else {
        app.fallback(forward).with_state(relay)
    }
}

pub(crate) async fn serve(port: u16, monitor: Arc<Monitor>, relay: Connection) {
    let app = router(monitor.clone(), relay);
    let mut attempt = 0;
    loop {
        if let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await
            && let Ok(addr) = listener.local_addr()
        {
            attempt = 0;
            monitor.set_bound_port(addr.port());
            monitor.journal.record(Event::Listening);
            let kind = if monitor.collect_only {
                "health"
            } else {
                "MCP"
            };
            eprintln!("hostd {kind} listening on {addr}");
            let _ = axum::serve(listener, app.clone()).await;
            monitor.set_bound_port(0);
        }
        if attempt == 0 {
            monitor.journal.record(Event::McpUnavailable);
            eprintln!("hostd loopback port {port} unavailable, retrying");
        }
        monitor.failures.fetch_add(1, Ordering::Relaxed);
        sleep(crate::ws_client::backoff(attempt)).await;
        attempt = attempt.saturating_add(1);
    }
}

async fn forward(
    State(relay): State<Connection>,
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{outbox::Outbox, service::probe};

    #[tokio::test]
    async fn health_only_listener_cannot_forward_calls() {
        let monitor = Monitor::new(false, true, Outbox::unavailable());
        let (tx, mut calls) = mpsc::channel(1);
        let (_sender, rx) = watch::channel(Some(tx));
        let server = tokio::spawn(serve(0, monitor.clone(), rx));
        timeout(Duration::from_secs(3), monitor.resample.notified())
            .await
            .unwrap();
        let port = monitor.bound_port();
        assert_ne!(port, 0);
        assert_eq!(monitor.mcp_port(), 0);
        let health = probe(port).await.unwrap();
        assert!(health.ws && !health.herdr);
        assert_eq!(health.collector["collect_only"], true);
        let resp = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap()
            .post(format!("http://127.0.0.1:{port}/mcp"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        assert!(calls.try_recv().is_err());
        server.abort();
    }

    #[tokio::test]
    async fn busy_port_recovers_without_recreating_the_relay() {
        let held = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = held.local_addr().unwrap().port();
        let monitor = Monitor::new(false, false, Outbox::unavailable());
        let (_sender, rx) = watch::channel(None);
        let server = tokio::spawn(serve(port, monitor.clone(), rx));
        timeout(Duration::from_secs(2), async {
            while monitor.failures.load(Ordering::Relaxed) == 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(monitor.mcp_port(), 0);
        drop(held);
        timeout(Duration::from_secs(3), monitor.resample.notified())
            .await
            .unwrap();
        assert_eq!(monitor.mcp_port(), port);
        assert!(probe(port).await.is_some());
        server.abort();
    }
}
