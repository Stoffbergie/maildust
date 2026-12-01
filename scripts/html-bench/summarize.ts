// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A development script that writes reports.
import * as NodeFs from "node:fs";

import type { MessageKind } from "@mailbridge/shared/messageLook";

import { BENCH_ROOT } from "./paths.ts";
import { CHANGED_PIXELS, type Measurement, OBSERVE_MILLIS } from "./render.ts";

type Mode = Measurement["mode"];

export interface ModeSummary {
  readonly measured: number;
  readonly neverVisible: number;
  readonly unchanged: number;
  readonly unchangedShare: number;
  readonly medianOpenMillis: number;
  readonly p90OpenMillis: number;
  readonly byKind: Readonly<Record<string, { measured: number; unchanged: number }>>;
  readonly causes: Readonly<Record<string, number>>;
}

function percentile(values: ReadonlyArray<number>, share: number): number {
  if (values.length === 0) return 0;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * (sorted.length - 1)))] ?? 0;
}

/**
 * Why a message counts as changed in the three seconds after it became visible, or null when it
 * did not change. Heights and shifts the probe saw after those three seconds are left out.
 */
export function changeOf(measurement: Measurement): ReadonlyArray<string> | null {
  if (!measurement.visible) return ["never visible"];
  const reasons: Array<string> = [];
  const probe = measurement.probe;
  const inWindow = (at: number) => at > 0 && at <= OBSERVE_MILLIS;
  const heightChanges =
    probe === null
      ? measurement.heightChanges
      : probe.frameHeights.filter((entry) => inWindow(entry.at)).length;
  const shiftScore =
    probe === null
      ? measurement.shiftScore
      : probe.shifts
          .filter((shift) => shift.at <= OBSERVE_MILLIS)
          .reduce((total, shift) => total + shift.value, 0);
  if ((measurement.changedPixels ?? 0) > CHANGED_PIXELS) reasons.push("pixels");
  if (heightChanges > 0) reasons.push("height");
  if (shiftScore > 0) reasons.push("layout shift");
  return reasons.length === 0 ? null : reasons;
}

/** What was still arriving when a changed message became visible, from what the probe saw. */
function causesOf(measurement: Measurement): ReadonlyArray<string> {
  const probe = measurement.probe;
  if (probe === null) return ["unknown"];
  const causes = new Set<string>();
  if (probe.pendingAtVisible.fonts.length > 0) causes.add("fonts still loading");
  if (probe.pendingAtVisible.imagesInView > 0) causes.add("pictures in view still loading");
  if (probe.pendingAtVisible.stylesheets > 0) causes.add("style sheets still loading");
  for (const event of probe.events) {
    if (event.kind === "mutation" && /\[style\]/.test(event.detail))
      causes.add("restyled after shown");
    if (event.kind === "mutation" && /childList/.test(event.detail))
      causes.add("rewritten after shown");
  }
  if (causes.size === 0) causes.add("other");
  return [...causes];
}

export function summarize(
  measurements: ReadonlyArray<Measurement>,
  kindOf: (messageId: string | null) => MessageKind | "unknown",
): Readonly<Record<Mode, ModeSummary>> {
  const result: Partial<Record<Mode, ModeSummary>> = {};
  for (const mode of ["cold", "neighbour"] as const) {
    const ofMode = measurements.filter((entry) => entry.mode === mode && !entry.repeat);
    const byKind: Record<string, { measured: number; unchanged: number }> = {};
    const causes: Record<string, number> = {};
    let unchanged = 0;
    for (const entry of ofMode) {
      const kind = kindOf(entry.messageId);
      const tally = byKind[kind] ?? { measured: 0, unchanged: 0 };
      tally.measured += 1;
      const change = changeOf(entry);
      if (change === null) {
        unchanged += 1;
        tally.unchanged += 1;
      } else {
        for (const cause of causesOf(entry)) causes[cause] = (causes[cause] ?? 0) + 1;
      }
      byKind[kind] = tally;
    }
    const openTimes = ofMode.map((entry) => entry.openMillis).filter((value) => value !== null);
    result[mode] = {
      measured: ofMode.length,
      neverVisible: ofMode.filter((entry) => !entry.visible).length,
      unchanged,
      unchangedShare: unchanged / Math.max(1, ofMode.length),
      medianOpenMillis: percentile(openTimes, 0.5),
      p90OpenMillis: percentile(openTimes, 0.9),
      byKind,
      causes,
    };
  }
  return result as Record<Mode, ModeSummary>;
}

export function readRun(label: string): ReadonlyArray<Measurement> {
  const path = `${BENCH_ROOT}/runs/${label}/results.jsonl`;
  return NodeFs.readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Measurement);
}

export function readKinds(): (messageId: string | null) => MessageKind | "unknown" {
  const kinds = JSON.parse(
    NodeFs.readFileSync(`${BENCH_ROOT}/static/kinds.json`, "utf8"),
  ) as Record<string, MessageKind>;
  return (messageId) => (messageId === null ? "unknown" : (kinds[messageId] ?? "unknown"));
}

if (import.meta.main) {
  const labels = process.argv.slice(2);
  const kindOf = readKinds();
  for (const label of labels) {
    const summary = summarize(readRun(label), kindOf);
    console.log(`== ${label}`);
    for (const [mode, modeSummary] of Object.entries(summary)) {
      console.log(
        `${mode.padEnd(9)} n=${modeSummary.measured} unchanged=${(modeSummary.unchangedShare * 100).toFixed(1)}% never=${modeSummary.neverVisible} median=${modeSummary.medianOpenMillis.toFixed(0)}ms p90=${modeSummary.p90OpenMillis.toFixed(0)}ms`,
      );
      console.log(`          by kind ${JSON.stringify(modeSummary.byKind)}`);
      console.log(`          causes ${JSON.stringify(modeSummary.causes)}`);
    }
  }
}
