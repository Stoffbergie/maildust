// @effect-diagnostics globalTimers:off -- Saves are gathered on a short timer outside any Effect runtime.
import * as Electron from "electron";

import { READ_UI_STATE_CHANNEL, WRITE_UI_STATE_CHANNEL } from "../ipc/channels.ts";
import { readJsonFile, userDataFile, writeJsonFile } from "./jsonFile.ts";

const FILE_NAME = "ui-state.json";
const SAVE_DELAY_MILLIS = 300;
const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;
const MAX_KEYS = 64;
const MAX_VALUE_LENGTH = 64 * 1024;

type IsTrustedSender = (event: Electron.IpcMainEvent) => boolean;

function readEntries(): Map<string, unknown> {
  const value = readJsonFile(userDataFile(FILE_NAME));
  const entries = new Map<string, unknown>();
  if (typeof value !== "object" || value === null || Array.isArray(value)) return entries;
  for (const [key, entry] of Object.entries(value)) {
    if (KEY_PATTERN.test(key)) entries.set(key, entry);
  }
  return entries;
}

/** A JSON copy of the value, or undefined when it is not plain JSON or too large to keep. */
function toStoredValue(value: unknown): unknown {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    return undefined;
  }
  if (json === undefined || json.length > MAX_VALUE_LENGTH) return undefined;
  return JSON.parse(json);
}

let currentEntries: Map<string, unknown> | null = null;

/** Reads a UI state entry in the main process without opening the file again. */
export function readUiStateValue(key: string): unknown {
  return currentEntries?.get(key) ?? null;
}

/**
 * A small key-value store the UI keeps its own state in across relaunches, such as the open
 * place and conversation. It lives in the user data folder; the UI never sees where.
 */
export function handleUiState(isTrustedSender: IsTrustedSender): void {
  const entries = readEntries();
  currentEntries = entries;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    writeJsonFile(userDataFile(FILE_NAME), Object.fromEntries(entries));
  };

  Electron.ipcMain.on(READ_UI_STATE_CHANNEL, (event, key: unknown) => {
    if (!isTrustedSender(event) || typeof key !== "string") {
      event.returnValue = null;
      return;
    }
    event.returnValue = entries.get(key) ?? null;
  });

  Electron.ipcMain.on(WRITE_UI_STATE_CHANNEL, (event, key: unknown, value: unknown) => {
    if (!isTrustedSender(event) || typeof key !== "string" || !KEY_PATTERN.test(key)) return;
    if (value === null || value === undefined) {
      entries.delete(key);
    } else {
      const stored = toStoredValue(value);
      if (stored === undefined) return;
      if (!entries.has(key) && entries.size >= MAX_KEYS) return;
      entries.set(key, stored);
    }
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(save, SAVE_DELAY_MILLIS);
  });

  Electron.app.on("will-quit", save);
}
