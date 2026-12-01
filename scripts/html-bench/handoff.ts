// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- A development script that drives a headless browser.
import * as NodeOs from "node:os";

import { chromium, type Page } from "playwright-core";

import { BENCH_ROOT } from "./paths.ts";
import { startServices } from "./services.ts";

const HEADLESS_SHELL = `${NodeOs.homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const SHOTS = `${BENCH_ROOT}/handoff`;

interface Row {
  readonly id: string;
  readonly unread: boolean;
  readonly subject: string;
}

/**
 * Holds back the server's answers about chosen conversations, as a slow store or network would,
 * by delaying them on the app's socket.
 */
class Holder {
  private readonly held = new Map<string, number>();
  private readonly heldRequests = new Set<number>();
  private readonly heldMessages = new Map<string, number>();

  hold(conversationId: string, millis: number, messageIds: ReadonlyArray<string> = []) {
    this.held.set(conversationId, millis);
    for (const id of messageIds) this.heldMessages.set(id, millis);
  }

  clear() {
    this.held.clear();
    this.heldMessages.clear();
  }

  async install(page: Page) {
    await page.routeWebSocket(/\/ws/, (socket) => {
      const server = socket.connectToServer();
      const delays = new Map<number, number>();
      socket.onMessage((message) => {
        const text = String(message);
        try {
          const request = JSON.parse(text) as {
            _tag?: string;
            id?: number;
            tag?: string;
            payload?: { conversationId?: string; message?: { id?: string } };
          };
          if (request._tag === "Request" && request.id !== undefined) {
            const conversationDelay = this.held.get(request.payload?.conversationId ?? "");
            const messageDelay = this.heldMessages.get(request.payload?.message?.id ?? "");
            const delay = conversationDelay ?? messageDelay;
            if (delay !== undefined) delays.set(request.id, delay);
          }
        } catch {}
        server.send(message);
      });
      server.onMessage((message) => {
        const text = String(message);
        let delay = 0;
        try {
          const answer = JSON.parse(text) as { _tag?: string; requestId?: number | string };
          if (answer._tag === "Exit" || answer._tag === "Chunk") {
            delay = delays.get(Number(answer.requestId)) ?? 0;
          }
        } catch {}
        if (delay > 0) setTimeout(() => socket.send(message), delay);
        else socket.send(message);
      });
    });
    void this.heldRequests;
  }
}

async function rows(page: Page): Promise<ReadonlyArray<Row>> {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll("[data-list-pane] *")) {
      if (element.scrollTop > 0) element.scrollTop = 0;
    }
  });
  await page.waitForTimeout(200);
  return page.$$eval("[data-list-pane] [data-conversation-row]", (elements) =>
    elements
      .map((element) => ({
        id: element.getAttribute("data-conversation-id") ?? "",
        unread: element.hasAttribute("data-unread"),
        subject: (element.textContent ?? "").slice(0, 160),
        top: element.getBoundingClientRect().top,
      }))
      .toSorted((left, right) => left.top - right.top)
      .map(({ id, unread, subject }) => ({ id, unread, subject })),
  );
}

async function pane(page: Page) {
  return page.evaluate(() => {
    const layers = [...document.querySelectorAll<HTMLElement>("[data-reader-scroll]")];
    const visible = layers.find((layer) => !layer.hasAttribute("data-staged")) ?? null;
    const actions = document.querySelector("[data-reader-actions]");
    return {
      shownConversation:
        visible?.querySelector("[data-conversation]")?.getAttribute("data-conversation") ?? null,
      shownSubject: visible?.querySelector("[data-reader-subject]")?.textContent ?? null,
      role: visible?.getAttribute("data-role") ?? null,
      opacity: visible === null ? null : getComputedStyle(visible).opacity,
      paneInert: visible?.inert ?? null,
      toolbarInert: (actions as HTMLElement | null)?.inert ?? null,
      staged: layers
        .filter((layer) => layer.hasAttribute("data-staged"))
        .map((layer) => ({
          conversation:
            layer.querySelector("[data-conversation]")?.getAttribute("data-conversation") ?? null,
          settled: layer.hasAttribute("data-settled"),
        })),
      openCards: visible?.querySelectorAll("[data-message-card=open]").length ?? 0,
      missing: visible?.querySelector("[data-detail-missing]") !== null,
    };
  });
}

async function openApp(page: Page, appUrl: string) {
  await page.goto(appUrl);
  await page.waitForSelector("[data-conversation-row]");
  await page.waitForTimeout(2_000);
}

async function clickRow(page: Page, id: string) {
  await page
    .locator(`[data-list-pane] [data-conversation-row][data-conversation-id="${id}"]`)
    .click();
}

async function composer(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector("[data-composer], [role=dialog]");
    if (dialog === null) return null;
    const subject = dialog.querySelector<HTMLInputElement>(
      "input[aria-label*=Subject i], input[placeholder*=Subject i]",
    );
    const chips = [...dialog.querySelectorAll("[data-recipient-chip], [data-chip]")].map(
      (chip) => chip.textContent?.trim() ?? "",
    );
    const quoted =
      dialog.textContent?.match(
        /([\w ']+) message is included below|The forwarded message is included below/,
      )?.[0] ?? null;
    return {
      subject: subject?.value ?? null,
      chips,
      quoted,
      text: (dialog.textContent ?? "").slice(0, 300),
    };
  });
}

function log(title: string, value: unknown) {
  console.log(`${title}: ${JSON.stringify(value)}`);
}

async function main() {
  const build = `${BENCH_ROOT}/builds/${process.argv[2] ?? "current"}`;
  const browser = await chromium.launch({ executablePath: HEADLESS_SHELL, headless: true });
  try {
    const only = process.argv[3];
    const runScenario = async (
      name: string,
      scenario: (page: Page, holder: Holder) => Promise<void>,
    ) => {
      if (only !== undefined && !name.includes(only)) return;
      console.log(`\n== ${name}`);
      const services = await startServices(build, "fake");
      const context = await browser.newContext({
        viewport: { width: 1512, height: 945 },
        colorScheme: "dark",
      });
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: new URL(services.appUrl).origin,
      });
      const page = await context.newPage();
      const holder = new Holder();
      await holder.install(page);
      await openApp(page, services.appUrl);
      try {
        await scenario(page, holder);
      } finally {
        await context.close();
        await services.stop();
      }
    };

    const findRows = async (page: Page) => {
      const list = await rows(page);
      const code = list.find((row) => /sign-in code/i.test(row.subject));
      const other = list.find((row) => row.id !== code?.id && !/sign-in code/i.test(row.subject));
      if (code === undefined || other === undefined) throw new Error("The made-up inbox changed.");
      return { code, other, list };
    };

    for (const key of ["e", "r", "y"]) {
      await runScenario(
        `handoff: press ${key.toUpperCase()} while the next conversation is held back`,
        async (page, holder) => {
          const { code, other } = await findRows(page);
          const before = await rows(page);
          holder.hold(code.id, 1_800);
          await clickRow(page, other.id);
          await page.waitForTimeout(1_000);
          log("A on screen", (await pane(page)).shownSubject);
          await clickRow(page, code.id);
          await page.waitForTimeout(60);
          log("t=60 ms", await pane(page));
          await page.waitForTimeout(240);
          const during = await pane(page);
          log("t=300 ms", during);
          await page.screenshot({ path: `${SHOTS}/handoff-${key}-during.png` });
          await page.keyboard.press(key);
          await page.waitForTimeout(3_000);
          const after = await rows(page);
          log("after: pane", (await pane(page)).shownSubject);
          if (key === "e") {
            log("after: rows gone from the list", {
              gone: before
                .filter((row) => !after.some((now) => now.id === row.id))
                .map((row) => row.subject.slice(0, 70)),
              heldOne: code.subject.slice(0, 70),
              outgoing: other.subject.slice(0, 70),
            });
          }
          if (key === "r") log("after: composer", await composer(page));
          if (key === "y") {
            log("after: clipboard", await page.evaluate(() => navigator.clipboard.readText()));
          }
          await page.screenshot({ path: `${SHOTS}/handoff-${key}-after.png` });
        },
      );
    }

    await runScenario(
      "acknowledgement: scrolling the outgoing conversation",
      async (page, holder) => {
        const { code, other } = await findRows(page);
        log("incoming, before", { subject: code.subject.slice(0, 60), unread: code.unread });
        await clickRow(page, other.id);
        await page.waitForTimeout(2_000);
        holder.hold(code.id, 2_500);
        await page.keyboard.press("/");
        await page.locator("[data-search-field]").fill("Atlas sign-in");
        await page.waitForTimeout(1_200);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(300);
        log("handoff after the search opened its first result, pane", await pane(page));
        await page.mouse.move(1100, 500);
        await page.mouse.wheel(0, 400);
        await page.evaluate(() => {
          const visible = [...document.querySelectorAll<HTMLElement>("[data-reader-scroll]")].find(
            (layer) => !layer.hasAttribute("data-staged"),
          );
          if (visible !== undefined) visible.scrollTop += 200;
          visible?.dispatchEvent(new Event("scroll"));
        });
        await page.waitForTimeout(3_000);
        const after = await rows(page);
        log("the conversation the app opened, after the outgoing one was scrolled", {
          isShownNow: (await pane(page)).shownConversation === code.id,
          stillUnread: after.find((row) => row.id === code.id)?.unread ?? null,
        });
      },
    );

    await runScenario("prepared neighbours stay unread", async (page) => {
      const list = await rows(page);
      const index = list.findIndex((row, at) => list[at + 1]?.unread === true && !row.unread);
      const opened = list[index];
      const unreadNeighbour = list[index + 1];
      if (opened === undefined || unreadNeighbour === undefined)
        throw new Error("No unread neighbour.");
      await clickRow(page, opened.id);
      await page.waitForTimeout(4_000);
      const now = await pane(page);
      const after = await rows(page);
      log("neighbour", {
        subject: unreadNeighbour.subject.slice(0, 60),
        prepared: now.staged.find((layer) => layer.conversation === unreadNeighbour.id) ?? null,
        unreadBefore: unreadNeighbour.unread,
        unreadAfterFourSeconds: after.find((row) => row.id === unreadNeighbour.id)?.unread ?? null,
      });
    });

    await runScenario("reply in a thread whose newest message is the owner's own", async (page) => {
      await page.keyboard.press("/");
      await page.locator("[data-search-field]").fill("Keys for the flat");
      await page.waitForTimeout(2_000);
      const keys = (await rows(page)).find((row) => /Keys for the flat/i.test(row.subject));
      if (keys === undefined) throw new Error("No keys thread.");
      await clickRow(page, keys.id);
      await page.waitForTimeout(2_500);
      const top = await page.evaluate(() => {
        const visible = [...document.querySelectorAll<HTMLElement>("[data-reader-scroll]")].find(
          (layer) => !layer.hasAttribute("data-staged"),
        );
        const cards = [...(visible?.querySelectorAll("[data-message-card]") ?? [])];
        return cards.map(
          (card) =>
            `${card.getAttribute("data-message-card")}: ${(card.textContent ?? "").slice(0, 60)}`,
        );
      });
      log("row shows", keys.subject.slice(0, 80));
      log("thread, top first", top);
      await page.keyboard.press("r");
      await page.waitForTimeout(1_500);
      log("reply composer", await composer(page));
      await page.screenshot({ path: `${SHOTS}/reply-own-newest.png` });
    });

    await runScenario("limit: a conversation held back past 2.5 seconds", async (page, holder) => {
      const { code, other } = await findRows(page);
      holder.hold(code.id, 6_000);
      await clickRow(page, other.id);
      await page.waitForTimeout(2_000);
      const started = Date.now();
      await clickRow(page, code.id);
      await page.waitForTimeout(2_400);
      log(`t=${Date.now() - started} ms`, await pane(page));
      await page.waitForTimeout(300);
      log(`t=${Date.now() - started} ms`, await pane(page));
      await page.screenshot({ path: `${SHOTS}/limit-2.7s.png` });
      await page.waitForTimeout(800);
      log(`t=${Date.now() - started} ms, neighbours`, (await pane(page)).staged);
      await page.waitForTimeout(3_500);
      log(`t=${Date.now() - started} ms, after the answers came`, await pane(page));
    });

    await runScenario("theme change with neighbours prepared", async (page) => {
      const list = await rows(page);
      const middle = list[3];
      if (middle === undefined) throw new Error("Short inbox.");
      await clickRow(page, middle.id);
      await page.waitForTimeout(3_000);
      log("before", (await pane(page)).staged);
      await page.evaluate(() => {
        const events: Array<string> = [];
        (window as unknown as { settleEvents: Array<string> }).settleEvents = events;
        const started = performance.now();
        new MutationObserver((records) => {
          for (const record of records) {
            const layer = record.target as HTMLElement;
            const id = layer
              .querySelector("[data-conversation]")
              ?.getAttribute("data-conversation");
            events.push(
              `${(performance.now() - started).toFixed(0)}ms ${id} ${record.attributeName}=${layer.getAttribute(record.attributeName ?? "") ?? "removed"}`,
            );
          }
        }).observe(document.body, {
          subtree: true,
          attributes: true,
          attributeFilter: ["data-settled", "data-role", "data-staged"],
        });
      });
      await page.emulateMedia({ colorScheme: "light" });
      await page.waitForFunction(() =>
        [...document.querySelectorAll("[data-reader-scroll][data-staged]")].some(
          (layer) => !layer.hasAttribute("data-settled"),
        ),
      );
      const unsettled = await page.evaluate(() =>
        [...document.querySelectorAll("[data-reader-scroll][data-staged]")]
          .filter((layer) => !layer.hasAttribute("data-settled"))
          .map((layer) =>
            layer.querySelector("[data-conversation]")?.getAttribute("data-conversation"),
          ),
      );
      log("prepared neighbours that gave up being settled after the theme change", unsettled);
      await page.keyboard.press("j");
      await page.waitForTimeout(2_000);
      log(
        "settled and shown, in order",
        await page.evaluate(
          () => (window as unknown as { settleEvents: Array<string> }).settleEvents,
        ),
      );
    });
  } finally {
    await browser.close();
  }
}

await main();
