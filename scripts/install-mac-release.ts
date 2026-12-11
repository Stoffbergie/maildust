// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Plain Node installer for updating Maildust on macOS while preserving TCC permissions.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { signBundleWithLocalIdentity } from "./lib/signing.ts";

const LOG_PREFIX = "install:mac";
const DEFAULT_TARGET = "/Applications/Maildust.app";
const RELEASE_REPO = "Stoffbergie/maildust";
const DMG_ASSET = "Maildust-arm64.dmg";
const QUIT_POLL_INTERVAL_MILLIS = 150;
const QUIT_POLL_ATTEMPTS = 35;

interface Options {
  readonly source: string | null;
  readonly dmg: string | null;
  readonly tag: string | null;
  readonly target: string;
  readonly launch: boolean;
  readonly background: boolean;
}

function validateTargetAppPath(rawPath: string): string {
  const resolved = NodePath.resolve(rawPath);
  const base = NodePath.basename(resolved);
  if (!base.endsWith(".app") || base.length <= ".app".length) {
    throw new Error(`--target must point to a .app bundle (got ${rawPath}).`);
  }
  return resolved;
}

function parseArgs(argv: ReadonlyArray<string>): Options {
  let source: string | null = null;
  let dmg: string | null = null;
  let tag: string | null = null;
  let target = DEFAULT_TARGET;
  let launch = true;
  let background = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = argv[index + 1];
    switch (token) {
      case "--source":
        if (!next) throw new Error("--source needs a path to Maildust.app.");
        source = next;
        index += 1;
        break;
      case "--dmg":
        if (!next) throw new Error("--dmg needs a path to Maildust-arm64.dmg.");
        dmg = next;
        index += 1;
        break;
      case "--tag":
        if (!next) throw new Error("--tag needs a release tag or 'latest'.");
        tag = next;
        index += 1;
        break;
      case "--target":
        if (!next) throw new Error("--target needs a destination .app path.");
        target = next;
        index += 1;
        break;
      case "--no-launch":
        launch = false;
        break;
      case "--background":
        background = true;
        break;
      case "-h":
      case "--help":
        console.log(
          [
            "Install or update Maildust.app on macOS and re-sign with the local signing certificate",
            "so Full Disk Access and Automation permissions stay intact across updates.",
            "",
            "USAGE",
            "  pnpm run install:mac [--source <Maildust.app> | --dmg <file.dmg> | --tag <vX.Y.Z|latest>]",
            "                       [--target /Applications/Maildust.app] [--background] [--no-launch]",
          ].join("\n"),
        );
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown argument: ${token}`);
    }
  }

  return { source, dmg, tag, target: validateTargetAppPath(target), launch, background };
}

function run(name: string, command: string, args: ReadonlyArray<string>): void {
  console.log(`[${LOG_PREFIX}] ${name}`);
  const result = NodeChildProcess.spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${name} failed.`);
}

function isRunning(bundleId: string): boolean {
  const result = NodeChildProcess.spawnSync("lsappinfo", ["info", "-long", bundleId], {
    encoding: "utf8",
  });
  return result.status === 0 && /"pid"\s*=\s*\d+/.test(result.stdout);
}

function sleepSync(millis: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, millis);
}

const APP_BUNDLE_IDS = ["dev.stoff.maildust", "app.mailbridge.desktop"] as const;

function quitRunningApp(): void {
  for (const bundleId of APP_BUNDLE_IDS) {
    if (!isRunning(bundleId)) continue;
    console.log(`[${LOG_PREFIX}] quit running Maildust (${bundleId})`);
    NodeChildProcess.spawnSync("osascript", ["-e", `tell application id "${bundleId}" to quit`], {
      stdio: "ignore",
    });
    for (let attempt = 0; attempt < QUIT_POLL_ATTEMPTS && isRunning(bundleId); attempt += 1) {
      sleepSync(QUIT_POLL_INTERVAL_MILLIS);
    }
    if (isRunning(bundleId)) {
      NodeChildProcess.spawnSync("pkill", ["-x", "Maildust"], { stdio: "ignore" });
      for (let attempt = 0; attempt < 20 && isRunning(bundleId); attempt += 1) {
        sleepSync(QUIT_POLL_INTERVAL_MILLIS);
      }
    }
    if (isRunning(bundleId)) {
      throw new Error("Maildust is still running; quit it manually and retry.");
    }
  }
}

function downloadReleaseDmg(tag: string, tempDir: string): string {
  const targetDmg = NodePath.join(tempDir, DMG_ASSET);
  const url =
    tag === "latest"
      ? `https://github.com/${RELEASE_REPO}/releases/latest/download/${DMG_ASSET}`
      : `https://github.com/${RELEASE_REPO}/releases/download/${tag}/${DMG_ASSET}`;
  run(`download ${url}`, "curl", ["-fL", "-o", targetDmg, url]);
  return targetDmg;
}

function installFromAppBundle(sourceApp: string, targetApp: string): void {
  if (!NodeFS.existsSync(sourceApp)) {
    throw new Error(`App bundle not found at ${sourceApp}.`);
  }
  const parentDir = NodePath.dirname(targetApp);
  const appName = NodePath.basename(targetApp);
  const stagingDir = NodePath.join(parentDir, `.maildust-staging-${process.pid}`);
  const staged = NodePath.join(stagingDir, appName);
  const backup = `${targetApp}.backup-${process.pid}`;
  NodeFS.rmSync(stagingDir, { recursive: true, force: true });
  NodeFS.rmSync(backup, { recursive: true, force: true });
  let movedOldToBackup = false;
  try {
    NodeFS.mkdirSync(stagingDir, { recursive: true });
    run(`stage ${NodePath.basename(sourceApp)}`, "ditto", [sourceApp, staged]);
    run("clear extended attributes", "xattr", ["-cr", staged]);
    signBundleWithLocalIdentity(staged, LOG_PREFIX);
    quitRunningApp();
    if (NodeFS.existsSync(targetApp)) {
      NodeFS.renameSync(targetApp, backup);
      movedOldToBackup = true;
    }
    NodeFS.renameSync(staged, targetApp);
    if (movedOldToBackup) {
      NodeFS.rmSync(backup, { recursive: true, force: true });
    }
  } catch (error) {
    if (movedOldToBackup && !NodeFS.existsSync(targetApp) && NodeFS.existsSync(backup)) {
      NodeFS.renameSync(backup, targetApp);
    }
    throw error;
  } finally {
    NodeFS.rmSync(stagingDir, { recursive: true, force: true });
  }
}

function installFromDmg(dmgPath: string, targetApp: string, tempDir: string): void {
  const mountPoint = NodePath.join(tempDir, "mnt");
  NodeFS.mkdirSync(mountPoint, { recursive: true });
  run(`mount ${NodePath.basename(dmgPath)}`, "hdiutil", [
    "attach",
    dmgPath,
    "-mountpoint",
    mountPoint,
    "-nobrowse",
    "-quiet",
  ]);
  try {
    installFromAppBundle(NodePath.join(mountPoint, "Maildust.app"), targetApp);
  } finally {
    NodeChildProcess.spawnSync("hdiutil", ["detach", mountPoint, "-quiet"], { stdio: "ignore" });
  }
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  if (process.platform !== "darwin") {
    throw new Error("install:mac only runs on macOS.");
  }
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "maildust-install-"));
  try {
    if (options.tag !== null) {
      const dmg = downloadReleaseDmg(options.tag, tempDir);
      installFromDmg(dmg, options.target, tempDir);
    } else if (options.dmg !== null) {
      installFromDmg(options.dmg, options.target, tempDir);
    } else {
      const repoRoot = NodePath.join(import.meta.dirname, "..");
      const source =
        options.source ?? NodePath.join(repoRoot, "release", "mac-arm64", "Maildust.app");
      installFromAppBundle(source, options.target);
    }
  } finally {
    NodeFS.rmSync(tempDir, { recursive: true, force: true });
  }

  if (options.launch) {
    const args = options.background
      ? ["-g", "-a", options.target, "--args", "--background"]
      : ["-a", options.target];
    run("launch Maildust", "open", args);
  }
  console.log(`[${LOG_PREFIX}] Installed ${options.target}`);
}

main();
