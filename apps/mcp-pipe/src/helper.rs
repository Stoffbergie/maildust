mod node_runtime;

use std::env;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicI32, Ordering};

const DEFAULT_IDLE_EXIT_SECONDS: &str = "300";
const SAFE_SYSTEM_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
const SIGINT: i32 = 2;
const SIGTERM: i32 = 15;

static CHILD_PID: AtomicI32 = AtomicI32::new(0);

unsafe extern "C" {
    fn signal(sig: i32, handler: extern "C" fn(i32)) -> usize;
    fn kill(pid: i32, sig: i32) -> i32;
}

extern "C" fn forward_signal(sig: i32) {
    let pid = CHILD_PID.load(Ordering::SeqCst);
    if pid > 0 {
        unsafe {
            let _ = kill(pid, sig);
        }
    }
}

fn home_dir() -> Option<PathBuf> {
    env::var_os("HOME").filter(|v| !v.is_empty()).map(PathBuf::from)
}

fn helper_error_path() -> Option<PathBuf> {
    home_dir().map(|h| h.join(".config/maildust/helper-error.log"))
}

fn record_helper_error(message: &str) {
    eprintln!("maildust-helper: {message}");
    let Some(path) = helper_error_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut file) = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&path)
    {
        let _ = writeln!(file, "{message}");
    }
}

fn clear_helper_error() {
    if let Some(path) = helper_error_path() {
        let _ = fs::remove_file(path);
    }
}

fn bundle_resources_dir() -> Option<PathBuf> {
    let exe = env::current_exe().ok()?;
    let canonical = fs::canonicalize(&exe).unwrap_or(exe);
    let macos_dir = canonical.parent()?;
    let contents_dir = macos_dir.parent()?;
    let resources = contents_dir.join("Resources");
    if resources.is_dir() {
        Some(resources)
    } else {
        None
    }
}

fn resolve_server_entry(resources: Option<&Path>) -> Option<PathBuf> {
    #[cfg(feature = "test-overrides")]
    if let Ok(override_path) = env::var("MAILDUST_SERVER_ENTRY") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    if let Some(res) = resources {
        let bundled = res.join("server/bin.mjs");
        if bundled.is_file() {
            return Some(bundled);
        }
    }
    None
}

fn idle_exit_seconds() -> String {
    env::var("MAILDUST_IDLE_EXIT_SECONDS")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
        .unwrap_or_else(|| DEFAULT_IDLE_EXIT_SECONDS.to_string())
}

fn main() {
    clear_helper_error();
    let resources = bundle_resources_dir();
    let Some(server_entry) = resolve_server_entry(resources.as_deref()) else {
        record_helper_error("server bundle not found (expected Resources/server/bin.mjs).");
        std::process::exit(1);
    };
    let Some(runtime) = node_runtime::resolve_node_runtime(resources.as_deref()) else {
        record_helper_error(
            "Node.js 22.13+ is required in /opt/homebrew/bin/node, /usr/local/bin/node or /opt/local/bin/node (install with `brew install node`).",
        );
        std::process::exit(1);
    };

    let idle_seconds = idle_exit_seconds();
    let mut cmd = Command::new(&runtime.path);
    cmd.env_clear()
        .env("PATH", SAFE_SYSTEM_PATH)
        .env("MAILDUST_IDLE_EXIT_SECONDS", &idle_seconds)
        .arg(&server_entry)
        .args([
            "--owner",
            "helper",
            "--auto-port",
            "--idle-exit-seconds",
            &idle_seconds,
            "--exit-on-stdin-close",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit());

    for allowed_var in ["HOME", "TMPDIR", "USER", "TZ", "MAILDUST_MODE"] {
        if let Ok(val) = env::var(allowed_var) {
            cmd.env(allowed_var, val);
        }
    }

    if runtime.run_as_node {
        cmd.env("ELECTRON_RUN_AS_NODE", "1");
    }
    if let Some(home) = home_dir() {
        let cache_dir = home.join("Library/Caches/Maildust/compile-cache");
        cmd.env("NODE_COMPILE_CACHE", cache_dir);
    }

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            record_helper_error(&format!("could not start server: {err}"));
            std::process::exit(1);
        }
    };

    CHILD_PID.store(child.id() as i32, Ordering::SeqCst);
    unsafe {
        let _ = signal(SIGTERM, forward_signal);
        let _ = signal(SIGINT, forward_signal);
    }

    let _stdin_keepalive = child.stdin.take();
    let status = child.wait();
    CHILD_PID.store(0, Ordering::SeqCst);
    let code = status.ok().and_then(|s| s.code()).unwrap_or(0);
    std::process::exit(code);
}
