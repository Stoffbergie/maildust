// @effect-diagnostics nodeBuiltinImport:off -- Moves the data folder before anything opens it.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Electron from "electron";

import { isHiddenVerification } from "./hiddenVerification.ts";

const PREVIOUS_FOLDER_NAME = "Mailbridge";
const FOLDER_NAME = "Maildust";

/** Must run before the app is ready and before the server starts: moves the data kept under the app's previous name, once. */
export function movePreviousAppData(): void {
  if (isHiddenVerification) return;
  const appData = Electron.app.getPath("appData");
  const previousFolder = NodePath.join(appData, PREVIOUS_FOLDER_NAME);
  const folder = NodePath.join(appData, FOLDER_NAME);
  if (!NodeFS.existsSync(previousFolder) || NodeFS.existsSync(folder)) return;
  NodeFS.renameSync(previousFolder, folder);
}
