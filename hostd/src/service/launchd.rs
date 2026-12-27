use super::*;

pub(super) const NAME: &str = "launchd";
const LABEL: &str = "io.github.zhaoyikaiii.wuwei.hostd";

fn plist() -> Result<PathBuf, String> {
    Ok(env::home_dir()
        .ok_or("missing home directory")?
        .join("Library/LaunchAgents")
        .join(format!("{LABEL}.plist")))
}

fn domain() -> Result<String, String> {
    Ok(format!(
        "gui/{}",
        command(Command::new("/usr/bin/id").arg("-u"))?
    ))
}

fn xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub(super) fn install(exe: &Path) -> Result<(), String> {
    let home = env::home_dir().ok_or("missing home directory")?;
    let home = xml(home.to_str().ok_or("invalid home directory")?);
    let exe = xml(exe.to_str().ok_or("invalid executable path")?);
    let shell = xml(&env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into()));
    let path = format!(
        "{home}/.local/bin:{home}/.local/share/mise/shims:{home}/.cargo/bin:{home}/go/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    );
    let body = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>{LABEL}</string>
<key>ProgramArguments</key><array><string>{exe}</string><string>service-run</string></array>
<key>WorkingDirectory</key><string>{home}</string>
<key>EnvironmentVariables</key><dict>
<key>HOME</key><string>{home}</string><key>SHELL</key><string>{shell}</string>
<key>PATH</key><string>{path}</string>
</dict>
<key>KeepAlive</key><true/><key>RunAtLoad</key><true/>
<key>ThrottleInterval</key><integer>5</integer>
</dict></plist>
"#
    );
    write(&plist()?, body.as_bytes())?;
    control("restart")
}

fn launch() -> Command {
    Command::new("/bin/launchctl")
}

pub(super) fn control(action: &str) -> Result<(), String> {
    let domain = domain()?;
    let label = format!("{domain}/{LABEL}");
    let loaded = launch()
        .args(["print", &label])
        .output()
        .map_err(|e| e.to_string())?
        .status
        .success();
    if loaded && action != "start" {
        command(launch().args(["bootout", &label]))?;
    }
    if action != "stop" && (!loaded || action == "restart") {
        command(launch().args(["bootstrap", &domain]).arg(plist()?))?;
    }
    Ok(())
}

pub(super) fn running() -> Result<bool, String> {
    let label = format!("{}/{LABEL}", domain()?);
    Ok(command(launch().args(["print", &label]))
        .is_ok_and(|s| s.lines().any(|l| l.trim() == "state = running")))
}

pub(super) fn uninstall() -> Result<(), String> {
    control("stop")?;
    let path = plist()?;
    if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn escapes_path_as_plist_text() {
        assert_eq!(super::xml("a&<b> c"), "a&amp;&lt;b&gt; c");
    }
}
