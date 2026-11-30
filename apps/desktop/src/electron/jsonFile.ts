// @effect-diagnostics nodeBuiltinImport:off -- Small state files in the user data folder.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Electron from "electron";

export function userDataFile(fileName: string): string {
  return NodePath.join(Electron.app.getPath("userData"), fileName);
}

/** The parsed file, or null when it is missing or not JSON. */
export function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(NodeFS.readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Writes through a temporary file and a rename, so a crash never leaves half a file. */
export function writeJsonFile(path: string, value: unknown): void {
  const temporaryPath = `${path}.tmp`;
  try {
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFS.writeFileSync(temporaryPath, JSON.stringify(value), { mode: 0o600 });
    NodeFS.renameSync(temporaryPath, path);
  } catch {
    NodeFS.rmSync(temporaryPath, { force: true });
  }
}
