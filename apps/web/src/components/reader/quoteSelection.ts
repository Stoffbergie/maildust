let selected: { readonly source: Document; readonly text: string } | null = null;

function readSelection(source: Document) {
  const text = source.getSelection()?.toString().trim() ?? "";
  if (text !== "") {
    selected = { source, text };
    return;
  }
  if (selected?.source === source) selected = null;
}

/**
 * Remembers text the user selects in a message, so a reply quotes only that. Returns a function
 * that stops watching, and forgets a selection made there.
 */
export function watchQuoteSelection(source: Document): () => void {
  const onChange = () => readSelection(source);
  source.addEventListener("selectionchange", onChange);
  return () => {
    source.removeEventListener("selectionchange", onChange);
    if (selected?.source === source) selected = null;
  };
}

/** Text selected in a plain-text message, which lives in the app's own document. */
export function watchPlainTextSelection(container: HTMLElement): () => void {
  const onChange = () => {
    const selection = document.getSelection();
    const inside =
      selection !== null &&
      selection.rangeCount > 0 &&
      container.contains(selection.getRangeAt(0).commonAncestorContainer);
    const text = inside ? selection.toString().trim() : "";
    if (text !== "") selected = { source: document, text };
    else if (selected?.source === document) selected = null;
  };
  document.addEventListener("selectionchange", onChange);
  return () => {
    document.removeEventListener("selectionchange", onChange);
    if (selected?.source === document) selected = null;
  };
}

/** The text selected in the open message, if any, for a reply to quote instead of all of it. */
export function selectedQuote(): string | null {
  return selected?.text ?? null;
}
