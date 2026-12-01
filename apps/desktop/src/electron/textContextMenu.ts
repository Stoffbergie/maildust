import * as Electron from "electron";

import { isHiddenVerification } from "./hiddenVerification.ts";
import { onMainWindowCreated } from "./mainWindow.ts";

const wordsIgnoredThisSession = new Set<string>();

function learnSpelling(session: Electron.Session, word: string) {
  wordsIgnoredThisSession.delete(word);
  session.addWordToSpellCheckerDictionary(word);
}

function ignoreSpelling(session: Electron.Session, word: string) {
  wordsIgnoredThisSession.add(word);
  session.addWordToSpellCheckerDictionary(word);
}

function forgetIgnoredWords() {
  for (const word of wordsIgnoredThisSession) {
    Electron.session.defaultSession.removeWordFromSpellCheckerDictionary(word);
  }
  wordsIgnoredThisSession.clear();
}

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
    { label: "Learn Spelling", click: () => learnSpelling(contents.session, word) },
    { label: "Ignore Spelling", click: () => ignoreSpelling(contents.session, word) },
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
 * misspelt word with Learn Spelling and Ignore Spelling, then Cut, Copy and Paste. Electron shows
 * no menu of its own. Words ignored are forgotten when the app quits.
 */
export function handleTextContextMenu(): void {
  onMainWindowCreated(attachTo);
  Electron.app.on("will-quit", forgetIgnoredWords);
}
