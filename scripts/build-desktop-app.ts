// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A plain Node build script that reports to its terminal.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const PRODUCT_NAME = "Maildust";
const APP_ID = "app.mailbridge.desktop";
const ICON_SIZES = [16, 32, 128, 256, 512] as const;
const LOCAL_SIGNING_IDENTITY = process.env.MAILDUST_SIGNING_IDENTITY ?? "Mailbridge Local Signing";

/**
 * Runs after the app is assembled and before it is signed: removes Electron's own demo app, which
 * a custom Electron runtime leaves in place, and clears the Finder attributes a synced folder
 * puts on the bundles inside, which code signing refuses.
 */
const AFTER_PACK_SOURCE = `const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
exports.default = async function afterPack(context) {
  const app = path.join(context.appOutDir, context.packager.appInfo.productFilename + ".app");
  fs.rmSync(path.join(app, "Contents", "Resources", "default_app.asar"), { force: true });
  childProcess.execFileSync("xattr", ["-cr", app]);
};
`;

const repoRoot = NodePath.join(import.meta.dirname, "..");
const desktopDirectory = NodePath.join(repoRoot, "apps/desktop");
const releaseDirectory = NodePath.join(repoRoot, "release");
const stageDirectory = NodePath.join(releaseDirectory, "stage");
/**
 * Runs the bundled CLI on the app's own Electron as Node, from wherever it is linked on PATH, so
 * the CLI needs no Node of its own.
 */
const CLI_LAUNCHER_SOURCE = `#!/bin/sh
cli="$(dirname "$(realpath "$0")")"
if [ "$#" -eq 1 ] && [ "$1" = "mcp" ] && [ -x "$cli/maildust-mcp" ]; then
  MAILDUST_APP_BUNDLE="$(cd "$cli/../../.." && pwd)" exec "$cli/maildust-mcp"
fi
NODE_COMPILE_CACHE="\${NODE_COMPILE_CACHE:-$HOME/Library/Caches/Maildust/compile-cache}" ELECTRON_RUN_AS_NODE=1 exec "$cli/../../MacOS/${PRODUCT_NAME}" "$cli/maildust.mjs" "$@"
`;
const stageResources = NodePath.join(stageDirectory, "resources");
const electronDirectory = NodePath.join(desktopDirectory, "node_modules/electron");

function run(name: string, command: string, args: ReadonlyArray<string>, cwd = repoRoot): void {
  console.log(`[build:desktop] ${name}`);
  const result = NodeChildProcess.spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${name} failed.`);
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(NodeFS.readFileSync(path, "utf8")) as Record<string, unknown>;
}

function writeJson(path: string, value: unknown): void {
  NodeFS.writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Turns the 1024 px source icon into an `.icns` with `sips` and `iconutil`, as T3 Code does. */
function buildIcns(sourcePng: string, targetIcns: string): void {
  const iconset = NodePath.join(stageResources, "icon.iconset");
  NodeFS.mkdirSync(iconset, { recursive: true });
  for (const size of ICON_SIZES) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale);
      const suffix = scale === 1 ? "" : "@2x";
      const target = NodePath.join(iconset, `icon_${size}x${size}${suffix}.png`);
      run(`icon ${size}${suffix}`, "sips", ["-z", pixels, pixels, sourcePng, "--out", target]);
    }
  }
  run("icns", "iconutil", ["-c", "icns", iconset, "-o", targetIcns]);
  NodeFS.rmSync(iconset, { recursive: true, force: true });
}

function hasSigningIdentity(name: string): boolean {
  const result = NodeChildProcess.spawnSync("security", ["find-identity", "-p", "codesigning"], {
    encoding: "utf8",
  });
  return result.status === 0 && result.stdout.includes(`"${name}"`);
}

/**
 * Signs the app with the local signing certificate when the keychain has one. macOS ties Full
 * Disk Access and Automation grants to an app's signature: an ad hoc signature changes with every
 * build, so each build would need its grants again, while a certificate keeps them.
 */
function signWithLocalIdentity(appPath: string): void {
  if (!hasSigningIdentity(LOCAL_SIGNING_IDENTITY)) {
    console.log(
      `[build:desktop] No "${LOCAL_SIGNING_IDENTITY}" certificate in the keychain; the app stays signed ad hoc.`,
    );
    return;
  }
  run(`sign with "${LOCAL_SIGNING_IDENTITY}"`, "codesign", [
    "--force",
    "--deep",
    "--sign",
    LOCAL_SIGNING_IDENTITY,
    appPath,
  ]);
}

/**
 * Builds a local `Maildust.app` under `release/`, signed ad hoc by electron-builder and then
 * with the local signing certificate when there is one: builds every app, stages the
 * Electron main and preload with the bundled server and web build as resources, and packages them
 * with electron-builder against the Electron runtime already in `node_modules`.
 *
 * The app is assembled and signed in a temporary folder and moved into `release/` afterwards. A
 * synced folder such as Documents keeps tagging new bundles with Finder attributes, and code
 * signing refuses a bundle that carries them.
 */
function main(): void {
  run("build server, web and desktop", "pnpm", ["run", "build"]);
  const mcpPipeManifest = NodePath.join(repoRoot, "apps/mcp-pipe/Cargo.toml");
  const mcpPipeBinary = NodePath.join(repoRoot, "apps/mcp-pipe/target/release/maildust-mcp");
  run("build native MCP pipe", "cargo", [
    "build",
    "--release",
    "--locked",
    "--manifest-path",
    mcpPipeManifest,
  ]);
  if (!NodeFS.existsSync(NodePath.join(electronDirectory, "dist"))) {
    run("fetch the Electron runtime", "pnpm", ["run", "ensure:electron"], desktopDirectory);
  }
  NodeFS.rmSync(releaseDirectory, { recursive: true, force: true });
  NodeFS.mkdirSync(stageResources, { recursive: true });
  NodeFS.cpSync(
    NodePath.join(desktopDirectory, "dist-electron"),
    NodePath.join(stageDirectory, "dist-electron"),
    { recursive: true },
  );
  const desktopPackage = readJson(NodePath.join(desktopDirectory, "package.json"));
  const electronVersion = String(
    readJson(NodePath.join(electronDirectory, "package.json")).version,
  );
  writeJson(NodePath.join(stageDirectory, "package.json"), {
    name: "maildust",
    productName: PRODUCT_NAME,
    version: String(desktopPackage.version ?? "0.1.0"),
    description: "A fast mail client for Apple Mail's own mailbox.",
    main: "dist-electron/main.cjs",
  });
  const icon = NodePath.join(stageResources, "icon.icns");
  buildIcns(NodePath.join(desktopDirectory, "resources/icon.png"), icon);
  const packDirectory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "maildust-pack-"));
  const cliLauncherPath = NodePath.join(stageDirectory, "maildust");
  NodeFS.writeFileSync(cliLauncherPath, CLI_LAUNCHER_SOURCE, { mode: 0o755 });
  const afterPackPath = NodePath.join(stageDirectory, "after-pack.cjs");
  NodeFS.writeFileSync(afterPackPath, AFTER_PACK_SOURCE);
  const configPath = NodePath.join(stageDirectory, "electron-builder.json");
  writeJson(configPath, {
    appId: APP_ID,
    productName: PRODUCT_NAME,
    electronVersion,
    electronDist: NodePath.join(electronDirectory, "dist"),
    directories: { output: packDirectory, buildResources: stageResources },
    files: ["dist-electron/**/*", "!dist-electron/**/*.map", "package.json"],
    extraResources: [
      {
        from: NodePath.join(repoRoot, "apps/server/dist"),
        to: "server",
        filter: ["**/*.mjs"],
      },
      { from: NodePath.join(repoRoot, "apps/cli/dist"), to: "cli", filter: ["maildust.mjs"] },
      { from: mcpPipeBinary, to: "cli/maildust-mcp" },
      { from: cliLauncherPath, to: "cli/maildust" },
      { from: NodePath.join(repoRoot, "apps/web/dist"), to: "web", filter: ["**/*", "!**/*.map"] },
      { from: NodePath.join(repoRoot, "LICENSE"), to: "LICENSE" },
      { from: NodePath.join(electronDirectory, "dist/LICENSE"), to: "LICENSE.electron" },
      {
        from: NodePath.join(electronDirectory, "dist/LICENSES.chromium.html"),
        to: "LICENSES.chromium.html",
      },
    ],
    asar: true,
    npmRebuild: false,
    nodeGypRebuild: false,
    publish: null,
    afterPack: afterPackPath,
    mac: {
      target: [{ target: "dir" }],
      icon,
      identity: "-",
      hardenedRuntime: false,
      category: "public.app-category.productivity",
      extendInfo: {
        NSAppleEventsUsageDescription:
          "Maildust asks Apple Mail to mark, flag, move and send your mail. It never shows Mail's window.",
        CFBundleDocumentTypes: [
          {
            CFBundleTypeName: "Attachment",
            CFBundleTypeRole: "Viewer",
            LSHandlerRank: "Alternate",
            LSItemContentTypes: ["public.data"],
          },
        ],
      },
      protocols: [
        { name: "Email Address URL", schemes: ["mailto"], role: "Viewer" },
        { name: "Maildust Message Link", schemes: ["maildust-link"], role: "Viewer" },
      ],
    },
  });
  run(
    "package with electron-builder",
    "pnpm",
    ["exec", "electron-builder", "--mac", "--projectDir", stageDirectory, "--config", configPath],
    desktopDirectory,
  );
  const packedIn = NodeFS.readdirSync(packDirectory)
    .filter((entry) => entry.startsWith("mac"))
    .find((entry) => NodeFS.existsSync(NodePath.join(packDirectory, entry, `${PRODUCT_NAME}.app`)));
  NodeFS.rmSync(stageDirectory, { recursive: true, force: true });
  if (packedIn === undefined) throw new Error("electron-builder did not produce Maildust.app.");
  signWithLocalIdentity(NodePath.join(packDirectory, packedIn, `${PRODUCT_NAME}.app`));
  const appPath = NodePath.join(releaseDirectory, packedIn, `${PRODUCT_NAME}.app`);
  NodeFS.mkdirSync(NodePath.dirname(appPath), { recursive: true });
  run("move the app into release", "ditto", [
    NodePath.join(packDirectory, packedIn, `${PRODUCT_NAME}.app`),
    appPath,
  ]);
  NodeFS.rmSync(packDirectory, { recursive: true, force: true });
  console.log(`[build:desktop] Built ${appPath}`);
}

main();
