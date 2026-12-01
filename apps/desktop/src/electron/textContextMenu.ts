import * as Electron from "electron";

import { isHiddenVerification } from "./hiddenVerification.ts";
import { onMainWindowCreated } from "./mainWindow.ts";

function spellingItems(
  contents: Electron.WebContents,
  params: Electron.ContextMenuParams,
): Array<Electron.MenuItemConstructorOptions> {
  const word = params.misspelledWord;
  if (word === "") return [];
  const guesses: Array<Electron.MenuItemConstructorOptions> = params.dictionarySuggestions.map(
    (suggestion) => ({ label: suggestion, click: () => contents.replaceMisspelling(suggestion) }),
  );
  if (guesses.length === 0) guesses.push({ label: "No Guesses Found", enabled: false });
  return [
    ...guesses,
    { type: "separator" },
    {
      label: "Learn Spelling",
      click: () => contents.session.addWordToSpellCheckerDictionary(word),
    },
    { type: "separator" },
  ];
}

function editingItems(
  params: Electron.ContextMenuParams,
): Array<Electron.MenuItemConstructorOptions> {
  return [
    { role: "cut", enabled: params.editFlags.canCut },
    { role: "copy", enabled: params.editFlags.canCopy },
    { role: "paste", enabled: params.editFlags.canPaste },
  ];
}

function attachTo(window: Electron.BrowserWindow) {
  const contents = window.webContents;
  contents.on("context-menu", (_event, params) => {
    if (!params.isEditable) return;
    const menu = Electron.Menu.buildFromTemplate([
      ...spellingItems(contents, params),
      ...editingItems(params),
    ]);
    if (isHiddenVerification) return;
    menu.popup({ window });
  });
}

/**
 * The menu macOS gives editable text on a right-click: the spelling checker's guesses for a
 * misspelt word with Learn Spelling, then Cut, Copy and Paste. Electron shows no menu of its own.
 */
export function handleTextContextMenu(): void {
  onMainWindowCreated(attachTo);
}
