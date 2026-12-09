// @effect-diagnostics globalTimers:off -- Saves are gathered on a short timer outside any Effect runtime.
import * as Electron from "electron";

import { readJsonFile, userDataFile, writeJsonFile } from "./jsonFile.ts";

const FILE_NAME = "window-state.json";
const SAVE_DELAY_MILLIS = 400;

interface SavedWindowState {
  readonly bounds: Electron.Rectangle;
  readonly displayId: number;
  readonly isMaximized: boolean;
}

export interface RestoredWindowState {
  readonly bounds: Electron.Rectangle | null;
  readonly isMaximized: boolean;
}

function isRectangle(value: unknown): value is Electron.Rectangle {
  if (typeof value !== "object" || value === null) return false;
  const { x, y, width, height } = value as Record<string, unknown>;
  return [x, y, width, height].every((number) => Number.isFinite(number));
}

function readSavedState(): SavedWindowState | null {
  const value = readJsonFile(userDataFile(FILE_NAME));
  if (typeof value !== "object" || value === null) return null;
  const { bounds, displayId, isMaximized } = value as Record<string, unknown>;
  if (!isRectangle(bounds) || typeof displayId !== "number" || typeof isMaximized !== "boolean") {
    return null;
  }
  return { bounds, displayId, isMaximized };
}

function overlapArea(left: Electron.Rectangle, right: Electron.Rectangle): number {
  const width = Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
  const height = Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
  if (width <= 0 || height <= 0) return 0;
  return width * height;
}

/** The display the window was on, else the one it overlaps most, else the main display. */
function targetDisplay(saved: SavedWindowState): Electron.Display {
  const displays = Electron.screen.getAllDisplays();
  const sameDisplay = displays.find((display) => display.id === saved.displayId);
  if (sameDisplay !== undefined) return sameDisplay;
  let best: Electron.Display | null = null;
  let bestArea = 0;
  for (const display of displays) {
    const area = overlapArea(saved.bounds, display.workArea);
    if (area > bestArea) {
      best = display;
      bestArea = area;
    }
  }
  return best ?? Electron.screen.getPrimaryDisplay();
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

/**
 * Fits saved bounds into a display's work area: unchanged when they fit, otherwise shrunk to the
 * work area and moved inside it. Bounds from a display that is gone are centred on the new one.
 */
export function fitBounds(
  bounds: Electron.Rectangle,
  workArea: Electron.Rectangle,
  minimumSize: { readonly width: number; readonly height: number },
): Electron.Rectangle {
  const width = clamp(bounds.width, Math.min(minimumSize.width, workArea.width), workArea.width);
  const height = clamp(
    bounds.height,
    Math.min(minimumSize.height, workArea.height),
    workArea.height,
  );
  if (overlapArea(bounds, workArea) === 0) {
    return {
      x: Math.round(workArea.x + (workArea.width - width) / 2),
      y: Math.round(workArea.y + (workArea.height - height) / 2),
      width,
      height,
    };
  }
  return {
    x: clamp(bounds.x, workArea.x, workArea.x + workArea.width - width),
    y: clamp(bounds.y, workArea.y, workArea.y + workArea.height - height),
    width,
    height,
  };
}

/** Where the window was last time, fitted to the displays attached now. Must run after ready. */
export function restoreWindowState(minimumSize: {
  readonly width: number;
  readonly height: number;
}): RestoredWindowState {
  const saved = readSavedState();
  if (saved === null) return { bounds: null, isMaximized: false };
  const display = targetDisplay(saved);
  return {
    bounds: fitBounds(saved.bounds, display.workArea, minimumSize),
    isMaximized: saved.isMaximized,
  };
}

/**
 * Saves the window's normal bounds, display and maximised state as it moves and when it closes.
 * Minimised and full-screen frames are not saved; the normal frame under them is.
 */
export function trackWindowState(window: Electron.BrowserWindow): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancelSave = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const save = () => {
    cancelSave();
    if (window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return;
    const bounds = window.getNormalBounds();
    const state: SavedWindowState = {
      bounds,
      displayId: Electron.screen.getDisplayMatching(bounds).id,
      isMaximized: window.isMaximized(),
    };
    writeJsonFile(userDataFile(FILE_NAME), state);
  };
  const scheduleSave = () => {
    cancelSave();
    timer = setTimeout(save, SAVE_DELAY_MILLIS);
  };
  window.on("resize", scheduleSave);
  window.on("move", scheduleSave);
  window.on("maximize", scheduleSave);
  window.on("unmaximize", scheduleSave);
  window.on("enter-full-screen", cancelSave);
  window.on("close", save);
}
