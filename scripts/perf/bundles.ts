// @effect-diagnostics nodeBuiltinImport:off -- Reads built dist bundles to enforce size and code-splitting budgets.
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";

import { roundMetric, type MetricCheck, type MetricSample, type SuiteOutput } from "./types.ts";

const LAZY_CHUNKS = ["Composer-", "pdfDocument-"] as const;

function fileKilobytes(filePath: string): number {
  if (!NodeFs.existsSync(filePath)) {
    throw new Error(`Missing build output: ${filePath}. Run "pnpm build" first.`);
  }
  return NodeFs.statSync(filePath).size / 1024;
}

function initialWebAssets(webDistDir: string): {
  readonly jsFiles: ReadonlyArray<string>;
  readonly cssFiles: ReadonlyArray<string>;
} {
  const indexPath = NodePath.join(webDistDir, "index.html");
  if (!NodeFs.existsSync(indexPath)) {
    throw new Error(`Missing web build output: ${indexPath}. Run "pnpm build" first.`);
  }
  const html = NodeFs.readFileSync(indexPath, "utf8");
  const jsFiles = new Set<string>();
  const cssFiles = new Set<string>();
  for (const match of html.matchAll(/(?:src|href)="\/?(assets\/[^"]+)"/g)) {
    const asset = match[1];
    if (asset === undefined) continue;
    if (asset.endsWith(".js") || asset.endsWith(".mjs")) jsFiles.add(asset);
    else if (asset.endsWith(".css")) cssFiles.add(asset);
  }
  return { jsFiles: [...jsFiles], cssFiles: [...cssFiles] };
}

/** Measures built bundle sizes and verifies heavy overlays remain code-split out of initial load. */
export function runBundleSuite(repoRoot: string): SuiteOutput {
  const startedAt = performance.now();
  const webDist = NodePath.join(repoRoot, "apps/web/dist");
  const { jsFiles, cssFiles } = initialWebAssets(webDist);

  const webInitialJsKb = jsFiles.reduce(
    (total, relative) => total + fileKilobytes(NodePath.join(webDist, relative)),
    0,
  );
  const webInitialCssKb = cssFiles.reduce(
    (total, relative) => total + fileKilobytes(NodePath.join(webDist, relative)),
    0,
  );
  const serverEntryKb = fileKilobytes(NodePath.join(repoRoot, "apps/server/dist/bin.mjs"));
  const desktopMainKb = fileKilobytes(
    NodePath.join(repoRoot, "apps/desktop/dist-electron/main.cjs"),
  );
  const desktopPreloadKb = fileKilobytes(
    NodePath.join(repoRoot, "apps/desktop/dist-electron/preload.cjs"),
  );

  const eagerlyLoaded = LAZY_CHUNKS.filter((prefix) =>
    jsFiles.some((file) => NodePath.basename(file).startsWith(prefix)),
  );

  const samples: ReadonlyArray<MetricSample> = [
    {
      id: "bundles.webInitialJsKb",
      group: "bundles",
      value: roundMetric(webInitialJsKb, "KB"),
      unit: "KB",
      detail: `${jsFiles.length} entry JS files`,
    },
    {
      id: "bundles.webInitialCssKb",
      group: "bundles",
      value: roundMetric(webInitialCssKb, "KB"),
      unit: "KB",
    },
    {
      id: "bundles.serverEntryKb",
      group: "bundles",
      value: roundMetric(serverEntryKb, "KB"),
      unit: "KB",
    },
    {
      id: "bundles.desktopMainKb",
      group: "bundles",
      value: roundMetric(desktopMainKb, "KB"),
      unit: "KB",
    },
    {
      id: "bundles.desktopPreloadKb",
      group: "bundles",
      value: roundMetric(desktopPreloadKb, "KB"),
      unit: "KB",
    },
  ];

  const checks: ReadonlyArray<MetricCheck> = [
    {
      id: "bundles.lazyCodeSplit",
      group: "bundles",
      passed: eagerlyLoaded.length === 0,
      detail:
        eagerlyLoaded.length === 0
          ? "Composer and PDF chunks stay lazy-loaded"
          : `Eagerly preloaded on startup: ${eagerlyLoaded.join(", ")}`,
    },
  ];

  return {
    samples,
    checks,
    durationMs: performance.now() - startedAt,
  };
}
