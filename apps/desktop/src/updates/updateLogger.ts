// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Writes timestamped updater diagnostics synchronously to the app log directory.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export interface UpdateLogger {
  info(message?: unknown): void;
  warn(message?: unknown): void;
  error(message?: unknown): void;
}

const DEFAULT_MAX_BYTES = 256 * 1024;

function formatLogMessage(message: unknown): string {
  if (typeof message === "string") return message;
  if (message instanceof Error) return message.stack ?? message.message;
  try {
    const serialized = JSON.stringify(message);
    return serialized ?? String(message);
  } catch {
    return String(message);
  }
}

function rotateIfNeeded(logPath: string, maxBytes: number): void {
  let size: number;
  try {
    size = NodeFS.statSync(logPath).size;
  } catch {
    return;
  }
  if (size < maxBytes) return;
  try {
    NodeFS.renameSync(logPath, `${logPath}.prev`);
  } catch {
    NodeFS.truncateSync(logPath, 0);
  }
}

/** Creates an append-only updater file logger with single-backup rotation that never throws. */
export function createUpdateFileLogger(
  logPath: string,
  maxBytes = DEFAULT_MAX_BYTES,
): UpdateLogger {
  let directoryReady = false;

  function write(level: "INFO" | "WARN" | "ERROR", message?: unknown): void {
    if (message === undefined) return;
    const text = formatLogMessage(message).trimEnd();
    if (text === "") return;
    const line = `${new Date().toISOString()} [${level}] ${text}\n`;
    try {
      if (!directoryReady) {
        NodeFS.mkdirSync(NodePath.dirname(logPath), { recursive: true });
        directoryReady = true;
      }
      rotateIfNeeded(logPath, maxBytes);
      NodeFS.appendFileSync(logPath, line, { encoding: "utf8", mode: 0o600 });
    } catch {
      directoryReady = false;
    }
  }

  return {
    info(message?: unknown) {
      write("INFO", message);
    },
    warn(message?: unknown) {
      write("WARN", message);
    },
    error(message?: unknown) {
      write("ERROR", message);
    },
  };
}
