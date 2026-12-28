//! One prompt on this user's CLI. The hub selects a provider and model, never
//! a shell, credentials, directory, environment or arbitrary command line.
use super::Reply;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    provider: String,
    model: String,
    prompt: String,
    rules: String,
}

fn arguments(provider: &str, model: &str) -> Result<Vec<String>, &'static str> {
    let mut args = Vec::new();
    if !model.is_empty() {
        if model.len() > 128
            || !model.as_bytes()[0].is_ascii_alphanumeric()
            || !model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._:@/+-".contains(&b))
        {
            return Err("invalid model");
        }
        args.extend(["--model".to_string(), model.to_string()]);
    }
    let flags: &[&str] = match provider {
        "codex" => &["exec", "--skip-git-repo-check", "--color", "never", "-"],
        "claude" => &["--print"],
        "gemini" => &["--prompt", "Follow the request provided on stdin."],
        "agy" => &["--disable-slash-commands"],
        _ => return Err("unsupported bot provider"),
    };
    args.extend(flags.iter().map(|s| s.to_string()));
    Ok(args)
}

pub(super) async fn run(value: Value) -> Reply {
    let r: Request = serde_json::from_value(value).map_err(|_| "invalid bot request")?;
    let args = arguments(&r.provider, &r.model)?;
    let dir = tempfile::tempdir().map_err(|_| "cannot create bot directory")?;
    let mut cmd = if r.rules.is_empty() {
        Command::new(&r.provider)
    } else {
        let mut launch =
            Command::new(std::env::current_exe().map_err(|_| "missing hostd executable")?);
        launch
            .args(["launch", "--agent", &r.provider, "--"])
            .env("WUWEI_CLI_MODE", "standalone")
            .env("WUWEI_CLI_RULES", r.rules);
        launch
    };
    cmd.args(args).current_dir(dir.path());
    communicate(cmd, r.prompt).await
}

async fn communicate(mut cmd: Command, prompt: String) -> Reply {
    cmd.env_remove("WUWEI_HOSTD_TOKEN")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    timeout(Duration::from_secs(600), async {
        let mut child = cmd
            .spawn()
            .map_err(|_| "cannot start agent on selected machine")?;
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let mut buf = Vec::new();
        const MAX: u64 = 2 << 20;
        let write = async move { stdin.write_all(prompt.as_bytes()).await };
        let read = async { stdout.take(MAX + 1).read_to_end(&mut buf).await };
        tokio::try_join!(write, read).map_err(|_| "agent pipe failed")?;
        if buf.len() > MAX as usize {
            return Err("agent reply too large");
        }
        if !child.wait().await.is_ok_and(|s| s.success()) {
            return Err("agent failed on selected machine, check its login and model");
        }
        let text = String::from_utf8(buf).map_err(|_| "invalid agent output")?;
        Ok(json!({"text": text.trim()}))
    })
    .await
    .map_err(|_| "bot timed out")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[tokio::test]
    async fn passes_multiline_prompt_over_stdin_and_waits_for_eof() {
        let prompt = "check status\n中文 **Markdown**\n".repeat(4096);
        let output = communicate(Command::new("/bin/cat"), prompt.clone())
            .await
            .unwrap();
        assert_eq!(output["text"], prompt.trim());
    }

    #[test]
    fn fixed_cli_and_model() {
        let args = arguments("codex", "x/y-1").unwrap();
        assert_eq!(&args[..3], ["--model", "x/y-1", "exec"]);
        assert_eq!(args.last().unwrap(), "-");
        assert_eq!(arguments("claude", "").unwrap(), ["--print"]);
        assert!(arguments("sh", "").is_err());
        assert!(arguments("agy", "--foo").is_err());
        assert!(arguments("gemini", "a b").is_err());
    }
}
