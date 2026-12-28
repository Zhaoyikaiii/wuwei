//! Optional directory names for the selected agents. Probe metadata only and
//! never open a .git file, interpret its contents or run a command.
use super::activity::Identity;
use std::{
    collections::HashMap,
    fs::{self, Metadata},
    io::ErrorKind,
    path::{Component, Path, PathBuf},
    sync::LazyLock,
};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

#[derive(Default, Clone, PartialEq, Eq)]
pub(super) struct Workspace {
    pub project: Option<String>,
    pub repo: Option<String>,
}

fn name(path: &Path) -> Option<String> {
    label(path.file_name()?.to_str()?)
}

fn label(name: &str) -> Option<String> {
    static SIMPLE: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"^[\pL\pN _.-]+$").unwrap());
    (!name.is_empty()
        && name.len() <= 96
        && !matches!(name, "." | "..")
        && name.trim() == name
        && SIMPLE.is_match(name))
    .then(|| name.to_owned())
}

fn link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

fn inspect(cwd: &Path) -> Option<Workspace> {
    if !cwd.is_absolute() || cwd.components().count() > 64 {
        return None;
    }
    // Check ancestors in order so no probe follows a symlink or junction.
    let mut dir = PathBuf::new();
    for component in cwd.components() {
        match component {
            Component::RootDir | Component::Normal(_) => {}
            #[cfg(windows)]
            Component::Prefix(p)
                if matches!(
                    p.kind(),
                    std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)
                ) => {}
            _ => return None,
        }
        dir.push(component);
        if let Component::Normal(_) = component {
            let meta = fs::symlink_metadata(&dir).ok()?;
            if !meta.is_dir() || link(&meta) {
                return None;
            }
        }
    }
    let mut workspace = Workspace {
        project: name(cwd),
        repo: None,
    };
    for path in cwd.ancestors() {
        match fs::symlink_metadata(path.join(".git")) {
            Ok(meta) if !link(&meta) && (meta.is_dir() || meta.is_file()) => {
                workspace.repo = name(path);
                break;
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            _ => break,
        }
    }
    Some(workspace)
}

pub(super) fn lookup(ids: &[Identity]) -> HashMap<Identity, Workspace> {
    let mut results = HashMap::new();
    if ids.is_empty() {
        return results;
    }
    let Ok(mut sys) = System::new() else {
        return results;
    };
    let pids: Vec<_> = ids.iter().map(|id| Pid::from_u32(id.pid)).collect();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&pids),
        true,
        ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always),
    );
    let mut inspected = HashMap::new();
    for (&id, pid) in ids.iter().zip(pids) {
        if let Some(proc) = sys.process(pid)
            && proc.start_time() == id.started_sec
            && let Some(cwd) = proc.cwd()
            && let Some(workspace) = inspected.entry(cwd).or_insert_with(|| inspect(cwd))
        {
            results.insert(id, workspace.clone());
        }
    }
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_basenames_of_project_and_nearest_repository_leave_the_directory() {
        let dir = tempfile::tempdir().unwrap();
        let outer = dir.path().canonicalize().unwrap().join("private");
        let inner = outer.join("Inner Repo");
        let cwd = inner.join("子项目-01");
        fs::create_dir_all(outer.join(".git")).unwrap();
        fs::create_dir_all(&cwd).unwrap();
        fs::write(inner.join(".git"), "gitdir: /private/content").unwrap();
        let names = inspect(&cwd).unwrap();
        assert_eq!(names.project.as_deref(), Some("子项目-01"));
        assert_eq!(names.repo.as_deref(), Some("Inner Repo"));
        // PathBuf::join normalizes .. on verbatim Windows paths. Preserve the
        // original component so inspect sees the path supplied by the process.
        let mut raw = inner.clone().into_os_string();
        let sep = std::path::MAIN_SEPARATOR;
        raw.push(format!("{sep}..{sep}Inner Repo"));
        assert!(inspect(Path::new(&raw)).is_none());
        assert!(inspect(Path::new("relative")).is_none());
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(&inner, outer.join("alias")).unwrap();
            assert!(inspect(&outer.join("alias/子项目-01")).is_none());
            symlink(outer.join(".git"), cwd.join(".git")).unwrap();
            assert!(inspect(&cwd).unwrap().repo.is_none());
        }
    }

    #[test]
    fn labels_use_unicode_letters_numbers_and_a_utf8_byte_limit() {
        for item in [
            "",
            ".",
            "..",
            " x",
            "x ",
            "x:1",
            "hello\nworld",
            "🌎",
            &"界".repeat(33),
        ] {
            // On Windows Path::new("x:1") treats x: as a drive prefix.
            assert!(label(item).is_none(), "{item:?}");
        }
        for item in ["Notes 9", "工具_7", "abc.ext", &"界".repeat(32)] {
            assert_eq!(name(Path::new(item)).as_deref(), Some(item));
        }
    }
}
