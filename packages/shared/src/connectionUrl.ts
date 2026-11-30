export const SOCKET_PATH = "/ws";
export const TOKEN_QUERY_PARAM = "token";

/** Builds the RPC socket URL for a server origin, carrying the per-launch token. */
export function makeSocketUrl(serverOrigin: string, token: string): string {
  const url = new URL(SOCKET_PATH, serverOrigin);
  if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol === "https:") url.protocol = "wss:";
  url.searchParams.set(TOKEN_QUERY_PARAM, token);
  return url.toString();
}
