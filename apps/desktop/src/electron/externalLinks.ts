import * as Electron from "electron";

const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** A link the default browser or mail app may open: http, https or mailto, nothing else. */
export function parseExternalUrl(url: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!EXTERNAL_PROTOCOLS.has(parsed.protocol)) return null;
  return parsed;
}

/** Opens a link in its default app. Returns false for anything that is not a plain web or mail link. */
export async function openExternalUrl(url: string): Promise<boolean> {
  const parsed = parseExternalUrl(url);
  if (parsed === null) return false;
  try {
    await Electron.shell.openExternal(parsed.toString(), { activate: true });
    return true;
  } catch {
    return false;
  }
}
