//! Read-only model catalog discovery on this machine's installed CLIs.
//! Never sends prompts, vault data or credentials; reads only local model metadata.
use super::Reply;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    env,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

const MAX_OUTPUT: u64 = 2 << 20;
const MAX_CACHE_FILE: u64 = 8 << 20;
const CLI_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    provider: String,
    #[serde(default)]
    refresh: bool,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
struct ModelChoice {
    id: String,
    name: String,
}

pub(super) async fn run(value: Value) -> Reply {
    let req: Request = serde_json::from_value(value).map_err(|_| "invalid model request")?;
    match req.provider.as_str() {
        "codex" => codex_models(req.refresh).await,
        "agy" => agy_models().await,
        _ => Err("unsupported model provider"),
    }
}

async fn codex_models(refresh: bool) -> Reply {
    if !refresh && let Some(models) = read_codex_cache() {
        return Ok(json!({"models": models, "source": "codex_cache"}));
    }
    let raw = run_cli("codex", &["debug", "models"]).await?;
    let models = parse_codex_models(&raw).ok_or("no codex models found")?;
    Ok(json!({"models": models, "source": "cli"}))
}

async fn agy_models() -> Reply {
    let raw = run_cli("agy", &["models"]).await?;
    let models = parse_agy_models(&raw).ok_or("no agy models found")?;
    Ok(json!({"models": models, "source": "cli"}))
}

async fn run_cli(program: &str, args: &[&str]) -> Result<String, &'static str> {
    let bin = which::which(program).map_err(|_| "agent CLI not found on this machine")?;
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .env_remove("WUWEI_HOSTD_TOKEN")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    timeout(CLI_TIMEOUT, async {
        let mut child = cmd.spawn().map_err(|_| "cannot start agent CLI")?;
        let stdout = child.stdout.take().ok_or("missing agent stdout")?;
        let mut buf = Vec::new();
        stdout
            .take(MAX_OUTPUT + 1)
            .read_to_end(&mut buf)
            .await
            .map_err(|_| "failed reading agent model output")?;
        if buf.len() > MAX_OUTPUT as usize {
            return Err("agent model output too large");
        }
        if !child.wait().await.is_ok_and(|s| s.success()) {
            return Err("agent model command failed");
        }
        String::from_utf8(buf).map_err(|_| "invalid agent model output")
    })
    .await
    .map_err(|_| "agent model command timed out")?
}

fn codex_cache_path() -> Option<PathBuf> {
    let dir = env::var_os("CODEX_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            let home = env::var_os("HOME")
                .or_else(|| env::var_os("USERPROFILE"))
                .filter(|v| !v.is_empty())?;
            Some(PathBuf::from(home).join(".codex"))
        })?;
    let path = dir.join("models_cache.json");
    path.is_absolute().then_some(path)
}

fn read_codex_cache() -> Option<Vec<ModelChoice>> {
    read_codex_cache_at(&codex_cache_path()?)
}

fn read_codex_cache_at(path: &Path) -> Option<Vec<ModelChoice>> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.file_type().is_file() || meta.len() == 0 || meta.len() > MAX_CACHE_FILE {
        return None;
    }
    let raw = std::fs::read_to_string(path).ok()?;
    parse_codex_models(&raw)
}

fn valid_model_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:@/+-".contains(&b))
}

#[derive(Deserialize)]
struct CodexCatalog {
    #[serde(default)]
    models: Vec<CodexModel>,
}

#[derive(Deserialize)]
struct CodexModel {
    #[serde(default)]
    slug: String,
    #[serde(default)]
    display_name: String,
    #[serde(default)]
    visibility: String,
}

fn parse_codex_models(raw: &str) -> Option<Vec<ModelChoice>> {
    let trimmed = raw.trim();
    let start = trimmed.find('{')?;
    let catalog: CodexCatalog = serde_json::from_str(&trimmed[start..]).ok()?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in catalog.models {
        if item.visibility.trim().eq_ignore_ascii_case("hide") {
            continue;
        }
        let id = item.slug.trim();
        if !valid_model_id(id) || !seen.insert(id.to_string()) {
            continue;
        }
        let display = item.display_name.trim();
        let name = if display.is_empty() { id } else { display };
        out.push(ModelChoice {
            id: id.to_string(),
            name: name.to_string(),
        });
    }
    (!out.is_empty()).then_some(out)
}

fn parse_agy_models(raw: &str) -> Option<Vec<ModelChoice>> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim_end_matches('\r');
        if trimmed.trim().is_empty() {
            continue;
        }
        let Some((left, right)) = trimmed.split_once('\t') else {
            continue;
        };
        let id = left.trim();
        if !valid_model_id(id) || !seen.insert(id.to_string()) {
            continue;
        }
        let display = right.trim();
        let name = if display.is_empty() { id } else { display };
        out.push(ModelChoice {
            id: id.to_string(),
            name: name.to_string(),
        });
    }
    (!out.is_empty()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_codex_models_and_skips_hidden() {
        let raw = r#"{"models":[
            {"slug":"gpt-6.3-astra","display_name":"GPT-6.3-Astra","visibility":"list"},
            {"slug":"secret-hidden","display_name":"Hidden","visibility":"hide"},
            {"slug":"gpt-6.3-astra","display_name":"Duplicate","visibility":"list"},
            {"slug":"bad id","display_name":"Bad","visibility":"list"}
        ]}"#;
        let list = parse_codex_models(raw).unwrap();
        assert_eq!(
            list,
            vec![ModelChoice {
                id: "gpt-6.3-astra".into(),
                name: "GPT-6.3-Astra".into(),
            }]
        );
    }

    #[test]
    fn parses_agy_tab_separated_models() {
        let raw = "Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\r\ngemini-4-neon-high\tDup\nclaude-sonnet\t\n";
        let list = parse_agy_models(raw).unwrap();
        assert_eq!(
            list,
            vec![
                ModelChoice {
                    id: "gemini-4-neon-high".into(),
                    name: "Gemini Neon (High)".into(),
                },
                ModelChoice {
                    id: "claude-sonnet".into(),
                    name: "claude-sonnet".into(),
                },
            ]
        );
    }

    #[test]
    fn reads_codex_cache_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("models_cache.json");
        std::fs::write(
            &file,
            r#"{"models":[{"slug":"gpt-6.3-astra","display_name":"GPT-6.3-Astra","visibility":"list"}]}"#,
        )
        .unwrap();
        let list = read_codex_cache_at(&file).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "gpt-6.3-astra");
    }

    #[tokio::test]
    async fn rejects_unsupported_provider() {
        let err = run(json!({"provider": "claude"})).await.unwrap_err();
        assert_eq!(err, "unsupported model provider");
    }
}
