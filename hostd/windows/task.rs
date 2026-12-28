//! GUI-subsystem entry point for the per-user Windows scheduled task.
//! The CLI is a console executable. Task Scheduler must never launch it
//! directly, including at sign-in when no console is available to inherit.
#![windows_subsystem = "windows"]

use std::{
    env, io,
    os::windows::process::CommandExt,
    process::{self, Command, Stdio},
};

const CREATE_NO_WINDOW: u32 = 0x08000000;

fn run() -> io::Result<i32> {
    let launcher = env::current_exe()?;
    let guard = launcher.with_extension("").with_extension("exe");
    // Only start the paired supervisor next to this task executable.
    if launcher != guard.with_extension("task.exe")
        || !launcher
            .parent()
            .is_some_and(|p| p.ends_with(".wuwei-hostd-supervisor"))
    {
        return Ok(2);
    }
    let mut args = env::args_os().skip(1);
    let action = match (args.next(), args.next()) {
        (None, None) => "service-run",
        (Some(flag), None) if flag == "--check" => "--version",
        _ => return Ok(2),
    };
    let status = Command::new(guard)
        .arg(action)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;
    Ok(status.code().unwrap_or(1))
}

fn main() {
    process::exit(run().unwrap_or(1));
}
