// @effect-diagnostics-next-line nodeBuiltinImport:off -- Places the run's temporary folder inside its own data folder.
import * as NodePath from "node:path";

import * as Electron from "electron";

/**
 * Development only: set `MAILBRIDGE_DESKTOP_HIDDEN_VERIFICATION_DIR` to a folder to run the app
 * for automated checks without touching the machine. It gets its own name, user data folder and
 * temporary folder, so it never shares a profile or temporary files with a real copy; its Dock icon is hidden before ready and no
 * window is ever shown; the server runs entirely on fake mail; and nothing is registered with
 * macOS, written to the clipboard or dragged. Ignored in the packaged app.
 */
const HIDDEN_VERIFICATION_DIR_VARIABLE = "MAILBRIDGE_DESKTOP_HIDDEN_VERIFICATION_DIR";
const HIDDEN_VERIFICATION_NAME = "Mailbridge Hidden Verification";
const SERVER_ADAPTER_OVERRIDES = [
  "MAILBRIDGE_STORE_ADAPTER",
  "MAILBRIDGE_CONTROLLER_ADAPTER",
  "MAILBRIDGE_SEND_ADAPTER",
  "MAILBRIDGE_ENGINE_ADAPTER",
];

const requestedDirectory = process.env[HIDDEN_VERIFICATION_DIR_VARIABLE]?.trim() ?? "";

export const isHiddenVerification = !Electron.app.isPackaged && requestedDirectory !== "";

/** Must run first, before the app is ready and before the server starts. */
export function applyHiddenVerification(): void {
  if (!isHiddenVerification) return;
  Electron.app.setName(HIDDEN_VERIFICATION_NAME);
  Electron.app.setPath("userData", requestedDirectory);
  Electron.app.setPath("temp", NodePath.join(requestedDirectory, "temp"));
  Electron.app.dock?.hide();
  process.env.MAILBRIDGE_MODE = "fake";
  process.env.MAILBRIDGE_ADAPTER = "fake";
  for (const name of SERVER_ADAPTER_OVERRIDES) delete process.env[name];
}

/**
 * Whether the app may change how macOS treats it: default mail app, login item. Only the packaged
 * app may; a development build would register Electron itself.
 */
export function canChangeSystemIntegration(): boolean {
  return Electron.app.isPackaged && !isHiddenVerification;
}
