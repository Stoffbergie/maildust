use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::node_runtime::resolve_node_runtime;
use crate::render::{render_json, render_json_line};
use crate::{
    Endpoint, OTHERS_MAY_READ, app_bundle_candidates, check_health_detail, home_dir, http_request,
    is_fake_mode, read_endpoint_info, read_token,
};

const VALID_GROUPS: &[&str] = &["read", "organise", "draft", "send", "appearance"];
const VALID_CLIENTS: &[&str] = &["claude", "claude-code", "cursor", "codex"];
const TOKEN_PREFIX: &str = "mdc_";
const OWNER_ONLY_MODE: u32 = 0o600;

unsafe extern "C" {
    fn isatty(fd: i32) -> i32;
}

fn is_interactive_terminal() -> bool {
    unsafe { isatty(0) != 0 && isatty(2) != 0 }
}

fn confirm_interactively(summary: &str) -> bool {
    let mut stderr = io::stderr();
    let _ = write!(stderr, "{summary}\nContinue? [y/N]: ");
    let _ = stderr.flush();
    let mut answer = String::new();
    if io::stdin().read_line(&mut answer).is_err() {
        return false;
    }
    matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes")
}

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub(crate) fn sha256_hex(data: &[u8]) -> String {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = String::with_capacity(64);
    for word in h {
        out.push_str(&format!("{word:08x}"));
    }
    out
}

fn read_urandom(buf: &mut [u8]) -> Result<(), String> {
    let mut file =
        File::open("/dev/urandom").map_err(|e| format!("Could not read /dev/urandom: {e}"))?;
    file.read_exact(buf)
        .map_err(|e| format!("Could not read random bytes: {e}"))
}

fn base64url_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut i = 0;
    while i < input.len() {
        let b0 = input[i];
        let b1 = if i + 1 < input.len() { input[i + 1] } else { 0 };
        let b2 = if i + 2 < input.len() { input[i + 2] } else { 0 };
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if i + 1 < input.len() {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        }
        if i + 2 < input.len() {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        }
        i += 3;
    }
    out
}

fn random_uuid_v4() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    read_urandom(&mut bytes)?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3],
        bytes[4], bytes[5],
        bytes[6], bytes[7],
        bytes[8], bytes[9],
        bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    ))
}

fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    read_urandom(&mut bytes)?;
    Ok(format!("{TOKEN_PREFIX}{}", base64url_encode(&bytes)))
}

fn iso_utc_now() -> String {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_secs = duration.as_secs() as i64;
    let millis = duration.subsec_millis();
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn write_owner_only(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    {
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(OWNER_ONLY_MODE)
            .open(&tmp)
            .map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
        file.write_all(content.as_bytes())
            .map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    }
    fs::set_permissions(&tmp, fs::Permissions::from_mode(OWNER_ONLY_MODE))
        .map_err(|e| format!("Could not set permissions on {}: {e}", tmp.display()))?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not save {}: {e}", path.display())
    })
}

fn connections_path(home: &Path) -> PathBuf {
    let file_name = if is_fake_mode() {
        "local-connections-sample.json"
    } else {
        "local-connections.json"
    };
    home.join("Library/Application Support/Maildust")
        .join(file_name)
}

fn token_path(home: &Path) -> PathBuf {
    home.join(".config/maildust/token")
}

fn executable_display_path() -> String {
    if let Ok(exe) = env::current_exe() {
        return exe.display().to_string();
    }
    "maildust".to_string()
}

fn mcp_snippet(command_path: &str) -> Value {
    json!({
        "mcpServers": {
            "maildust": {
                "command": command_path,
                "args": ["mcp"]
            }
        }
    })
}

fn resolve_write_target(path: &Path) -> Result<PathBuf, String> {
    let mut current = path.to_path_buf();
    for _ in 0..40 {
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                let target = fs::read_link(&current).map_err(|e| {
                    format!("Could not read symlink {}: {e}", current.display())
                })?;
                current = if target.is_absolute() {
                    target
                } else {
                    current
                        .parent()
                        .unwrap_or_else(|| Path::new("."))
                        .join(target)
                };
            }
            Ok(_) => {
                return Ok(fs::canonicalize(&current).unwrap_or(current));
            }
            Err(err) if err.kind() == ErrorKind::NotFound => {
                return Ok(current);
            }
            Err(err) => {
                return Err(format!("Could not inspect {}: {err}", current.display()));
            }
        }
    }
    Err(format!(
        "Too many symlink levels while resolving {}.",
        path.display()
    ))
}

fn write_config_atomic(target_path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    let mode = fs::metadata(target_path)
        .map(|m| m.permissions().mode() & 0o777)
        .unwrap_or(OWNER_ONLY_MODE);
    let mut tmp_name = target_path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    tmp_name.push(format!(".tmp.{}", std::process::id()));
    let tmp = target_path.with_file_name(tmp_name);
    {
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(mode)
            .open(&tmp)
            .map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
        file.write_all(content.as_bytes())
            .map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
        let _ = file.sync_all();
    }
    let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(mode));
    fs::rename(&tmp, target_path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not save {}: {e}", target_path.display())
    })
}

fn client_config_path(home: &Path, client: &str) -> PathBuf {
    match client {
        "claude" => home.join("Library/Application Support/Claude/claude_desktop_config.json"),
        "claude-code" => home.join(".claude.json"),
        "cursor" => home.join(".cursor/mcp.json"),
        "codex" => home.join(".codex/config.toml"),
        _ => home.join(".config/maildust/mcp.json"),
    }
}

fn escape_toml_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\u{0008}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{000c}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            c if (c as u32) < 0x20 || c == '\u{007f}' => {
                out.push_str(&format!("\\u{:04X}", c as u32));
            }
            c => out.push(c),
        }
    }
    out
}

struct PreparedClientWrite {
    client: String,
    display_path: PathBuf,
    target_path: PathBuf,
    content: String,
}

fn prepare_json_mcp_client(
    display_path: &Path,
    target_path: &Path,
    command_path: &str,
) -> Result<String, String> {
    let mut root = match fs::read_to_string(target_path) {
        Ok(raw) if raw.trim().is_empty() => json!({}),
        Ok(raw) => serde_json::from_str::<Value>(&raw)
            .map_err(|e| format!("{} is not valid JSON: {e}", display_path.display()))?,
        Err(err) if err.kind() == ErrorKind::NotFound => json!({}),
        Err(err) => return Err(format!("Could not read {}: {err}", display_path.display())),
    };
    let Some(root_obj) = root.as_object_mut() else {
        return Err(format!(
            "{} must contain a JSON object.",
            display_path.display()
        ));
    };
    if !root_obj.contains_key("mcpServers") {
        root_obj.insert("mcpServers".to_string(), json!({}));
    }
    let Some(servers) = root_obj.get_mut("mcpServers").and_then(Value::as_object_mut) else {
        return Err(format!(
            "{} has a non-object mcpServers field.",
            display_path.display()
        ));
    };
    servers.insert(
        "maildust".to_string(),
        json!({
            "command": command_path,
            "args": ["mcp"]
        }),
    );
    Ok(format!("{}\n", render_json(&root)))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TomlMultiline {
    Basic,
    Literal,
}

fn scan_toml_line(
    line: &str,
    state: &mut Option<TomlMultiline>,
    bracket_depth: &mut usize,
) -> Option<String> {
    let started_inside = state.is_some() || *bracket_depth > 0;
    let bytes = line.as_bytes();
    let mut i = 0;
    let mut code_end = bytes.len();
    let mut in_single_basic = false;
    let mut in_single_literal = false;

    while i < bytes.len() {
        match *state {
            Some(TomlMultiline::Basic) => {
                if bytes[i] == b'\\' {
                    i += 2;
                    continue;
                }
                if bytes[i..].starts_with(b"\"\"\"") {
                    while i + 3 < bytes.len() && bytes[i + 3] == b'"' {
                        i += 1;
                    }
                    *state = None;
                    i += 3;
                    continue;
                }
                i += 1;
            }
            Some(TomlMultiline::Literal) => {
                if bytes[i..].starts_with(b"'''") {
                    while i + 3 < bytes.len() && bytes[i + 3] == b'\'' {
                        i += 1;
                    }
                    *state = None;
                    i += 3;
                    continue;
                }
                i += 1;
            }
            None => {
                if in_single_basic {
                    if bytes[i] == b'\\' {
                        i += 2;
                        continue;
                    }
                    if bytes[i] == b'"' {
                        in_single_basic = false;
                    }
                    i += 1;
                } else if in_single_literal {
                    if bytes[i] == b'\'' {
                        in_single_literal = false;
                    }
                    i += 1;
                } else if bytes[i] == b'#' {
                    code_end = i;
                    break;
                } else if bytes[i..].starts_with(b"\"\"\"") {
                    *state = Some(TomlMultiline::Basic);
                    i += 3;
                } else if bytes[i..].starts_with(b"'''") {
                    *state = Some(TomlMultiline::Literal);
                    i += 3;
                } else if bytes[i] == b'"' {
                    in_single_basic = true;
                    i += 1;
                } else if bytes[i] == b'\'' {
                    in_single_literal = true;
                    i += 1;
                } else {
                    if bytes[i] == b'[' {
                        *bracket_depth += 1;
                    } else if bytes[i] == b']' {
                        *bracket_depth = bracket_depth.saturating_sub(1);
                    }
                    i += 1;
                }
            }
        }
    }

    if started_inside {
        None
    } else {
        Some(line[..code_end].trim().to_string())
    }
}

fn parse_toml_dotted_key(input: &str) -> Result<Vec<String>, ()> {
    let bytes = input.as_bytes();
    let mut i = 0;
    let mut parts = Vec::new();
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            return Err(());
        }
        let seg = if bytes[i] == b'"' {
            i += 1;
            let mut val = String::new();
            let mut closed = false;
            while i < bytes.len() {
                if bytes[i] == b'\\' {
                    if i + 1 >= bytes.len() {
                        return Err(());
                    }
                    i += 1;
                    val.push(match bytes[i] {
                        b'"' => '"',
                        b'\\' => '\\',
                        b'n' => '\n',
                        b't' => '\t',
                        b'r' => '\r',
                        other => other as char,
                    });
                    i += 1;
                } else if bytes[i] == b'"' {
                    closed = true;
                    i += 1;
                    break;
                } else {
                    let ch = input[i..].chars().next().ok_or(())?;
                    val.push(ch);
                    i += ch.len_utf8();
                }
            }
            if !closed {
                return Err(());
            }
            val
        } else if bytes[i] == b'\'' {
            i += 1;
            let start = i;
            while i < bytes.len() && bytes[i] != b'\'' {
                i += 1;
            }
            if i >= bytes.len() {
                return Err(());
            }
            let val = input[start..i].to_string();
            i += 1;
            val
        } else {
            let start = i;
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'-')
            {
                i += 1;
            }
            if i == start {
                return Err(());
            }
            input[start..i].to_string()
        };
        parts.push(seg);
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i == bytes.len() {
            break;
        }
        if bytes[i] != b'.' {
            return Err(());
        }
        i += 1;
    }
    if parts.is_empty() {
        Err(())
    } else {
        Ok(parts)
    }
}

fn find_unquoted_equals(code: &str) -> Option<usize> {
    let bytes = code.as_bytes();
    let mut i = 0;
    let mut in_basic = false;
    let mut in_literal = false;
    while i < bytes.len() {
        if in_basic {
            if bytes[i] == b'\\' {
                i += 2;
                continue;
            }
            if bytes[i] == b'"' {
                in_basic = false;
            }
        } else if in_literal {
            if bytes[i] == b'\'' {
                in_literal = false;
            }
        } else if bytes[i] == b'"' {
            in_basic = true;
        } else if bytes[i] == b'\'' {
            in_literal = true;
        } else if bytes[i] == b'=' {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn parse_toml_header(code: &str) -> Option<Result<(bool, Vec<String>), ()>> {
    if !code.starts_with('[') {
        return None;
    }
    if code.starts_with("[[") {
        if !code.ends_with("]]") || code.len() < 4 {
            return Some(Err(()));
        }
        let inner = &code[2..code.len() - 2];
        return Some(parse_toml_dotted_key(inner).map(|parts| (true, parts)));
    }
    if !code.ends_with(']') || code.len() < 2 {
        return Some(Err(()));
    }
    let inner = &code[1..code.len() - 1];
    Some(parse_toml_dotted_key(inner).map(|parts| (false, parts)))
}

fn is_maildust_table(parts: &[String]) -> bool {
    parts.len() == 2 && parts[0] == "mcp_servers" && parts[1] == "maildust"
}

fn is_maildust_subtable(parts: &[String]) -> bool {
    parts.len() > 2 && parts[0] == "mcp_servers" && parts[1] == "maildust"
}

fn prepare_codex_toml(
    display_path: &Path,
    target_path: &Path,
    command_path: &str,
) -> Result<String, String> {
    let existing = match fs::read_to_string(target_path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == ErrorKind::NotFound => String::new(),
        Err(err) => return Err(format!("Could not read {}: {err}", display_path.display())),
    };
    let escaped = escape_toml_string(command_path);
    let block = format!("[mcp_servers.maildust]\ncommand = \"{escaped}\"\nargs = [\"mcp\"]");

    let mut out: Vec<String> = Vec::new();
    let mut replaced = false;
    let mut skipping_section = false;
    let mut multiline: Option<TomlMultiline> = None;
    let mut bracket_depth: usize = 0;
    let mut current_table: Vec<String> = Vec::new();

    for line in existing.lines() {
        let code = scan_toml_line(line, &mut multiline, &mut bracket_depth);
        if let Some(ref stripped) = code {
            if let Some(header_result) = parse_toml_header(stripped) {
                let (is_array, parts) = header_result.map_err(|_| {
                    format!(
                        "{} contains an invalid TOML header: {stripped}",
                        display_path.display()
                    )
                })?;
                if is_maildust_subtable(&parts) || (is_array && is_maildust_table(&parts)) {
                    return Err(format!(
                        "{} defines a custom mcp_servers.maildust table ({stripped}); update it manually.",
                        display_path.display()
                    ));
                }
                if skipping_section {
                    skipping_section = false;
                    if !out.is_empty() && !out.last().map(|l| l.is_empty()).unwrap_or(false) {
                        out.push(String::new());
                    }
                }
                current_table = parts.clone();
                if !is_array && is_maildust_table(&parts) {
                    if replaced {
                        return Err(format!(
                            "{} declares [mcp_servers.maildust] more than once; fix it manually.",
                            display_path.display()
                        ));
                    }
                    out.push(block.clone());
                    replaced = true;
                    skipping_section = true;
                    continue;
                }
            } else if !skipping_section && !stripped.is_empty() {
                if let Some(eq_idx) = find_unquoted_equals(stripped) {
                    let lhs = stripped[..eq_idx].trim();
                    if let Ok(key_parts) = parse_toml_dotted_key(lhs) {
                        let mut full_key = current_table.clone();
                        full_key.extend(key_parts);
                        if full_key.len() >= 2
                            && full_key[0] == "mcp_servers"
                            && full_key[1] == "maildust"
                        {
                            return Err(format!(
                                "{} already defines mcp_servers.maildust as an inline or dotted key; update or remove it manually.",
                                display_path.display()
                            ));
                        }
                        if full_key.len() == 1 && full_key[0] == "mcp_servers" {
                            return Err(format!(
                                "{} defines mcp_servers as an inline table; update it manually.",
                                display_path.display()
                            ));
                        }
                    }
                }
            }
        }
        if !skipping_section {
            out.push(line.to_string());
        }
    }

    if multiline.is_some() {
        return Err(format!(
            "{} has an unterminated multi-line TOML string.",
            display_path.display()
        ));
    }

    if !replaced {
        while out.last().map(|l| l.trim().is_empty()).unwrap_or(false) {
            out.pop();
        }
        if !out.is_empty() {
            out.push(String::new());
        }
        out.push(block);
    }
    let mut rendered = out.join("\n");
    if !rendered.ends_with('\n') {
        rendered.push('\n');
    }
    Ok(rendered)
}

fn prepare_mcp_clients(
    home: &Path,
    clients: &[String],
    command_path: &str,
) -> Result<Vec<PreparedClientWrite>, String> {
    let mut prepared = Vec::new();
    for client in clients {
        let display_path = client_config_path(home, client);
        let target_path = resolve_write_target(&display_path)?;
        let content = match client.as_str() {
            "claude" | "claude-code" | "cursor" => {
                prepare_json_mcp_client(&display_path, &target_path, command_path)?
            }
            "codex" => prepare_codex_toml(&display_path, &target_path, command_path)?,
            other => return Err(format!("Unknown MCP client '{other}'.")),
        };
        prepared.push(PreparedClientWrite {
            client: client.clone(),
            display_path,
            target_path,
            content,
        });
    }
    Ok(prepared)
}

fn commit_mcp_clients(prepared: &[PreparedClientWrite]) -> Result<Vec<Value>, String> {
    let mut configured = Vec::new();
    let mut written_names: Vec<&str> = Vec::new();
    for item in prepared {
        if let Err(err) = write_config_atomic(&item.target_path, &item.content) {
            if written_names.is_empty() {
                return Err(err);
            }
            return Err(format!(
                "{err} (already updated: {})",
                written_names.join(", ")
            ));
        }
        written_names.push(item.client.as_str());
        configured.push(json!({
            "client": item.client,
            "path": item.display_path.display().to_string(),
            "status": "configured",
        }));
    }
    Ok(configured)
}

fn format_configured_clients(configured: &[Value]) -> String {
    if configured.is_empty() {
        return String::new();
    }
    let mut lines = vec!["Configured MCP clients:".to_string()];
    for entry in configured {
        let name = entry.get("client").and_then(Value::as_str).unwrap_or("");
        let path = entry.get("path").and_then(Value::as_str).unwrap_or("");
        lines.push(format!("  - {name}: {path}"));
    }
    lines.join("\n")
}

fn read_existing_connections(path: &Path) -> Result<Vec<Value>, String> {
    let raw = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(format!("Could not read {}: {err}", path.display())),
    };
    let parsed: Value = serde_json::from_str(&raw)
        .map_err(|err| format!("{} is not valid JSON: {err}", path.display()))?;
    let Some(arr) = parsed.get("connections").and_then(Value::as_array) else {
        return Err(format!("{} is missing its connections array.", path.display()));
    };
    Ok(arr.clone())
}

fn find_matching_connection_index(connections: &[Value], token: &str) -> Option<usize> {
    let hash = sha256_hex(token.as_bytes());
    connections
        .iter()
        .position(|entry| entry.get("tokenHash").and_then(Value::as_str) == Some(hash.as_str()))
}

pub(crate) fn run_init(
    args: &[String],
    write_stdout: &dyn Fn(&str) -> bool,
    print_err: &dyn Fn(&str, &str, &str, bool) -> i32,
) -> i32 {
    let mut name_override: Option<String> = None;
    let mut groups_override: Option<Vec<String>> = None;
    let mut send_to_override: Option<String> = None;
    let mut accounts_override: Option<(bool, Vec<String>)> = None;
    let mut clients: Vec<String> = Vec::new();
    let mut force = false;
    let mut revoke = false;
    let mut json_mode = false;

    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "-h" || arg == "--help" {
            let _ = write_stdout(
                "Create, update, or revoke a local CLI and MCP connection from your interactive terminal.\n\n\
                 USAGE\n  maildust init [flags]\n\n\
                 FLAGS\n  --name <name>             Connection name (default: Local CLI)\n  \
                 --groups <csv>            Comma-separated groups: read,organise,draft,send,appearance (default: read)\n  \
                 --send-to <known|anyone>  Who send may reach when send is granted (default: known)\n  \
                 --accounts <csv>          Limit to specific account ids instead of all accounts\n  \
                 --no-all-accounts         Start with no accounts granted yet\n  \
                 --client <csv>            Configure MCP client(s): claude,claude-code,cursor,codex\n  \
                 --claude                  Shorthand for --client claude (Claude Desktop)\n  \
                 --claude-code             Shorthand for --client claude-code (~/.claude.json)\n  \
                 --cursor                  Shorthand for --client cursor (~/.cursor/mcp.json)\n  \
                 --codex                   Shorthand for --client codex (~/.codex/config.toml)\n  \
                 --force                   Rotate the token in place (revoking the previous token)\n  \
                 --revoke                  Revoke the connection matching ~/.config/maildust/token\n  \
                 --json                    Print JSON output",
            );
            return 0;
        } else if arg == "--json" {
            json_mode = true;
        } else if arg == "--force" {
            force = true;
        } else if arg == "--revoke" {
            revoke = true;
        } else if arg == "--claude" {
            if !clients.iter().any(|c| c == "claude") {
                clients.push("claude".to_string());
            }
        } else if arg == "--claude-code" {
            if !clients.iter().any(|c| c == "claude-code") {
                clients.push("claude-code".to_string());
            }
        } else if arg == "--cursor" {
            if !clients.iter().any(|c| c == "cursor") {
                clients.push("cursor".to_string());
            }
        } else if arg == "--codex" {
            if !clients.iter().any(|c| c == "codex") {
                clients.push("codex".to_string());
            }
        } else if arg == "--client" || arg.starts_with("--client=") {
            let raw = if let Some(v) = arg.strip_prefix("--client=") {
                v.to_string()
            } else {
                i += 1;
                match args.get(i) {
                    Some(v) if !v.starts_with("--") => v.clone(),
                    _ => {
                        return print_err(
                            "invalid",
                            "Missing value for --client.",
                            "Choose from claude, claude-code, cursor, codex.",
                            json_mode,
                        );
                    }
                }
            };
            let parsed: Vec<String> = raw
                .split(',')
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .collect();
            if parsed.is_empty() {
                return print_err(
                    "invalid",
                    "--client cannot be empty.",
                    "Choose from claude, claude-code, cursor, codex.",
                    json_mode,
                );
            }
            for c in parsed {
                if !VALID_CLIENTS.contains(&c.as_str()) {
                    return print_err(
                        "invalid",
                        &format!("Unknown client '{c}'."),
                        "Choose from claude, claude-code, cursor, codex.",
                        json_mode,
                    );
                }
                if !clients.iter().any(|existing| existing == &c) {
                    clients.push(c);
                }
            }
        } else if arg == "--no-all-accounts" {
            accounts_override = Some((false, Vec::new()));
        } else if arg == "--name" || arg.starts_with("--name=") {
            let val = if let Some(v) = arg.strip_prefix("--name=") {
                v.to_string()
            } else {
                i += 1;
                match args.get(i) {
                    Some(v) if !v.starts_with("--") => v.clone(),
                    _ => {
                        return print_err(
                            "invalid",
                            "Missing value for --name.",
                            "Run maildust init --help.",
                            json_mode,
                        );
                    }
                }
            };
            if val.trim().is_empty() {
                return print_err(
                    "invalid",
                    "--name cannot be empty.",
                    "Run maildust init --help.",
                    json_mode,
                );
            }
            name_override = Some(val.trim().to_string());
        } else if arg == "--groups" || arg.starts_with("--groups=") {
            let raw = if let Some(v) = arg.strip_prefix("--groups=") {
                v.to_string()
            } else {
                i += 1;
                match args.get(i) {
                    Some(v) if !v.starts_with("--") => v.clone(),
                    _ => {
                        return print_err(
                            "invalid",
                            "Missing value for --groups.",
                            "Run maildust init --help.",
                            json_mode,
                        );
                    }
                }
            };
            let parsed: Vec<String> = raw
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            if parsed.is_empty() {
                return print_err(
                    "invalid",
                    "--groups cannot be empty.",
                    "Choose from read, organise, draft, send, appearance.",
                    json_mode,
                );
            }
            for g in &parsed {
                if !VALID_GROUPS.contains(&g.as_str()) {
                    return print_err(
                        "invalid",
                        &format!("Unknown group '{g}'."),
                        "Choose from read, organise, draft, send, appearance.",
                        json_mode,
                    );
                }
            }
            groups_override = Some(parsed);
        } else if arg == "--send-to" || arg.starts_with("--send-to=") {
            let val = if let Some(v) = arg.strip_prefix("--send-to=") {
                v.to_string()
            } else {
                i += 1;
                match args.get(i) {
                    Some(v) if !v.starts_with("--") => v.clone(),
                    _ => {
                        return print_err(
                            "invalid",
                            "Missing value for --send-to.",
                            "Use known or anyone.",
                            json_mode,
                        );
                    }
                }
            };
            if val != "known" && val != "anyone" {
                return print_err(
                    "invalid",
                    "--send-to must be 'known' or 'anyone'.",
                    "Run maildust init --help.",
                    json_mode,
                );
            }
            send_to_override = Some(val);
        } else if arg == "--accounts" || arg.starts_with("--accounts=") {
            let raw = if let Some(v) = arg.strip_prefix("--accounts=") {
                v.to_string()
            } else {
                i += 1;
                match args.get(i) {
                    Some(v) if !v.starts_with("--") => v.clone(),
                    _ => {
                        return print_err(
                            "invalid",
                            "Missing value for --accounts.",
                            "Pass comma-separated account ids.",
                            json_mode,
                        );
                    }
                }
            };
            let ids: Vec<String> = raw
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            accounts_override = Some((false, ids));
        } else {
            return print_err(
                "invalid",
                &format!("Unknown argument '{arg}'."),
                "Run maildust init --help.",
                json_mode,
            );
        }
        i += 1;
    }

    if revoke && !clients.is_empty() {
        return print_err(
            "invalid",
            "--revoke cannot be combined with --client flags.",
            "Run maildust init --revoke on its own.",
            json_mode,
        );
    }

    if !is_fake_mode() && !is_interactive_terminal() {
        return print_err(
            "notPermitted",
            "maildust init requires an interactive terminal.",
            "Run maildust init directly in your own terminal, or manage connections in Maildust.app.",
            json_mode,
        );
    }

    let Some(home) = home_dir() else {
        return print_err("failed", "HOME is not set.", "Set HOME and try again.", json_mode);
    };
    let conn_path = connections_path(&home);
    let tok_path = token_path(&home);
    let mut connections = match read_existing_connections(&conn_path) {
        Ok(list) => list,
        Err(detail) => {
            return print_err(
                "failed",
                &detail,
                "Fix or back up the connections file before running maildust init.",
                json_mode,
            );
        }
    };
    let cmd_path = executable_display_path();
    let snippet = mcp_snippet(&cmd_path);

    let existing_token = fs::read_to_string(&tok_path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let matching_index = existing_token
        .as_deref()
        .and_then(|tok| find_matching_connection_index(&connections, tok));

    if revoke {
        let Some(idx) = matching_index else {
            return print_err(
                "notFound",
                "No connection matches ~/.config/maildust/token.",
                "Nothing was revoked.",
                json_mode,
            );
        };
        let removed_name = connections[idx]
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Local CLI")
            .to_string();
        if !is_fake_mode()
            && !confirm_interactively(&format!(
                "Revoke Maildust connection \"{removed_name}\" and remove {}?",
                tok_path.display()
            ))
        {
            return print_err("failed", "Cancelled.", "Nothing was changed.", json_mode);
        }
        connections = match read_existing_connections(&conn_path) {
            Ok(list) => list,
            Err(detail) => {
                return print_err(
                    "failed",
                    &detail,
                    "Fix or back up the connections file before running maildust init.",
                    json_mode,
                );
            }
        };
        if let Some(fresh_idx) = existing_token
            .as_deref()
            .and_then(|tok| find_matching_connection_index(&connections, tok))
        {
            connections.remove(fresh_idx);
        }
        let file_json = render_json_line(&json!({ "connections": connections }));
        if let Err(detail) = write_owner_only(&conn_path, &file_json) {
            return print_err(
                "failed",
                &detail,
                "Check folder permissions and try again.",
                json_mode,
            );
        }
        let _ = fs::remove_file(&tok_path);
        if json_mode {
            let _ = write_stdout(&render_json(&json!({
                "revoked": true,
                "name": removed_name,
                "tokenPath": tok_path.display().to_string(),
            })));
        } else {
            let _ = write_stdout(&format!(
                "Revoked Maildust connection \"{removed_name}\" and removed {}.",
                tok_path.display()
            ));
        }
        return 0;
    }

    let mut prepared_clients = match prepare_mcp_clients(&home, &clients, &cmd_path) {
        Ok(list) => list,
        Err(detail) => {
            return print_err(
                "failed",
                &detail,
                "Fix the MCP client config file and try again.",
                json_mode,
            );
        }
    };

    let has_modifiers = name_override.is_some()
        || groups_override.is_some()
        || send_to_override.is_some()
        || accounts_override.is_some();

    if let Some(idx) = matching_index {
        if !force && !has_modifiers {
            let configured_clients = match commit_mcp_clients(&prepared_clients) {
                Ok(list) => list,
                Err(detail) => {
                    return print_err(
                        "failed",
                        &detail,
                        "Check the MCP client config file and try again.",
                        json_mode,
                    );
                }
            };
            let existing = &connections[idx];
            let conn_name = existing
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Local CLI");
            let conn_groups = existing.get("groups").cloned().unwrap_or_else(|| json!([]));
            let mut payload = json!({
                "created": false,
                "updated": false,
                "connection": {
                    "id": existing.get("id").cloned().unwrap_or(Value::Null),
                    "name": conn_name,
                    "groups": conn_groups,
                    "allAccounts": existing.get("allAccounts").and_then(Value::as_bool).unwrap_or(false),
                },
                "tokenPath": tok_path.display().to_string(),
                "connectionsPath": conn_path.display().to_string(),
                "mcpConfig": snippet,
            });
            if !configured_clients.is_empty() {
                if let Some(obj) = payload.as_object_mut() {
                    obj.insert("clients".to_string(), Value::Array(configured_clients.clone()));
                }
            }
            if json_mode {
                let _ = write_stdout(&render_json(&payload));
            } else if !configured_clients.is_empty() {
                let _ = write_stdout(&format!(
                    "Using existing Maildust connection \"{conn_name}\" ({}).\n{}",
                    tok_path.display(),
                    format_configured_clients(&configured_clients)
                ));
            } else {
                let _ = write_stdout(&format!(
                    "Already initialised: connection \"{conn_name}\" matches {}.\n\
                     Pass flags (e.g. --groups) to update it, --client <claude|claude-code|cursor|codex> to configure an MCP client, --force to rotate the token, or --revoke to remove it.\n\n\
                     MCP config:\n{}",
                    tok_path.display(),
                    render_json(&snippet)
                ));
            }
            return 0;
        }

        let existing = connections[idx].clone();
        let next_name = name_override.unwrap_or_else(|| {
            existing
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Local CLI")
                .to_string()
        });
        let next_groups: Vec<String> = groups_override.unwrap_or_else(|| {
            existing
                .get("groups")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(ToString::to_string))
                        .collect()
                })
                .unwrap_or_else(|| vec!["read".to_string()])
        });
        let next_send_to = send_to_override.unwrap_or_else(|| {
            existing
                .get("sendTo")
                .and_then(Value::as_str)
                .unwrap_or("known")
                .to_string()
        });
        let (next_all_accounts, next_account_ids) = match accounts_override {
            Some(pair) => pair,
            None => (
                existing
                    .get("allAccounts")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                existing
                    .get("accountIds")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(ToString::to_string))
                            .collect()
                    })
                    .unwrap_or_default(),
            ),
        };

        let action_word = if force { "Rotate token for" } else { "Update" };
        if !is_fake_mode()
            && !confirm_interactively(&format!(
                "{action_word} connection \"{next_name}\" with groups [{}], sendTo={next_send_to}?",
                next_groups.join(", ")
            ))
        {
            return print_err("failed", "Cancelled.", "Nothing was changed.", json_mode);
        }

        connections = match read_existing_connections(&conn_path) {
            Ok(list) => list,
            Err(detail) => {
                return print_err(
                    "failed",
                    &detail,
                    "Fix or back up the connections file before running maildust init.",
                    json_mode,
                );
            }
        };
        prepared_clients = match prepare_mcp_clients(&home, &clients, &cmd_path) {
            Ok(list) => list,
            Err(detail) => {
                return print_err(
                    "failed",
                    &detail,
                    "Fix the MCP client config file and try again.",
                    json_mode,
                );
            }
        };
        let Some(fresh_idx) = existing_token
            .as_deref()
            .and_then(|tok| find_matching_connection_index(&connections, tok))
        else {
            return print_err(
                "notFound",
                "The connection was removed while waiting for confirmation.",
                "Run maildust init again if you want to create a new connection.",
                json_mode,
            );
        };
        let rotated_token = if force {
            match random_token() {
                Ok(t) => Some(t),
                Err(detail) => return print_err("failed", &detail, "Try again.", json_mode),
            }
        } else {
            None
        };
        let next_hash = match &rotated_token {
            Some(tok) => sha256_hex(tok.as_bytes()),
            None => connections[fresh_idx]
                .get("tokenHash")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        };
        let id = connections[fresh_idx]
            .get("id")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .unwrap_or_else(|| random_uuid_v4().unwrap_or_else(|_| "local-cli".to_string()));
        let created_at = connections[fresh_idx]
            .get("createdAt")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .unwrap_or_else(iso_utc_now);

        let mut updated_entry = json!({
            "id": id,
            "name": next_name,
            "accountIds": next_account_ids,
            "groups": next_groups,
            "sendTo": next_send_to,
            "createdAt": created_at,
            "tokenHash": next_hash,
        });
        if next_all_accounts {
            if let Some(obj) = updated_entry.as_object_mut() {
                obj.insert("allAccounts".to_string(), Value::Bool(true));
            }
        }
        connections[fresh_idx] = updated_entry;

        let file_json = render_json_line(&json!({ "connections": connections }));
        if let Err(detail) = write_owner_only(&conn_path, &file_json) {
            return print_err(
                "failed",
                &detail,
                "Check folder permissions and try again.",
                json_mode,
            );
        }
        if let Some(ref tok) = rotated_token {
            if let Err(detail) = write_owner_only(&tok_path, &format!("{tok}\n")) {
                return print_err(
                    "failed",
                    &detail,
                    "Check folder permissions and try again.",
                    json_mode,
                );
            }
        }

        let configured_clients = match commit_mcp_clients(&prepared_clients) {
            Ok(list) => list,
            Err(detail) => {
                return print_err(
                    "failed",
                    &detail,
                    "Check the MCP client config file and try again.",
                    json_mode,
                );
            }
        };

        let mut payload = json!({
            "created": false,
            "updated": true,
            "rotated": force,
            "connection": {
                "id": id,
                "name": next_name,
                "groups": next_groups,
                "sendTo": next_send_to,
                "allAccounts": next_all_accounts,
                "accountIds": next_account_ids,
            },
            "tokenPath": tok_path.display().to_string(),
            "connectionsPath": conn_path.display().to_string(),
            "mcpConfig": snippet,
        });
        if !configured_clients.is_empty() {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("clients".to_string(), Value::Array(configured_clients.clone()));
            }
        }
        if json_mode {
            let _ = write_stdout(&render_json(&payload));
        } else {
            let verb = if force {
                "Rotated token and updated"
            } else {
                "Updated"
            };
            let suffix = if configured_clients.is_empty() {
                String::new()
            } else {
                format!("\n{}", format_configured_clients(&configured_clients))
            };
            let _ = write_stdout(&format!(
                "{verb} Maildust connection \"{next_name}\" ({}).{suffix}",
                next_groups.join(", ")
            ));
        }
        return 0;
    }

    let name = name_override.unwrap_or_else(|| "Local CLI".to_string());
    let groups = groups_override.unwrap_or_else(|| vec!["read".to_string()]);
    let send_to = send_to_override.unwrap_or_else(|| "known".to_string());
    let (all_accounts, explicit_accounts) = accounts_override.unwrap_or((true, Vec::new()));

    let grants_beyond_read = groups.iter().any(|g| g != "read");
    if !is_fake_mode() && (grants_beyond_read || !connections.is_empty()) {
        if !confirm_interactively(&format!(
            "Create Maildust connection \"{name}\" with groups [{}], sendTo={send_to}?",
            groups.join(", ")
        )) {
            return print_err("failed", "Cancelled.", "Nothing was changed.", json_mode);
        }
        connections = match read_existing_connections(&conn_path) {
            Ok(list) => list,
            Err(detail) => {
                return print_err(
                    "failed",
                    &detail,
                    "Fix or back up the connections file before running maildust init.",
                    json_mode,
                );
            }
        };
        prepared_clients = match prepare_mcp_clients(&home, &clients, &cmd_path) {
            Ok(list) => list,
            Err(detail) => {
                return print_err(
                    "failed",
                    &detail,
                    "Fix the MCP client config file and try again.",
                    json_mode,
                );
            }
        };
    }

    let id = match random_uuid_v4() {
        Ok(v) => v,
        Err(detail) => return print_err("failed", &detail, "Try again.", json_mode),
    };
    let token = match random_token() {
        Ok(v) => v,
        Err(detail) => return print_err("failed", &detail, "Try again.", json_mode),
    };
    let token_hash = sha256_hex(token.as_bytes());
    let created_at = iso_utc_now();

    let mut entry = json!({
        "id": id,
        "name": name,
        "accountIds": explicit_accounts,
        "groups": groups,
        "sendTo": send_to,
        "createdAt": created_at,
        "tokenHash": token_hash,
    });
    if all_accounts {
        if let Some(obj) = entry.as_object_mut() {
            obj.insert("allAccounts".to_string(), Value::Bool(true));
        }
    }
    connections.push(entry);

    let file_json = render_json_line(&json!({ "connections": connections }));
    if let Err(detail) = write_owner_only(&conn_path, &file_json) {
        return print_err(
            "failed",
            &detail,
            "Check folder permissions and try again.",
            json_mode,
        );
    }
    if let Err(detail) = write_owner_only(&tok_path, &format!("{token}\n")) {
        return print_err(
            "failed",
            &detail,
            "Check folder permissions and try again.",
            json_mode,
        );
    }

    let configured_clients = match commit_mcp_clients(&prepared_clients) {
        Ok(list) => list,
        Err(detail) => {
            return print_err(
                "failed",
                &detail,
                "Check the MCP client config file and try again.",
                json_mode,
            );
        }
    };

    let mut payload = json!({
        "created": true,
        "connection": {
            "id": id,
            "name": name,
            "groups": groups,
            "sendTo": send_to,
            "allAccounts": all_accounts,
            "accountIds": explicit_accounts,
        },
        "tokenPath": tok_path.display().to_string(),
        "connectionsPath": conn_path.display().to_string(),
        "mcpConfig": snippet,
    });
    if !configured_clients.is_empty() {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("clients".to_string(), Value::Array(configured_clients.clone()));
        }
    }

    if json_mode {
        let _ = write_stdout(&render_json(&payload));
    } else {
        let scope_label = if all_accounts {
            "all accounts"
        } else {
            "selected accounts"
        };
        if !configured_clients.is_empty() {
            let _ = write_stdout(&format!(
                "Initialised Maildust connection \"{name}\" ({}, {scope_label}).\n\
                 Token saved (0600): {}\n\
                 {}\n\n\
                 Next step: run `maildust overview` (or restart your MCP client to load Maildust).",
                groups.join(", "),
                tok_path.display(),
                format_configured_clients(&configured_clients)
            ));
        } else {
            let _ = write_stdout(&format!(
                "Initialised Maildust connection \"{name}\" ({}, {scope_label}).\n\
                 Token saved (0600): {}\n\n\
                 Next steps:\n  \
                 1. Run `maildust overview` to verify mail access (starts Maildust or Maildust Helper automatically).\n  \
                 2. Run `maildust init --claude` (or --claude-code, --cursor, --codex) to register MCP automatically, or add:\n{}",
                groups.join(", "),
                tok_path.display(),
                render_json(&snippet)
            ));
        }
    }
    0
}

fn find_helper_resources(bundles: &[PathBuf]) -> Option<PathBuf> {
    bundles
        .iter()
        .find(|p| p.file_name().and_then(|s| s.to_str()) == Some("Maildust Helper.app"))
        .map(|p| p.join("Contents/Resources"))
        .filter(|p| p.is_dir())
}

fn fetch_overview_if_possible(ep: &Endpoint, token: &str) -> Option<Value> {
    let body = render_json_line(&json!({
        "operation": "overview",
        "payload": { "mailboxes": "all" }
    }));
    let resp = http_request(
        ep,
        "POST",
        "/local/call",
        Some(token),
        Some(&body),
        Duration::from_secs(5),
    )
    .ok()?;
    if resp.status != 200 {
        return None;
    }
    let parsed: Value = serde_json::from_str(&resp.body).ok()?;
    if parsed.get("ok").and_then(Value::as_bool) == Some(true) {
        parsed.get("value").cloned()
    } else {
        None
    }
}

struct TokenHealth {
    status: &'static str,
    token: Option<String>,
}

fn find_bundle<'a>(bundles: &'a [PathBuf], name: &str) -> Option<&'a PathBuf> {
    bundles
        .iter()
        .find(|p| p.file_name().and_then(|s| s.to_str()) == Some(name))
}

fn read_token_health(home: Option<&Path>) -> TokenHealth {
    if let Ok(tok) = read_token() {
        return TokenHealth {
            status: "ok",
            token: Some(tok),
        };
    }
    let Some(h) = home else {
        return TokenHealth {
            status: "missing",
            token: None,
        };
    };
    let status = match fs::metadata(token_path(h)) {
        Ok(meta) if (meta.mode() & OTHERS_MAY_READ) != 0 => "badPermissions",
        Ok(_) => "empty",
        Err(_) => "missing",
    };
    TokenHealth {
        status,
        token: None,
    }
}

fn server_owner<'a>(
    info: &'a crate::EndpointInfo,
    health: &'a crate::HealthDetail,
) -> &'a str {
    health
        .owner
        .as_deref()
        .or(info.owner.as_deref())
        .unwrap_or("app")
}

fn format_node_runtime(rt: &crate::node_runtime::NodeRuntime) -> String {
    if rt.run_as_node {
        format!("{} (Electron runtime)", rt.path.display())
    } else if let Some(ver) = &rt.version {
        format!("{} ({ver})", rt.path.display())
    } else {
        rt.path.display().to_string()
    }
}

pub(crate) fn run_status(
    args: &[String],
    write_stdout: &dyn Fn(&str) -> bool,
    print_err: &dyn Fn(&str, &str, &str, bool) -> i32,
) -> i32 {
    let mut json_mode = false;
    for arg in args {
        if arg == "-h" || arg == "--help" {
            let _ = write_stdout(
                "Show installed Maildust bundles, running server owner, token health and runtime.\n\n\
                 USAGE\n  maildust status [--json]",
            );
            return 0;
        } else if arg == "--json" {
            json_mode = true;
        } else {
            return print_err(
                "invalid",
                &format!("Unknown argument '{arg}'."),
                "Run maildust status --help.",
                json_mode,
            );
        }
    }

    let bundles = app_bundle_candidates();
    let app_installed = find_bundle(&bundles, "Maildust.app").map(|p| p.display().to_string());
    let helper_installed =
        find_bundle(&bundles, "Maildust Helper.app").map(|p| p.display().to_string());

    let endpoint_info = read_endpoint_info();
    let live_health = endpoint_info
        .as_ref()
        .and_then(|info| check_health_detail(&info.endpoint));

    let home = home_dir();
    let token_health = read_token_health(home.as_deref());

    let overview = match (&endpoint_info, &live_health, &token_health.token) {
        (Some(info), Some(_), Some(tok)) => fetch_overview_if_possible(&info.endpoint, tok),
        _ => None,
    };

    let helper_resources = find_helper_resources(&bundles);
    let node_runtime =
        resolve_node_runtime(helper_resources.as_deref()).map(|rt| format_node_runtime(&rt));

    let server_json = match (&endpoint_info, &live_health) {
        (Some(info), Some(health)) => json!({
            "running": true,
            "owner": server_owner(info, health),
            "pid": health.pid.or(info.pid),
            "url": format!("http://{}:{}", info.endpoint.host, info.endpoint.port),
        }),
        _ => json!({ "running": false }),
    };

    let report = json!({
        "server": server_json,
        "installed": {
            "app": app_installed,
            "helper": helper_installed,
        },
        "token": token_health.status,
        "nodeRuntime": node_runtime,
        "overview": overview,
    });

    if json_mode {
        let _ = write_stdout(&render_json(&report));
        return 0;
    }

    let mut lines = Vec::new();
    if let (Some(info), Some(health)) = (&endpoint_info, &live_health) {
        let owner = server_owner(info, health);
        let pid_str = health
            .pid
            .or(info.pid)
            .map(|p| format!(" (pid {p})"))
            .unwrap_or_default();
        lines.push(format!(
            "Server: running via {owner}{pid_str} at http://{}:{}",
            info.endpoint.host, info.endpoint.port
        ));
    } else {
        lines.push("Server: stopped (starts automatically on first CLI or MCP call)".to_string());
    }
    lines.push(format!(
        "Maildust.app: {}",
        app_installed.as_deref().unwrap_or("not installed")
    ));
    lines.push(format!(
        "Maildust Helper.app: {}",
        helper_installed.as_deref().unwrap_or("not installed")
    ));
    lines.push(format!("Token: {}", token_health.status));
    lines.push(format!(
        "Node runtime: {}",
        node_runtime.as_deref().unwrap_or(
            "not found (Node.js 22.13+ required in /opt/homebrew/bin/node, /usr/local/bin/node or /opt/local/bin/node for standalone Maildust Helper.app)"
        )
    ));
    if let Some(ov) = overview {
        let conn = ov
            .get("connection")
            .and_then(|c| c.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let accounts = ov
            .get("accounts")
            .and_then(Value::as_array)
            .map(|a| a.len())
            .unwrap_or(0);
        lines.push(format!("Connection: {conn} ({accounts} account(s) visible)"));
    } else if token_health.status == "missing" {
        lines.push("Next: run `maildust init` in your terminal to create a local CLI/MCP token.".to_string());
    }
    let _ = write_stdout(&lines.join("\n"));
    0
}

fn run_small_command(program: &str, args: &[&str]) -> Option<String> {
    let output = Command::new(program)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() { None } else { Some(text) }
}

fn read_bundle_short_version(bundle_path: &Path) -> Option<String> {
    let plist = fs::read_to_string(bundle_path.join("Contents/Info.plist")).ok()?;
    let key = "<key>CFBundleShortVersionString</key>";
    let after_key = plist.split_once(key)?.1;
    let after_open = after_key.split_once("<string>")?.1;
    let version = after_open.split_once("</string>")?.0.trim();
    if version.is_empty() {
        None
    } else {
        Some(version.to_string())
    }
}

fn read_helper_error_log(home: &Path) -> Option<String> {
    let raw = fs::read_to_string(home.join(".config/maildust/helper-error.log")).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(500).collect())
}

fn probe_mail_store(home: &Path) -> (&'static str, Option<String>) {
    let mail_root = home.join("Library/Mail");
    let entries = match fs::read_dir(&mail_root) {
        Ok(entries) => entries,
        Err(err) => {
            return match err.kind() {
                ErrorKind::PermissionDenied => ("permissionDenied", None),
                ErrorKind::NotFound => ("notFound", None),
                _ => ("unreadable", None),
            };
        }
    };
    let mut versions: Vec<(u32, String)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if let Some(rest) = name.strip_prefix('V')
            && let Ok(num) = rest.parse::<u32>()
        {
            versions.push((num, name));
        }
    }
    versions.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, name) in versions {
        let index_path = mail_root.join(&name).join("MailData/Envelope Index");
        match fs::metadata(&index_path) {
            Ok(_) => return ("readable", Some(name)),
            Err(err) if err.kind() == ErrorKind::PermissionDenied => {
                return ("permissionDenied", Some(name));
            }
            Err(_) => continue,
        }
    }
    ("notFound", None)
}

pub(crate) fn run_doctor(
    args: &[String],
    write_stdout: &dyn Fn(&str) -> bool,
    print_err: &dyn Fn(&str, &str, &str, bool) -> i32,
) -> i32 {
    let mut json_mode = false;
    for arg in args {
        if arg == "-h" || arg == "--help" {
            let _ = write_stdout(
                "Print a redacted compatibility and health report safe to share in bug reports (contains no mail content, addresses or tokens).\n\n\
                 USAGE\n  maildust doctor [--json]",
            );
            return 0;
        } else if arg == "--json" {
            json_mode = true;
        } else {
            return print_err(
                "invalid",
                &format!("Unknown argument '{arg}'."),
                "Run maildust doctor --help.",
                json_mode,
            );
        }
    }

    let os_version = if cfg!(target_os = "macos") {
        run_small_command("/usr/bin/sw_vers", &["-productVersion"])
    } else {
        run_small_command("uname", &["-r"])
    };
    let os_build = if cfg!(target_os = "macos") {
        run_small_command("/usr/bin/sw_vers", &["-buildVersion"])
    } else {
        None
    };

    let bundles = app_bundle_candidates();
    let app_path = find_bundle(&bundles, "Maildust.app");
    let helper_path = find_bundle(&bundles, "Maildust Helper.app");
    let app_version = app_path.and_then(|p| read_bundle_short_version(p));
    let helper_version = helper_path.and_then(|p| read_bundle_short_version(p));

    let helper_resources = find_helper_resources(&bundles);
    let node_runtime = resolve_node_runtime(helper_resources.as_deref());
    let node_runtime_json = node_runtime.as_ref().map(|rt| {
        json!({
            "path": rt.path.display().to_string(),
            "version": rt.version,
            "electronRuntime": rt.run_as_node,
        })
    });

    let home = home_dir();
    let helper_error = home.as_deref().and_then(read_helper_error_log);
    let (store_state, store_version) = match home.as_deref() {
        Some(h) => probe_mail_store(h),
        None => ("unreadable", None),
    };

    let endpoint_info = read_endpoint_info();
    let live_health = endpoint_info
        .as_ref()
        .and_then(|info| check_health_detail(&info.endpoint));

    let token_health = read_token_health(home.as_deref());

    let overview = match (&endpoint_info, &live_health, &token_health.token) {
        (Some(info), Some(_), Some(tok)) => fetch_overview_if_possible(&info.endpoint, tok),
        _ => None,
    };

    let live_redacted = overview.as_ref().map(|ov| {
        let accounts = ov
            .get("accounts")
            .and_then(Value::as_array)
            .map(|a| a.as_slice())
            .unwrap_or(&[]);
        let mut kinds: BTreeMap<String, usize> = BTreeMap::new();
        for account in accounts {
            let kind = account
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("other")
                .to_string();
            *kinds.entry(kind).or_insert(0) += 1;
        }
        let mailbox_count: usize = accounts
            .iter()
            .filter_map(|account| account.get("mailboxes").and_then(Value::as_array))
            .map(|mailboxes| mailboxes.len())
            .sum();
        let problems = ov
            .get("problems")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let time_zone = ov.get("timeZone").and_then(Value::as_str);
        json!({
            "accountCount": accounts.len(),
            "accountKinds": kinds,
            "mailboxCount": mailbox_count,
            "problems": problems,
            "timeZone": time_zone,
        })
    });

    let server_json = match (&endpoint_info, &live_health) {
        (Some(info), Some(health)) => json!({
            "running": true,
            "owner": server_owner(info, health),
            "pid": health.pid.or(info.pid),
        }),
        _ => json!({ "running": false }),
    };

    let report = json!({
        "platform": {
            "os": env::consts::OS,
            "arch": env::consts::ARCH,
            "osVersion": os_version,
            "osBuild": os_build,
        },
        "installed": {
            "app": app_path.map(|p| p.display().to_string()),
            "appVersion": app_version,
            "helper": helper_path.map(|p| p.display().to_string()),
            "helperVersion": helper_version,
        },
        "nodeRuntime": node_runtime_json,
        "helperError": helper_error,
        "mailStore": {
            "state": store_state,
            "version": store_version,
        },
        "token": token_health.status,
        "server": server_json,
        "live": live_redacted,
    });

    if json_mode {
        let _ = write_stdout(&render_json(&report));
        return 0;
    }

    let mut lines = Vec::new();
    let platform_desc = match (&os_version, &os_build) {
        (Some(v), Some(b)) => format!("{} {} ({b}, {})", env::consts::OS, v, env::consts::ARCH),
        (Some(v), None) => format!("{} {} ({})", env::consts::OS, v, env::consts::ARCH),
        _ => format!("{} ({})", env::consts::OS, env::consts::ARCH),
    };
    lines.push(format!("Platform: {platform_desc}"));
    lines.push(format!(
        "Maildust.app: {}",
        match (app_path, &app_version) {
            (Some(p), Some(v)) => format!("{} (v{v})", p.display()),
            (Some(p), None) => p.display().to_string(),
            (None, _) => "not installed".to_string(),
        }
    ));
    lines.push(format!(
        "Maildust Helper.app: {}",
        match (helper_path, &helper_version) {
            (Some(p), Some(v)) => format!("{} (v{v})", p.display()),
            (Some(p), None) => p.display().to_string(),
            (None, _) => "not installed".to_string(),
        }
    ));
    let node_desc = node_runtime
        .as_ref()
        .map(format_node_runtime)
        .unwrap_or_else(|| {
            "not found (install Node.js 22.13+ via Homebrew: `brew install node`)".to_string()
        });
    lines.push(format!("Node runtime: {node_desc}"));
    let store_desc = match &store_version {
        Some(v) => format!("{store_state} ({v})"),
        None => store_state.to_string(),
    };
    lines.push(format!("Mail store (terminal probe): {store_desc}"));
    lines.push(format!("Token: {}", token_health.status));
    if let (Some(info), Some(health)) = (&endpoint_info, &live_health) {
        lines.push(format!("Server: running via {}", server_owner(info, health)));
    } else {
        lines.push("Server: stopped".to_string());
    }
    if let Some(live) = &live_redacted {
        let count = live
            .get("accountCount")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let mailboxes = live
            .get("mailboxCount")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        lines.push(format!("Live summary: {count} account(s), {mailboxes} mailbox(es)"));
        if let Some(problems) = live.get("problems").and_then(Value::as_array) {
            for problem in problems {
                if let Some(text) = problem.as_str() {
                    lines.push(format!("Problem: {text}"));
                }
            }
        }
    }
    if let Some(err) = &helper_error {
        lines.push(format!("Last helper error: {err}"));
    }
    let _ = write_stdout(&lines.join("\n"));
    0
}
