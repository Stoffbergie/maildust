#[cfg(target_os = "macos")]
use std::ffi::CString;
use std::fs;
use std::io;
#[cfg(target_os = "macos")]
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

const PID_WAIT_TIMEOUT: Duration = Duration::from_secs(30);
const PID_POLL_INTERVAL: Duration = Duration::from_millis(25);
#[cfg(target_os = "macos")]
const HEALTH_WAIT_TIMEOUT: Duration = Duration::from_secs(15);
#[cfg(target_os = "macos")]
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(250);
#[cfg(target_os = "macos")]
const RENAME_SWAP: u32 = 0x0000_0002;
const ESRCH: i32 = 3;

unsafe extern "C" {
    fn kill(pid: i32, sig: i32) -> i32;
    #[cfg(target_os = "macos")]
    fn renamex_np(
        from: *const std::ffi::c_char,
        to: *const std::ffi::c_char,
        flags: u32,
    ) -> i32;
}

struct SwapArgs {
    pid: i32,
    target: PathBuf,
    staged: PathBuf,
    backup: PathBuf,
    handoff: PathBuf,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    relaunch: bool,
}

fn parse_args(args: &[String]) -> Result<SwapArgs, String> {
    let mut pid: Option<i32> = None;
    let mut target: Option<PathBuf> = None;
    let mut staged: Option<PathBuf> = None;
    let mut backup: Option<PathBuf> = None;
    let mut handoff: Option<PathBuf> = None;
    let mut relaunch = false;

    let mut i = 0;
    while i < args.len() {
        let flag = args[i].as_str();
        let next = args
            .get(i + 1)
            .ok_or_else(|| format!("Missing value for {flag}"))?;
        match flag {
            "--pid" => {
                let parsed: i32 = next
                    .parse()
                    .map_err(|_| format!("Invalid --pid value: {next}"))?;
                if parsed <= 0 {
                    return Err("--pid must be positive".to_string());
                }
                pid = Some(parsed);
            }
            "--target" => target = Some(PathBuf::from(next)),
            "--staged" => staged = Some(PathBuf::from(next)),
            "--backup" => backup = Some(PathBuf::from(next)),
            "--handoff" => handoff = Some(PathBuf::from(next)),
            "--relaunch" => relaunch = next == "1" || next == "true",
            other => return Err(format!("Unknown argument: {other}")),
        }
        i += 2;
    }

    let pid = pid.ok_or_else(|| "Missing --pid".to_string())?;
    let target = target.ok_or_else(|| "Missing --target".to_string())?;
    let staged = staged.ok_or_else(|| "Missing --staged".to_string())?;
    let backup = backup.ok_or_else(|| "Missing --backup".to_string())?;
    let handoff = handoff.ok_or_else(|| "Missing --handoff".to_string())?;

    for (label, path) in [("target", &target), ("staged", &staged), ("backup", &backup)] {
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !name.ends_with(".app") || name.len() <= 4 {
            return Err(format!("--{label} must be an .app bundle path"));
        }
    }
    if target.parent() != staged.parent() || target.parent() != backup.parent() {
        return Err("target, staged, and backup must share the same parent directory".to_string());
    }
    if target == staged || target == backup || staged == backup {
        return Err("target, staged, and backup must be distinct paths".to_string());
    }

    Ok(SwapArgs {
        pid,
        target,
        staged,
        backup,
        handoff,
        relaunch,
    })
}

fn process_alive(pid: i32) -> bool {
    let rc = unsafe { kill(pid, 0) };
    if rc == 0 {
        return true;
    }
    io::Error::last_os_error().raw_os_error() != Some(ESRCH)
}

fn wait_for_exit(pid: i32) -> Result<(), String> {
    let deadline = Instant::now() + PID_WAIT_TIMEOUT;
    while process_alive(pid) {
        if Instant::now() >= deadline {
            return Err(format!("Timed out waiting for pid {pid} to exit"));
        }
        thread::sleep(PID_POLL_INTERVAL);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn to_cstring(path: &Path) -> Result<CString, String> {
    CString::new(path.as_os_str().as_bytes())
        .map_err(|_| format!("Path contains NUL byte: {}", path.display()))
}

#[cfg(target_os = "macos")]
fn atomic_swap_dirs(a: &Path, b: &Path) -> Result<(), String> {
    let ca = to_cstring(a)?;
    let cb = to_cstring(b)?;
    let rc = unsafe { renamex_np(ca.as_ptr(), cb.as_ptr(), RENAME_SWAP) };
    if rc != 0 {
        return Err(format!(
            "renamex_np swap failed: {}",
            io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn swap_in_place(target: &Path, staged: &Path, backup: &Path) -> Result<(), String> {
    if backup.exists() {
        let _ = fs::remove_dir_all(backup);
    }
    atomic_swap_dirs(staged, target)?;
    if let Err(err) = fs::rename(staged, backup) {
        let _ = atomic_swap_dirs(staged, target);
        return Err(format!("Failed moving old bundle to backup: {err}"));
    }
    let _ = Command::new("/usr/bin/touch").arg(target).status();
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn swap_in_place(target: &Path, staged: &Path, backup: &Path) -> Result<(), String> {
    if backup.exists() {
        let _ = fs::remove_dir_all(backup);
    }
    fs::rename(target, backup).map_err(|e| format!("Failed moving target to backup: {e}"))?;
    if let Err(err) = fs::rename(staged, target) {
        let _ = fs::rename(backup, target);
        return Err(format!("Failed moving staged to target: {err}"));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn is_app_running(target: &Path) -> bool {
    let executable = target.join("Contents/MacOS/Maildust");
    let Some(needle) = executable.to_str() else {
        return false;
    };
    let Ok(output) = Command::new("/bin/ps").args(["-axww", "-o", "command="]).output() else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout.lines().any(|line| {
        let trimmed = line.trim_start();
        trimmed == needle || trimmed.starts_with(&format!("{needle} "))
    })
}

#[cfg(target_os = "macos")]
fn launch_app(target: &Path) {
    let _ = Command::new("/usr/bin/open").arg(target).status();
}

#[cfg(target_os = "macos")]
fn rollback_marker_path(handoff: &Path) -> PathBuf {
    let mut os = handoff.as_os_str().to_os_string();
    os.push(".rolledback");
    PathBuf::from(os)
}

#[cfg(target_os = "macos")]
fn watch_and_rollback_if_needed(target: &Path, backup: &Path, handoff: &Path) {
    let deadline = Instant::now() + HEALTH_WAIT_TIMEOUT;
    while Instant::now() < deadline {
        if !handoff.exists() {
            return;
        }
        thread::sleep(HEALTH_POLL_INTERVAL);
    }
    if !handoff.exists() || is_app_running(target) {
        return;
    }
    if atomic_swap_dirs(backup, target).is_ok() {
        let _ = fs::remove_dir_all(backup);
        let marker = rollback_marker_path(handoff);
        let _ = fs::rename(handoff, &marker);
        let _ = Command::new("/usr/bin/touch").arg(target).status();
        launch_app(target);
    }
}

fn handle_pre_swap_failure(parsed: &SwapArgs, message: &str) -> i32 {
    eprintln!("update_swap: {message}");
    let _ = fs::remove_file(&parsed.handoff);
    #[cfg(target_os = "macos")]
    if parsed.relaunch && parsed.target.exists() {
        launch_app(&parsed.target);
    }
    1
}

pub(crate) fn run_apply_update(args: &[String]) -> i32 {
    let parsed = match parse_args(args) {
        Ok(v) => v,
        Err(err) => {
            eprintln!("update_swap: {err}");
            return 2;
        }
    };
    if !parsed.target.exists() || !parsed.staged.exists() {
        return handle_pre_swap_failure(&parsed, "target or staged bundle does not exist");
    }
    if let Err(err) = wait_for_exit(parsed.pid) {
        return handle_pre_swap_failure(&parsed, &err);
    }
    if let Err(err) = swap_in_place(&parsed.target, &parsed.staged, &parsed.backup) {
        return handle_pre_swap_failure(&parsed, &err);
    }
    #[cfg(target_os = "macos")]
    if parsed.relaunch {
        launch_app(&parsed.target);
        watch_and_rollback_if_needed(&parsed.target, &parsed.backup, &parsed.handoff);
    }
    0
}
