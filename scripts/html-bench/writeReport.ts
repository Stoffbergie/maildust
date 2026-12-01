// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A development script that writes reports.
import * as NodeFs from "node:fs";

import { BENCH_ROOT } from "./paths.ts";
import type { Measurement } from "./render.ts";
import { changeOf, type ModeSummary, readKinds, readRun, summarize } from "./summarize.ts";

const TARGETS = { neighbour: 0.99, cold: 0.97 } as const;

function percent(share: number): string {
  return `${(share * 100).toFixed(1)}%`;
}

function modeLine(label: string, summary: ModeSummary): string {
  return `| ${label} | ${summary.measured} | ${percent(summary.unchangedShare)} | ${summary.neverVisible} | ${summary.medianOpenMillis.toFixed(0)} ms | ${summary.p90OpenMillis.toFixed(0)} ms |`;
}

function changedList(measurements: ReadonlyArray<Measurement>): ReadonlyArray<string> {
  return measurements
    .filter((entry) => !entry.repeat && changeOf(entry) !== null)
    .map((entry) => {
      const pending = entry.probe?.pendingAtVisible;
      const waiting =
        pending === undefined
          ? ""
          : `; at showing: ${pending.imagesInView} pictures in view and ${pending.fonts.length} fonts still loading`;
      return `- ${entry.messageId ?? "?"} (${entry.sender.split("@")[1] ?? ""}, ${entry.mode}, ${entry.probe?.look ?? "no frame"}): ${(changeOf(entry) ?? []).join(", ")}, ${entry.changedPixels ?? 0} pixels, shown after ${entry.openMillis?.toFixed(0) ?? "?"} ms${waiting}`;
    });
}

/** Writes REPORT.md from the static pass, the run before the change and the run after it. */
function main() {
  const [beforeLabel = "baseline", afterLabel = "final"] = process.argv.slice(2);
  const kindOf = readKinds();
  const before = readRun(beforeLabel);
  const after = readRun(afterLabel);
  const beforeSummary = summarize(before, kindOf);
  const afterSummary = summarize(after, kindOf);
  const staticReport = NodeFs.readFileSync(`${BENCH_ROOT}/static/report.md`, "utf8");
  const staticTable = staticReport.split("\n").slice(2, 10).join("\n");
  const threads = after.filter((entry) => (entry.probe?.threadSize ?? 0) > 1 && !entry.repeat);
  const threadsUnchanged = threads.filter((entry) => changeOf(entry) === null).length;
  const threadsNewestOnTop = threads.filter((entry) => entry.probe?.newestOnTop === true).length;
  const lines = [
    "# HTML mail benchmark",
    "",
    "## All mail, statically",
    "",
    staticTable,
    "",
    "Details and example senders: `static/report.md`.",
    "",
    "## Rendered sample",
    "",
    `Before: run \`${beforeLabel}\`. After: run \`${afterLabel}\`. Each message is opened in the app's production web build against the real store, read-only, headless, dark, 1512 by 945. "Unchanged" means no pixel of the message changed, the frame kept its height and nothing shifted, from the first frame it was visible to three seconds later, animated pictures left out.`,
    "",
    "| Run, mode | Measured | Unchanged | Never visible | Median time to visible | 90th percentile |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    modeLine(`before, neighbour`, beforeSummary.neighbour),
    modeLine(`after, neighbour`, afterSummary.neighbour),
    modeLine(`before, cold`, beforeSummary.cold),
    modeLine(`after, cold`, afterSummary.cold),
    "",
    `Targets: neighbours ${percent(TARGETS.neighbour)} unchanged (after: ${percent(afterSummary.neighbour.unchangedShare)}), cold ${percent(TARGETS.cold)} (after: ${percent(afterSummary.cold.unchangedShare)}), none never visible (after: ${afterSummary.neighbour.neverVisible + afterSummary.cold.neverVisible}).`,
    "",
    `Threads of more than one message in the after run: ${threads.length} opens, ${threadsUnchanged} unchanged, ${threadsNewestOnTop} with the newest message at the top.`,
    "",
    "### By kind, after",
    "",
    "| Mode | Kind | Measured | Unchanged |",
    "| --- | --- | ---: | ---: |",
    ...(["neighbour", "cold"] as const).flatMap((mode) =>
      Object.entries(afterSummary[mode].byKind).map(
        ([kind, tally]) => `| ${mode} | ${kind} | ${tally.measured} | ${tally.unchanged} |`,
      ),
    ),
    "",
    "### What was still arriving when a changed message was shown",
    "",
    `Before: ${JSON.stringify({ neighbour: beforeSummary.neighbour.causes, cold: beforeSummary.cold.causes })}`,
    "",
    `After: ${JSON.stringify({ neighbour: afterSummary.neighbour.causes, cold: afterSummary.cold.causes })}`,
    "",
    "### Every message that changed after it was shown, after",
    "",
    ...changedList(after),
    "",
    "## Files",
    "",
    "- `static/report.md`, `static/messages.jsonl`: the static pass.",
    `- \`runs/${afterLabel}/results.jsonl\`, \`runs/${afterLabel}/measurements.json\`: one measurement per open.`,
    `- \`runs/${afterLabel}/sheets/\`: contact sheets per kind; designed and notice mail paired with the message as sent in a plain light page.`,
    `- \`runs/${afterLabel}/shots/\`: the settled reader per message, and the first and settled frames of any that changed.`,
    "",
  ];
  NodeFs.writeFileSync(`${BENCH_ROOT}/REPORT.md`, lines.join("\n"));
  NodeFs.writeFileSync(
    `${BENCH_ROOT}/runs/${afterLabel}/measurements.json`,
    JSON.stringify(after, null, 1),
  );
  console.log(`${BENCH_ROOT}/REPORT.md`);
}

main();
