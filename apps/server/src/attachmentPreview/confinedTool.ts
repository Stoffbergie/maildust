// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- A confined tool needs its own process group, rlimits and a memory watch, which only Node's spawn gives; its watch timers live and die with the process.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

export type ConfinedTool = "/usr/bin/sips" | "/usr/bin/textutil";

export interface ConfinedRun {
  readonly tool: ConfinedTool;
  readonly args: ReadonlyArray<string>;
  /** The job's private folder, holding its one input and its one output. */
  readonly jobDirectory: string;
  /** Standard output past this many bytes stops the tool. */
  readonly outputLimitBytes: number;
  /** No file the tool writes may grow past this many bytes. */
  readonly fileSizeLimitBytes: number;
  /** Resident memory past this many bytes stops the tool. */
  readonly memoryLimitBytes: number;
}

export type StopReason = "time" | "cpu" | "memory" | "output" | "fileSize" | "failed";

export type ConfinedResult =
  | {
      readonly _tag: "finished";
      readonly exitCode: number;
      readonly output: Uint8Array;
      /** True when the output reached its limit and the tool was stopped there. */
      readonly cut: boolean;
    }
  | { readonly _tag: "stopped"; readonly reason: StopReason };

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const PS = "/bin/ps";
const CPU_SECONDS = 8;
const WALL_MILLIS = 10_000;
const MEMORY_CHECK_MILLIS = 150;
const FILE_SIZE_BLOCK_BYTES = 512;
const CPU_LIMIT_EXIT = 128 + 24;
const FILE_SIZE_LIMIT_EXIT = 128 + 25;

/**
 * Sets the kernel limits, starts the tool, and watches the server: the moment the server is gone,
 * however it went, the tool is killed and its job folder, with the copied attachment, removed. It
 * answers with the tool's own exit status.
 */
const WATCHED_RUN = [
  'ulimit -t "$1" && ulimit -f "$2" || exit 125',
  'server="$3"',
  'job="$4"',
  "shift 4",
  '"$@" &',
  "tool=$!",
  '( while kill -0 "$server" 2>/dev/null; do sleep 1; done; kill -KILL "$tool" 2>/dev/null; rm -rf "$job" ) </dev/null >/dev/null 2>&1 &',
  "watcher=$!",
  'wait "$tool"',
  "status=$?",
  'kill "$watcher" 2>/dev/null',
  'exit "$status"',
].join("\n");

/** Every tool's process group still running, with its job folder, so shutdown can stop them all first. */
const activeGroups = new Map<number, string>();
let shutdownHooked = false;
/** False once shutdown has begun: from then on no tool is started. */
let admitting = true;

function killGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {}
}

/** Kills every running tool's whole process group at once; runs as soon as shutdown begins. */
export function stopAllTools() {
  admitting = false;
  for (const [pid, jobDirectory] of activeGroups) {
    killGroup(pid);
    NodeFS.rmSync(jobDirectory, { recursive: true, force: true });
  }
  activeGroups.clear();
}

/** Stops every tool as soon as the server is told to stop; called once when the tools are set up. */
export function hookShutdown() {
  if (shutdownHooked) return;
  shutdownHooked = true;
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.prependListener(signal, stopAllTools);
  process.on("exit", stopAllTools);
}

function quoted(path: string): string {
  return `"${path.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function ancestorsOf(path: string): ReadonlyArray<string> {
  const ancestors: Array<string> = [];
  let current = path;
  while (current !== "/" && current !== "") {
    current = current.slice(0, current.lastIndexOf("/")) || "/";
    ancestors.push(current);
  }
  return ancestors;
}

function escapedForPattern(path: string): string {
  return path.replace(/[.^$|()[\]{}*+?\\]/g, "\\$&");
}

const HEX = "[0-9A-F]";
const NAME_CHARACTER = "[0-9A-Za-z]";

/**
 * A UUID in capitals, each character's class written out, since the sandbox's patterns mishandle
 * `{n}` and refuse a long string.
 */
const UUID_PATTERN = [8, 4, 4, 4, 12].map((length) => HEX.repeat(length)).join("-");

/**
 * The sandbox a tool runs in, written out from nothing allowed. Each rule was found by running
 * `sips` and `textutil` on every sample type and kept only if a job's output differed from an
 * unconfined run without it:
 * - running the tool's own binary, and reading it;
 * - reading and writing the contents of its job folder, but not replacing the folder itself;
 * - looking up the folders above the job folder and the user's temporary folder;
 * - the two scratch names `sips` always uses directly in the user's temporary folder, a capital
 *   UUID and a dot, that UUID and six letters or digits, matched exactly;
 * - reading `/`, `/var` and `/usr/bin`, which resolving any path needs;
 * - reading the system fonts, for a PDF that names a font it does not carry;
 * - reading the ApplicationServices framework, the system appearance bundle, the video decoder
 *   plug-ins and the ICU data, which drawing pages, `textutil` and HEIC decoding read;
 * - Mach service lookups and IOKit connections by any name, which HEIC decoding needs and whose
 *   names the sandbox does not report, so they could not be narrowed.
 * Nothing else: no network, no other program, no sysctl, no shared memory, no other file.
 */
export function sandboxProfile(workDirectory: string, userTemporaryDirectory: string): string {
  const metadata = [...ancestorsOf(`${workDirectory}/job`), userTemporaryDirectory];
  const temporary = escapedForPattern(userTemporaryDirectory);
  return [
    "(version 1)",
    "(deny default)",
    '(allow process-exec file-read* (literal (param "TOOL")))',
    '(allow file-read* (literal (param "JOB")))',
    '(allow file-read* file-write* (require-all (subpath (param "JOB")) (require-not (literal (param "JOB")))))',
    `(allow file-read-metadata ${[...new Set(metadata)].map((path) => `(literal ${quoted(path)})`).join(" ")})`,
    `(allow file-read* file-write* (regex #"^${temporary}/${UUID_PATTERN}$"))`,
    `(allow file-read* file-write* (regex #"^${temporary}/\\.${UUID_PATTERN}-${NAME_CHARACTER.repeat(6)}$"))`,
    '(allow file-read* (literal "/") (literal "/var") (literal "/usr/bin"))',
    '(allow file-read* (subpath "/System/Library/Fonts"))',
    '(allow file-read* (subpath "/System/Library/Frameworks/ApplicationServices.framework") (subpath "/System/Library/CoreServices/SystemAppearance.bundle") (subpath "/System/Library/Video/Plug-Ins") (subpath "/usr/share/icu"))',
    "(allow mach-lookup)",
    "(allow iokit-open)",
  ].join("\n");
}

/** The resident memory of every process in a group, the tool and its watchers together. */
function groupResidentKilobytes(group: number): Promise<number> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(PS, ["-axo", "pgid=,rss="], (error, stdout) => {
      if (error !== null) {
        resolve(0);
        return;
      }
      let total = 0;
      for (const line of stdout.split("\n")) {
        const [pgid, rss] = line.trim().split(/\s+/);
        if (Number(pgid) === group) total += Number(rss) || 0;
      }
      resolve(total);
    });
  });
}

/**
 * Runs one of macOS's tools on a file inside the sandbox, with its CPU time and the size of any
 * file it writes capped by the kernel, its standard output and resident memory watched, and a
 * wall-clock limit. It runs in its own process group, and the whole group is killed whenever it
 * stops early or the caller gives up, so nothing it started is left behind.
 */
export function runConfined(
  profile: string,
  run: ConfinedRun,
  signal: AbortSignal,
): Promise<ConfinedResult> {
  hookShutdown();
  return new Promise((resolve) => {
    if (!admitting || signal.aborted) {
      resolve({ _tag: "stopped", reason: "failed" });
      return;
    }
    const fileSizeBlocks = Math.max(1, Math.ceil(run.fileSizeLimitBytes / FILE_SIZE_BLOCK_BYTES));
    const child = NodeChildProcess.spawn(
      "/bin/sh",
      [
        "-c",
        WATCHED_RUN,
        "sh",
        String(CPU_SECONDS),
        String(fileSizeBlocks),
        String(process.pid),
        run.jobDirectory,
        SANDBOX_EXEC,
        "-p",
        profile,
        "-D",
        `TOOL=${run.tool}`,
        "-D",
        `JOB=${run.jobDirectory}`,
        run.tool,
        ...run.args,
      ],
      {
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
        env: { TMPDIR: `${run.jobDirectory}/`, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
      },
    );
    const chunks: Array<Buffer> = [];
    let outputBytes = 0;
    let stopped: StopReason | null = null;
    let settled = false;
    const group = child.pid;
    if (group !== undefined) activeGroups.set(group, run.jobDirectory);

    const stop = (reason: StopReason) => {
      if (stopped !== null) return;
      stopped = reason;
      if (group !== undefined) killGroup(group);
    };
    const wallTimer = setTimeout(() => stop("time"), WALL_MILLIS);
    const memoryTimer = setInterval(() => {
      if (group === undefined) return;
      void groupResidentKilobytes(group).then((kilobytes) => {
        if (kilobytes * 1024 > run.memoryLimitBytes) stop("memory");
      });
    }, MEMORY_CHECK_MILLIS);
    const onAbort = () => stop("failed");
    signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      if (stopped !== null) return;
      const room = run.outputLimitBytes - outputBytes;
      chunks.push(chunk.subarray(0, Math.max(0, room)));
      outputBytes += chunk.length;
      if (outputBytes > run.outputLimitBytes) stop("output");
    });

    const finish = (result: ConfinedResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(wallTimer);
      clearInterval(memoryTimer);
      signal.removeEventListener("abort", onAbort);
      if (group !== undefined) {
        killGroup(group);
        activeGroups.delete(group);
      }
      resolve(result);
    };
    child.on("error", () => finish({ _tag: "stopped", reason: "failed" }));
    child.on("close", (code, exitSignal) => {
      if (stopped === "output") {
        const output = new Uint8Array(Buffer.concat(chunks));
        finish({ _tag: "finished", exitCode: 0, output, cut: true });
        return;
      }
      if (stopped !== null) {
        finish({ _tag: "stopped", reason: stopped });
        return;
      }
      if (exitSignal === "SIGXCPU" || code === CPU_LIMIT_EXIT) {
        finish({ _tag: "stopped", reason: "cpu" });
        return;
      }
      if (exitSignal === "SIGXFSZ" || code === FILE_SIZE_LIMIT_EXIT) {
        finish({ _tag: "stopped", reason: "fileSize" });
        return;
      }
      if (code === null) {
        finish({ _tag: "stopped", reason: "failed" });
        return;
      }
      const output = new Uint8Array(Buffer.concat(chunks));
      finish({ _tag: "finished", exitCode: code, output, cut: false });
    });
  });
}
