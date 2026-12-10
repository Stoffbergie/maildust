import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import {
  MAIL_RECYCLE_FOOTPRINT_BYTES,
  MAIL_SOFT_FOOTPRINT_BYTES,
  decideMailMemoryStep,
  parseFootprintBytes,
} from "./mailMemory.ts";

const UNIT_ENTRIES = [
  ["B", 1],
  ["KB", 1024],
  ["MB", 1024 * 1024],
  ["GB", 1024 * 1024 * 1024],
  ["TB", 1024 * 1024 * 1024 * 1024],
] as const;

describe("parseFootprintBytes", () => {
  it("round-trips every binary unit and prefers Summary Footprint over per-process lines", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4096 }),
        fc.constantFrom(...UNIT_ENTRIES),
        fc.integer({ min: 1, max: 2048 }),
        (value, [unit, multiplier], summaryMb) => {
          const single = `Mail [91461]: 64-bit    Footprint: ${value} ${unit} (16384 bytes per page)`;
          expect(parseFootprintBytes(single)).toBe(value * multiplier);
          const combined = `${single}\nSummary Footprint: ${summaryMb} MB`;
          expect(parseFootprintBytes(combined)).toBe(summaryMb * 1024 * 1024);
        },
      ),
    );
  });

  it("returns null for output without a footprint value", () => {
    fc.assert(
      fc.property(
        fc.string().filter((text) => !text.includes("Footprint:")),
        (text) => {
          expect(parseFootprintBytes(text)).toBeNull();
        },
      ),
    );
  });
});

describe("decideMailMemoryStep", () => {
  it("increases monotonically across soft and recycle thresholds", () => {
    const rank = { skip: 0, closeViewers: 1, restart: 2 } as const;
    expect(decideMailMemoryStep(null)).toBe("skip");
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1024 * 1024 * 1024 }),
        fc.integer({ min: 0, max: 1024 * 1024 * 1024 }),
        (a, b) => {
          const low = Math.min(a, b);
          const high = Math.max(a, b);
          expect(rank[decideMailMemoryStep(low)]).toBeLessThanOrEqual(
            rank[decideMailMemoryStep(high)],
          );
          if (low < MAIL_SOFT_FOOTPRINT_BYTES) expect(decideMailMemoryStep(low)).toBe("skip");
          else if (low < MAIL_RECYCLE_FOOTPRINT_BYTES) {
            expect(decideMailMemoryStep(low)).toBe("closeViewers");
          } else {
            expect(decideMailMemoryStep(low)).toBe("restart");
          }
        },
      ),
    );
  });
});
