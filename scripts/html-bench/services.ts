// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalFetch:off globalTimers:off -- A development script that owns its child processes.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

const repoRoot = NodePath.join(import.meta.dirname, "../..");
/** Ports apart from the running app and from other development servers on this Mac. */
export const SERVER_PORT = 4793;
export const WEB_PORT = 5793;

export interface Services {
  /** The app's address, carrying the launch token the way the dev runner's link does. */
  readonly appUrl: string;
  readonly stop: () => Promise<void>;
}

/**
 * Every process group this script started and has not finished stopping. A group stays here after
 * its leader exits, since the tools a leader started can still be running.
 */
const runningGroups = new Set<NodeChildProcess.ChildProcess>();
let cleanupInstalled = false;
const SIGNAL_NUMBERS: ReadonlyArray<readonly [NodeJS.Signals, number]> = [
  ["SIGHUP", 1],
  ["SIGINT", 2],
  ["SIGTERM", 15],
];

/** The last word when the script exits without a chance to wait: every group is asked to stop. */
function signalRunningGroups() {
  for (const child of runningGroups) {
    if (child.pid === undefined) continue;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}
  }
}

/**
 * Stops every started process group when this script ends in any way: finished, interrupted or
 * stopped. Installed before the first child is started, so no child can outlive the script.
 */
function installCleanup() {
  if (cleanupInstalled) return;
  cleanupInstalled = true;
  process.on("exit", signalRunningGroups);
  for (const [signal, number] of SIGNAL_NUMBERS) {
    process.on(signal, () => {
      void Promise.all([...runningGroups].map(stopGroup)).then(() => process.exit(128 + number));
    });
  }
}

function spawnGroup(
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
  env: Record<string, string>,
  logPrefix: string,
) {
  installCleanup();
  const child = NodeChildProcess.spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  runningGroups.add(child);
  const forward = (chunk: Buffer) => {
    const text = chunk.toString().trim();
    if (/error|fail/i.test(text)) console.log(`[${logPrefix}] ${text.slice(0, 300)}`);
  };
  child.stdout?.on("data", forward);
  child.stderr?.on("data", forward);
  return child;
}

const STOP_WAIT_MILLIS = 3_000;

/**
 * The home the bench's server keeps its own data under: `BENCH_SERVER_HOME` when it is set, so a
 * run does not share a data folder with the app the owner is running.
 */
function serverHome(): Record<string, string> {
  const home = process.env.BENCH_SERVER_HOME;
  return home === undefined || home === "" ? {} : { HOME: home };
}

function exited(child: NodeChildProcess.ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once("exit", () => resolve()));
}

function signalGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal);
  } catch {}
}

/**
 * Asks a process group to stop, waits for its leader to exit or a few seconds, then stops what
 * is left of the group by force: the tools a leader starts can outlive it.
 */
async function stopGroup(child: NodeChildProcess.ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  signalGroup(pid, "SIGTERM");
  await Promise.race([
    exited(child),
    new Promise<void>((resolve) => setTimeout(resolve, STOP_WAIT_MILLIS)),
  ]);
  signalGroup(pid, "SIGKILL");
  runningGroups.delete(child);
}

async function waitFor(url: string, label: string) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${label} did not start.`);
}

/**
 * Starts the server on the real store in read-only mode, which refuses every action and send, or
 * on the made-up mailbox, which can act, and serves a production build of the web app in front.
 */
export async function startServices(
  buildDirectory: string,
  mode: "readonly" | "fake" = "readonly",
): Promise<Services> {
  const token = NodeCrypto.randomBytes(24).toString("base64url");
  const server = spawnGroup(
    process.execPath,
    ["src/bin.ts"],
    NodePath.join(repoRoot, "apps/server"),
    {
      MAILBRIDGE_PORT: String(SERVER_PORT),
      MAILBRIDGE_TOKEN: token,
      MAILBRIDGE_MODE: mode,
      MAILBRIDGE_FAKE_ARRIVAL_SECONDS: "0",
      ...serverHome(),
    },
    "server",
  );
  const web = spawnGroup(
    "pnpm",
    [
      "exec",
      "vp",
      "preview",
      "--outDir",
      buildDirectory,
      "--port",
      String(WEB_PORT),
      "--strictPort",
    ],
    NodePath.join(repoRoot, "apps/web"),
    { MAILBRIDGE_PORT: String(SERVER_PORT), PORT: String(WEB_PORT) },
    "web",
  );
  const stop = async () => {
    await Promise.all([stopGroup(web), stopGroup(server)]);
  };
  try {
    await waitFor(`http://127.0.0.1:${SERVER_PORT}/health`, "The server");
    await waitFor(`http://localhost:${WEB_PORT}/`, "The web app");
  } catch (error) {
    await stop();
    throw error;
  }
  return { appUrl: `http://localhost:${WEB_PORT}/#token=${token}`, stop };
}

/** Builds the web app into a folder of its own, so a run keeps the code it started with. */
export function buildWeb(outDirectory: string) {
  const result = NodeChildProcess.spawnSync(
    "pnpm",
    ["exec", "vp", "build", "--outDir", outDirectory, "--emptyOutDir"],
    { cwd: NodePath.join(repoRoot, "apps/web"), stdio: "ignore" },
  );
  if (result.status !== 0) throw new Error("The web build failed.");
}

/** The share of memory the system reports free, from `memory_pressure`. */
export function freeMemoryShare(): number {
  const output = NodeChildProcess.execFileSync("memory_pressure", { encoding: "utf8" });
  const match = /free percentage:\s*(\d+)%/.exec(output);
  return match === null ? 0 : Number(match[1]) / 100;
}
