use super::*;

pub(super) const NAME: &str = "systemd --user";
const UNIT: &str = "wuwei-hostd.service";

fn unit() -> Result<PathBuf, String> {
    let base = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::home_dir().map(|p| p.join(".config")))
        .ok_or("missing user config directory")?;
    Ok(base.join("systemd/user").join(UNIT))
}

fn ctl() -> Command {
    let mut cmd = Command::new("systemctl");
    cmd.arg("--user");
    cmd
}

pub(super) fn install(exe: &Path) -> Result<(), String> {
    let exe = exe
        .to_str()
        .filter(|s| !s.chars().any(char::is_control))
        .ok_or("invalid executable path")?
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('%', "%%");
    let body = format!(
        r#"[Unit]
Description=Wuwei hostd WS client
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h
Environment="PATH=%h/.local/bin:%h/.cargo/bin:%h/go/bin:%h/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
ExecStart=:"{exe}" service-run
Restart=always
RestartSec=5
UMask=0077

[Install]
WantedBy=default.target
"#
    );
    write(&unit()?, body.as_bytes())?;
    command(ctl().arg("daemon-reload"))?;
    command(ctl().args(["enable", UNIT]))?;
    control("restart")
}

pub(super) fn control(action: &str) -> Result<(), String> {
    command(ctl().args([action, UNIT]))?;
    Ok(())
}

pub(super) fn running() -> Result<bool, String> {
    Ok(command(ctl().args(["show", "-p", "ActiveState", "--value", UNIT]))? == "active")
}

pub(super) fn uninstall() -> Result<(), String> {
    let path = unit()?;
    if path.exists() {
        command(ctl().args(["disable", "--now", UNIT]))?;
        fs::remove_file(path).map_err(|e| e.to_string())?;
        command(ctl().arg("daemon-reload"))?;
    }
    Ok(())
}
