//! Terminal holders outlive this process. Keep their authenticated Hook endpoint
//! independent of the MCP port, even when the foreground port is ephemeral.
use crate::{
    events::{EventBus, start_collector_hook_server},
    service::{self, Event, Monitor},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, io::ErrorKind, path::Path, sync::atomic::Ordering};
use tokio::{task::JoinHandle, time::sleep};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Hook {
    port: u16,
    token: String,
}

impl Hook {
    fn url(&self) -> String {
        format!("http://127.0.0.1:{}/hook", self.port)
    }

    pub(super) fn inject(&self, env: &mut Value) {
        env["WUWEI_HOSTD_HOOK_URL"] = json!(self.url());
        env["WUWEI_HOSTD_HOOK_TOKEN"] = json!(self.token);
    }

    fn read(path: &Path) -> Result<Option<Self>, String> {
        let meta = match fs::symlink_metadata(path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("cannot access Hook settings".into()),
        };
        if !meta.is_file() || meta.len() > 512 {
            return Err("invalid Hook settings file".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.mode() & 0o077 != 0 || meta.nlink() != 1 {
                return Err("unprotected Hook settings".into());
            }
        }
        let data = fs::read(path).map_err(|_| "cannot read Hook settings")?;
        let hook: Hook = serde_json::from_slice(&data).map_err(|_| "invalid Hook settings")?;
        if hook.port == 0
            || hook.token.len() != 32
            || !hook.token.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err("invalid Hook settings".into());
        }
        Ok(Some(hook))
    }
}

// Opt-in for locally launched terminals without an injected environment.
// Never derive the destination from hook payloads or export the WS credential.
pub fn collector_hook() -> Result<(String, String), String> {
    let opts = service::options()?;
    opts.authorization()?;
    let path = service::dir()?.join(format!("hostd-hook-{}.json", opts.device_id));
    let hook = Hook::read(&path)?.ok_or("start the hostd collector first")?;
    Ok((hook.url(), hook.token))
}

async fn bind(path: &Path, name: &str, bus: &EventBus) -> Result<(Hook, JoinHandle<()>), String> {
    let mut hook = Hook::read(path)?.unwrap_or_else(|| Hook {
        port: 0,
        token: uuid::Uuid::new_v4().simple().to_string(),
    });
    let (addr, task) = start_collector_hook_server(
        ([127, 0, 0, 1], hook.port).into(),
        name.to_owned(),
        bus.clone(),
        hook.token.clone(),
    )
    .await?;
    if hook.port == 0 {
        hook.port = addr.port();
        if let Err(e) = service::write(path, &serde_json::to_vec(&hook).unwrap()) {
            task.abort();
            return Err(e);
        }
    }
    Ok((hook, task))
}

pub(super) async fn serve(path: &Path, name: &str, bus: &EventBus, monitor: &Monitor) {
    let mut attempt = 0;
    loop {
        // Never pass the secret to newly launched terminals until we own the
        // address. If the saved port is busy, retry it without rotating secrets.
        if let Ok((hook, task)) = bind(path, name, bus).await {
            monitor.set_hook(Some(hook));
            attempt = 0;
            let _ = task.await;
            monitor.set_hook(None);
        }
        if attempt == 0 {
            monitor.journal.record(Event::HookUnavailable);
            eprintln!("hostd Hook listener unavailable, retrying");
        }
        monitor.failures.fetch_add(1, Ordering::Relaxed);
        sleep(super::backoff(attempt)).await;
        attempt = attempt.saturating_add(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::outbox::Outbox;

    #[tokio::test]
    async fn credentials_survive_rebind_and_port_conflicts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("hook.json");
        let bus = EventBus::with_outbox(Outbox::unavailable());
        let (hook, task) = bind(&path, "test", &bus).await.unwrap();
        let mut env = json!({});
        hook.inject(&mut env);
        assert_ne!(hook.port, 0);
        assert!(
            !env["WUWEI_HOSTD_HOOK_URL"]
                .as_str()
                .unwrap()
                .contains(&hook.token)
        );
        assert!(bind(&path, "test", &bus).await.is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
        }
        task.abort();
        let _ = task.await;
        let (next, task) = bind(&path, "test", &bus).await.unwrap();
        assert_eq!(hook.port, next.port);
        assert_eq!(hook.token, next.token);
        task.abort();
    }
}
