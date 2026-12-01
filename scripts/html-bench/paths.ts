// @effect-diagnostics nodeBuiltinImport:off -- A development script.
import * as NodeOs from "node:os";

/** Where the benchmark keeps its results: outside the repository, and kept across restarts. */
export const BENCH_ROOT = `${NodeOs.homedir()}/Library/Caches/mailbridge-bench/html`;

/** The static pass: one line of features per HTML message. */
export const SCAN_FILE = `${BENCH_ROOT}/static/messages.jsonl`;
