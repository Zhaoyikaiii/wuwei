use super::*;
use std::os::windows::process::CommandExt;

pub(super) const NAME: &str = "Task Scheduler";
const CREATE_NO_WINDOW: u32 = 0x08000000;
const LAUNCHER: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/wuwei-hostd-task.exe"));

// PowerShell manages registration only. The scheduled action is a native
// GUI-subsystem executable with no shell, window or command-line arguments.
const TASK: &str = r#"
$ErrorActionPreference='Stop'
$name='Wuwei Hostd WS'
$exe=$env:WUWEI_SERVICE_EXE
$guard=$env:WUWEI_SERVICE_GUARD
$launcher=$env:WUWEI_SERVICE_LAUNCHER
$task=Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue
$op=$env:WUWEI_SERVICE_ACTION
if($op -eq 'status') { if($task.State -eq 'Running'){'running'}; exit 0 }
if($op -in @('install','refresh')){
    $act=New-ScheduledTaskAction -Execute $launcher -WorkingDirectory $env:USERPROFILE
}
if($op -eq 'refresh'){
    # A confirmed update can change its own action for the next launch.
    # Never register, stop, or start a task from inside the running worker.
    $me=[Security.Principal.WindowsIdentity]::GetCurrent()
    if(!$task -or $task.Actions.Count -ne 1 -or $task.Principal.RunLevel -ne 'Limited' -or
        $task.Principal.UserId -notin @($me.Name,$me.User.Value,$env:USERNAME)){throw 'Unexpected task owner'}
    $old=$task.Actions[0]
    if($old.Execute -eq $launcher -and !$old.Arguments){exit 0}
    $ours=$old.Execute -in @($exe,$guard) -and $old.Arguments -eq 'service-run'
    if($old.Execute -eq "$PSHOME\powershell.exe" -and $old.Arguments -match ' -EncodedCommand (\S+)$'){
        $script=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1]))
        $prefix='$exe='''+$exe.Replace("'","''")+"';"
        $ours=$script.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) -and $script.Contains("'service-run'")
    }
    if(!$ours){throw 'Unexpected task action'}
    $null=Set-ScheduledTask -TaskPath '\' -TaskName $name -Action $act
    $check=Get-ScheduledTask -TaskPath '\' -TaskName $name
    if($check.Actions.Count -ne 1 -or $check.Actions[0].Execute -ne $launcher -or $check.Actions[0].Arguments){throw 'Task verification failed'}
    exit 0
}
if($task -and $op -ne 'start') {
    Stop-ScheduledTask -InputObject $task
    for($i=0;$i -lt 50;$i++) {
        if((Get-ScheduledTask -TaskName $name -TaskPath '\').State -ne 'Running'){break}
        Start-Sleep -Milliseconds 100
    }
    # Only this installation's supervisor, never a Herdr worker.
    Get-CimInstance Win32_Process -Filter "Name='wuwei-hostd.exe'" | Where-Object {
        $_.ExecutablePath -in @($exe,$guard) -and $_.CommandLine -match '^(?:"[^"]+"|\S+)\s+service-run\s*$'
    } | ForEach-Object { Stop-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
}
if($op -eq 'stop'){exit 0}
if($op -eq 'uninstall'){
    if($task){Unregister-ScheduledTask -InputObject $task -Confirm:$false}
    exit 0
}
if($op -eq 'install'){
    $user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
    $trigger=New-ScheduledTaskTrigger -AtLogOn -User $user
    $principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $settings=New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    $null=Register-ScheduledTask -TaskName $name -Action $act -Trigger $trigger -Principal $principal -Settings $settings -Force
}
Start-ScheduledTask -TaskPath '\' -TaskName $name
"#;

fn task(action: &str, guard: &Path) -> Result<String, String> {
    let powershell = PathBuf::from(env::var_os("SystemRoot").ok_or("missing SystemRoot")?)
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut cmd = Command::new(powershell);
    cmd.creation_flags(CREATE_NO_WINDOW)
        .env(
            "WUWEI_SERVICE_EXE",
            env::current_exe().map_err(|e| e.to_string())?,
        )
        .env("WUWEI_SERVICE_GUARD", guard)
        .env("WUWEI_SERVICE_LAUNCHER", guard.with_extension("task.exe"))
        .env("WUWEI_SERVICE_ACTION", action);
    use base64::{Engine, engine::general_purpose::STANDARD};
    let bytes: Vec<u8> = TASK.encode_utf16().flat_map(u16::to_le_bytes).collect();
    command(cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        &STANDARD.encode(bytes),
    ]))
}

fn prepare_launcher(guard: &Path) -> Result<(), String> {
    let dir = guard.parent().ok_or("invalid supervisor path")?;
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir())
        || !fs::symlink_metadata(guard).is_ok_and(|m| m.is_file())
    {
        return Err("invalid supervisor".into());
    }
    let launcher = guard.with_extension("task.exe");
    let installed = fs::symlink_metadata(&launcher)
        .is_ok_and(|m| m.is_file() && m.len() == LAUNCHER.len() as u64)
        && fs::read(&launcher).is_ok_and(|bytes| bytes == LAUNCHER);
    if !installed {
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        tmp.write_all(LAUNCHER)
            .and_then(|_| tmp.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        crate::upgrade::replace(tmp.into_temp_path(), &launcher)?;
    }
    // Exercise the installed GUI entry and its exact sibling without starting
    // a second service or touching the existing registration on failure.
    if !Command::new(launcher)
        .arg("--check")
        .status()
        .is_ok_and(|s| s.success())
    {
        return Err("Windows background launcher check failed".into());
    }
    Ok(())
}

pub(super) fn install(guard: &Path) -> Result<(), String> {
    prepare_launcher(guard)?;
    task("install", guard).map(|_| ())
}

fn current_guard() -> Result<PathBuf, String> {
    crate::supervisor::guard_path(&env::current_exe().map_err(|e| e.to_string())?)
}

pub(super) fn refresh() -> Result<(), String> {
    let guard = current_guard()?;
    if !guard.try_exists().map_err(|e| e.to_string())? {
        crate::supervisor::install(&env::current_exe().map_err(|e| e.to_string())?)?;
    }
    prepare_launcher(&guard)?;
    task("refresh", &guard).map(|_| ())
}
pub(super) fn control(action: &str) -> Result<(), String> {
    task(action, &current_guard()?).map(|_| ())
}
pub(super) fn running() -> Result<bool, String> {
    Ok(task("status", &current_guard()?)? == "running")
}
pub(super) fn uninstall() -> Result<(), String> {
    control("uninstall")?;
    let launcher = current_guard()?.with_extension("task.exe");
    if launcher.is_file() {
        fs::remove_file(launcher).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scheduled_entry_is_a_gui_binary_and_does_not_accept_arbitrary_commands() {
        let pe = u32::from_le_bytes(LAUNCHER[60..64].try_into().unwrap()) as usize;
        assert_eq!(&LAUNCHER[pe..pe + 4], b"PE\0\0");
        // PE signature + IMAGE_FILE_HEADER + offset of OptionalHeader.Subsystem.
        let offset = pe + 4 + 20 + 68;
        assert_eq!(&LAUNCHER[offset..offset + 2], &2u16.to_le_bytes());
        let tmp = tempfile::tempdir().unwrap();
        let guard =
            crate::supervisor::guard_path(&tmp.path().join("hostd with spaces.exe")).unwrap();
        fs::create_dir(guard.parent().unwrap()).unwrap();
        let launcher = guard.with_extension("task.exe");
        fs::write(&launcher, LAUNCHER).unwrap();
        let status = Command::new(&launcher).arg("other").status().unwrap();
        assert_eq!(status.code(), Some(2));
        // No sibling means no viable task. Never fall back to PATH.
        assert!(
            !Command::new(launcher)
                .arg("--check")
                .status()
                .unwrap()
                .success()
        );
    }
}
