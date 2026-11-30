import type { MessageRefKey } from "~/state/scopes";

export interface QuoteSelection {
  readonly text: string;
  /** The message the text was selected in, which is the one a reply quoting it answers. */
  readonly message: MessageRefKey;
}

let selected: (QuoteSelection & { readonly source: Document }) | null = null;

function readSelection(source: Document, message: MessageRefKey) {
  const text = source.getSelection()?.toString().trim() ?? "";
  if (text !== "") {
    selected = { source, text, message };
    return;
  }
  if (selected?.source === source) selected = null;
}

/**
 * Remembers text the user selects in a message, so a reply quotes only that. Returns a function
 * that stops watching, and forgets a selection made there.
 */
export function watchQuoteSelection(source: Document, message: MessageRefKey): () => void {
  const onChange = () => readSelection(source, message);
  source.addEventListener("selectionchange", onChange);
  return () => {
    source.removeEventListener("selectionchange", onChange);
    if (selected?.source === source) selected = null;
  };
}

/** Text selected in a plain-text message, which lives in the app's own document. */
export function watchPlainTextSelection(
  container: HTMLElement,
  message: MessageRefKey,
): () => void {
  const onChange = () => {
    const selection = document.getSelection();
    const inside =
      selection !== null &&
      selection.rangeCount > 0 &&
      container.contains(selection.getRangeAt(0).commonAncestorContainer);
    const text = inside ? selection.toString().trim() : "";
    if (text !== "") selected = { source: document, text, message };
    else if (selected?.source === document && selected.message === message) selected = null;
  };
  document.addEventListener("selectionchange", onChange);
  return () => {
    document.removeEventListener("selectionchange", onChange);
    if (selected?.source === document && selected.message === message) selected = null;
  };
}

/** The text selected in the open message, if any, for a reply to quote instead of all of it. */
export function selectedQuote(): QuoteSelection | null {
  return selected === null ? null : { text: selected.text, message: selected.message };
}
