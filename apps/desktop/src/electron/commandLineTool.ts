// @effect-diagnostics nodeBuiltinImport:off -- Finds the tool inside the app bundle and the user's home folder.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { DesktopCommandLineTool } from "@maildust/contracts";
import * as Electron from "electron";

import { GET_COMMAND_LINE_TOOL_CHANNEL, LINK_COMMAND_LINE_TOOL_CHANNEL } from "../ipc/channels.ts";
import { linkTool, linkedAt } from "./commandLineLink.ts";
import { canChangeSystemIntegration } from "./hiddenVerification.ts";

type IsTrustedSender = (event: Electron.IpcMainInvokeEvent) => boolean;

/** The launcher the build puts in the bundle's resources; development builds have none. */
function toolPath(): string | null {
  if (!canChangeSystemIntegration()) return null;
  return NodePath.join(process.resourcesPath, "cli", "maildust");
}

async function readTool(): Promise<DesktopCommandLineTool> {
  const path = toolPath();
  if (path === null) return { path, linkedAt: null, problem: null };
  return { path, linkedAt: await linkedAt(NodeOS.homedir(), path), problem: null };
}

/** Lets the user put `maildust` on PATH. Nothing is linked unless they ask. */
export function handleCommandLineTool(isTrustedSender: IsTrustedSender): void {
  Electron.ipcMain.handle(GET_COMMAND_LINE_TOOL_CHANNEL, (event) => {
    if (!isTrustedSender(event)) return null;
    return readTool();
  });
  Electron.ipcMain.handle(LINK_COMMAND_LINE_TOOL_CHANNEL, async (event) => {
    if (!isTrustedSender(event)) return null;
    const path = toolPath();
    if (path === null) return { path, linkedAt: null, problem: null };
    return { path, ...(await linkTool(NodeOS.homedir(), path)) };
  });
}
