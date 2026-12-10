// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Plain Node helper for generating macOS .icns bundles with sips and iconutil.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ICON_SIZES = [16, 32, 128, 256, 512] as const;

function run(name: string, command: string, args: ReadonlyArray<string>, logPrefix: string): void {
  console.log(`[${logPrefix}] ${name}`);
  const result = NodeChildProcess.spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${name} failed.`);
}

/** Turns a 1024 px source PNG into a macOS `.icns` bundle using `sips` and `iconutil`. */
export function buildIcns(
  sourcePng: string,
  targetIcns: string,
  workDirectory: string,
  logPrefix: string,
): void {
  const iconset = NodePath.join(workDirectory, "icon.iconset");
  NodeFS.rmSync(iconset, { recursive: true, force: true });
  NodeFS.mkdirSync(iconset, { recursive: true });
  try {
    for (const size of ICON_SIZES) {
      for (const scale of [1, 2]) {
        const pixels = String(size * scale);
        const suffix = scale === 1 ? "" : "@2x";
        const target = NodePath.join(iconset, `icon_${size}x${size}${suffix}.png`);
        run(
          `icon ${size}${suffix}`,
          "sips",
          ["-z", pixels, pixels, sourcePng, "--out", target],
          logPrefix,
        );
      }
    }
    run("icns", "iconutil", ["-c", "icns", iconset, "-o", targetIcns], logPrefix);
  } finally {
    NodeFS.rmSync(iconset, { recursive: true, force: true });
  }
}
