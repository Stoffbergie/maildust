// @effect-diagnostics nodeBuiltinImport:off -- Uses Electron's unpatched original-fs when available so app.asar inside staged bundles is treated as a regular file.
import * as NodeFS from "node:fs";
import { createRequire } from "node:module";

function loadRawFs(): typeof NodeFS {
  if (typeof process.versions.electron !== "string") {
    return NodeFS;
  }
  const req = createRequire(import.meta.url);
  return req("original-fs") as typeof NodeFS;
}

export const rawFs: typeof NodeFS = loadRawFs();
export const rawFsPromises: typeof NodeFS.promises = rawFs.promises;
