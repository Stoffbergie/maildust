// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Plain Node signing and notarization helper for macOS build and install scripts.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const DEFAULT_LOCAL_SIGNING_IDENTITY = "Mailbridge Local Signing";

export interface NotaryCredentials {
  readonly appleId: string;
  readonly password: string;
  readonly teamId: string;
}

export function localSigningIdentity(): string {
  return process.env.MAILDUST_SIGNING_IDENTITY?.trim() || DEFAULT_LOCAL_SIGNING_IDENTITY;
}

export function configuredDeveloperIdentity(): string | null {
  const value = process.env.APPLE_SIGNING_IDENTITY?.trim();
  return value ? value : null;
}

const APPLE_IDENTITY_PREFIXES = [
  "Developer ID Application:",
  "Developer ID Installer:",
  "3rd Party Mac Developer Application:",
  "3rd Party Mac Developer Installer:",
] as const;

/**
 * Strips Apple's certificate-type prefix for `electron-builder`'s `mac.identity`, which rejects
 * prefixed names and matches the type prefix automatically.
 */
export function electronBuilderMacIdentity(identity: string): string {
  const trimmed = identity.trim();
  for (const prefix of APPLE_IDENTITY_PREFIXES) {
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length).trim();
    }
  }
  return trimmed;
}

export function configuredNotaryCredentials(): NotaryCredentials | null {
  const appleId = process.env.APPLE_ID?.trim() ?? "";
  const password =
    process.env.APPLE_APP_SPECIFIC_PASSWORD?.trim() || process.env.APPLE_PASSWORD?.trim() || "";
  const teamId = process.env.APPLE_TEAM_ID?.trim() ?? "";
  const presentCount = [appleId, password, teamId].filter((value) => value !== "").length;
  if (presentCount === 0) return null;
  if (presentCount !== 3) {
    throw new Error(
      "Incomplete Apple notarization configuration: APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD (or APPLE_PASSWORD), and APPLE_TEAM_ID must all be set together.",
    );
  }
  return { appleId, password, teamId };
}

function configuredKeychainPath(): string | null {
  const override = process.env.MAILDUST_SIGNING_KEYCHAIN?.trim();
  if (!override) return null;
  if (!NodeFS.existsSync(override)) {
    throw new Error(`MAILDUST_SIGNING_KEYCHAIN does not exist: ${override}`);
  }
  return override;
}

function runCommand(
  name: string,
  command: string,
  args: ReadonlyArray<string>,
  logPrefix: string,
): void {
  console.log(`[${logPrefix}] ${name}`);
  const result = NodeChildProcess.spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${name} failed.`);
  }
}

/**
 * Checks whether a macOS `.app` bundle already carries a trusted Apple Developer ID Application
 * signature so local build and install scripts preserve it instead of re-signing with a local cert.
 */
export function hasDeveloperIdSignature(appPath: string): boolean {
  const result = NodeChildProcess.spawnSync("codesign", ["-dvv", appPath], { encoding: "utf8" });
  return (
    result.status === 0 &&
    /^Authority=Developer ID Application:/m.test(`${result.stdout}\n${result.stderr}`)
  );
}

/**
 * Queries the macOS keychain search list (or `MAILDUST_SIGNING_KEYCHAIN` when configured) for a
 * code signing identity without mutating keychain lock state.
 */
export function hasSigningIdentity(name: string, keychainPath: string | null = null): boolean {
  const args = ["find-identity", "-p", "codesigning"];
  if (keychainPath !== null) args.push(keychainPath);
  const result = NodeChildProcess.spawnSync("security", args, { encoding: "utf8" });
  return result.status === 0 && result.stdout.includes(`"${name}"`);
}

/**
 * Signs a macOS `.app` bundle with the local signing certificate when present so Full Disk Access
 * and Automation grants survive updates without resetting. Preserves any existing Apple Developer
 * ID signature untouched.
 */
export function signBundleWithLocalIdentity(appPath: string, logPrefix: string): boolean {
  if (hasDeveloperIdSignature(appPath)) {
    console.log(
      `[${logPrefix}] Preserving existing Developer ID signature on ${NodePath.basename(appPath)}.`,
    );
    return true;
  }
  const identity = localSigningIdentity();
  const keychainPath = configuredKeychainPath();
  if (!hasSigningIdentity(identity, keychainPath)) {
    console.log(
      `[${logPrefix}] No "${identity}" certificate in the keychain; ${NodePath.basename(appPath)} stays signed as built.`,
    );
    return false;
  }
  console.log(`[${logPrefix}] sign ${NodePath.basename(appPath)} with "${identity}"`);
  const signArgs = ["--force", "--deep", "--sign", identity];
  if (keychainPath !== null) signArgs.push("--keychain", keychainPath);
  signArgs.push(appPath);
  const sign = NodeChildProcess.spawnSync("codesign", signArgs, { stdio: "inherit" });
  if (sign.status !== 0) {
    throw new Error(`codesign failed for ${appPath}.`);
  }
  const verify = NodeChildProcess.spawnSync(
    "codesign",
    ["--verify", "--deep", "--strict", appPath],
    {
      stdio: "inherit",
    },
  );
  if (verify.status !== 0) {
    throw new Error(`codesign verification failed for ${appPath}.`);
  }
  return true;
}

/**
 * Submits a signed macOS `.app` bundle to Apple's notary service via `xcrun notarytool` and
 * staples the resulting ticket onto the bundle.
 */
export function notarizeAndStapleApp(appPath: string, logPrefix: string): boolean {
  const credentials = configuredNotaryCredentials();
  if (credentials === null) return false;
  runCommand(
    `verify signature on ${NodePath.basename(appPath)}`,
    "codesign",
    ["--verify", "--deep", "--strict", "--verbose=2", appPath],
    logPrefix,
  );
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "maildust-notary-"));
  const archivePath = NodePath.join(tempDir, `${NodePath.basename(appPath, ".app")}.zip`);
  try {
    runCommand(
      `zip ${NodePath.basename(appPath)} for notarization`,
      "ditto",
      ["-c", "-k", "--keepParent", appPath, archivePath],
      logPrefix,
    );
    runCommand(
      `notarize ${NodePath.basename(appPath)}`,
      "xcrun",
      [
        "notarytool",
        "submit",
        archivePath,
        "--apple-id",
        credentials.appleId,
        "--password",
        credentials.password,
        "--team-id",
        credentials.teamId,
        "--wait",
      ],
      logPrefix,
    );
    runCommand(
      `staple ${NodePath.basename(appPath)}`,
      "xcrun",
      ["stapler", "staple", appPath],
      logPrefix,
    );
    runCommand(
      `validate stapled ticket on ${NodePath.basename(appPath)}`,
      "xcrun",
      ["stapler", "validate", appPath],
      logPrefix,
    );
    return true;
  } finally {
    NodeFS.rmSync(tempDir, { recursive: true, force: true });
  }
}
