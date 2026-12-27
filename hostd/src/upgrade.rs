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
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio::time::timeout;
use tokio_tungstenite::{
    connect_async_with_config,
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
    /// Defaults to the last connected server for this installation.
    #[arg(long)]
    server: Option<String>,
    #[arg(long)]
    token_file: Option<PathBuf>,
}

#[derive(Serialize, Deserialize)]
struct Settings {
    server: String,
    token_file: Option<PathBuf>,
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
    exe: PathBuf,
    token_file: Option<PathBuf>,
    pub(crate) installed: AtomicBool,
}

impl Updater {
    pub(crate) fn new(url: &str, auth: HeaderValue, token_file: Option<PathBuf>) -> Result<Self> {
        let exe = env::current_exe().map_err(|_| "cannot locate hostd")?;
        Ok(Self {
            url: crate::ws_client::server_url(url, false)
                .map_err(|_| "upgrade requires WSS or loopback")?,
            auth,
            exe,
            token_file,
            installed: AtomicBool::new(false),
        })
    }

    pub(crate) fn ready(&self) -> bool {
        public_key(&self.exe).is_ok()
    }

    // Keep only the URL and file name. The bearer token stays in its existing store.
    pub(crate) fn remember(&self) {
        let path = self.exe.with_file_name("wuwei-hostd.source.json");
        let settings = Settings {
            server: self.url.clone(),
            token_file: self
                .token_file
                .as_ref()
                .and_then(|p| fs::canonicalize(p).ok()),
        };
        let Ok(data) = serde_json::to_vec(&settings) else {
            return;
        };
        if fs::read(&path).is_ok_and(|prev| prev == data) {
            return;
        }
        if let Some(dir) = path.parent()
            && let Ok(mut tmp) = tempfile::NamedTempFile::new_in(dir)
            && tmp.write_all(&data).is_ok()
        {
            let _ = tmp.persist(path);
        }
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
        let (mut socket, _) = connect_async_with_config(req, Some(config), true)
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
        replace(path, &self.exe)?;
        self.installed.store(true, Ordering::Release);
        if expected.is_none() {
            // A separate CLI invocation cannot signal a service by PID safely.
            // Publish only the signed metadata so the connector can verify it.
            if let Ok(mut tmp) = tempfile::NamedTempFile::new_in(dir)
                && serde_json::to_writer(&mut tmp, &r).is_ok()
                && tmp.persist(self.exe.with_file_name(RECEIPT)).is_ok()
            {
                return Ok(r.version);
            }
            eprintln!("Restart connect-ws manually: could not notify the connector.");
        }
        Ok(r.version)
    }
}

fn digest_hex(hash: digest::Digest) -> String {
    hash.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

const RECEIPT: &str = ".wuwei-hostd-installed.json";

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
        let _ = fs::remove_file(&receipt);
    }
}

fn verified_install(exe: &Path) -> Option<bool> {
    let path = exe.with_file_name(RECEIPT);
    if fs::symlink_metadata(&path).ok()?.len() > 4096 {
        return None;
    }
    let r: Release = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    let order = r
        .verify(
            &public_key(exe).ok()?,
            platform(env::consts::OS, env::consts::ARCH).ok()?,
        )
        .ok()?;
    if !order.is_gt() {
        return Some(false);
    }
    let mut file = fs::File::open(exe).ok()?;
    if file.metadata().ok()?.len() != r.size {
        return None;
    }
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut buf = [0u8; 65536];
    loop {
        let n = std::io::Read::read(&mut file, &mut buf).ok()?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    (digest_hex(hash.finish()) == r.sha256).then_some(true)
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
fn replace(path: tempfile::TempPath, exe: &Path) -> Result<()> {
    path.persist(exe).map_err(|_| "cannot replace hostd")
}

#[cfg(windows)]
fn replace(path: tempfile::TempPath, exe: &Path) -> Result<()> {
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
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    let settings = if let Some(server) = opts.server {
        Settings {
            server,
            token_file: opts.token_file,
        }
    } else {
        let mut s: Settings = fs::read(exe.with_file_name("wuwei-hostd.source.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .ok_or("provide --server and --token-file or run connect-ws first")?;
        if opts.token_file.is_some() {
            s.token_file = opts.token_file
        }
        s
    };
    let auth = crate::ws_client::authorization(settings.token_file.as_deref()).await?;
    let updater = Updater::new(&settings.server, auth, settings.token_file)?;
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
            "Installed hostd {version}. Running connect-ws services check for signed updates every 3s."
        );
    }
    Ok(())
}

// Called only after the old Tokio runtime has dropped its listeners and child pipes.
pub fn restart(path: &Path) -> std::result::Result<i32, String> {
    let mut cmd = Command::new(path);
    cmd.args(env::args_os().skip(1));
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(format!("restart hostd: {}", cmd.exec()))
    }
    #[cfg(windows)]
    {
        cmd.spawn().map_err(|e| format!("restart hostd: {e}"))?;
        Ok(0)
    }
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
        fs::write(&path, serde_json::to_vec(&r).unwrap()).unwrap();
        assert_eq!(verified_install(&exe), Some(true));
        fs::write(&exe, vec![1; image.len()]).unwrap();
        assert_eq!(verified_install(&exe), None);
        fs::write(&exe, image).unwrap();
        r.version = "99.0.1".into();
        fs::write(path, serde_json::to_vec(&r).unwrap()).unwrap();
        assert_eq!(verified_install(&exe), None);
    }
}
