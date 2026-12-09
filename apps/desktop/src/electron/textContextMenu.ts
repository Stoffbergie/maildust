import * as Electron from "electron";

import { parseExternalUrl } from "./externalLinks.ts";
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

function emailAddressOf(parsed: URL): string {
  try {
    return decodeURIComponent(parsed.pathname);
  } catch {
    return parsed.pathname;
  }
}

function linkItems(
  params: Electron.ContextMenuParams,
  openLink: (url: string) => void,
): Array<Electron.MenuItemConstructorOptions> {
  if (params.linkURL === "") return [];
  const parsed = parseExternalUrl(params.linkURL);
  if (parsed === null) return [];
  const href = parsed.toString();
  const isMail = parsed.protocol === "mailto:";
  return [
    { label: "Open Link", click: () => openLink(href) },
    {
      label: isMail ? "Copy Email Address" : "Copy Link",
      click: () => Electron.clipboard.writeText(isMail ? emailAddressOf(parsed) : href),
    },
  ];
}

function editingItems(
  params: Electron.ContextMenuParams,
): Array<Electron.MenuItemConstructorOptions> {
  return [
    { role: "cut", enabled: params.editFlags.canCut },
    { role: "copy", enabled: params.editFlags.canCopy },
    { role: "paste", enabled: params.editFlags.canPaste },
    { role: "pasteAndMatchStyle", enabled: params.editFlags.canPaste },
    { type: "separator" },
    { role: "selectAll", enabled: params.editFlags.canSelectAll },
  ];
}

function attachTo(window: Electron.BrowserWindow, openLink: (url: string) => void) {
  const contents = window.webContents;
  contents.on("context-menu", (_event, params) => {
    const links = linkItems(params, openLink);
    const template: Array<Electron.MenuItemConstructorOptions> = [];
    if (params.isEditable) {
      template.push(...spellingItems(contents, params));
      if (links.length > 0) template.push(...links, { type: "separator" });
      template.push(...editingItems(params));
    } else {
      const hasSelection = params.selectionText.trim() !== "";
      if (links.length === 0 && !hasSelection) return;
      template.push(...links);
      if (links.length > 0 && hasSelection) template.push({ type: "separator" });
      if (hasSelection) template.push({ role: "copy", enabled: params.editFlags.canCopy });
    }
    const menu = Electron.Menu.buildFromTemplate(template);
    if (isHiddenVerification) return;
    menu.popup({ window });
  });
}

/**
 * The native macOS right-click menu: spelling and editing commands in text fields, plus link and
 * copy actions on links or selected text in messages. Empty chrome stays quiet.
 */
export function handleTextContextMenu(openLink: (url: string) => void): void {
  onMainWindowCreated((window) => attachTo(window, openLink));
}
