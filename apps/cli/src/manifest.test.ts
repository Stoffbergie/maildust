// @effect-diagnostics nodeBuiltinImport:off -- Compares the generated manifest file against the live contract.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { buildCliManifest } from "./manifest.ts";

describe("CLI manifest", () => {
  it("matches apps/mcp-pipe/src/manifest.json (run pnpm run generate:cli-manifest if stale)", () => {
    const manifestPath = NodePath.join(import.meta.dirname, "../../mcp-pipe/src/manifest.json");
    const onDisk: unknown = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
    expect(onDisk).toEqual(JSON.parse(JSON.stringify(buildCliManifest())));
  });
});
