// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Plain Node build script for the standalone UI-less Maildust Helper.app bundle.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { buildIcns } from "./lib/icon.ts";
import {
  configuredDeveloperIdentity,
  notarizeAndStapleApp,
  signBundleWithLocalIdentity,
} from "./lib/signing.ts";

const PRODUCT_NAME = "Maildust Helper";
const HELPER_BUNDLE_ID = "dev.stoff.maildust.helper";

const repoRoot = NodePath.join(import.meta.dirname, "..");
const desktopDirectory = NodePath.join(repoRoot, "apps/desktop");
const releaseDirectory = NodePath.join(repoRoot, "release");
const helperEntitlementsPath = NodePath.join(
  desktopDirectory,
  "resources/entitlements.helper.plist",
);

function run(name: string, command: string, args: ReadonlyArray<string>, cwd = repoRoot): void {
  console.log(`[build:helper] ${name}`);
  const result = NodeChildProcess.spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${name} failed.`);
}

function readVersion(): string {
  const pkg = JSON.parse(
    NodeFS.readFileSync(NodePath.join(desktopDirectory, "package.json"), "utf8"),
  ) as { readonly version?: string };
  return String(pkg.version ?? "0.1.0");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function infoPlist(version: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>maildust-helper</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>${escapeXml(HELPER_BUNDLE_ID)}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${escapeXml(PRODUCT_NAME)}</string>
  <key>CFBundleDisplayName</key>
  <string>${escapeXml(PRODUCT_NAME)}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${escapeXml(version)}</string>
  <key>CFBundleVersion</key>
  <string>${escapeXml(version)}</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSAppleEventsUsageDescription</key>
  <string>Maildust Helper asks Apple Mail to mark, flag, move and send your mail for the maildust CLI and MCP server. It never shows Mail's window.</string>
</dict>
</plist>
`;
}

function signHelperBundle(appPath: string): void {
  if (process.platform !== "darwin") return;
  run("clear extended attributes", "xattr", ["-cr", appPath]);
  const developerIdentity = configuredDeveloperIdentity();
  if (developerIdentity !== null) {
    const cliBinary = NodePath.join(appPath, "Contents/Resources/cli/maildust");
    run("sign helper CLI binary with Developer ID", "codesign", [
      "--force",
      "--options",
      "runtime",
      "--timestamp",
      "--sign",
      developerIdentity,
      cliBinary,
    ]);
    run("sign helper bundle with Developer ID", "codesign", [
      "--force",
      "--options",
      "runtime",
      "--timestamp",
      "--entitlements",
      helperEntitlementsPath,
      "--sign",
      developerIdentity,
      appPath,
    ]);
    run("verify helper signature", "codesign", ["--verify", "--deep", "--strict", appPath]);
    notarizeAndStapleApp(appPath, "build:helper");
    return;
  }
  if (signBundleWithLocalIdentity(appPath, "build:helper")) return;
  run('sign helper ad hoc ("-")', "codesign", ["--force", "--deep", "--sign", "-", appPath]);
  run("verify helper signature", "codesign", ["--verify", "--deep", "--strict", appPath]);
}

function copyServerResources(targetServerDir: string): void {
  const sourceServerDir = NodePath.join(repoRoot, "apps/server/dist");
  NodeFS.mkdirSync(targetServerDir, { recursive: true });
  for (const entry of NodeFS.readdirSync(sourceServerDir, { withFileTypes: true })) {
    const src = NodePath.join(sourceServerDir, entry.name);
    const dst = NodePath.join(targetServerDir, entry.name);
    if (entry.isDirectory()) {
      NodeFS.cpSync(src, dst, { recursive: true });
    } else if (entry.name.endsWith(".mjs")) {
      NodeFS.copyFileSync(src, dst);
    }
  }
}

const INSTALL_HELPER_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
TARGET_APP="/Applications/Maildust Helper.app"
BIN_DIR="$HOME/.local/bin"

if [ ! -d "$SCRIPT_DIR/Maildust Helper.app" ]; then
  echo "Maildust Helper.app not found next to install.sh" >&2
  exit 1
fi

echo "Installing Maildust Helper.app to $TARGET_APP..."
rm -rf "$TARGET_APP"
ditto "$SCRIPT_DIR/Maildust Helper.app" "$TARGET_APP"
xattr -cr "$TARGET_APP" 2>/dev/null || true

IDENTITY="\${MAILDUST_SIGNING_IDENTITY:-Mailbridge Local Signing}"
if codesign -dvv "$TARGET_APP" 2>&1 | grep -q '^Authority=Developer ID Application:'; then
  echo "Preserving Apple Developer ID signature on Maildust Helper.app..."
elif security find-identity -p codesigning 2>/dev/null | grep -Fq "\\"$IDENTITY\\""; then
  echo "Signing Maildust Helper.app with $IDENTITY..."
  codesign --force --deep --sign "$IDENTITY" "$TARGET_APP"
  codesign --verify --deep --strict "$TARGET_APP"
fi

mkdir -p "$BIN_DIR"
ln -sfn "$TARGET_APP/Contents/Resources/cli/maildust" "$BIN_DIR/maildust"

echo ""
echo "Installed:"
echo "  Helper: $TARGET_APP"
echo "  CLI/MCP: $BIN_DIR/maildust"
echo ""
echo "Next steps:"
echo "  1. Ensure $BIN_DIR is on your PATH."
echo "  2. Run: maildust init"
echo "  3. Grant Full Disk Access to Maildust Helper.app in System Settings -> Privacy & Security -> Full Disk Access."
echo "  4. Run: maildust overview"
`;

function main(): void {
  const skipBuild = process.argv.includes("--skip-build");
  if (!skipBuild) {
    run("generate CLI manifest", "pnpm", ["run", "generate:cli-manifest"]);
    run("build server", "pnpm", ["--filter", "@maildust/server", "build"]);
    const cargoManifest = NodePath.join(repoRoot, "apps/mcp-pipe/Cargo.toml");
    run("build native CLI, MCP and helper binaries", "cargo", [
      "build",
      "--release",
      "--locked",
      "--manifest-path",
      cargoManifest,
    ]);
  }

  const version = readVersion();
  const cliBinary = NodePath.join(repoRoot, "apps/mcp-pipe/target/release/maildust-mcp");
  const helperBinary = NodePath.join(repoRoot, "apps/mcp-pipe/target/release/maildust-helper");
  const stageDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "maildust-helper-stage-"));

  try {
    const stagedApp = NodePath.join(stageDir, `${PRODUCT_NAME}.app`);
    const contentsDir = NodePath.join(stagedApp, "Contents");
    const macosDir = NodePath.join(contentsDir, "MacOS");
    const resourcesDir = NodePath.join(contentsDir, "Resources");
    const cliDir = NodePath.join(resourcesDir, "cli");
    const serverDir = NodePath.join(resourcesDir, "server");

    NodeFS.mkdirSync(macosDir, { recursive: true });
    NodeFS.mkdirSync(cliDir, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(contentsDir, "Info.plist"), infoPlist(version));
    NodeFS.copyFileSync(helperBinary, NodePath.join(macosDir, "maildust-helper"));
    NodeFS.chmodSync(NodePath.join(macosDir, "maildust-helper"), 0o755);
    NodeFS.copyFileSync(cliBinary, NodePath.join(cliDir, "maildust"));
    NodeFS.chmodSync(NodePath.join(cliDir, "maildust"), 0o755);
    copyServerResources(serverDir);
    if (process.platform === "darwin") {
      buildIcns(
        NodePath.join(desktopDirectory, "resources/icon.png"),
        NodePath.join(resourcesDir, "icon.icns"),
        stageDir,
        "build:helper",
      );
    }
    NodeFS.copyFileSync(NodePath.join(repoRoot, "LICENSE"), NodePath.join(resourcesDir, "LICENSE"));

    signHelperBundle(stagedApp);

    const archDir = process.arch === "arm64" ? "mac-arm64" : `mac-${process.arch}`;
    const targetApp = NodePath.join(releaseDirectory, archDir, `${PRODUCT_NAME}.app`);
    const installScriptPath = NodePath.join(releaseDirectory, archDir, "install-helper.sh");
    NodeFS.mkdirSync(NodePath.dirname(targetApp), { recursive: true });
    NodeFS.rmSync(targetApp, { recursive: true, force: true });
    if (process.platform === "darwin") {
      run("copy helper bundle into release", "ditto", [stagedApp, targetApp]);
    } else {
      NodeFS.cpSync(stagedApp, targetApp, { recursive: true });
    }
    NodeFS.writeFileSync(installScriptPath, INSTALL_HELPER_SCRIPT, { mode: 0o755 });
    NodeFS.chmodSync(installScriptPath, 0o755);
    console.log(`[build:helper] Built ${targetApp}`);
  } finally {
    NodeFS.rmSync(stageDir, { recursive: true, force: true });
  }
}

main();
