//! Per-socket event delivery. Control requests and replies never enter this queue.
use super::{Body, EVENT_V2};
use crate::outbox::{Outbox, Pending};
use futures_util::future::BoxFuture;
use serde_json::{Value, json};
use tokio::time::{Duration, Instant, sleep, sleep_until};

const RETRY: Duration = Duration::from_secs(5);

pub(super) struct Delivery<'a> {
    outbox: &'a Outbox,
    reliable: bool,
    next: BoxFuture<'a, Pending>,
    sent: Option<(Pending, Instant)>,
}

impl<'a> Delivery<'a> {
    pub(super) fn new(outbox: &'a Outbox, capabilities: &[String]) -> Self {
        Self {
            outbox,
            reliable: capabilities.iter().any(|c| c == EVENT_V2),
            next: Box::pin(outbox.next()),
            sent: None,
        }
    }

    // Keep both the database future and the retry deadline across select! polls.
    // A busy disk never holds up heartbeats, stream traffic or cancellation.
    pub(super) async fn message(&mut self) -> Body {
        let pending = if let Some((item, retry_at)) = &mut self.sent {
            sleep_until(*retry_at).await;
            *retry_at = Instant::now() + RETRY;
            item
        } else {
            let item = (&mut self.next).await;
            &self.sent.insert((item, Instant::now() + RETRY)).0
        };
        if self.reliable {
            Body::Event {
                method: EVENT_V2.into(),
                data: json!({"stream":pending.stream, "seq":pending.seq, "event":pending.data}),
            }
        } else {
            Body::Event {
                method: "host.event".into(),
                data: Value::String(pending.data.clone()),
            }
        }
    }

    pub(super) fn acknowledge(&mut self, stream: &str, seq: u64) {
        if self.reliable
            && let Some((item, _)) = &self.sent
            && item.stream == stream
            && item.seq == seq
        {
            self.commit();
        }
    }

    // Older servers have no receipt. Treat only a completed socket write as
    // best-effort delivery. Never acknowledge v2 on the strength of a write.
    pub(super) fn written(&mut self) {
        if !self.reliable {
            self.commit();
        }
    }

    fn commit(&mut self) {
        let Some((item, _)) = self.sent.take() else {
            return;
        };
        let outbox = self.outbox;
        self.next = Box::pin(async move {
            if outbox.ack(&item.stream, item.seq).await.is_err() {
                sleep(RETRY).await;
            }
            outbox.next().await
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{events::EventBus, proto::pb};
    use tokio::time::timeout;

    fn queue() -> (tempfile::TempDir, Outbox) {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Outbox::open(dir.path(), &"a".repeat(26)).unwrap();
        let bus = EventBus::with_outbox(outbox.clone());
        for terminal in ["t1", "t2"] {
            bus.publish_hook(
                "machine",
                pb::ReportHookEventRequest {
                    agent_id: terminal.into(),
                    hook_name: "PreToolUse".into(),
                    ..Default::default()
                },
            );
        }
        (dir, outbox)
    }

    #[tokio::test]
    async fn only_exact_receipt_advances_the_queue() {
        let (_dir, outbox) = queue();
        let mut delivery = Delivery::new(&outbox, &[EVENT_V2.into()]);
        let first = timeout(RETRY, delivery.message()).await.unwrap();
        let Body::Event { method, data } = &first else {
            panic!()
        };
        assert_eq!(method, EVENT_V2);
        let stream = data["stream"].as_str().unwrap();
        let seq = data["seq"].as_u64().unwrap();
        delivery.written();
        delivery.acknowledge("other", seq);
        delivery.acknowledge(stream, seq + 1);
        assert!(
            timeout(Duration::from_millis(10), delivery.message())
                .await
                .is_err()
        );
        delivery.sent.as_mut().unwrap().1 = Instant::now();
        assert_eq!(delivery.message().await, first);
        delivery.acknowledge(stream, seq);
        delivery.acknowledge(stream, seq);
        let Body::Event { data: next, .. } = timeout(RETRY, delivery.message()).await.unwrap()
        else {
            panic!()
        };
        assert_eq!(next["stream"], stream);
        assert_eq!(next["seq"], seq + 1);
        assert_eq!(outbox.stats()["pending"], 1);
    }

    #[tokio::test]
    async fn legacy_confirm_only_after_completed_write() {
        let (_dir, outbox) = queue();
        let mut failed = Delivery::new(&outbox, &[]);
        let first = timeout(RETRY, failed.message()).await.unwrap();
        assert!(
            matches!(&first, Body::Event { method, data: Value::String(_) } if method == "host.event")
        );
        drop(failed);
        let mut retry = Delivery::new(&outbox, &[]);
        assert_eq!(timeout(RETRY, retry.message()).await.unwrap(), first);
        retry.written();
        assert_ne!(timeout(RETRY, retry.message()).await.unwrap(), first);
        assert_eq!(outbox.stats()["pending"], 1);
    }
}
