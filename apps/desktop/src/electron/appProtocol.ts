// @effect-diagnostics-next-line nodeBuiltinImport:off -- The protocol handler resolves files inside the web build.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as Electron from "electron";

export const APP_SCHEME = "mailbridge";
export const APP_URL = `${APP_SCHEME}://app/`;

/**
 * Message frames are documents written into a blank frame and inherit this policy on top of their
 * own, so the images, fonts and stylesheets a message loads from the web are allowed here. Scripts
 * only ever come from the app itself.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https: http:",
  "img-src 'self' data: https: http:",
  "font-src 'self' data: https: http:",
  "media-src 'self' data: https: http:",
  "connect-src 'self' ws://127.0.0.1:* http://127.0.0.1:*",
  "frame-src 'self' about:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

/** Must run before the app is ready. */
export function registerAppSchemePrivileges(): void {
  Electron.protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true },
    },
  ]);
}

/** Serves the built web app; any path that is not a file falls back to `index.html` for the router. */
export function handleAppProtocol(webDirectory: string): void {
  const root = NodePath.resolve(webDirectory);
  Electron.protocol.handle(APP_SCHEME, async (request) => {
    const pathname = decodeURIComponent(new URL(request.url).pathname);
    const requested = NodePath.resolve(root, `.${pathname}`);
    const insideRoot = requested === root || requested.startsWith(`${root}${NodePath.sep}`);
    if (!insideRoot) return new Response("Not found", { status: 404 });
    const filePath =
      NodePath.extname(requested) === "" ? NodePath.join(root, "index.html") : requested;
    const response = await Electron.net.fetch(NodeURL.pathToFileURL(filePath).toString());
    const headers = new Headers(response.headers);
    headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    return new Response(response.body, { status: response.status, headers });
  });
}
