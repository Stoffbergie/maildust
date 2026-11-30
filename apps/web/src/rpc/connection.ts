import { makeSocketUrl, TOKEN_QUERY_PARAM } from "@mailbridge/shared/connectionUrl";

const TOKEN_STORAGE_KEY = "mailbridge:token";

function takeTokenFromLocation(): string | null {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const token = hash.get(TOKEN_QUERY_PARAM);
  if (token === null) return null;
  hash.delete(TOKEN_QUERY_PARAM);
  const remaining = hash.toString();
  const url = `${window.location.pathname}${window.location.search}${remaining === "" ? "" : `#${remaining}`}`;
  window.history.replaceState(window.history.state, "", url);
  return token;
}

function readStoredToken(): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeToken(token: string): void {
  try {
    window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  } catch {}
}

/**
 * The socket URL for this window's server. The desktop shell hands it over through its preload;
 * in a browser the dev runner's link carries the token in the URL fragment, which is moved into
 * session storage and removed from the address bar.
 */
export function resolveSocketUrl(): string | null {
  const desktop = window.mailbridgeDesktop;
  if (desktop !== undefined) return desktop.getServerConnection()?.socketUrl ?? null;
  const token = takeTokenFromLocation() ?? readStoredToken();
  if (token === null) return null;
  storeToken(token);
  return makeSocketUrl(window.location.origin, token);
}

/**
 * An HTTP address on this window's server, such as an image route, carrying the launch token the
 * way the socket does. Null without a connection.
 */
export function resolveServerUrl(
  path: string,
  params: Readonly<Record<string, string>>,
): string | null {
  const socketUrl = resolveSocketUrl();
  if (socketUrl === null) return null;
  const url = new URL(socketUrl);
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = path;
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.toString();
}
