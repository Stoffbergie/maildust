// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Verifies an update pack reconstructs a byte-for-byte identical, code-signed app bundle.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  applyUpdatePack,
  PINNED_CODESIGN_REQUIREMENT,
  sha256File,
} from "../apps/desktop/src/updates/updatePack.ts";

interface CliOptions {
  readonly packPath: string;
  readonly installedPath: string;
  readonly expectedPath: string;
  readonly verifyCodesign: boolean;
}

function parseArgs(argv: ReadonlyArray<string>): CliOptions {
  let packPath = "";
  let installedPath = "";
  let expectedPath = "";
  let verifyCodesign = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = argv[index + 1] ?? "";
    switch (token) {
      case "--pack":
        packPath = next;
        index += 1;
        break;
      case "--installed":
        installedPath = next;
        index += 1;
        break;
      case "--expected":
        expectedPath = next;
        index += 1;
        break;
      case "--verify-codesign":
        verifyCodesign = true;
        break;
      default:
        throw new Error(`Unknown argument: ${token}`);
    }
  }
  if (packPath === "" || installedPath === "" || expectedPath === "") {
    throw new Error(
      "Usage: node scripts/verify-update-pack.ts --pack <pack.zst> --installed <old.app> --expected <new.app> [--verify-codesign]",
    );
  }
  return { packPath, installedPath, expectedPath, verifyCodesign };
}

function listTree(rootDir: string, currentRel = ""): Array<string> {
  const dirPath = currentRel === "" ? rootDir : NodePath.join(rootDir, currentRel);
  const names = NodeFS.readdirSync(dirPath).sort();
  const out: Array<string> = [];
  for (const name of names) {
    const rel = currentRel === "" ? name : `${currentRel}/${name}`;
    const full = NodePath.join(rootDir, rel);
    out.push(rel);
    if (NodeFS.lstatSync(full).isDirectory()) {
      out.push(...listTree(rootDir, rel));
    }
  }
  return out;
}

function assertIdenticalBundles(actualDir: string, expectedDir: string): number {
  const actualEntries = listTree(actualDir);
  const expectedEntries = listTree(expectedDir);
  if (actualEntries.length !== expectedEntries.length) {
    throw new Error(
      `Entry count mismatch: actual=${actualEntries.length} expected=${expectedEntries.length}`,
    );
  }
  for (let index = 0; index < expectedEntries.length; index += 1) {
    const rel = expectedEntries[index];
    const actualRel = actualEntries[index];
    if (rel === undefined || actualRel !== rel) {
      throw new Error(`Tree path mismatch at index ${index}: actual=${actualRel} expected=${rel}`);
    }
    const actualPath = NodePath.join(actualDir, rel);
    const expectedPath = NodePath.join(expectedDir, rel);
    const actualStat = NodeFS.lstatSync(actualPath);
    const expectedStat = NodeFS.lstatSync(expectedPath);
    if (expectedStat.isDirectory()) {
      if (!actualStat.isDirectory()) throw new Error(`Expected directory: ${rel}`);
      if ((actualStat.mode & 0o777) !== (expectedStat.mode & 0o777)) {
        throw new Error(`Dir mode mismatch on ${rel}`);
      }
      continue;
    }
    if (expectedStat.isSymbolicLink()) {
      if (!actualStat.isSymbolicLink()) throw new Error(`Expected symlink: ${rel}`);
      const actualTarget = NodeFS.readlinkSync(actualPath);
      const expectedTarget = NodeFS.readlinkSync(expectedPath);
      if (actualTarget !== expectedTarget) {
        throw new Error(`Symlink mismatch on ${rel}: ${actualTarget} !== ${expectedTarget}`);
      }
      continue;
    }
    if (!actualStat.isFile()) throw new Error(`Expected file: ${rel}`);
    if (actualStat.size !== expectedStat.size) {
      throw new Error(`Size mismatch on ${rel}: ${actualStat.size} !== ${expectedStat.size}`);
    }
    if ((actualStat.mode & 0o777) !== (expectedStat.mode & 0o777)) {
      throw new Error(`File mode mismatch on ${rel}`);
    }
    if (sha256File(actualPath) !== sha256File(expectedPath)) {
      throw new Error(`SHA-256 mismatch on ${rel}`);
    }
  }
  return expectedEntries.length;
}

function runChecked(command: string, args: ReadonlyArray<string>): void {
  const result = NodeChildProcess.spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with status ${result.status}`);
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "maildust-pack-verify-"));
  try {
    const stagedApp = NodePath.join(tempDir, "Maildust.app");
    const packBuffer = NodeFS.readFileSync(options.packPath);
    const applied = await applyUpdatePack({
      packBuffer,
      installedAppPath: options.installedPath,
      stagedAppPath: stagedApp,
    });
    if (!applied.ok) {
      throw new Error(`Update pack incompatible: ${applied.reason}`);
    }
    const verifiedCount = assertIdenticalBundles(stagedApp, options.expectedPath);
    if (options.verifyCodesign && process.platform === "darwin") {
      const dv = NodeChildProcess.spawnSync("codesign", ["-dvv", stagedApp], { encoding: "utf8" });
      if (/^Authority=Developer ID Application:/m.test(`${dv.stdout}\n${dv.stderr}`)) {
        runChecked("codesign", [
          "--verify",
          "--deep",
          "--strict",
          "-R",
          PINNED_CODESIGN_REQUIREMENT,
          stagedApp,
        ]);
        runChecked("spctl", ["-a", "-vv", stagedApp]);
      } else {
        runChecked("codesign", ["--verify", "--deep", "--strict", stagedApp]);
      }
    }
    console.log(
      `[verify:pack] OK v${applied.version} (${verifiedCount} identical entries; reused=${applied.reusedFiles}, patched=${applied.patchedFiles}, shipped=${applied.shippedFiles})`,
    );
  } finally {
    NodeFS.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
