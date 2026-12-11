use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::io::{self, Read, Write};
use std::time::Duration;

use crate::render::{render_json, render_json_line, render_text};
use crate::{
    Endpoint, HttpError, READ_TIMEOUT, ToolError, ensure_app_running, env_url_override,
    http_request, read_endpoint, read_token,
};

const MANIFEST_JSON: &str = include_str!("manifest.json");
const LOCAL_CALL_PATH: &str = "/local/call";

#[derive(Clone, Copy, PartialEq, Eq)]
enum ArgKind {
    String,
    Integer,
    Boolean,
    Array,
}

struct ArgSpec {
    name: String,
    cli_name: String,
    kind: ArgKind,
    required: bool,
    enum_values: Vec<String>,
    description: String,
}

struct ExampleSpec {
    command: String,
    description: String,
}

struct OperationSpec {
    tag: String,
    command: String,
    group: String,
    description: String,
    read_only: bool,
    destructive: bool,
    idempotent: bool,
    input: Value,
    output: Value,
    primary_arg: Option<ArgSpec>,
    flags: Vec<ArgSpec>,
    examples: Vec<ExampleSpec>,
}

struct Manifest {
    version: String,
    guide: String,
    operations: Vec<OperationSpec>,
}

fn str_field(obj: &Map<String, Value>, key: &str) -> String {
    obj.get(key)
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("manifest missing string field '{key}'"))
        .to_string()
}

fn bool_field(obj: &Map<String, Value>, key: &str) -> bool {
    obj.get(key)
        .and_then(Value::as_bool)
        .unwrap_or_else(|| panic!("manifest missing boolean field '{key}'"))
}

fn arr_field<'a>(obj: &'a Map<String, Value>, key: &str) -> &'a Vec<Value> {
    obj.get(key)
        .and_then(Value::as_array)
        .unwrap_or_else(|| panic!("manifest missing array field '{key}'"))
}

fn parse_arg_spec(value: &Value) -> ArgSpec {
    let obj = value.as_object().expect("manifest arg spec object");
    let kind = match str_field(obj, "kind").as_str() {
        "integer" => ArgKind::Integer,
        "boolean" => ArgKind::Boolean,
        "array" => ArgKind::Array,
        "string" => ArgKind::String,
        other => panic!("unexpected manifest arg kind '{other}'"),
    };
    let enum_values = match obj.get("enumValues") {
        Some(Value::Array(arr)) => arr
            .iter()
            .map(|v| v.as_str().expect("enum value string").to_string())
            .collect(),
        _ => Vec::new(),
    };
    ArgSpec {
        name: str_field(obj, "name"),
        cli_name: str_field(obj, "cliName"),
        kind,
        required: bool_field(obj, "required"),
        enum_values,
        description: str_field(obj, "description"),
    }
}

pub(crate) fn manifest_version() -> String {
    load_manifest().version
}

fn load_manifest() -> Manifest {
    let parsed: Value = serde_json::from_str(MANIFEST_JSON).expect("valid embedded manifest.json");
    let root = parsed.as_object().expect("manifest root object");
    let operations = arr_field(root, "operations")
        .iter()
        .map(|item| {
            let obj = item.as_object().expect("manifest operation object");
            let primary_arg = match obj.get("primaryArg") {
                Some(Value::Null) | None => None,
                Some(val) => Some(parse_arg_spec(val)),
            };
            let flags = arr_field(obj, "flags").iter().map(parse_arg_spec).collect();
            let examples = arr_field(obj, "examples")
                .iter()
                .map(|entry| {
                    let ex = entry.as_object().expect("manifest example object");
                    ExampleSpec {
                        command: str_field(ex, "command"),
                        description: str_field(ex, "description"),
                    }
                })
                .collect();
            OperationSpec {
                tag: str_field(obj, "tag"),
                command: str_field(obj, "command"),
                group: str_field(obj, "group"),
                description: str_field(obj, "description"),
                read_only: bool_field(obj, "readOnly"),
                destructive: bool_field(obj, "destructive"),
                idempotent: bool_field(obj, "idempotent"),
                input: obj.get("input").expect("manifest input schema").clone(),
                output: obj.get("output").expect("manifest output schema").clone(),
                primary_arg,
                flags,
                examples,
            }
        })
        .collect();
    Manifest {
        version: str_field(root, "version"),
        guide: str_field(root, "guide"),
        operations,
    }
}

fn write_stdout_line(text: &str) -> bool {
    let mut stdout = io::stdout().lock();
    writeln!(stdout, "{text}").is_ok() && stdout.flush().is_ok()
}

fn exit_code_for(code: &str) -> i32 {
    match code {
        "invalid" => 2,
        "notRunning" => 3,
        "unauthorized" => 4,
        "notPermitted" => 5,
        "notFound" => 6,
        "unavailable" => 7,
        _ => 8,
    }
}

fn print_error(code: &str, detail: &str, next: &str, json_mode: bool) -> i32 {
    if json_mode {
        eprintln!(
            "{}",
            render_json_line(&json!({
                "error": {
                    "code": code,
                    "detail": detail,
                    "next": next
                }
            }))
        );
    } else {
        eprintln!("{code}: {detail}\n{next}");
    }
    exit_code_for(code)
}

fn is_false_literal(value: &str) -> bool {
    matches!(value, "false" | "no" | "off" | "0" | "n")
}

fn is_true_literal(value: &str) -> bool {
    matches!(value, "true" | "yes" | "on" | "1" | "y")
}

fn read_boolean(
    flag_name: &str,
    inline_val: Option<&str>,
    next: Option<&String>,
    help_next: &str,
) -> Result<(bool, bool), ToolError> {
    if let Some(val) = inline_val {
        let lowered = val.to_ascii_lowercase();
        if is_false_literal(&lowered) {
            return Ok((false, false));
        }
        if is_true_literal(&lowered) {
            return Ok((true, false));
        }
        return Err((
            "invalid".into(),
            format!("Expected true or false for --{flag_name}, got '{val}'."),
            help_next.to_string(),
        ));
    }
    if let Some(token) = next {
        if is_false_literal(token) {
            return Ok((false, true));
        }
        if is_true_literal(token) {
            return Ok((true, true));
        }
    }
    Ok((true, false))
}

fn take_value(
    args: &[String],
    i: &mut usize,
    inline_val: Option<&str>,
    spec: &ArgSpec,
    help_next: &str,
) -> Result<String, ToolError> {
    if let Some(val) = inline_val {
        return Ok(val.to_string());
    }
    let Some(next) = args.get(*i + 1) else {
        return Err((
            "invalid".into(),
            format!("Missing value for flag --{}.", spec.cli_name),
            help_next.to_string(),
        ));
    };
    if next.starts_with("--") {
        return Err((
            "invalid".into(),
            format!("Missing value for flag --{}.", spec.cli_name),
            help_next.to_string(),
        ));
    }
    *i += 1;
    Ok(next.clone())
}

fn asks_for_json(args: &[String]) -> bool {
    let mut json_mode = false;
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        if arg == "--" {
            break;
        }
        if arg == "--no-json" {
            json_mode = false;
        } else if let Some(val) = arg.strip_prefix("--json=") {
            if let Ok((value, _)) = read_boolean("json", Some(val), None, "") {
                json_mode = value;
            }
        } else if arg == "--json" {
            if let Ok((value, consumed)) = read_boolean("json", None, args.get(i + 1), "") {
                json_mode = value;
                if consumed {
                    i += 1;
                }
            }
        }
        i += 1;
    }
    json_mode
}

fn canonical_command(cmd: &str) -> &str {
    match cmd {
        "conversation" => "conversations",
        other => other,
    }
}

fn first_sentence(text: &str) -> &str {
    match text.find(". ") {
        Some(idx) => &text[..=idx],
        None => text,
    }
}

fn kebab_case(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if ch.is_ascii_uppercase() {
            out.push('-');
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push(ch);
        }
    }
    out
}

fn resolve_enum_value(allowed: &[String], input: &str) -> Option<String> {
    allowed
        .iter()
        .find(|candidate| candidate.as_str() == input || kebab_case(candidate) == input)
        .cloned()
}

fn failed_batch_change(op_tag: &str, value: &Value) -> bool {
    if op_tag != "update" && op_tag != "sweep" {
        return false;
    }
    let Some(obj) = value.as_object() else {
        return false;
    };
    obj.get("dryRun").and_then(Value::as_bool) != Some(true)
        && obj.get("changed").and_then(Value::as_u64) == Some(0)
        && obj
            .get("failed")
            .and_then(Value::as_array)
            .map(|items| !items.is_empty())
            .unwrap_or(false)
}

fn print_root_help(manifest: &Manifest) {
    let mut out = format!(
        "maildust {}\n\nRead, organise, draft and send the owner's mail through the running Maildust app. Token: MAILDUST_ACCESS_TOKEN or ~/.config/maildust/token. Exit codes: 0 done, 2 invalid, 3 not running, 4 bad token, 5 not permitted, 6 not found, 7 unavailable, 8 failed. Start with maildust guide.\n\nUSAGE\n  maildust <command> [options]\n\nCOMMANDS",
        manifest.version
    );
    for op in &manifest.operations {
        out.push_str(&format!(
            "\n  {:<20} {}",
            op.command,
            first_sentence(&op.description)
        ));
    }
    out.push_str(&format!(
        "\n  {:<20} Create, update, or revoke a local connection token (owner interactive terminal only).",
        "init"
    ));
    out.push_str(&format!(
        "\n  {:<20} Show installed Maildust bundles, running server owner, token health and runtime.",
        "status"
    ));
    out.push_str(&format!(
        "\n  {:<20} Print a redacted compatibility and health report safe to share in bug reports.",
        "doctor"
    ));
    out.push_str(&format!(
        "\n  {:<20} Print each operation's group, effects, and input and output JSON Schemas, as JSON.",
        "schema"
    ));
    out.push_str(&format!(
        "\n  {:<20} Print the guide for agents: how to read, organise and send mail safely.",
        "guide"
    ));
    out.push_str(&format!(
        "\n  {:<20} Serve every operation this connection may use as MCP tools over stdio.",
        "mcp"
    ));
    out.push_str(
        "\n\nOPTIONS\n  -h, --help           Show help\n  --version            Show version",
    );
    let _ = write_stdout_line(&out);
}

fn print_operation_help(op: &OperationSpec) {
    let mut usage = format!("maildust {}", op.command);
    if let Some(arg) = &op.primary_arg {
        if arg.kind == ArgKind::Array {
            usage.push_str(&format!(" <{}>...", arg.cli_name));
        } else if arg.required {
            usage.push_str(&format!(" <{}>", arg.cli_name));
        } else {
            usage.push_str(&format!(" [{}]", arg.cli_name));
        }
    }
    usage.push_str(" [options]");
    let mut out = format!(
        "{} Needs the {} group.\n\nUSAGE\n  {}\n",
        op.description, op.group, usage
    );
    if let Some(arg) = &op.primary_arg {
        out.push_str("\nARGUMENTS");
        let suffix = if arg.kind == ArgKind::Array {
            " Or - to read them from stdin, one per line."
        } else if arg.enum_values.is_empty() {
            " Or - to read it from stdin."
        } else {
            ""
        };
        let choices = if arg.enum_values.is_empty() {
            String::new()
        } else {
            let formatted: Vec<String> = arg
                .enum_values
                .iter()
                .map(|value| {
                    let kebab = kebab_case(value);
                    if kebab == *value {
                        value.clone()
                    } else {
                        format!("{value} | {kebab}")
                    }
                })
                .collect();
            format!(" ({})", formatted.join(" | "))
        };
        out.push_str(&format!(
            "\n  {:<20} {}{}{}\n",
            arg.cli_name, arg.description, choices, suffix
        ));
    }
    out.push_str("\nOPTIONS");
    for flag in &op.flags {
        let meta = match flag.kind {
            ArgKind::Boolean => String::new(),
            ArgKind::Integer => " <int>".to_string(),
            ArgKind::Array => " <value>...".to_string(),
            ArgKind::String => {
                if flag.enum_values.is_empty() {
                    " <string>".to_string()
                } else {
                    format!(" <{}>", flag.enum_values.join("|"))
                }
            }
        };
        let value_hint = if flag.kind == ArgKind::Array {
            if op.tag == "overview" && flag.cli_name == "accounts" {
                " Alias: --account. Repeat for more, or give - to read them from stdin.".to_string()
            } else {
                " Repeat for more, or give - to read them from stdin.".to_string()
            }
        } else if flag.kind == ArgKind::String
            && (flag.cli_name == "body" || flag.cli_name == "file")
        {
            " Or - to read from stdin.".to_string()
        } else if flag.kind == ArgKind::Boolean
            && (flag.cli_name == "unread" || flag.cli_name == "attachments")
        {
            format!(" Pass --no-{} or --{}=false for false.", flag.cli_name, flag.cli_name)
        } else {
            String::new()
        };
        let req = if flag.required { " (required)" } else { "" };
        let column = format!("--{}{}", flag.cli_name, meta);
        out.push_str(&format!(
            "\n  {:<26} {}{}{}",
            column, flag.description, value_hint, req
        ));
    }
    if op.tag == "wait" {
        out.push_str(&format!(
            "\n  {:<26} Keep waiting from each mark until stopped, printing each changed conversation as one JSON line.",
            "--follow"
        ));
    }
    out.push_str(&format!(
        "\n  {:<26} Print the result as JSON instead of text.",
        "--json"
    ));
    out.push_str(&format!("\n  {:<26} Show help", "-h, --help"));
    if !op.examples.is_empty() {
        out.push_str("\n\nEXAMPLES");
        for ex in &op.examples {
            if ex.description.is_empty() {
                out.push_str(&format!("\n  {}", ex.command));
            } else {
                out.push_str(&format!("\n  {}\n    {}", ex.command, ex.description));
            }
        }
    }
    let _ = write_stdout_line(&out);
}

fn operation_info_json(op: &OperationSpec) -> Value {
    json!({
        "tag": op.tag,
        "command": op.command,
        "group": op.group,
        "description": op.description,
        "readOnly": op.read_only,
        "destructive": op.destructive,
        "idempotent": op.idempotent,
        "input": op.input,
        "output": op.output
    })
}

fn run_schema(manifest: &Manifest, args: &[String]) -> i32 {
    if args.iter().any(|a| a == "-h" || a == "--help") {
        let _ = write_stdout_line("Print each operation's group, effects, and input and output JSON Schemas, as JSON.\n\nUSAGE\n  maildust schema [operation]");
        return 0;
    }
    let mut positional: Vec<&String> = Vec::new();
    for arg in args {
        if arg.starts_with('-') {
            return print_error(
                "invalid",
                &format!("Unknown option: {arg}."),
                "Run maildust schema --help.",
                false,
            );
        }
        positional.push(arg);
    }
    if positional.len() > 1 {
        return print_error(
            "invalid",
            &format!("Unexpected extra argument '{}'.", positional[1]),
            "Run maildust schema --help.",
            false,
        );
    }
    if positional.is_empty() {
        let all: Vec<Value> = manifest.operations.iter().map(operation_info_json).collect();
        let _ = write_stdout_line(&render_json(&Value::Array(all)));
        return 0;
    }
    let query = canonical_command(positional[0]);
    if let Some(found) = manifest
        .operations
        .iter()
        .find(|op| op.command == query || op.tag == query)
    {
        let _ = write_stdout_line(&render_json(&operation_info_json(found)));
        return 0;
    }
    eprintln!("invalid: There is no operation {query}.\nRun maildust schema to list them.");
    2
}

struct ParsedInvocation {
    payload: Map<String, Value>,
    json_mode: bool,
    follow: bool,
    show_help: bool,
}

fn parse_operation_args(
    op: &OperationSpec,
    args: &[String],
) -> Result<ParsedInvocation, ToolError> {
    let help_next = format!("Run maildust {} --help.", op.command);
    let mut payload = Map::new();
    let mut arrays: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut positionals: Vec<String> = Vec::new();
    let mut json_mode = false;
    let mut follow = false;
    let mut after_double_dash = false;
    let mut i = 0;

    while i < args.len() {
        let arg = &args[i];
        if !after_double_dash && arg == "--" {
            after_double_dash = true;
            i += 1;
            continue;
        }
        if !after_double_dash && (arg == "-h" || arg == "--help") {
            return Ok(ParsedInvocation {
                payload,
                json_mode,
                follow,
                show_help: true,
            });
        }
        if !after_double_dash && arg.starts_with("--") {
            let body = &arg[2..];
            let (raw_name, inline_val) = match body.split_once('=') {
                Some((k, v)) => (k, Some(v)),
                None => (body, None),
            };
            if raw_name == "json" {
                let (value, consumed) = read_boolean("json", inline_val, args.get(i + 1), &help_next)?;
                json_mode = value;
                if consumed {
                    i += 1;
                }
                i += 1;
                continue;
            }
            if raw_name == "no-json" {
                if inline_val.is_some() {
                    return Err((
                        "invalid".into(),
                        "--no-json takes no value; use --json=false.".into(),
                        help_next,
                    ));
                }
                json_mode = false;
                i += 1;
                continue;
            }
            if op.tag == "wait" && raw_name == "follow" {
                let (value, consumed) = read_boolean("follow", inline_val, args.get(i + 1), &help_next)?;
                follow = value;
                if consumed {
                    i += 1;
                }
                i += 1;
                continue;
            }
            if op.tag == "wait" && raw_name == "no-follow" {
                if inline_val.is_some() {
                    return Err((
                        "invalid".into(),
                        "--no-follow takes no value; use --follow=false.".into(),
                        help_next,
                    ));
                }
                follow = false;
                i += 1;
                continue;
            }
            if let Some(negated) = raw_name.strip_prefix("no-") {
                if let Some(spec) = op
                    .flags
                    .iter()
                    .find(|f| f.cli_name == negated && f.kind == ArgKind::Boolean)
                {
                    if inline_val.is_some() {
                        return Err((
                            "invalid".into(),
                            format!(
                                "--{raw_name} takes no value; use --{}=false.",
                                spec.cli_name
                            ),
                            help_next,
                        ));
                    }
                    payload.insert(spec.name.clone(), Value::Bool(false));
                    i += 1;
                    continue;
                }
            }
            let flag_name = if op.tag == "overview" && raw_name == "account" {
                "accounts"
            } else {
                raw_name
            };
            let Some(spec) = op.flags.iter().find(|f| f.cli_name == flag_name) else {
                return Err((
                    "invalid".into(),
                    format!("Unknown option: --{raw_name}."),
                    help_next,
                ));
            };
            match spec.kind {
                ArgKind::Boolean => {
                    let (value, consumed) =
                        read_boolean(&spec.cli_name, inline_val, args.get(i + 1), &help_next)?;
                    if consumed {
                        i += 1;
                    }
                    payload.insert(spec.name.clone(), Value::Bool(value));
                }
                ArgKind::Integer => {
                    if payload.contains_key(&spec.name) {
                        return Err((
                            "invalid".into(),
                            format!("Option --{} can only be given once.", spec.cli_name),
                            help_next,
                        ));
                    }
                    let raw_val = take_value(args, &mut i, inline_val, spec, &help_next)?;
                    let n: i64 = raw_val.parse().map_err(|_| {
                        (
                            "invalid".into(),
                            format!(
                                "Expected an integer for --{}, got '{raw_val}'.",
                                spec.cli_name
                            ),
                            help_next.clone(),
                        )
                    })?;
                    payload.insert(spec.name.clone(), Value::Number(n.into()));
                }
                ArgKind::String => {
                    if payload.contains_key(&spec.name) {
                        return Err((
                            "invalid".into(),
                            format!("Option --{} can only be given once.", spec.cli_name),
                            help_next,
                        ));
                    }
                    let raw_val = take_value(args, &mut i, inline_val, spec, &help_next)?;
                    if raw_val != "-"
                        && !spec.enum_values.is_empty()
                        && !spec.enum_values.iter().any(|allowed| allowed == &raw_val)
                    {
                        return Err((
                            "invalid".into(),
                            format!(
                                "Expected one of {} for --{}, got '{raw_val}'.",
                                spec.enum_values.join(", "),
                                spec.cli_name
                            ),
                            help_next,
                        ));
                    }
                    payload.insert(spec.name.clone(), Value::String(raw_val));
                }
                ArgKind::Array => {
                    let raw_val = take_value(args, &mut i, inline_val, spec, &help_next)?;
                    arrays.entry(spec.name.clone()).or_default().push(raw_val);
                }
            }
            i += 1;
            continue;
        }
        if !after_double_dash && arg.starts_with('-') && arg != "-" {
            return Err((
                "invalid".into(),
                format!("Unknown option: {arg}."),
                help_next,
            ));
        }
        positionals.push(arg.clone());
        i += 1;
    }

    for (name, items) in arrays {
        if !items.is_empty() {
            payload.insert(
                name,
                Value::Array(items.into_iter().map(Value::String).collect()),
            );
        }
    }

    if let Some(primary) = &op.primary_arg {
        if positionals.is_empty() {
            if primary.required {
                return Err((
                    "invalid".into(),
                    format!("Missing required argument <{}>.", primary.cli_name),
                    help_next,
                ));
            }
        } else {
            match primary.kind {
                ArgKind::Array => {
                    payload.insert(
                        primary.name.clone(),
                        Value::Array(positionals.into_iter().map(Value::String).collect()),
                    );
                }
                _ => {
                    if positionals.len() > 1 {
                        return Err((
                            "invalid".into(),
                            format!("Unexpected extra argument '{}'.", positionals[1]),
                            help_next,
                        ));
                    }
                    let val = positionals.into_iter().next().unwrap();
                    let resolved = if val != "-" && !primary.enum_values.is_empty() {
                        match resolve_enum_value(&primary.enum_values, &val) {
                            Some(canonical) => canonical,
                            None => {
                                return Err((
                                    "invalid".into(),
                                    format!(
                                        "Expected one of {} for <{}>, got '{val}'.",
                                        primary.enum_values.join(", "),
                                        primary.cli_name
                                    ),
                                    help_next,
                                ));
                            }
                        }
                    } else {
                        val
                    };
                    payload.insert(primary.name.clone(), Value::String(resolved));
                }
            }
        }
    } else if !positionals.is_empty() {
        return Err((
            "invalid".into(),
            format!("Unexpected argument '{}'.", positionals[0]),
            help_next,
        ));
    }

    for flag in &op.flags {
        if flag.required && !payload.contains_key(&flag.name) {
            return Err((
                "invalid".into(),
                format!("Missing required option --{}.", flag.cli_name),
                help_next,
            ));
        }
    }

    Ok(ParsedInvocation {
        payload,
        json_mode,
        follow,
        show_help: false,
    })
}

fn resolve_stdin(payload: &mut Map<String, Value>) -> Result<(), ToolError> {
    let mut stdin_keys: Vec<(String, bool)> = Vec::new();
    for (key, value) in payload.iter() {
        if value.as_str() == Some("-") {
            stdin_keys.push((key.clone(), false));
        } else if let Some(arr) = value.as_array() {
            if arr.iter().any(|item| item.as_str() == Some("-")) {
                if arr.len() > 1 {
                    return Err((
                        "invalid".into(),
                        "Only one value can come from stdin, given alone.".into(),
                        "Pass the others on the command line.".into(),
                    ));
                }
                stdin_keys.push((key.clone(), true));
            }
        }
    }
    if stdin_keys.len() > 1 {
        return Err((
            "invalid".into(),
            "Only one value can come from stdin, given alone.".into(),
            "Pass the others on the command line.".into(),
        ));
    }
    if let Some((key, is_array)) = stdin_keys.into_iter().next() {
        let mut text = String::new();
        io::stdin().read_to_string(&mut text).map_err(|_| {
            (
                "invalid".into(),
                "Could not read from stdin.".into(),
                "Pass the value on the command line instead.".into(),
            )
        })?;
        if is_array {
            let items: Vec<Value> = text
                .split('\n')
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(|line| Value::String(line.to_string()))
                .collect();
            payload.insert(key, Value::Array(items));
        } else {
            let single = text
                .strip_suffix('\n')
                .map(|s| s.strip_suffix('\r').unwrap_or(s))
                .unwrap_or(&text);
            payload.insert(key, Value::String(single.to_string()));
        }
    }
    Ok(())
}

fn did_not_answer() -> ToolError {
    (
        "notRunning".into(),
        "Maildust did not answer.".into(),
        "Ask the owner to open Maildust, then try again.".into(),
    )
}

fn call_server_once(
    endpoint: &Endpoint,
    token: &str,
    operation: &str,
    payload: &Value,
    timeout: Duration,
) -> Result<Result<Value, ToolError>, HttpError> {
    let body = render_json_line(&json!({
        "operation": operation,
        "payload": payload
    }));
    let resp = http_request(
        endpoint,
        "POST",
        LOCAL_CALL_PATH,
        Some(token),
        Some(&body),
        timeout,
    )?;
    if resp.status == 401 {
        return Ok(Err((
            "unauthorized".into(),
            "The token was rejected.".into(),
            "Check MAILDUST_ACCESS_TOKEN or ~/.config/maildust/token against Maildust.".into(),
        )));
    }
    let parsed: Value = serde_json::from_str(&resp.body).map_err(|_| HttpError::Transport)?;
    if parsed.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(Ok(parsed.get("value").cloned().unwrap_or(Value::Null)));
    }
    if let Some(err) = parsed.get("error").and_then(Value::as_object) {
        let code = err
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("failed")
            .to_string();
        let detail = err
            .get("detail")
            .and_then(Value::as_str)
            .unwrap_or("The call failed.")
            .to_string();
        let next = err
            .get("next")
            .and_then(Value::as_str)
            .unwrap_or("Try again in a moment.")
            .to_string();
        return Ok(Err((code, detail, next)));
    }
    Ok(Err((
        "failed".into(),
        "The server returned an unexpected response.".into(),
        "Try again in a moment.".into(),
    )))
}

fn invoke_operation(op: &OperationSpec, payload: &Value) -> Result<Value, ToolError> {
    let token = read_token()?;
    let mut endpoint = match read_endpoint() {
        Some(ep) => ep,
        None => {
            if env_url_override().is_some() {
                return Err((
                    "failed".into(),
                    "MAILDUST_URL is not a valid local Maildust URL.".into(),
                    "Check MAILDUST_URL or unset it to use the running Maildust app.".into(),
                ));
            }
            ensure_app_running()?
        }
    };

    match call_server_once(&endpoint, &token, &op.tag, payload, READ_TIMEOUT) {
        Ok(res) => res,
        Err(err) => {
            let may_retry = matches!(err, HttpError::ConnectRefused) || op.idempotent;
            if !may_retry || env_url_override().is_some() {
                return Err(did_not_answer());
            }
            endpoint = ensure_app_running()?;
            match call_server_once(&endpoint, &token, &op.tag, payload, READ_TIMEOUT) {
                Ok(res) => res,
                Err(_) => Err(did_not_answer()),
            }
        }
    }
}

fn run_follow_wait(op: &OperationSpec, mut payload: Map<String, Value>) -> i32 {
    loop {
        let result = match invoke_operation(op, &Value::Object(payload.clone())) {
            Ok(val) => val,
            Err((code, detail, next)) => return print_error(&code, &detail, &next, true),
        };
        if let Some(changes) = result.get("changes").and_then(Value::as_array) {
            for change in changes {
                if !write_stdout_line(&render_json_line(change)) {
                    return 0;
                }
            }
        }
        if result.get("more").and_then(Value::as_bool) == Some(true)
            && !write_stdout_line("{\"more\":true}")
        {
            return 0;
        }
        if result.get("missed").and_then(Value::as_bool) == Some(true)
            && !write_stdout_line("{\"missed\":true}")
        {
            return 0;
        }
        if let Some(mark) = result.get("mark").cloned() {
            payload.insert("after".to_string(), mark);
        }
    }
}

pub fn run_cli(args: &[String]) -> i32 {
    let manifest = load_manifest();
    let Some(cmd) = args.first() else {
        print_root_help(&manifest);
        return 0;
    };
    if cmd == "-h" || cmd == "--help" {
        print_root_help(&manifest);
        return 0;
    }
    if cmd == "--version" {
        let _ = write_stdout_line(&format!("maildust v{}", manifest.version));
        return 0;
    }
    let rest = &args[1..];
    if cmd == "guide" {
        if rest.iter().any(|a| a == "-h" || a == "--help") {
            let _ = write_stdout_line("Print the guide for agents: how to read, organise and send mail safely.\n\nUSAGE\n  maildust guide");
            return 0;
        }
        if let Some(extra) = rest.first() {
            return print_error(
                "invalid",
                &format!("Unexpected argument '{extra}'."),
                "Run maildust guide --help.",
                false,
            );
        }
        let _ = write_stdout_line(&manifest.guide);
        return 0;
    }
    if cmd == "init" {
        return crate::init::run_init(rest, &write_stdout_line, &print_error);
    }
    if cmd == "status" {
        return crate::init::run_status(rest, &write_stdout_line, &print_error);
    }
    if cmd == "doctor" {
        return crate::init::run_doctor(rest, &write_stdout_line, &print_error);
    }
    if cmd == "schema" {
        return run_schema(&manifest, rest);
    }
    if cmd == "mcp" {
        if rest.iter().any(|a| a == "-h" || a == "--help") {
            let _ = write_stdout_line("Serve every operation this connection may use as MCP tools over stdio, for an MCP client to start. The tool list follows the connection's groups as the owner changes them.\n\nUSAGE\n  maildust mcp");
            return 0;
        }
        return print_error(
            "invalid",
            "maildust mcp takes no arguments.",
            "Run maildust mcp --help.",
            asks_for_json(rest),
        );
    }

    let lookup_cmd = canonical_command(cmd);
    let Some(op) = manifest.operations.iter().find(|o| o.command == lookup_cmd) else {
        return print_error(
            "invalid",
            &format!("Unknown command: {cmd}."),
            "Run maildust --help.",
            asks_for_json(args),
        );
    };

    let mut parsed = match parse_operation_args(op, rest) {
        Ok(p) => p,
        Err((code, detail, next)) => {
            return print_error(&code, &detail, &next, asks_for_json(rest));
        }
    };
    if parsed.show_help {
        print_operation_help(op);
        return 0;
    }
    if let Err((code, detail, next)) = resolve_stdin(&mut parsed.payload) {
        return print_error(&code, &detail, &next, parsed.json_mode || parsed.follow);
    }
    if parsed.follow {
        return run_follow_wait(op, parsed.payload);
    }

    match invoke_operation(op, &Value::Object(parsed.payload)) {
        Ok(value) => {
            if parsed.json_mode {
                let _ = write_stdout_line(&render_json(&value));
            } else {
                let _ = write_stdout_line(&render_text(&value));
            }
            if failed_batch_change(&op.tag, &value) {
                exit_code_for("failed")
            } else {
                0
            }
        }
        Err((code, detail, next)) => print_error(&code, &detail, &next, parsed.json_mode),
    }
}
