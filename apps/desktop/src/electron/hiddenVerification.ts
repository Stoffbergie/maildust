import * as Electron from "electron";

/**
 * Development only: set `MAILBRIDGE_DESKTOP_HIDDEN_VERIFICATION_DIR` to a folder to run the app
 * for automated checks without touching the machine. It gets its own name and user data folder,
 * so it never shares a profile or single-instance lock with a real copy; its Dock icon is hidden
 * before ready and no window is ever shown; the server runs on fake mail; and nothing is
 * registered with macOS, written to the clipboard or dragged. Ignored in the packaged app.
 */
const HIDDEN_VERIFICATION_DIR_VARIABLE = "MAILBRIDGE_DESKTOP_HIDDEN_VERIFICATION_DIR";
const HIDDEN_VERIFICATION_NAME = "Mailbridge Hidden Verification";

const requestedDirectory = process.env[HIDDEN_VERIFICATION_DIR_VARIABLE]?.trim() ?? "";

export const isHiddenVerification = !Electron.app.isPackaged && requestedDirectory !== "";

/** Must run before the app is ready. */
export function applyHiddenVerification(): void {
  if (!isHiddenVerification) return;
  Electron.app.setName(HIDDEN_VERIFICATION_NAME);
  Electron.app.setPath("userData", requestedDirectory);
  Electron.app.dock?.hide();
  process.env.MAILBRIDGE_MODE = "fake";
}

/**
 * Whether the app may change how macOS treats it: default mail app, login item. Only the packaged
 * app may; a development build would register Electron itself.
 */
export function canChangeSystemIntegration(): boolean {
  return Electron.app.isPackaged && !isHiddenVerification;
}
