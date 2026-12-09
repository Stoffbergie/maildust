// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Build script that writes the Rust CLI manifest.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { buildCliManifest } from "../apps/cli/src/manifest.ts";

const repoRoot = NodePath.join(import.meta.dirname, "..");
const outPath = NodePath.join(repoRoot, "apps/mcp-pipe/src/manifest.json");
const content = `${JSON.stringify(buildCliManifest(), null, 2)}\n`;
NodeFS.writeFileSync(outPath, content);
console.log(`Wrote ${outPath} (${content.length} bytes)`);
