// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Plain Node signing helper for macOS build and install scripts.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const DEFAULT_LOCAL_SIGNING_IDENTITY = "Mailbridge Local Signing";

export function localSigningIdentity(): string {
  return process.env.MAILDUST_SIGNING_IDENTITY?.trim() || DEFAULT_LOCAL_SIGNING_IDENTITY;
}

function configuredKeychainPath(): string | null {
  const override = process.env.MAILDUST_SIGNING_KEYCHAIN?.trim();
  if (!override) return null;
  if (!NodeFS.existsSync(override)) {
    throw new Error(`MAILDUST_SIGNING_KEYCHAIN does not exist: ${override}`);
  }
  return override;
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
 * and Automation grants survive updates without resetting. Callers using a dedicated keychain over
 * SSH should unlock it ahead of time (or keep it unlocked with `security set-keychain-settings`).
 */
export function signBundleWithLocalIdentity(appPath: string, logPrefix: string): boolean {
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
