use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, fs, path::PathBuf, time::Duration};
use tokio::{sync::Semaphore, task, time::timeout};

const INVALID: &str = "invalid directory query";
const UNAVAILABLE: &str = "directory unavailable";
const LIMIT: usize = 32;
static SLOTS: Semaphore = Semaphore::const_new(4);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    dir: String,
    prefix: String,
}

// Complete a single directory, without running a shell or reading files.
pub(crate) async fn suggest(params: Value) -> Result<Value, &'static str> {
    let q: Query = serde_json::from_value(params).map_err(|_| INVALID)?;
    let slot = SLOTS.try_acquire().map_err(|_| UNAVAILABLE)?;
    timeout(
        Duration::from_secs(3),
        task::spawn_blocking(move || {
            let _slot = slot;
            list(q)
        }),
    )
    .await
    .map_err(|_| UNAVAILABLE)?
    .map_err(|_| UNAVAILABLE)?
}

fn directory(dir: &str) -> Result<PathBuf, &'static str> {
    if dir.is_empty() || dir.len() > 4096 || dir.chars().any(char::is_control) {
        return Err(INVALID);
    }
    let path = PathBuf::from(dir);
    let path = if let Ok(rest) = path.strip_prefix("~") {
        env::home_dir().ok_or(UNAVAILABLE)?.join(rest)
    } else {
        path
    };
    if !path.is_absolute() {
        return Err(INVALID);
    }
    #[cfg(windows)]
    {
        // Do not contact a network share or open a Windows device on a keystroke.
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        {
            return Err(INVALID);
        }
    }
    Ok(path)
}

fn list(q: Query) -> Result<Value, &'static str> {
    let dir = directory(&q.dir)?;
    let prefix = q.prefix.to_lowercase();
    if prefix.len() > 1024
        || prefix
            .chars()
            .any(|c| c.is_control() || std::path::is_separator(c))
    {
        return Err(INVALID);
    }
    let mut names = Vec::new();
    let mut more = false;
    for (i, entry) in fs::read_dir(&dir).map_err(|_| UNAVAILABLE)?.enumerate() {
        if i == 8192 {
            more = true;
            break;
        }
        let Ok(entry) = entry else { continue };
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if (name.starts_with('.') && !prefix.starts_with('.'))
            || name.chars().any(char::is_control)
            || !name.to_lowercase().starts_with(&prefix)
            || !entry.file_type().is_ok_and(|kind| kind.is_dir())
        {
            continue;
        }
        names.push(name);
    }
    names.sort_by_cached_key(|s| s.to_lowercase());
    more |= names.len() > LIMIT;
    names.truncate(LIMIT);
    Ok(json!({"dir":dir.to_str().ok_or(UNAVAILABLE)?,"names":names,"more":more}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn lists_only_child_directories() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir(root.join("My Project")).unwrap();
        fs::create_dir(root.join("目录")).unwrap();
        fs::create_dir(root.join(".hidden")).unwrap();
        fs::write(root.join("my file"), b"private").unwrap();
        let result = suggest(json!({"dir":root,"prefix":""})).await.unwrap();
        assert_eq!(result["names"], json!(["My Project", "目录"]));
        let result = suggest(json!({"dir":root,"prefix":"my "})).await.unwrap();
        assert_eq!(result["names"], json!(["My Project"]));
        let result = suggest(json!({"dir":root,"prefix":"."})).await.unwrap();
        assert_eq!(result["names"], json!([".hidden"]));
        for n in 0..40 {
            fs::create_dir(root.join(format!("demo{n}"))).unwrap();
        }
        let result = suggest(json!({"dir":root,"prefix":"demo"})).await.unwrap();
        assert_eq!(result["names"].as_array().unwrap().len(), LIMIT);
        assert_eq!(result["more"], true);
        assert!(suggest(json!({"dir":root,"prefix":"a/b"})).await.is_err());
        assert!(
            suggest(json!({"dir":"relative","prefix":""}))
                .await
                .is_err()
        );
        assert_eq!(directory("~").unwrap(), env::home_dir().unwrap());
    }

    #[cfg(windows)]
    #[test]
    fn no_network_or_device_paths() {
        assert!(directory(r"C:\Users\dev").is_ok());
        assert!(directory(r"\\host\dir").is_err());
        assert!(directory(r"\\?\C:\Users").is_err());
    }
}
