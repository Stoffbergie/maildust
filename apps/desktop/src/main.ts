// @effect-diagnostics-next-line nodeBuiltinImport:off -- Resolves the bundled server and web build next to the app.
import * as NodePath from "node:path";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import * as Electron from "electron";

import * as DesktopBackend from "./backend/DesktopBackend.ts";
import { APP_URL, handleAppProtocol, registerAppSchemePrivileges } from "./electron/appProtocol.ts";
import { GET_SERVER_CONNECTION_CHANNEL } from "./ipc/channels.ts";

const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim() || undefined;

function resourcePath(...segments: ReadonlyArray<string>): string {
  if (Electron.app.isPackaged) return NodePath.join(process.resourcesPath, ...segments);
  return NodePath.join(__dirname, "../..", ...segments);
}

const serverEntryPath = Electron.app.isPackaged
  ? resourcePath("server", "bin.mjs")
  : resourcePath("server", "dist", "bin.mjs");
const webDirectory = Electron.app.isPackaged ? resourcePath("web") : resourcePath("web", "dist");

registerAppSchemePrivileges();

const createWindow = Effect.fn("desktop.createWindow")(function* () {
  const window = new Electron.BrowserWindow({
    width: 1280,
    height: 820,
    show: false,
    title: "Mailbridge",
    webPreferences: {
      preload: NodePath.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  window.once("ready-to-show", () => window.show());
  yield* Effect.promise(() => window.loadURL(devServerUrl ?? APP_URL));
});

const untilAllWindowsClosed = Effect.callback<void>((resume) => {
  Electron.app.once("window-all-closed", () => resume(Effect.void));
});

const program = Effect.gen(function* () {
  yield* Effect.promise(() => Electron.app.whenReady());
  const backend = yield* DesktopBackend.DesktopBackend;
  Electron.ipcMain.on(GET_SERVER_CONNECTION_CHANNEL, (event) => {
    event.returnValue = backend.connection;
  });
  if (devServerUrl === undefined) handleAppProtocol(webDirectory);
  yield* createWindow();
  yield* untilAllWindowsClosed;
});

const layerBackend = DesktopBackend.layer({
  executablePath: process.execPath,
  serverEntryPath,
}).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)));

program.pipe(
  Effect.provide(layerBackend),
  Effect.ensuring(Effect.sync(() => Electron.app.quit())),
  NodeRuntime.runMain,
);
