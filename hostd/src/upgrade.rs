//! Install only releases authorized by the locally provisioned Ed25519 key.
//! Upgrade connections do not register a peer or disturb the control socket.
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::{SinkExt, StreamExt};
use ring::{digest, signature};
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio::time::timeout;
use tokio_tungstenite::{
    Connector, connect_async_tls_with_config,
    tungstenite::{
        Message,
        client::IntoClientRequest,
        http::{HeaderValue, header::AUTHORIZATION},
        protocol::WebSocketConfig,
    },
};

const VERSION: &str = env!("CARGO_PKG_VERSION");
const MAX: u64 = 128 << 20;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(clap::Args)]
pub struct Options {
    /// Check the signed target without installing it.
    #[arg(long)]
    check: bool,
}

#[derive(Deserialize, Serialize, Debug)]
#[serde(deny_unknown_fields)]
struct Release {
    version: String,
    file: String,
    size: u64,
    sha256: String,
    signature: String,
}

#[derive(Deserialize)]
struct Offer {
    version: u8,
    #[serde(rename = "type")]
    kind: String,
    data: Release,
}

fn platform(os: &str, arch: &str) -> Result<&'static str> {
    match (os, arch) {
        ("macos", "aarch64") => Ok("wuwei-hostd-darwin-arm64"),
        ("macos", "x86_64") => Ok("wuwei-hostd-darwin-x86_64"),
        ("linux", "x86_64") => Ok("wuwei-hostd-linux-x86_64"),
        ("linux", "aarch64") => Ok("wuwei-hostd-linux-aarch64"),
        ("windows", "x86_64") => Ok("wuwei-hostd-windows-x86_64.exe"),
        _ => Err("unsupported hostd platform"),
    }
}

impl Release {
    fn verify(&self, key: &[u8], file: &str) -> Result<std::cmp::Ordering> {
        if self.file != file
            || !(1..=MAX).contains(&self.size)
            || self.sha256.len() != 64
            || !self.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("invalid hostd platform or metadata");
        }
        let target = Version::parse(&self.version).map_err(|_| "invalid release version")?;
        let msg = format!(
            "wuwei-hostd-v1\n{}\n{}\n{}\n{}\n",
            self.version, self.file, self.size, self.sha256
        );
        let sig = STANDARD
            .decode(&self.signature)
            .map_err(|_| "invalid release signature")?;
        signature::UnparsedPublicKey::new(&signature::ED25519, key)
            .verify(msg.as_bytes(), &sig)
            .map_err(|_| "untrusted release signature")?;
        Ok(target.cmp_precedence(&Version::parse(VERSION).expect("Cargo version")))
    }
}

pub(crate) fn key_ready() -> bool {
    env::current_exe().is_ok_and(|p| public_key(&p).is_ok())
}

fn public_key(exe: &Path) -> Result<Vec<u8>> {
    let text = fs::read_to_string(exe.with_file_name("wuwei-hostd.pub"))
        .map_err(|_| "install wuwei-hostd.pub beside the executable")?;
    STANDARD
        .decode(text.trim())
        .ok()
        .filter(|k| k.len() == 32)
        .ok_or("invalid release public key")
}

pub(crate) struct Updater {
    url: String,
    auth: HeaderValue,
    tls: Option<Connector>,
    exe: PathBuf,
    pub(crate) installed: AtomicBool,
}

impl Updater {
    pub(crate) fn new(url: &str, auth: HeaderValue, tls: Option<Connector>) -> Result<Self> {
        let exe = env::current_exe().map_err(|_| "cannot locate hostd")?;
        Ok(Self {
            url: crate::ws_client::server_url(url)
                .map_err(|_| "upgrade requires WSS or loopback")?,
            auth,
            tls,
            exe,
            installed: AtomicBool::new(false),
        })
    }

    pub(crate) fn ready(&self) -> bool {
        public_key(&self.exe).is_ok()
    }

    pub(crate) async fn install(
        &self,
        expected: Option<(&str, &str)>,
        check: bool,
        progress: impl FnMut(u64),
    ) -> Result<String> {
        timeout(
            Duration::from_secs(150),
            self.transfer(expected, check, progress),
        )
        .await
        .map_err(|_| "hostd download timed out")?
    }

    async fn transfer(
        &self,
        expected: Option<(&str, &str)>,
        check: bool,
        mut progress: impl FnMut(u64),
    ) -> Result<String> {
        let key = public_key(&self.exe)?;
        let platform = platform(env::consts::OS, env::consts::ARCH)?;
        let mut req = self
            .url
            .as_str()
            .into_client_request()
            .map_err(|_| "invalid upgrade endpoint")?;
        req.headers_mut().insert(AUTHORIZATION, self.auth.clone());
        let config = WebSocketConfig::default()
            .max_frame_size(Some(1 << 20))
            .max_message_size(Some(1 << 20));
        let (mut socket, _) =
            connect_async_tls_with_config(req, Some(config), true, self.tls.clone())
                .await
                .map_err(|_| "cannot open upgrade socket")?;
        let hello = json!({"version":1,"type":"upgrade","os":env::consts::OS,"arch":env::consts::ARCH,"hostd_version":VERSION,"params":{"check":check}});
        socket
            .send(Message::Text(hello.to_string().into()))
            .await
            .map_err(|_| "cannot request release")?;
        let Some(Ok(Message::Text(raw))) = socket.next().await else {
            return Err("no release available");
        };
        let offer = serde_json::from_str::<Offer>(&raw)
            .map_err(|_| "no signed release for target and platform")?;
        if offer.version != 1 || offer.kind != "release" {
            return Err("bad release response");
        }
        let r = offer.data;
        let order = r.verify(&key, platform)?;
        if let Some((v, sha)) = expected
            && (v != r.version || sha != r.sha256)
        {
            return Err("release changed; refresh and retry");
        }
        if order.is_lt() {
            return Err("hostd downgrade refused");
        }
        if check || order.is_eq() {
            if expected.is_some() {
                return Err("hostd already current");
            }
            return Ok(r.version);
        }
        let dir = self
            .exe
            .parent()
            .ok_or("cannot locate installation directory")?;
        let _lock = lock(&self.exe)?;
        if self
            .exe
            .with_file_name(RECEIPT)
            .try_exists()
            .map_err(|_| "cannot check pending update")?
        {
            return Err("another update is awaiting startup confirmation");
        }
        let temp = tempfile::Builder::new()
            .prefix(".hostd-update-")
            .suffix(env::consts::EXE_SUFFIX)
            .tempfile_in(dir)
            .map_err(|_| "hostd directory is not writable")?;
        let (file, path) = temp.into_parts();
        let mut file = tokio::fs::File::from_std(file);
        let mut hash = digest::Context::new(&digest::SHA256);
        let mut left = r.size;
        let mut reported = 0;
        use tokio::io::AsyncWriteExt;
        while left > 0 {
            let Some(Ok(Message::Binary(bytes))) = socket.next().await else {
                return Err("incomplete hostd download");
            };
            if bytes.is_empty() || bytes.len() as u64 > left {
                return Err("invalid hostd chunk");
            }
            left -= bytes.len() as u64;
            hash.update(&bytes);
            file.write_all(&bytes)
                .await
                .map_err(|_| "cannot write hostd update")?;
            let percent = 100 * (r.size - left) / r.size;
            if percent >= reported + 5 || left == 0 {
                reported = percent;
                progress(percent);
            }
        }
        if digest_hex(hash.finish()) != r.sha256 {
            return Err("hostd checksum mismatch");
        }
        file.flush()
            .await
            .map_err(|_| "cannot flush hostd update")?;
        file.sync_all()
            .await
            .map_err(|_| "cannot sync hostd update")?;
        drop(file.into_std().await);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700))
                .map_err(|_| "cannot set hostd permissions")?;
        }
        if !is_version(&path, &r.version).await {
            return Err("new hostd failed its version check");
        }
        if !is_version(&self.exe, VERSION).await {
            return Err("installation changed; restart the connector");
        }
        prepare(&self.exe, &r)?;
        if let Err(e) = replace(path, &self.exe) {
            // A failed Windows rename may have left the active path empty.
            // Keep the recovery record in that case.
            if self.exe.is_file() {
                finish(&self.exe)?;
            }
            return Err(e);
        }
        self.installed.store(true, Ordering::Release);
        Ok(r.version)
    }
}

fn digest_hex(hash: digest::Digest) -> String {
    hash.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

const RECEIPT: &str = ".wuwei-hostd-pending.json";
const PREVIOUS: &str = ".wuwei-hostd-previous";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pending {
    release: Release,
    previous_sha256: String,
}

pub(crate) struct Trial {
    pub version: String,
    pub sha256: String,
    previous: String,
    _lock: fs::File,
}

pub(crate) fn pending(exe: &Path) -> bool {
    exe.with_file_name(RECEIPT).is_file()
}

fn read_pending(exe: &Path) -> Result<Pending> {
    let receipt = exe.with_file_name(RECEIPT);
    let meta = fs::symlink_metadata(&receipt).map_err(|_| "missing update record")?;
    if !meta.is_file() || meta.len() > 4096 {
        return Err("invalid update record");
    }
    let data = fs::read(receipt).map_err(|_| "cannot read update record")?;
    serde_json::from_slice(&data).map_err(|_| "invalid update record")
}

// The backup and recovery record are durable before replacing the live path.
// No path from a manifest or receipt is used as a filesystem destination.
fn prepare(exe: &Path, release: &Release) -> Result<()> {
    let dir = exe.parent().ok_or("missing installation directory")?;
    let previous = exe.with_file_name(PREVIOUS);
    let backup = snapshot(exe)?;
    let previous_sha256 = checksum(&backup)?;
    backup
        .persist(previous)
        .map_err(|_| "cannot store previous hostd")?;
    let record = serde_json::json!({"release":release,"previous_sha256":previous_sha256});
    let mut tmp =
        tempfile::NamedTempFile::new_in(dir).map_err(|_| "cannot create update record")?;
    serde_json::to_writer(&mut tmp, &record).map_err(|_| "cannot write update record")?;
    tmp.as_file()
        .sync_all()
        .map_err(|_| "cannot sync update record")?;
    tmp.persist_noclobber(exe.with_file_name(RECEIPT))
        .map_err(|_| "cannot save update record")?;
    Ok(())
}

pub(crate) fn snapshot(path: &Path) -> Result<tempfile::TempPath> {
    let mut file = fs::File::open(path).map_err(|_| "cannot open hostd image")?;
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("invalid installation")?)
        .map_err(|_| "cannot create hostd snapshot")?;
    std::io::copy(&mut file, &mut tmp).map_err(|_| "cannot copy hostd image")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tmp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o700))
            .map_err(|_| "cannot set image permissions")?;
    }
    tmp.as_file()
        .sync_all()
        .map_err(|_| "cannot sync hostd image")?;
    Ok(tmp.into_temp_path())
}

fn checksum(path: &Path) -> Result<String> {
    let meta = fs::symlink_metadata(path).map_err(|_| "missing hostd image")?;
    if !meta.is_file() || !(1..=MAX).contains(&meta.len()) {
        return Err("invalid hostd image");
    }
    let mut f = fs::File::open(path).map_err(|_| "cannot read hostd image")?;
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut buf = [0u8; 65536];
    loop {
        let n = std::io::Read::read(&mut f, &mut buf).map_err(|_| "cannot hash hostd image")?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(digest_hex(hash.finish()))
}

fn finish(exe: &Path) -> Result<()> {
    fs::remove_file(exe.with_file_name(RECEIPT)).map_err(|_| "cannot clear update record")?;
    let _ = fs::remove_file(exe.with_file_name(PREVIOUS));
    Ok(())
}

impl Trial {
    pub fn open(exe: &Path) -> Result<Option<Self>> {
        if !exe
            .with_file_name(RECEIPT)
            .try_exists()
            .map_err(|_| "cannot check update record")?
        {
            return Ok(None);
        }
        let guard = lock(exe)?;
        let p = read_pending(exe)?;
        p.release.verify(
            &public_key(exe)?,
            platform(env::consts::OS, env::consts::ARCH)?,
        )?;
        if checksum(&exe.with_file_name(PREVIOUS))? != p.previous_sha256 {
            return Err("previous hostd checksum mismatch");
        }
        Ok(Some(Self {
            version: p.release.version,
            sha256: p.release.sha256,
            previous: p.previous_sha256,
            _lock: guard,
        }))
    }
    pub fn matches(&self, exe: &Path) -> bool {
        checksum(exe).is_ok_and(|d| d == self.sha256)
    }
    pub fn commit(self, exe: &Path) -> Result<()> {
        finish(exe)
    }
    pub fn rollback(self, exe: &Path) -> Result<String> {
        let tmp = snapshot(&exe.with_file_name(PREVIOUS))?;
        if checksum(&tmp)? != self.previous {
            return Err("previous hostd changed");
        }
        if exe.exists() {
            replace(tmp, exe)?;
        } else {
            tmp.persist_noclobber(exe)
                .map_err(|_| "cannot restore missing hostd")?;
        }
        finish(exe)?;
        Ok(self.sha256)
    }
}

pub(crate) async fn watch_install(exe: &Path) {
    let receipt = exe.with_file_name(RECEIPT);
    loop {
        tokio::time::sleep(Duration::from_secs(3)).await;
        if !receipt.is_file() {
            continue;
        }
        let Ok(Some(restart)) = tokio::task::spawn_blocking({
            let exe = exe.to_owned();
            move || verified_install(&exe)
        })
        .await
        else {
            continue;
        };
        if restart {
            return;
        }
        // Only the supervisor may commit or roll back an update.
    }
}

fn verified_install(exe: &Path) -> Option<bool> {
    let r = read_pending(exe).ok()?.release;
    let order = r
        .verify(
            &public_key(exe).ok()?,
            platform(env::consts::OS, env::consts::ARCH).ok()?,
        )
        .ok()?;
    if !order.is_gt() {
        return Some(false);
    }
    (checksum(exe).ok()? == r.sha256).then_some(true)
}

fn lock(exe: &Path) -> Result<fs::File> {
    let f = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(exe.with_file_name(".wuwei-hostd-upgrade.lock"))
        .map_err(|_| "cannot lock hostd installation")?;
    f.try_lock()
        .map_err(|_| "another hostd upgrade is running")?;
    Ok(f)
}

async fn is_version(path: &Path, version: &str) -> bool {
    let mut cmd = tokio::process::Command::new(path);
    cmd.arg("--version")
        .env_remove("WUWEI_HOSTD_TOKEN")
        .env_remove("WUWEI_HOSTD_HC_DISPATCH")
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    matches!(timeout(Duration::from_secs(10),cmd.output()).await,Ok(Ok(out)) if out.status.success() && String::from_utf8_lossy(&out.stdout).trim()==format!("wuwei-hostd {version}"))
}

#[cfg(not(windows))]
pub(crate) fn replace(path: tempfile::TempPath, exe: &Path) -> Result<()> {
    path.persist(exe).map_err(|_| "cannot replace hostd")
}

#[cfg(windows)]
pub(crate) fn replace(path: tempfile::TempPath, exe: &Path) -> Result<()> {
    if !exe.exists() {
        return path
            .persist_noclobber(exe)
            .map_err(|_| "cannot install hostd");
    }
    // Windows permits renaming a running image, but not overwriting it.
    let old = exe.with_file_name(format!(".hostd-retired-{}.exe", uuid::Uuid::new_v4()));
    fs::rename(exe, &old).map_err(|_| "cannot move running hostd")?;
    if path.persist_noclobber(exe).is_err() {
        fs::rename(&old, exe).map_err(|_| "could not restore original hostd")?;
        return Err("cannot install hostd");
    }
    let _ = fs::remove_file(&old);
    Ok(())
}

pub async fn run(opts: Options) -> std::result::Result<(), String> {
    let settings = crate::service::options()?;
    let updater = Updater::new(
        &settings.server,
        settings.authorization()?,
        settings.connector()?,
    )?;
    let version = updater.install(None, opts.check, |_| {}).await?;
    if opts.check || version == VERSION {
        println!(
            "hostd {VERSION} -> {version} ({})",
            if version == VERSION {
                "current"
            } else {
                "available"
            }
        );
    } else {
        println!(
            "Installed hostd {version}. Awaiting a healthy connection on the next supervised start."
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::KeyPair;

    #[test]
    fn cli_reload_requires_a_signed_receipt_for_the_installed_image() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("wuwei-hostd");
        let path = dir.path().join(RECEIPT);
        let key = signature::Ed25519KeyPair::from_seed_unchecked(&[7u8; 32]).unwrap();
        fs::write(
            dir.path().join("wuwei-hostd.pub"),
            STANDARD.encode(key.public_key()),
        )
        .unwrap();
        let file = platform(env::consts::OS, env::consts::ARCH).unwrap();
        let image = b"release contents";
        fs::write(&exe, image).unwrap();
        let sha = digest_hex(digest::digest(&digest::SHA256, image));
        let size = image.len() as u64;
        let msg = format!("wuwei-hostd-v1\n99.0.0\n{file}\n{size}\n{sha}\n");
        let mut r = Release {
            file: file.into(),
            version: "99.0.0".into(),
            size,
            sha256: sha,
            signature: STANDARD.encode(key.sign(msg.as_bytes())),
        };
        fs::write(
            &path,
            serde_json::to_vec(&json!({"release":r,"previous_sha256":"unused"})).unwrap(),
        )
        .unwrap();
        assert_eq!(verified_install(&exe), Some(true));
        fs::write(&exe, vec![1; image.len()]).unwrap();
        assert_eq!(verified_install(&exe), None);
        fs::write(&exe, image).unwrap();
        r.version = "99.0.1".into();
        fs::write(
            path,
            serde_json::to_vec(&json!({"release":r,"previous_sha256":"unused"})).unwrap(),
        )
        .unwrap();
        assert_eq!(verified_install(&exe), None);
    }
}

#[cfg(test)]
mod recovery {
    use super::*;
    use ring::signature::KeyPair;

    // Simulate a signed trial without touching a real installation.
    fn installation(previous: &[u8], candidate: &[u8]) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("wuwei-hostd");
        let key = signature::Ed25519KeyPair::from_seed_unchecked(&[11; 32]).unwrap();
        fs::write(
            dir.path().join("wuwei-hostd.pub"),
            STANDARD.encode(key.public_key()),
        )
        .unwrap();
        let file = platform(env::consts::OS, env::consts::ARCH).unwrap();
        let size = candidate.len() as u64;
        let sha256 = digest_hex(digest::digest(&digest::SHA256, candidate));
        let msg = format!("wuwei-hostd-v1\n99.0.0\n{file}\n{size}\n{sha256}\n");
        let release = Release {
            version: "99.0.0".into(),
            file: file.into(),
            size,
            sha256,
            signature: STANDARD.encode(key.sign(msg.as_bytes())),
        };
        fs::write(&exe, previous).unwrap();
        prepare(&exe, &release).unwrap();
        fs::write(&exe, candidate).unwrap();
        (dir, exe)
    }

    #[test]
    fn missing_or_damaged_candidate_can_be_recovered_after_reboot() {
        for missing in [false, true] {
            let (_dir, exe) = installation(b"good", b"candidate");
            if missing {
                fs::remove_file(&exe).unwrap();
            } else {
                fs::write(&exe, b"truncated").unwrap();
            }
            let trial = Trial::open(&exe).unwrap().unwrap();
            assert!(!trial.matches(&exe));
            assert!(lock(&exe).is_err());
            trial.rollback(&exe).unwrap();
            assert_eq!(fs::read(&exe).unwrap(), b"good");
            assert!(Trial::open(&exe).unwrap().is_none());
        }
    }

    #[test]
    fn rollback_refuses_a_changed_backup() {
        let (_dir, exe) = installation(b"good", b"candidate");
        let trial = Trial::open(&exe).unwrap().unwrap();
        fs::write(exe.with_file_name(PREVIOUS), b"tampered").unwrap();
        assert!(trial.rollback(&exe).is_err());
        assert_eq!(fs::read(&exe).unwrap(), b"candidate");
        assert!(Trial::open(&exe).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn hung_worker_is_stopped_and_previous_image_restarted() {
        use std::os::unix::fs::PermissionsExt;
        let good = b"#!/bin/sh\nexit 17\n";
        let (_dir, exe) = installation(good, b"#!/bin/sh\nexec /bin/sleep 30\n");
        fs::set_permissions(&exe, fs::Permissions::from_mode(0o700)).unwrap();
        let mut worker = crate::supervisor::launch(&exe, false, Duration::from_millis(150))
            .await
            .unwrap();
        assert_eq!(worker.wait().await.unwrap().code(), Some(17));
        assert_eq!(fs::read(&exe).unwrap(), good);
        assert!(!pending(&exe));
    }
}
