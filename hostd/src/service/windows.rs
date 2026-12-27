use super::*;

pub(super) const NAME: &str = "Task Scheduler";

// The supervisor stays outside the image being replaced. PowerShell 5.1
// needs a process handle before WaitForExit for ExitCode to be reliable.
const TASK: &str = r#"
$ErrorActionPreference='Stop'
$name='Wuwei Hostd WS'
$exe=$env:WUWEI_SERVICE_EXE
$task=Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue
$op=$env:WUWEI_SERVICE_ACTION
if($op -eq 'status') { if($task.State -eq 'Running'){'running'}; exit 0 }
if($task -and $op -ne 'start') {
    Stop-ScheduledTask -InputObject $task
    for($i=0;$i -lt 50;$i++) {
        if((Get-ScheduledTask -TaskName $name -TaskPath '\').State -ne 'Running'){break}
        Start-Sleep -Milliseconds 100
    }
    # Only the connector started by this installation, never a Herdr worker.
    Get-CimInstance Win32_Process -Filter "Name='wuwei-hostd.exe'" | Where-Object {
        $_.ExecutablePath -eq $exe -and $_.CommandLine -match '^(?:"[^"]+"|\S+)\s+service-run\s*$'
    } | ForEach-Object { Stop-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
}
if($op -eq 'stop'){exit 0}
if($op -eq 'uninstall'){
    if($task){Unregister-ScheduledTask -InputObject $task -Confirm:$false}
    exit 0
}
if($op -eq 'install'){
    $runner=@'
$ErrorActionPreference='Stop'
do {
    $proc=Start-Process -FilePath $exe -ArgumentList 'service-run' -WindowStyle Hidden -PassThru
    $null=$proc.Handle
    $proc.WaitForExit()
    $rc=$proc.ExitCode
    $proc.Dispose()
    if($rc -eq 75) {
        Get-ChildItem -LiteralPath (Split-Path -Parent $exe) -Filter '.hostd-retired-*.exe' -File -Force | Where-Object { $_.Name -match '^\.hostd-retired-[0-9a-f-]{36}\.exe$' } | Remove-Item -ErrorAction SilentlyContinue
    }
} while($rc -eq 75)
exit $rc
'@
    $runner='$exe='''+$exe.Replace("'","''")+"';"+$runner
    $arg='-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($runner))
    $act=New-ScheduledTaskAction -Execute "$PSHOME\powershell.exe" -Argument $arg -WorkingDirectory $env:USERPROFILE
    $user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
    $trigger=New-ScheduledTaskTrigger -AtLogOn -User $user
    $principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $settings=New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    $null=Register-ScheduledTask -TaskName $name -Action $act -Trigger $trigger -Principal $principal -Settings $settings -Force
}
Start-ScheduledTask -TaskPath '\' -TaskName $name
"#;

fn task(action: &str, exe: &Path) -> Result<String, String> {
    let mut cmd = Command::new("powershell.exe");
    cmd.env("WUWEI_SERVICE_EXE", exe)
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
pub(super) fn install(exe: &Path) -> Result<(), String> {
    task("install", exe).map(|_| ())
}
pub(super) fn control(action: &str) -> Result<(), String> {
    task(action, &env::current_exe().map_err(|e| e.to_string())?).map(|_| ())
}
pub(super) fn running() -> Result<bool, String> {
    Ok(task("status", &env::current_exe().map_err(|e| e.to_string())?)? == "running")
}
pub(super) fn uninstall() -> Result<(), String> {
    control("uninstall")
}
