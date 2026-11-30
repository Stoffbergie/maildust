// @effect-diagnostics globalTimers:off globalDate:off -- Plain promise glue around a page host, so a host outside Electron can drive it too.
import { unsubscribePageStep, type PageStepReport } from "./pageAgent.ts";

/** How a page run ended, before the desktop shell names a kept page. */
export type PageRunOutcome =
  | { readonly _tag: "done" }
  | {
      readonly _tag: "needsYou";
      readonly reason: "loginRequired" | "captcha" | "notConfirmed" | "noForm";
    }
  | { readonly _tag: "failed"; readonly reason: "unreachable" | "timedOut" | "pageFailed" };

export type PageLoadResult = "ready" | "timedOut" | "failed";

/** The few things the driver needs from whatever hosts the page. */
export interface UnsubscribePageHost {
  /** Loads the address and resolves once its document is parsed, not when every resource is. */
  readonly load: (url: string, timeoutMillis: number) => Promise<PageLoadResult>;
  /** Runs a self-contained script in the page, isolated from the page's own scripts. */
  readonly evaluate: (source: string) => Promise<unknown>;
  /**
   * Resolves after a navigation the last action started has a parsed document, or after a quiet
   * spell, with whether a new document loaded.
   */
  readonly settle: (timeoutMillis: number) => Promise<boolean>;
}

export interface PageRunLimits {
  readonly loadMillis: number;
  readonly totalMillis: number;
  readonly settleMillis: number;
  readonly maxActions: number;
  /** After the last action, how many more looks to give an in-page update before giving up. */
  readonly confirmLooks: number;
  readonly confirmIntervalMillis: number;
}

export const DEFAULT_PAGE_LIMITS: PageRunLimits = {
  loadMillis: 15_000,
  totalMillis: 30_000,
  settleMillis: 5_000,
  maxActions: 4,
  confirmLooks: 4,
  confirmIntervalMillis: 750,
};

const STEP_SOURCE = unsubscribePageStep.toString();

function isReport(value: unknown): value is PageStepReport {
  if (typeof value !== "object" || value === null || !("kind" in value)) return false;
  const kind = (value as { kind: unknown }).kind;
  return (
    kind === "done" ||
    kind === "loginRequired" ||
    kind === "captcha" ||
    kind === "acted" ||
    kind === "nothingToDo"
  );
}

function delay(millis: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, millis));
}

/**
 * Loads an unsubscribe page and works through it: fills the address, presses the control that
 * finishes, and recognises the confirmation. Stops at a login wall or a human check, and reports
 * `needsYou` whenever it cannot be confident it finished.
 */
export async function runUnsubscribePage(
  host: UnsubscribePageHost,
  request: { readonly url: string; readonly address: string },
  limits: PageRunLimits = DEFAULT_PAGE_LIMITS,
): Promise<PageRunOutcome> {
  const deadline = Date.now() + limits.totalMillis;
  const loaded = await host.load(request.url, limits.loadMillis);
  if (loaded === "failed") return { _tag: "failed", reason: "unreachable" };
  let actions = 0;
  let looksAfterLastAction = 0;
  let pressedOnThisPage: Array<string> = [];
  while (Date.now() < deadline) {
    const step = `(${STEP_SOURCE})(${JSON.stringify(request.address)}, ${actions > 0}, ${JSON.stringify(pressedOnThisPage)})`;
    let report: unknown;
    try {
      report = await host.evaluate(step);
    } catch {
      report = null;
    }
    if (!isReport(report)) {
      if (loaded === "timedOut" && actions === 0) return { _tag: "failed", reason: "timedOut" };
      return actions === 0
        ? { _tag: "failed", reason: "pageFailed" }
        : { _tag: "needsYou", reason: "notConfirmed" };
    }
    switch (report.kind) {
      case "done":
        return { _tag: "done" };
      case "loginRequired":
        return { _tag: "needsYou", reason: "loginRequired" };
      case "captcha":
        return { _tag: "needsYou", reason: "captcha" };
      case "acted":
        actions += 1;
        looksAfterLastAction = 0;
        if (actions > limits.maxActions) return { _tag: "needsYou", reason: "notConfirmed" };
        if (await host.settle(Math.min(limits.settleMillis, Math.max(0, deadline - Date.now())))) {
          pressedOnThisPage = [];
        } else {
          pressedOnThisPage = [...pressedOnThisPage, report.pressed];
        }
        break;
      case "nothingToDo":
        if (actions === 0) return { _tag: "needsYou", reason: "noForm" };
        looksAfterLastAction += 1;
        if (looksAfterLastAction > limits.confirmLooks) {
          return { _tag: "needsYou", reason: "notConfirmed" };
        }
        await delay(limits.confirmIntervalMillis);
        break;
    }
  }
  return actions === 0
    ? { _tag: "failed", reason: "timedOut" }
    : { _tag: "needsYou", reason: "notConfirmed" };
}
