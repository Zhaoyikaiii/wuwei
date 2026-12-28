use clap::{Parser, Subcommand, ValueEnum};
use serde_json::{Value, json};
use std::{
    env,
    ffi::OsString,
    io::{IsTerminal, Read},
    net::SocketAddr,
    path::PathBuf,
    process::{self, Command},
    time::Duration,
};
use wuwei_hostd::{capabilities, herdr_bridge::herdr_executable, mcp_bridge, proto::pb, server};

#[derive(Parser)]
#[command(name = "wuwei-hostd", version, about = "Wuwei machine and agent host")]
struct Cli {
    #[command(subcommand)]
    command: Action,
}

#[derive(Subcommand)]
enum Action {
    #[command(flatten)]
    Service(wuwei_hostd::service::Action),
    #[command(hide = true)]
    ServiceRun,
    #[command(hide = true)]
    ServiceWorker {
        #[arg(long)]
        foreground: bool,
        #[arg(long)]
        trial: bool,
        #[arg(long)]
        rolled_back: Option<String>,
    },
    /// Connect outbound to the central Wuwei server.
    ConnectWs(wuwei_hostd::service::Setup),
    /// Verify and install the signed hostd release from the Wuwei server.
    Upgrade(wuwei_hostd::upgrade::Options),
    /// Serve the local gRPC control plane and JSON hooks.
    Daemon {
        #[arg(long, default_value = "127.0.0.1:0")]
        listen: SocketAddr,
        #[arg(long, default_value = "127.0.0.1:0")]
        hook_listen: SocketAddr,
    },
    /// Launch a CLI using the capability policy in the environment.
    Launch {
        #[arg(long,value_parser=["codex","claude","agy"])]
        agent: String,
        #[arg(long)]
        target: Option<String>,
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    /// Forward MCP stdio to the workspace endpoint.
    McpBridge,
    /// Fetch the current workspace metadata through the live grant.
    Context {
        #[arg(long, value_enum, default_value = "json")]
        format: mcp_bridge::ContextFormat,
    },
    /// Write the local capability catalog as JSON.
    Catalog {
        #[arg(long, value_enum, default_value = "all")]
        kind: Kind,
        #[arg(long)]
        root: Option<PathBuf>,
    },
    /// Forward a JSON hook from stdin, with optional field overrides.
    Hook {
        hook_name: String,
        #[arg(long)]
        endpoint: Option<String>,
        /// Use this user's paired collector without an injected terminal environment.
        #[arg(long, conflicts_with = "endpoint")]
        collector: bool,
        #[arg(long)]
        agent_id: Option<String>,
        #[arg(long)]
        agent_kind: Option<String>,
        #[arg(long)]
        tool_name: Option<String>,
        #[arg(long)]
        message: Option<String>,
    },
    /// Forward arguments to Herdr, including hc --help and hc --licenses.
    #[command(disable_help_flag = true)]
    Hc {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<OsString>,
    },
}

#[derive(Clone, Copy, ValueEnum)]
enum Kind {
    Mcp,
    Skill,
    All,
}

#[cfg(feature = "embedded-herdr")]
const HC_DISPATCH: &str = "WUWEI_HOSTD_HC_DISPATCH";

#[cfg(feature = "embedded-herdr")]
fn dispatch_herdr() {
    // cli::main performs the platform startup itself, before creating threads.
    // Calling it twice consumes macOS's holder re-exec marker on the first
    // pass and makes the second pass exec another holder indefinitely.
    if env::var_os(HC_DISPATCH).is_some() {
        // SAFETY: single-threaded startup. Do not pass this marker on to hosted programs.
        unsafe {
            env::remove_var(HC_DISPATCH);
        }
        process::exit(herdr_core::cli::main())
    }
    if matches!(
        env::args_os().nth(1).as_deref().and_then(|s| s.to_str()),
        Some(
            "serve"
                | "hold"
                | "__resume"
                | "connect"
                | "--hc-dump-login-env"
                | "--hc-launchd"
                | "--hc-install-bundle"
        )
    ) {
        process::exit(herdr_core::cli::main())
    }
}

fn hc(args: Vec<OsString>) -> Result<i32, String> {
    let mut cmd = Command::new(herdr_executable()?);
    // cli::main reads args_os itself. Re-enter without the "hc" prefix even
    // for flags that overlap with wuwei-hostd (e.g. --help).
    #[cfg(feature = "embedded-herdr")]
    cmd.env(HC_DISPATCH, "1");
    cmd.args(args);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(format!("start Herdr: {}", cmd.exec()))
    }
    #[cfg(not(unix))]
    {
        cmd.status()
            .map(|s| s.code().unwrap_or(1))
            .map_err(|e| format!("start Herdr: {e}"))
    }
}

fn hook_body() -> Result<Value, String> {
    let stdin = std::io::stdin();
    if stdin.is_terminal() {
        return Ok(json!({}));
    }
    let mut data = String::new();
    stdin
        .lock()
        .read_to_string(&mut data)
        .map_err(|e| e.to_string())?;
    if data.trim().is_empty() {
        return Ok(json!({}));
    }
    let body: Value = serde_json::from_str(&data).map_err(|e| format!("invalid hook JSON: {e}"))?;
    if !body.is_object() {
        return Err("expected a JSON object on stdin".into());
    }
    Ok(body)
}

fn hook_request(
    endpoint: Option<String>,
    injected_url: Option<String>,
    injected_token: Option<String>,
) -> Result<reqwest::RequestBuilder, String> {
    // A user-supplied --endpoint never inherits the collector credential.
    let token = injected_token.filter(|_| endpoint.is_none());
    let endpoint = endpoint
        .or(injected_url)
        .ok_or("provide --endpoint or WUWEI_HOSTD_HOOK_URL")?;
    let mut url = reqwest::Url::parse(&endpoint).map_err(|e| format!("hook endpoint: {e}"))?;
    if url.path() == "/" {
        url.set_path("/hook");
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;
    if let Some(token) = token {
        if url.scheme() != "http"
            || !matches!(url.host_str(), Some("127.0.0.1" | "[::1]"))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/hook"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("invalid local collector endpoint".into());
        }
        return Ok(client.post(url).bearer_auth(token));
    }
    Ok(client.post(url))
}

async fn run_async(cmd: Action) -> Result<(), String> {
    match cmd {
        Action::Service(action) => wuwei_hostd::service::manage(action).await,
        Action::Upgrade(opts) => wuwei_hostd::upgrade::run(opts).await,
        Action::Daemon {
            listen,
            hook_listen,
        } => server::run_daemon(listen, hook_listen).await,
        Action::McpBridge => mcp_bridge::run_stdio_bridge_from_env().await,
        Action::Context { format } => mcp_bridge::run_context_from_env(format).await,
        Action::Hook {
            hook_name,
            endpoint,
            collector,
            agent_id,
            agent_kind,
            tool_name,
            message,
        } => {
            let request = if collector {
                let (url, token) = wuwei_hostd::ws_client::collector_hook()?;
                hook_request(None, Some(url), Some(token))?
            } else {
                hook_request(
                    endpoint,
                    env::var("WUWEI_HOSTD_HOOK_URL").ok(),
                    env::var("WUWEI_HOSTD_HOOK_TOKEN").ok(),
                )?
            };
            let mut body = hook_body()?;
            let fields = body.as_object_mut().ok_or("expected a JSON object")?;
            fields.remove("hook_event_name");
            if message.is_some() {
                fields.remove("last_assistant_message");
            }
            fields.insert("hook_name".into(), hook_name.into());
            for (name, value) in [
                ("agent_id", agent_id),
                ("agent_kind", agent_kind),
                ("tool_name", tool_name),
                ("message", message),
            ] {
                if let Some(value) = value {
                    fields.insert(name.into(), value.into());
                }
            }
            if let Ok(id) = env::var("HC_TERMINAL_ID") {
                fields.entry("agent_id").or_insert(id.into());
            }
            let response = request
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("post hook: {}", e.without_url()))?;
            if !response.status().is_success() {
                return Err(format!("post hook: {}", response.status()));
            }
            Ok(())
        }
        _ => unreachable!(),
    }
}

fn run() -> Result<i32, String> {
    match Cli::parse().command {
        Action::ServiceRun => wuwei_hostd::supervisor::run(true),
        Action::ConnectWs(setup) => {
            // Resolve the pairing once. Credentials never appear on child command lines.
            tokio::runtime::Runtime::new()
                .map_err(|e| e.to_string())?
                .block_on(setup.resolve(false))?;
            wuwei_hostd::supervisor::run(false)
        }
        Action::ServiceWorker {
            foreground,
            trial,
            rolled_back,
        } => {
            wuwei_hostd::supervisor::watch_parent(trial);
            let opts = wuwei_hostd::service::options()?;
            tokio::runtime::Runtime::new()
                .map_err(|e| e.to_string())?
                .block_on(wuwei_hostd::ws_client::run(opts, !foreground, rolled_back))?;
            Ok(wuwei_hostd::supervisor::RESTART)
        }
        Action::Hc { args } => hc(args),
        Action::Launch {
            agent,
            target,
            args,
        } => capabilities::launch_agent(&agent, target.as_deref(), &args),
        Action::Catalog { kind, root } => {
            let kind = match kind {
                Kind::Mcp => pb::CapabilityKind::Mcp,
                Kind::Skill => pb::CapabilityKind::Skill,
                Kind::All => pb::CapabilityKind::All,
            };
            println!("{}", capabilities::catalog_json(kind, root.as_deref())?);
            Ok(0)
        }
        cmd => {
            tokio::runtime::Runtime::new()
                .map_err(|e| e.to_string())?
                .block_on(run_async(cmd))?;
            Ok(0)
        }
    }
}

fn main() {
    #[cfg(feature = "embedded-herdr")]
    dispatch_herdr();
    match run() {
        Ok(code) => process::exit(code),
        Err(e) => {
            eprintln!("wuwei-hostd: {e}");
            process::exit(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collector_cannot_be_redirected() {
        assert!(
            Cli::try_parse_from([
                "wuwei-hostd",
                "hook",
                "PreToolUse",
                "--collector",
                "--endpoint",
                "http://127.0.0.1:1234"
            ])
            .is_err()
        );
    }

    #[test]
    fn only_the_injected_loopback_url_receives_the_hook_token() {
        use reqwest::header::AUTHORIZATION;
        let local = Some("http://127.0.0.1:12345/".to_owned());
        let token = Some("injected".to_owned());
        let request = hook_request(None, local.clone(), token.clone())
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(request.url().path(), "/hook");
        assert_eq!(request.headers()[AUTHORIZATION], "Bearer injected");
        for endpoint in [
            "http://127.0.0.1:12345/hook",
            "https://example.invalid/hook",
        ] {
            let request = hook_request(Some(endpoint.into()), local.clone(), token.clone())
                .unwrap()
                .build()
                .unwrap();
            assert!(!request.headers().contains_key(AUTHORIZATION));
        }
        for url in [
            "http://127.0.0.1@external.invalid/hook",
            "https://example.invalid/hook",
            "http://127.0.0.1:12345/other",
            "http://localhost/hook",
        ] {
            assert!(hook_request(None, Some(url.into()), token.clone()).is_err());
        }
    }

    #[test]
    fn forwards_nested_flags() {
        let cmd = Cli::try_parse_from(["wuwei-hostd", "hc", "--help"])
            .unwrap()
            .command;
        assert!(matches!(cmd,Action::Hc{args} if args==["--help"]));
        let cmd = Cli::try_parse_from([
            "wuwei-hostd",
            "launch",
            "--agent",
            "codex",
            "--target",
            "bin",
            "--",
            "-m",
            "test",
            "--",
            "hi",
        ])
        .unwrap()
        .command;
        assert!(
            matches!(cmd,Action::Launch{args,target:Some(target),..} if target=="bin" && args==["-m","test","--","hi"])
        );
    }
}
