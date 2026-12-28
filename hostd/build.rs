use std::{env, path::PathBuf, process::Command};

// Package the Windows task entry point inside the signed hostd release so
// install, ZIP downloads and WS upgrades all provision exactly the same file.
fn build_windows_task() -> Result<(), Box<dyn std::error::Error>> {
    let source = "windows/task.rs";
    println!("cargo:rerun-if-changed={source}");
    let out = PathBuf::from(env::var("OUT_DIR")?).join("wuwei-hostd-task.exe");
    let mut rustc = Command::new(env::var_os("RUSTC").ok_or("missing rustc")?);
    rustc
        .args([
            "--edition=2024",
            "--crate-name=wuwei_hostd_task",
            "-Copt-level=s",
            "-Cpanic=abort",
            "-Cstrip=symbols",
            "--target",
        ])
        .arg(env::var("TARGET")?);
    if let Some(linker) = env::var_os("RUSTC_LINKER") {
        rustc
            .arg("-C")
            .arg(format!("linker={}", linker.to_string_lossy()));
    }
    if let Some(flags) = env::var_os("CARGO_ENCODED_RUSTFLAGS") {
        rustc.args(
            flags
                .to_str()
                .ok_or("invalid rustflags")?
                .split('\x1f')
                .filter(|a| !a.is_empty()),
        );
    }
    if !rustc.arg(source).arg("-o").arg(out).status()?.success() {
        return Err("could not build Windows task entry point".into());
    }
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if env::var("CARGO_CFG_TARGET_OS")? == "windows" {
        build_windows_task()?;
    }
    let protoc = protoc_bin_vendored::protoc_bin_path()?;
    // SAFETY: build scripts run single-threaded before invoking protoc.
    unsafe {
        std::env::set_var("PROTOC", protoc);
    }

    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?);
    let proto_root = manifest_dir.join("../proto");
    let proto_file = proto_root.join("wuwei/host/v2/host.proto");

    println!("cargo:rerun-if-changed={}", proto_file.display());

    tonic_prost_build::configure()
        .build_server(true)
        .build_client(true)
        .compile_protos(&[proto_file], &[proto_root])?;

    Ok(())
}
