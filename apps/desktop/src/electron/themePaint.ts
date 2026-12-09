import * as Electron from "electron";

import { WRITE_UI_STATE_CHANNEL } from "../ipc/channels.ts";
import { readJsonFile, userDataFile } from "./jsonFile.ts";

const PAINT_KEY = "theme.paint";
const WINDOW_COLOR = /^#[0-9a-fA-F]{6}$/;
const MODES = new Set(["system", "light", "dark"]);

type IsTrustedSender = (event: Electron.IpcMainEvent) => boolean;
type Mode = "system" | "light" | "dark";

interface SavedPaints {
  readonly mode: Mode;
  readonly light: { readonly window: string };
  readonly dark: { readonly window: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function windowColorOf(value: unknown): string | null {
  if (!isRecord(value) || typeof value.window !== "string") return null;
  return WINDOW_COLOR.test(value.window) ? value.window : null;
}

function asSavedPaints(value: unknown): SavedPaints | null {
  if (!isRecord(value) || typeof value.mode !== "string" || !MODES.has(value.mode)) return null;
  const light = windowColorOf(value.light);
  const dark = windowColorOf(value.dark);
  if (light === null || dark === null) return null;
  return { mode: value.mode as Mode, light: { window: light }, dark: { window: dark } };
}

let latestPaints: SavedPaints | null = null;

function savedPaints(): SavedPaints | null {
  if (latestPaints !== null) return latestPaints;
  const entries = readJsonFile(userDataFile("ui-state.json"));
  return isRecord(entries) ? asSavedPaints(entries[PAINT_KEY]) : null;
}

function currentWindowColor(paints: SavedPaints | null): string {
  const dark = Electron.nativeTheme.shouldUseDarkColors;
  if (paints === null) return dark ? "#0d0d0d" : "#fbfbfb";
  return dark ? paints.dark.window : paints.light.window;
}

function paintAllWindows(): void {
  const color = currentWindowColor(savedPaints());
  for (const window of Electron.BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.setBackgroundColor(color);
  }
}

/**
 * The colour the window is filled with before the page draws: the chosen theme's, for the
 * appearance it is shown in, so a launch never flashes another theme's ground.
 */
export function themeWindowColor(): string {
  const paints = savedPaints();
  if (paints !== null) Electron.nativeTheme.themeSource = paints.mode;
  return currentWindowColor(paints);
}

/** Keeps the native light or dark (menus, window chrome) on the appearance the UI chose. */
export function followThemeMode(isTrustedSender: IsTrustedSender): void {
  Electron.nativeTheme.on("updated", paintAllWindows);
  Electron.ipcMain.on(WRITE_UI_STATE_CHANNEL, (event, key: unknown, value: unknown) => {
    if (!isTrustedSender(event) || key !== PAINT_KEY) return;
    const paints = asSavedPaints(value);
    if (paints === null) return;
    latestPaints = paints;
    Electron.nativeTheme.themeSource = paints.mode;
    paintAllWindows();
  });
}
