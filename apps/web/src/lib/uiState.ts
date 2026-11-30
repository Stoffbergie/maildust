const BROWSER_PREFIX = "mailbridge:ui:";

/**
 * Reads what the interface saved under a key on an earlier run: through the desktop shell, which
 * keeps it across launches, or from this browser's storage. Null when nothing was saved.
 */
export function readUiState(key: string): unknown {
  const desktop = window.mailbridgeDesktop;
  if (desktop !== undefined) return desktop.readUiState(key);
  try {
    const raw = window.localStorage.getItem(`${BROWSER_PREFIX}${key}`);
    return raw === null ? null : (JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/** Saves a JSON value under a key for the next run; null removes it. */
export function writeUiState(key: string, value: unknown): void {
  const desktop = window.mailbridgeDesktop;
  if (desktop !== undefined) {
    desktop.writeUiState(key, value);
    return;
  }
  try {
    if (value === null) window.localStorage.removeItem(`${BROWSER_PREFIX}${key}`);
    else window.localStorage.setItem(`${BROWSER_PREFIX}${key}`, JSON.stringify(value));
  } catch {}
}
