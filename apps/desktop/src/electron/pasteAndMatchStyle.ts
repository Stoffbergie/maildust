import * as Electron from "electron";

import { onMainWindowCreated } from "./mainWindow.ts";

function isPlainPasteShortcut(input: Electron.Input): boolean {
  if (input.type !== "keyDown" || input.alt || input.control) return false;
  return input.meta && input.shift && input.key.toLowerCase() === "v";
}

/**
 * Command-Shift-V pastes as plain text, taking the style of the text around it, as it does in
 * Mail. Chromium binds it to nothing.
 */
export function handlePasteAndMatchStyle(): void {
  onMainWindowCreated((window) => {
    window.webContents.on("before-input-event", (event, input) => {
      if (!isPlainPasteShortcut(input)) return;
      event.preventDefault();
      window.webContents.pasteAndMatchStyle();
    });
  });
}
