// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- A confined tool needs its own process group, rlimits and a memory watch, which only Node's spawn gives; its watch timers live and die with the process.
import * as NodeChildProcess from "node:child_process";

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
const LIMITS_THEN_RUN = 'ulimit -t "$1" && ulimit -f "$2" && shift 2 && exec "$@"';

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

/**
 * The sandbox a tool runs in: nothing is allowed unless named. It may run only its own binary,
 * read the system's libraries, fonts and colour profiles, read and write inside its job folder,
 * and create the UUID-named scratch file `sips` insists on making directly in the user's
 * temporary folder. It cannot reach the network, start another program, or read anything else.
 */
export function sandboxProfile(workDirectory: string, userTemporaryDirectory: string): string {
  const metadata = [
    ...ancestorsOf(`${workDirectory}/job`),
    ...ancestorsOf(`${userTemporaryDirectory}/x`),
  ];
  const anyPart = "[^/]+";
  const uuidShaped = [anyPart, anyPart, anyPart, anyPart, anyPart].join("-");
  return [
    "(version 1)",
    "(deny default)",
    '(import "system.sb")',
    '(allow process-exec file-read* (literal (param "TOOL")))',
    '(allow file-read* (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/Library/Fonts") (subpath "/Library/ColorSync") (subpath "/private/var/db/timezone"))',
    '(allow file-read-metadata (literal "/") (literal "/private") (literal "/private/var") (literal "/Library") (literal "/usr") (literal "/usr/bin") (literal "/System"))',
    `(allow file-read-metadata ${[...new Set(metadata)].map((path) => `(literal ${quoted(path)})`).join(" ")})`,
    '(allow file-read* file-write* (subpath (param "JOB")))',
    `(allow file-read* file-write* (regex #"^${escapedForPattern(userTemporaryDirectory)}/${uuidShaped}$"))`,
  ].join("\n");
}

function residentKilobytes(pid: number): Promise<number> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(PS, ["-o", "rss=", "-p", String(pid)], (error, stdout) => {
      resolve(error === null ? Number(stdout.trim()) || 0 : 0);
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
  return new Promise((resolve) => {
    const fileSizeBlocks = Math.max(1, Math.ceil(run.fileSizeLimitBytes / FILE_SIZE_BLOCK_BYTES));
    const child = NodeChildProcess.spawn(
      "/bin/sh",
      [
        "-c",
        LIMITS_THEN_RUN,
        "sh",
        String(CPU_SECONDS),
        String(fileSizeBlocks),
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

    const killGroup = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    const stop = (reason: StopReason) => {
      if (stopped !== null) return;
      stopped = reason;
      killGroup();
    };
    const wallTimer = setTimeout(() => stop("time"), WALL_MILLIS);
    const memoryTimer = setInterval(() => {
      if (child.pid === undefined) return;
      void residentKilobytes(child.pid).then((kilobytes) => {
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
      killGroup();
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
      if (exitSignal === "SIGXCPU") {
        finish({ _tag: "stopped", reason: "cpu" });
        return;
      }
      if (exitSignal === "SIGXFSZ") {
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
