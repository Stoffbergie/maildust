import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { isMailLifecycleNotification } from "./mailProcessWatcher.ts";

describe("isMailLifecycleNotification", () => {
  it("matches tracked pids exactly without prefix collisions", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 99_999 }),
        fc.integer({ min: 0, max: 9 }),
        (pid, extraDigit) => {
          const exact = `Notification: kLSNotifyApplicationHidden dataRef={ "pid"=${pid}, "Hidden"=true }`;
          const extended = `Notification: kLSNotifyApplicationHidden dataRef={ "pid"=${pid}${extraDigit}, "Hidden"=true }`;
          expect(isMailLifecycleNotification(exact, "com.apple.mail", pid)).toBe(true);
          expect(isMailLifecycleNotification(extended, "com.apple.mail", pid)).toBe(false);
        },
      ),
    );
  });

  it("matches bundle identifiers case-insensitively only on Notification lines", () => {
    const bundleArb = fc
      .tuple(
        fc.stringMatching(/^[a-z]{2,8}$/),
        fc.stringMatching(/^[a-z]{2,8}$/),
        fc.stringMatching(/^[a-z]{2,8}$/),
      )
      .map(([a, b, c]) => `${a}.${b}.${c}`);
    fc.assert(
      fc.property(bundleArb, fc.boolean(), (bundleId, upper) => {
        const rendered = upper ? bundleId.toUpperCase() : bundleId;
        const notification = `Notification: kLSNotifyApplicationLaunch dataRef={ "CFBundleIdentifier"="${rendered}" }`;
        const plain = `dataRef={ "CFBundleIdentifier"="${rendered}" }`;
        expect(isMailLifecycleNotification(notification, bundleId, null)).toBe(true);
        expect(isMailLifecycleNotification(plain, bundleId, null)).toBe(false);
      }),
    );
  });
});
