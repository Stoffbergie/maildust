// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A development script that writes reports.
import { CHANGED_PIXELS, type Measurement } from "./render.ts";
import { readRun } from "./summarize.ts";

function percentile(values: ReadonlyArray<number>, share: number): number {
  if (values.length === 0) return 0;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)] ?? 0;
}

/** True when the layout moved in the watched window: a layout shift or a frame changing height. */
export function layoutMoved(measurement: Measurement): boolean {
  const probe = measurement.probe;
  if (probe === null) return false;
  const watch = measurement.watchMillis ?? 3_000;
  const heights = probe.frameHeights.filter((entry) => entry.at > 0 && entry.at <= watch).length;
  const shifts = probe.shifts.filter((shift) => shift.at <= watch).length;
  return heights > 0 || shifts > 0;
}

/** True when text, colours or fonts changed: pixels outside every picture's box. */
export function textChanged(measurement: Measurement): boolean {
  return (measurement.textPixels ?? measurement.changedPixels ?? 0) > CHANGED_PIXELS;
}

export function picturesPainted(measurement: Measurement): boolean {
  return (measurement.picturePixels ?? 0) > CHANGED_PIXELS;
}

if (import.meta.main) {
  for (const label of process.argv.slice(2)) {
    const run = readRun(label);
    console.log(`== ${label}`);
    for (const mode of ["warmed", "neighbour", "neverSeen"] as const) {
      const ofMode = run.filter((entry) => entry.mode === mode);
      if (ofMode.length === 0) continue;
      const visible = ofMode.filter((entry) => entry.visible);
      const times = visible.map((entry) => entry.openMillis).filter((value) => value !== null);
      const stable = visible.filter((entry) => !layoutMoved(entry)).length;
      const textChanges = visible.filter(textChanged);
      const painted = visible.filter(picturesPainted).length;
      console.log(
        `${mode.padEnd(9)} n=${ofMode.length} never=${ofMode.length - visible.length} median=${percentile(times, 0.5).toFixed(0)}ms p90=${percentile(times, 0.9).toFixed(0)}ms max=${percentile(times, 1).toFixed(0)}ms layoutStable=${((stable / Math.max(1, visible.length)) * 100).toFixed(1)}% textChanged=${textChanges.length} picturesPainted=${painted}`,
      );
      for (const entry of textChanges) {
        console.log(
          `   text changed: ${entry.messageId} ${entry.sender.split("@")[1] ?? entry.sender} ${entry.textPixels}px after ${entry.openMillis?.toFixed(0)}ms`,
        );
      }
      for (const entry of visible.filter(layoutMoved)) {
        console.log(
          `   layout moved: ${entry.messageId} ${entry.sender.split("@")[1] ?? entry.sender} h${entry.heightChanges} shift ${entry.shiftScore.toFixed(4)} after ${entry.openMillis?.toFixed(0)}ms`,
        );
      }
      const fetched = visible.filter((entry) => entry.fetchedAtOpen === true).length;
      if (fetched > 0) console.log(`   asked the server at open: ${fetched}`);
      const slow = visible.filter((entry) => (entry.openMillis ?? 0) > 50);
      for (const entry of slow.slice(0, 12)) {
        const asked = entry.fetchedAtOpen === true ? " (asked the server)" : "";
        console.log(
          `   over 50 ms: ${entry.messageId} ${(entry.openMillis ?? 0).toFixed(0)}ms${asked}`,
        );
      }
    }
  }
}
