//! The service manager starts this process. Only its direct WS child is
//! restarted or killed. Terminal holders and Herdr have their own lifetimes.
use crate::{
    service::{Event, Journal, Monitor},
    upgrade::{self, Trial},
};
use std::{
    env, fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, Command},
    time::{sleep, timeout},
};

pub const RESTART: i32 = 75;
const GUARD_DIR: &str = ".wuwei-hostd-supervisor";
const STARTUP: Duration = Duration::from_secs(35);
static TRIAL: AtomicBool = AtomicBool::new(false);
static COMMITTED: AtomicBool = AtomicBool::new(false);

pub(crate) fn guard_path(exe: &Path) -> Result<PathBuf, String> {
    let name = exe.file_name().ok_or("invalid hostd filename")?;
    Ok(exe.with_file_name(GUARD_DIR).join(name))
}

// The service can still boot the supervisor if the new image cannot run,
// even if the machine was rebooted halfway through the replacement.
pub(crate) fn install(exe: &Path) -> Result<PathBuf, String> {
    let guard = guard_path(exe)?;
    let dir = guard.parent().ok_or("invalid supervisor path")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
        return Err("invalid supervisor directory".into());
    }
    upgrade::replace(upgrade::snapshot(exe)?, &guard)?;
    Ok(guard)
}

pub(crate) fn uninstall(exe: &Path) -> Result<(), String> {
    let guard = guard_path(exe)?;
    if guard.is_file() {
        fs::remove_file(&guard).map_err(|e| e.to_string())?;
        let _ = fs::remove_dir(guard.parent().unwrap());
    }
    Ok(())
}

// This pipe is held exclusively by the supervisor. An unexpected parent
// exit must release the MCP listener before a replacement worker starts.
pub fn watch_parent(trial: bool) {
    TRIAL.store(trial, Ordering::Release);
    std::thread::spawn(|| {
        let mut pipe = std::io::stdin().lock();
        let mut byte = [0u8; 1];
        if pipe.read_exact(&mut byte).is_ok() && byte == [1] {
            COMMITTED.store(true, Ordering::Release);
            let _ = pipe.read_exact(&mut byte);
        }
        std::process::exit(1);
    });
}

// The first authenticated ping follows MCP bind, Herdr startup and WS
// welcome. Do not send the first pong until the parent commits the update.
pub(crate) async fn confirm(monitor: &std::sync::Arc<Monitor>) -> Result<(), ()> {
    if !TRIAL.load(Ordering::Acquire) {
        return Ok(());
    }
    // Collection can run degraded. A replacement must still pass the original
    // healthy startup checks before the previous executable can be removed.
    if !monitor.hook_ready()
        || !monitor.outbox.available()
        || monitor.bound_port() == 0
        || !monitor.health(true).await.herdr
    {
        return Err(());
    }
    writeln!(std::io::stdout().lock(), "{}", env!("CARGO_PKG_VERSION")).map_err(|_| ())?;
    timeout(Duration::from_secs(5), async {
        while !COMMITTED.load(Ordering::Acquire) {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .map_err(|_| ())?;
    TRIAL.store(false, Ordering::Release);
    monitor.journal.record(Event::UpdateConfirmed);
    #[cfg(windows)]
    crate::service::refresh_task(monitor);
    Ok(())
}

pub(crate) struct Worker {
    child: Child,
    pipe: ChildStdin,
}

impl Worker {
    fn start(
        exe: &Path,
        managed: bool,
        trial: bool,
        rolled_back: Option<&str>,
    ) -> Result<Self, String> {
        let mut command = Command::new(exe);
        command
            .arg("service-worker")
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .env_remove("WUWEI_HOSTD_HC_DISPATCH");
        if !managed {
            command.arg("--foreground");
        }
        if trial {
            command.arg("--trial").stdout(Stdio::piped());
        }
        if let Some(digest) = rolled_back {
            command.arg("--rolled-back").arg(digest);
        }
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command
            .spawn()
            .map_err(|e| format!("start hostd worker: {e}"))?;
        let pipe = child.stdin.take().ok_or("missing supervisor pipe")?;
        Ok(Self { child, pipe })
    }

    async fn ready(&mut self, version: &str, deadline: Duration) -> bool {
        let Some(mut output) = self.child.stdout.take() else {
            return false;
        };
        let expected = format!("{version}\n");
        let mut report = vec![0; expected.len()];
        matches!(
            timeout(deadline, output.read_exact(&mut report)).await,
            Ok(Ok(_))
        ) && report == expected.as_bytes()
            && matches!(self.child.try_wait(), Ok(None))
    }

    pub(crate) async fn wait(&mut self) -> std::io::Result<std::process::ExitStatus> {
        self.child.wait().await
    }

    async fn stop(mut self) -> Result<(), String> {
        if self.child.try_wait().map_err(|e| e.to_string())?.is_none() {
            self.child.kill().await.map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

pub(crate) async fn launch(
    exe: &Path,
    managed: bool,
    deadline: Duration,
) -> Result<Worker, String> {
    let Some(trial) = Trial::open(exe)? else {
        return Worker::start(exe, managed, false, None);
    };
    if trial.matches(exe)
        && let Ok(mut worker) = Worker::start(exe, managed, true, None)
    {
        if worker.ready(&trial.version, deadline).await {
            trial.commit(exe)?;
            worker
                .pipe
                .write_all(&[1])
                .await
                .map_err(|e| e.to_string())?;
            return Ok(worker);
        }
        worker.stop().await?;
    }
    let digest = trial.rollback(exe)?;
    Journal::new(managed).record(Event::RolledBack);
    eprintln!("hostd startup failed, restored the last working version");
    Worker::start(exe, managed, false, Some(&digest))
}

async fn supervise(exe: &Path, managed: bool) -> Result<i32, String> {
    loop {
        let mut worker = launch(exe, managed, STARTUP).await?;
        let status = worker.wait().await.map_err(|e| e.to_string())?;
        if status.code() == Some(RESTART) {
            continue;
        }
        if !managed && !upgrade::pending(exe) {
            return Ok(status.code().unwrap_or(1));
        }
        sleep(Duration::from_secs(3)).await;
    }
}

pub fn run(managed: bool) -> Result<i32, String> {
    let mut exe = env::current_exe().map_err(|e| e.to_string())?;
    if managed && let Some(parent) = exe.parent().filter(|p| p.ends_with(GUARD_DIR)) {
        exe = parent.with_file_name(exe.file_name().ok_or("invalid worker path")?);
    }
    let _lock = crate::service::supervisor_lock()?;
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?
        .block_on(supervise(&exe, managed))
}
