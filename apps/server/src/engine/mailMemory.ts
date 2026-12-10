import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

type Spawner = ChildProcessSpawner.ChildProcessSpawner["Service"];

const MIB = 1024 * 1024;

export const MAIL_SOFT_FOOTPRINT_BYTES = 260 * MIB;
export const MAIL_RECYCLE_FOOTPRINT_BYTES = 380 * MIB;
export const MAIL_RECLAIM_COOLDOWN_MILLIS = 30 * 60 * 1000;
const FOOTPRINT_TIMEOUT = "5 seconds";

const UNIT_MULTIPLIERS: Record<string, number> = {
  B: 1,
  KB: 1024,
  MB: 1024 * 1024,
  GB: 1024 * 1024 * 1024,
  TB: 1024 * 1024 * 1024 * 1024,
};

const SUMMARY_PATTERN = /Summary Footprint:\s*([0-9]+(?:\.[0-9]+)?)\s*(B|KB|MB|GB|TB)\b/;
const SINGLE_PATTERN = /Footprint:\s*([0-9]+(?:\.[0-9]+)?)\s*(B|KB|MB|GB|TB)\b/;

/** Parses physical memory footprint bytes from macOS `footprint` output. */
export function parseFootprintBytes(output: string): number | null {
  const match = SUMMARY_PATTERN.exec(output) ?? SINGLE_PATTERN.exec(output);
  if (match === null) return null;
  const amount = Number(match[1]);
  const multiplier = UNIT_MULTIPLIERS[match[2] ?? ""];
  if (!Number.isFinite(amount) || amount < 0 || multiplier === undefined) return null;
  return Math.round(amount * multiplier);
}

export type MailMemoryStep = "skip" | "closeViewers" | "restart";

/** Chooses whether a quiet Mail's measured footprint needs viewer closing or a full recycle. */
export function decideMailMemoryStep(footprintBytes: number | null): MailMemoryStep {
  if (footprintBytes === null || footprintBytes < MAIL_SOFT_FOOTPRINT_BYTES) return "skip";
  if (footprintBytes >= MAIL_RECYCLE_FOOTPRINT_BYTES) return "restart";
  return "closeViewers";
}

/** Reads physical footprint of a running Mail process via macOS `footprint -p <pid>`. */
export const readMailFootprintBytes = Effect.fn("mailMemory.readMailFootprintBytes")(function* (
  spawner: Spawner,
  pid: number,
) {
  if (process.platform !== "darwin" || !Number.isInteger(pid) || pid <= 0) return null;
  return yield* spawner.string(ChildProcess.make("footprint", ["-p", String(pid)])).pipe(
    Effect.timeout(FOOTPRINT_TIMEOUT),
    Effect.map(parseFootprintBytes),
    Effect.orElseSucceed(() => null),
  );
});
