#![cfg(all(target_os = "macos", feature = "embedded-herdr"))]

use std::{
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

// Exercise the actual re-exec path. Calling cli::main in a unit test would
// skip the wuwei-hostd entry point and miss double platform initialization.
#[test]
fn embedded_holder_binds_its_socket() {
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let socket = dir.path().join("test.holder.sock");
    // After re-exec the holder has its own macOS privacy identity. Loading
    // directly from an external checkout can block in dyld before main.
    let exe = dir.path().join("wuwei-hostd");
    std::fs::copy(env!("CARGO_BIN_EXE_wuwei-hostd"), &exe).unwrap();
    let mut holder = Command::new(exe)
        .current_dir(dir.path())
        .arg("hold")
        .arg("--socket")
        .arg(&socket)
        .env_clear()
        .env("HOME", dir.path())
        .env("HC_SOCKET", dir.path().join("test.sock"))
        .env("XDG_STATE_HOME", dir.path())
        .env("XDG_CONFIG_HOME", dir.path())
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    while !socket.exists() && Instant::now() < deadline {
        if holder.try_wait().unwrap().is_some() {
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    let ready = socket.exists();
    let _ = holder.kill();
    let _ = holder.wait();
    assert!(
        ready,
        "embedded Herdr holder did not bind its isolated socket"
    );
}
