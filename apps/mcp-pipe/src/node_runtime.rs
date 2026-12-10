#[cfg(feature = "test-overrides")]
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub(crate) struct NodeRuntime {
    pub(crate) path: PathBuf,
    #[allow(dead_code)]
    pub(crate) version: Option<String>,
    pub(crate) run_as_node: bool,
}

fn is_executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path)
            .map(|meta| meta.is_file() && (meta.permissions().mode() & 0o111) != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// Parses `vMAJOR.MINOR.PATCH` and checks Node >= 22.13 (required for unflagged `node:sqlite`).
fn read_supported_node_version(node: &Path) -> Option<String> {
    let output = Command::new(node)
        .env_clear()
        .arg("-v")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let trimmed = raw.trim_start_matches('v');
    let mut parts = trimmed.split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    if major > 22 || (major == 22 && minor >= 13) {
        Some(raw)
    } else {
        None
    }
}

#[cfg(feature = "test-overrides")]
fn find_in_path(binary: &str) -> Vec<PathBuf> {
    let mut results = Vec::new();
    let Some(path_var) = env::var_os("PATH") else {
        return results;
    };
    for dir in env::split_paths(&path_var) {
        let candidate = dir.join(binary);
        if is_executable(&candidate) && !results.contains(&candidate) {
            results.push(candidate);
        }
    }
    results
}

/// Resolves a Node 22.13+ runtime shared by both `maildust-helper` and `maildust status`.
///
/// Shipped builds check only bundled `Resources/node`, standard macOS install locations
/// (`/opt/homebrew/bin/node`, `/usr/local/bin/node`, `/opt/local/bin/node`), and `Maildust.app`'s
/// Electron runtime (`ELECTRON_RUN_AS_NODE=1`). Env/PATH overrides exist only under the
/// `test-overrides` Cargo feature used by dev/CI tests and are compiled out of release builds.
pub(crate) fn resolve_node_runtime(resources: Option<&Path>) -> Option<NodeRuntime> {
    #[cfg(feature = "test-overrides")]
    if let Ok(override_bin) = env::var("MAILDUST_NODE_BIN") {
        let trimmed = override_bin.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if is_executable(&path) {
                if let Some(version) = read_supported_node_version(&path) {
                    return Some(NodeRuntime {
                        path,
                        version: Some(version),
                        run_as_node: false,
                    });
                }
            }
        }
    }

    if let Some(res) = resources {
        let bundled = res.join("node");
        if is_executable(&bundled) {
            if let Some(version) = read_supported_node_version(&bundled) {
                return Some(NodeRuntime {
                    path: bundled,
                    version: Some(version),
                    run_as_node: false,
                });
            }
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    for fixed in [
        "/opt/homebrew/bin/node",
        "/opt/homebrew/opt/node/bin/node",
        "/opt/homebrew/opt/node@24/bin/node",
        "/opt/homebrew/opt/node@22/bin/node",
        "/usr/local/bin/node",
        "/usr/local/opt/node/bin/node",
        "/usr/local/opt/node@24/bin/node",
        "/usr/local/opt/node@22/bin/node",
        "/opt/local/bin/node",
    ] {
        let path = PathBuf::from(fixed);
        if is_executable(&path) && !candidates.contains(&path) {
            candidates.push(path);
        }
    }

    #[cfg(feature = "test-overrides")]
    for path in find_in_path("node") {
        if !candidates.contains(&path) {
            candidates.push(path);
        }
    }

    for candidate in candidates {
        if let Some(version) = read_supported_node_version(&candidate) {
            return Some(NodeRuntime {
                path: candidate,
                version: Some(version),
                run_as_node: false,
            });
        }
    }

    let app_bin = PathBuf::from("/Applications/Maildust.app/Contents/MacOS/Maildust");
    if is_executable(&app_bin) {
        return Some(NodeRuntime {
            path: app_bin,
            version: None,
            run_as_node: true,
        });
    }

    None
}
