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
/** The made-up conversation the handoff is tried on: held from page load, then briefly. */
const CODE_SUBJECT = "Atlas sign-in code";
/** A made-up conversation held back from page load, so warming ahead cannot have it. */
const UNREACHED_SUBJECT = "Coffee next week?";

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
    this.allDetailsUntil = 0;
  }

  /**
   * Holds back a conversation's answers that mention `marker`, from the start, so warming ahead
   * cannot have the conversation early.
   */
  holdByContent(marker: string, millis: number) {
    this.contentMarkers.set(marker, millis);
  }

  private readonly contentMarkers = new Map<string, number>();

  /** Holds back every message's detail asked for during the next `window` milliseconds. */
  holdAllDetails(window: number, millis: number) {
    this.allDetailsUntil = Date.now() + window;
    this.allDetailsMillis = millis;
  }

  private allDetailsUntil = 0;
  private allDetailsMillis = 0;

  async install(page: Page) {
    await page.routeWebSocket(/\/ws/, (socket) => {
      const server = socket.connectToServer();
      const delays = new Map<number, number>();
      const tags = new Map<number, string>();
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
            tags.set(request.id, request.tag ?? "");
            if (process.argv.includes("--trace") && /messages\./.test(request.tag ?? "")) {
              console.log(
                `  ws ${Date.now() % 100_000} ask ${request.id} ${request.tag} ${JSON.stringify(request.payload).slice(0, 90)}`,
              );
            }
            const conversationDelay = this.held.get(request.payload?.conversationId ?? "");
            const messageDelay = this.heldMessages.get(request.payload?.message?.id ?? "");
            const allDetails =
              request.tag === "messages.detail" && Date.now() < this.allDetailsUntil
                ? this.allDetailsMillis
                : undefined;
            const delay = conversationDelay ?? messageDelay ?? allDetails;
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
            const tag = tags.get(Number(answer.requestId)) ?? "";
            const isConversation = tag === "messages.conversation";
            for (const [marker, millis] of this.contentMarkers) {
              if (isConversation && text.includes(marker)) delay = Math.max(delay, millis);
            }
          }
        } catch {}
        if (process.argv.includes("--trace") && /"_tag":"Exit"/.test(text)) {
          const id = /"requestId":"?(\d+)/.exec(text)?.[1] ?? "";
          const tag = tags.get(Number(id)) ?? "";
          if (/messages\./.test(tag)) {
            console.log(
              `  ws ${Date.now() % 100_000} answer ${id} ${tag} ${/"_tag":"Failure"/.test(text) ? "FAILURE " + text.slice(0, 200) : "ok"} delay ${delay}`,
            );
          }
        }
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

/** Clicks a row, scrolling the virtual list back to the top first when it is not drawn. */
async function clickRow(page: Page, id: string) {
  const row = page.locator(
    `[data-list-pane] [data-conversation-row][data-conversation-id="${id}"]`,
  );
  if ((await row.count()) === 0) {
    await page.evaluate(() => {
      for (const element of document.querySelectorAll("[data-list-pane] *")) {
        if (element.scrollTop > 0) element.scrollTop = 0;
      }
    });
    await page.waitForTimeout(200);
  }
  await row.click();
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
      mode: "fake" | "readonly" = "fake",
      before: (holder: Holder) => void = () => undefined,
    ) => {
      if (only !== undefined && !name.includes(only)) return;
      console.log(`\n== ${name}`);
      const services = await startServices(build, mode);
      try {
        const context = await browser.newContext({
          viewport: { width: 1512, height: 945 },
          colorScheme: "dark",
        });
        await context.grantPermissions(["clipboard-read", "clipboard-write"], {
          origin: new URL(services.appUrl).origin,
        });
        const page = await context.newPage();
        await page.addInitScript(() => {
          const opened: Array<string> = [];
          (window as unknown as { openedLinks: Array<string> }).openedLinks = opened;
          window.open = (url?: string | URL) => {
            opened.push(String(url ?? ""));
            return null;
          };
        });
        const holder = new Holder();
        before(holder);
        await holder.install(page);
        try {
          await openApp(page, services.appUrl);
          await scenario(page, holder);
        } finally {
          await context.close();
        }
      } finally {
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
          holder.holdByContent(CODE_SUBJECT, 1_800);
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
          await page.waitForTimeout(6_000);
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
        "fake",
        (holder) => holder.holdByContent(CODE_SUBJECT, 5_000),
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
      "fake",
      (holder) => holder.holdByContent(CODE_SUBJECT, 6_500),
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
      await page.locator("[data-search-field]").fill("any time after six");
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

    await runScenario(
      "limit: a conversation held back past 2.5 seconds",
      async (page, holder) => {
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
      },
      "fake",
      (holder) => holder.holdByContent(CODE_SUBJECT, 9_000),
    );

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

    await runScenario(
      "reply bound to the conversation it was asked for",
      async (page, holder) => {
        const { code, other, list } = await findRows(page);
        const third = list.find((row) => row.subject.includes(UNREACHED_SUBJECT));
        if (third === undefined) throw new Error("No third row.");
        await clickRow(page, other.id);
        await page.waitForTimeout(2_000);
        const selected = await page.evaluate(() => {
          const layer = [...document.querySelectorAll<HTMLElement>("[data-reader-scroll]")].find(
            (candidate) => !candidate.hasAttribute("data-staged"),
          );
          const frame = layer?.querySelector("iframe");
          const frameDocument = frame?.contentDocument;
          const paragraph = frameDocument?.querySelector("p, div, span");
          if (
            frameDocument === null ||
            frameDocument === undefined ||
            paragraph === null ||
            paragraph === undefined
          )
            return null;
          const range = frameDocument.createRange();
          range.selectNodeContents(paragraph);
          frameDocument.getSelection()?.removeAllRanges();
          frameDocument.getSelection()?.addRange(range);
          frameDocument.dispatchEvent(new Event("selectionchange"));
          frameDocument.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          return frameDocument.getSelection()?.toString().slice(0, 40) ?? null;
        });
        log("text selected in the outgoing conversation", selected);
        holder.hold(code.id, 2_000);
        await clickRow(page, code.id);
        await page.waitForTimeout(100);
        await page.keyboard.press("r");
        await page.waitForTimeout(3_000);
        log(
          "R in the held-back conversation, with text selected in the outgoing one",
          await composer(page),
        );
        await page.keyboard.press("Escape");
        await page.waitForTimeout(500);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${SHOTS}/reply-bound-after-escape.png` });
        holder.hold(third.id, 2_000);
        await clickRow(page, third.id);
        await page.waitForTimeout(100);
        await page.keyboard.press("r");
        await page.waitForTimeout(300);
        await clickRow(page, other.id);
        await page.waitForTimeout(3_500);
        log("R in a held-back conversation, then another chosen before it arrived", {
          asked: third.subject.slice(0, 50),
          nowShown: (await pane(page)).shownSubject,
          composer: await composer(page),
        });
      },
      "fake",
      (holder) => holder.holdByContent(UNREACHED_SUBJECT, 60_000),
    );

    await runScenario("reply on one picked row that is not the open one", async (page) => {
      const list = await rows(page);
      const open = list.find((row) => !row.unread && !/Keys for the flat/i.test(row.subject));
      if (open === undefined) throw new Error("No row to open.");
      await clickRow(page, open.id);
      await page.waitForTimeout(1_500);
      await page.keyboard.press("/");
      await page.locator("[data-search-field]").fill("any time after six");
      await page.waitForTimeout(2_000);
      const keys = (await rows(page)).find((row) => /Keys for the flat/i.test(row.subject));
      if (keys === undefined) throw new Error("No keys thread.");
      log("the picked row names", keys.subject.slice(0, 90));
      const modifier = process.platform === "darwin" ? "Meta" : "Control";
      await page
        .locator(`[data-list-pane] [data-conversation-row][data-conversation-id="${keys.id}"]`)
        .click({ modifiers: [modifier] });
      await page.waitForTimeout(500);
      log("the picked row names", keys.subject.slice(0, 90));
      log("open conversation and picked row", {
        open: (await pane(page)).shownSubject,
        picked: await page.$$eval("[data-conversation-row][data-picked]", (picked) =>
          picked.map((row) => (row.textContent ?? "").slice(0, 60)),
        ),
      });
      await page.locator("body").click({ position: { x: 1300, y: 20 } });
      await page.keyboard.press("r");
      await page.waitForTimeout(2_000);
      log("R", await composer(page));
    });

    await runScenario(
      "type to reply while the conversation is held back",
      async (page, holder) => {
        const { code, other } = await findRows(page);
        await clickRow(page, other.id);
        await page.waitForTimeout(1_500);
        holder.hold(code.id, 2_200);
        holder.holdByContent(CODE_SUBJECT, 2_200);
        await clickRow(page, code.id);
        await page.waitForTimeout(100);
        const started = Date.now();
        await page.keyboard.type("Hello there, e and j stay text", { delay: 40 });
        log("typed while held", `${Date.now() - started} ms`);
        await page.waitForTimeout(4_000);
        const editor = await page.evaluate(
          () => document.querySelector("[contenteditable=true]")?.textContent ?? null,
        );
        log("after it arrived", {
          editor,
          stillListed: (await rows(page)).some((row) => row.id === code.id),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(500);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(800);
        const warm = await pane(page);
        const neighbour = warm.staged.find((layer) => layer.settled)?.conversation ?? null;
        log("a prepared neighbour", neighbour);
        await page.keyboard.press("j");
        await page.waitForTimeout(200);
        const asked = Date.now();
        await page.keyboard.type("Thanks", { delay: 20 });
        await page.waitForFunction(() => document.querySelector("[contenteditable=true]") !== null);
        log("type to reply on a prepared conversation", {
          composerAfter: `${Date.now() - asked} ms`,
          editor: await page.evaluate(
            () => document.querySelector("[contenteditable=true]")?.textContent ?? null,
          ),
        });
      },
      "fake",
      (holder) => holder.holdByContent(CODE_SUBJECT, 10_000),
    );

    await runScenario("a held key waits once", async (page, holder) => {
      const list = await rows(page);
      const action = list.find((row) => /Confirm your email address/i.test(row.subject));
      const other = list.find((row) => !row.unread && row.id !== action?.id);
      if (action === undefined || other === undefined) throw new Error("No action message.");
      await clickRow(page, other.id);
      await page.waitForTimeout(1_500);
      holder.hold(action.id, 2_000);
      await clickRow(page, action.id);
      await page.waitForTimeout(100);
      for (let press = 0; press < 12; press += 1) await page.keyboard.press("l");
      await page.waitForTimeout(3_000);
      log(
        "links opened after twelve presses of L while it was held",
        await page.evaluate(
          () => (window as unknown as { openedLinks: Array<string> }).openedLinks.length,
        ),
      );
    });

    await runScenario(
      "a prepared conversation whose newest message changes",
      async (page, holder) => {
        await page.keyboard.press("/");
        await page.locator("[data-search-field]").fill("Lena");
        await page.waitForTimeout(2_000);
        const list = await rows(page);
        const index = list.findIndex((row) => /Keys for the flat/i.test(row.subject));
        const keys = list[index];
        const below = list[index + 1] ?? list[index - 1];
        const back = list[index + 1] === undefined ? "j" : "k";
        if (keys === undefined || below === undefined) throw new Error("Keys has no neighbour.");
        await clickRow(page, keys.id);
        await page.waitForTimeout(2_000);
        await page.keyboard.press("r");
        await page.waitForTimeout(800);
        await page.keyboard.type("Back on Monday.");
        await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
        await page.waitForTimeout(500);
        await clickRow(page, below.id);
        await page.waitForTimeout(2_000);
        log("keys prepared as a neighbour", (await pane(page)).staged);
        await page.evaluate((keysId) => {
          const events: Array<string> = [];
          (window as unknown as { settleEvents: Array<string> }).settleEvents = events;
          const started = performance.now();
          new MutationObserver((records) => {
            for (const record of records) {
              const layer = record.target as HTMLElement;
              const id =
                layer.querySelector("[data-conversation]")?.getAttribute("data-conversation") ??
                layer.getAttribute("data-conversation-id");
              if (id !== keysId) continue;
              events.push(
                `${(performance.now() - started).toFixed(0)}ms ${record.attributeName}=${layer.getAttribute(record.attributeName ?? "") ?? "removed"}`,
              );
            }
          }).observe(document.body, {
            subtree: true,
            attributes: true,
            attributeFilter: ["data-settled", "data-role"],
          });
        }, keys.id);
        holder.holdAllDetails(15_000, 3_000);
        await page.waitForFunction(
          (keysId) => {
            const layer = [...document.querySelectorAll("[data-reader-scroll][data-staged]")].find(
              (candidate) => candidate.querySelector(`[data-conversation="${keysId}"]`) !== null,
            );
            return layer === undefined || !layer.hasAttribute("data-settled");
          },
          keys.id,
          { timeout: 20_000 },
        );
        log("the sent reply landed; keys no longer settled", (await pane(page)).staged);
        const pressedAt = Date.now();
        void back;
        await clickRow(page, keys.id);
        for (let sample = 0; sample < 8; sample += 1) {
          await page.waitForTimeout(500);
          const now = await pane(page);
          log(`t=${Date.now() - pressedAt} ms after choosing keys`, {
            shown: now.shownConversation === keys.id ? "keys" : now.shownSubject,
            role: now.role,
            keysLayer: now.staged.find((layer) => layer.conversation === keys.id) ?? null,
          });
        }
      },
    );

    await runScenario(
      "a style sheet that never arrives",
      async (page) => {
        await page.route(/uptime\.betterstack\.com|fonts\.googleapis\.com/, () => undefined);
        await page.keyboard.press("/");
        await page.locator("[data-search-field]").fill("alerts@alerts.betterstack.com");
        await page.waitForTimeout(3_000);
        const row = (await rows(page)).find((candidate) => !candidate.unread);
        if (row === undefined) throw new Error("No read message from that sender.");
        const started = Date.now();
        await clickRow(page, row.id);
        for (const wait of [1_000, 1_700, 1_000]) {
          await page.waitForTimeout(wait);
          const state = await page.evaluate(() => {
            const layers = [...document.querySelectorAll<HTMLElement>("[data-reader-scroll]")];
            return layers.map((layer) => {
              const frame = layer.querySelector("iframe");
              return {
                staged: layer.hasAttribute("data-staged"),
                conversation:
                  layer.querySelector("[data-conversation]")?.getAttribute("data-conversation") ??
                  null,
                prepared:
                  frame?.contentDocument?.documentElement.hasAttribute("data-prepared") ?? null,
                parsing: frame?.contentDocument?.readyState ?? null,
                frameHeight: frame?.style.height ?? null,
              };
            });
          });
          log(
            `t=${Date.now() - started} ms`,
            state.filter((layer) => layer.conversation === row.id),
          );
        }
      },
      "readonly",
    );

    const editorText = (page: Page) =>
      page.evaluate(() => document.querySelector("[contenteditable=true]")?.textContent ?? null);
    const modifierKey = process.platform === "darwin" ? "Meta" : "Control";

    await runScenario(
      "pending reply: target changes and changes back",
      async (page, holder) => {
        const { code, list } = await findRows(page);
        const codeIndex = list.findIndex((row) => row.id === code.id);
        const third = list[codeIndex - 1] ?? list[codeIndex + 1];
        if (third === undefined) throw new Error("No row beside the code.");
        holder.hold(code.id, 2_000);
        holder.holdByContent(CODE_SUBJECT, 2_000);
        await clickRow(page, code.id);
        await page.waitForTimeout(150);
        await page.keyboard.press("r");
        const row = page.locator(
          `[data-list-pane] [data-conversation-row][data-conversation-id="${third.id}"]`,
        );
        await row.click({ modifiers: [modifierKey] });
        await page.waitForTimeout(100);
        await row.click({ modifiers: [modifierKey] });
        log(
          "picked after ticking and unticking",
          await page.$$eval("[data-conversation-row][data-picked]", (rows) => rows.length),
        );
        await page.waitForTimeout(3_000);
        log("composer once the message arrived", await composer(page));
      },
      "fake",
      (holder) => holder.holdByContent(CODE_SUBJECT, 10_000),
    );

    await runScenario(
      "pending typed reply, then a new message",
      async (page, holder) => {
        const { code, other } = await findRows(page);
        await clickRow(page, other.id);
        await page.waitForTimeout(1_000);
        holder.hold(code.id, 2_000);
        holder.holdByContent(CODE_SUBJECT, 2_000);
        await clickRow(page, code.id);
        await page.waitForTimeout(150);
        await page.keyboard.type("Hello", { delay: 30 });
        await page.keyboard.press(`${modifierKey}+n`);
        await page.waitForTimeout(500);
        log("new message right away", {
          composer: await composer(page),
          editor: await editorText(page),
        });
        await page.waitForTimeout(3_000);
        log("new message after the held message arrived", {
          composer: await composer(page),
          editor: await editorText(page),
        });
      },
      "fake",
      (holder) => holder.holdByContent(CODE_SUBJECT, 10_000),
    );

    await runScenario(
      "R, then typing for more than two seconds",
      async (page, holder) => {
        const { code, other } = await findRows(page);
        await clickRow(page, other.id);
        await page.waitForTimeout(1_000);
        holder.hold(code.id, 2_300);
        holder.holdByContent(CODE_SUBJECT, 2_300);
        await clickRow(page, code.id);
        await page.waitForTimeout(100);
        await page.keyboard.press("r");
        const started = Date.now();
        await page.keyboard.type("Hello there, this took a while to type", { delay: 65 });
        log("typed for", `${Date.now() - started} ms`);
        await page.waitForTimeout(800);
        log("composer", { composer: await composer(page), editor: await editorText(page) });
      },
      "fake",
      (holder) => holder.holdByContent(CODE_SUBJECT, 10_000),
    );

    await runScenario(
      "R on a conversation held back past the limit",
      async (page, holder) => {
        const { code, other } = await findRows(page);
        await clickRow(page, other.id);
        await page.waitForTimeout(1_000);
        holder.hold(code.id, 5_000);
        holder.holdByContent(CODE_SUBJECT, 5_000);
        await clickRow(page, code.id);
        await page.waitForTimeout(100);
        await page.keyboard.press("r");
        await page.waitForTimeout(3_000);
        log("3.1 s after R", { composer: await composer(page) });
        await page.waitForTimeout(3_000);
        log("6.1 s after R, after the answers came", {
          composer: await composer(page),
          shown: (await pane(page)).shownSubject,
        });
        await page.keyboard.press("r");
        await page.waitForTimeout(1_000);
        log("R again", await composer(page));
      },
      "fake",
      (holder) => holder.holdByContent(CODE_SUBJECT, 10_000),
    );

    const focusedField = (page: Page) =>
      page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        if (active === null) return null;
        return {
          tag: active.tagName.toLowerCase(),
          label: active.getAttribute("aria-label") ?? active.getAttribute("placeholder") ?? "",
          editable: active.isContentEditable,
        };
      });

    await runScenario(
      "keys after R: lowercase text starting with e",
      async (page, holder) => {
        const { code, other } = await findRows(page);
        await clickRow(page, other.id);
        await page.waitForTimeout(1_000);
        holder.hold(code.id, 2_000);
        holder.holdByContent(CODE_SUBJECT, 2_000);
        await clickRow(page, code.id);
        await page.waitForTimeout(150);
        await page.keyboard.press("r");
        await page.keyboard.type("ethan, thanks", { delay: 40 });
        await page.waitForTimeout(2_800);
        log("after the message arrived", {
          stillListed: (await rows(page)).some((row) => row.id === code.id),
          shown: (await pane(page)).shownSubject,
          composer: (await composer(page))?.subject ?? null,
          editor: await editorText(page),
        });
      },
      "fake",
      (holder) => holder.holdByContent(CODE_SUBJECT, 10_000),
    );

    await runScenario("keys after R on a loaded conversation", async (page) => {
      const { code, other } = await findRows(page);
      await clickRow(page, other.id);
      await page.waitForTimeout(1_000);
      await clickRow(page, code.id);
      await page.waitForTimeout(1_500);
      await page.keyboard.press("r");
      await page.keyboard.type("got it, see you", { delay: 15 });
      await page.waitForTimeout(800);
      log("composer", {
        stillListed: (await rows(page)).some((row) => row.id === code.id),
        composer: (await composer(page))?.subject ?? null,
        editor: await editorText(page),
      });
    });

    await runScenario(
      "R, then the command palette",
      async (page, holder) => {
        const { code, other } = await findRows(page);
        await clickRow(page, other.id);
        await page.waitForTimeout(1_000);
        holder.hold(code.id, 2_000);
        holder.holdByContent(CODE_SUBJECT, 2_000);
        await clickRow(page, code.id);
        await page.waitForTimeout(150);
        await page.keyboard.press("r");
        await page.keyboard.press(`${modifierKey}+k`);
        await page.waitForTimeout(150);
        await page.keyboard.type("arch", { delay: 40 });
        await page.waitForTimeout(200);
        const query = () =>
          page.evaluate(() => {
            const input = document.querySelector<HTMLInputElement>(
              "[role=dialog] input, [data-palette] input, input[aria-label*=command i]",
            );
            return input?.value ?? null;
          });
        log("palette query before the message arrived", await query());
        await page.waitForTimeout(2_500);
        log("after the message arrived", {
          paletteQuery: await query(),
          replyComposer: await page.evaluate(
            () => document.querySelector("[data-compose]")?.getAttribute("data-compose") ?? null,
          ),
          stillListed: (await rows(page)).some((row) => row.id === code.id),
          focus: await focusedField(page),
          paletteOpen: await page.evaluate(
            () => document.querySelector("[role=dialog] input") !== null,
          ),
        });
        await page.keyboard.type("ive", { delay: 30 });
        log("typing more after it arrived", {
          paletteQuery: await query(),
          editor: await editorText(page),
        });
      },
      "fake",
      (holder) => holder.holdByContent(CODE_SUBJECT, 10_000),
    );

    await runScenario("single keys with no reply pending", async (page) => {
      const list = await rows(page);
      const first = list[0];
      const second = list[1];
      if (first === undefined || second === undefined) throw new Error("Short inbox.");
      await clickRow(page, first.id);
      await page.waitForTimeout(1_500);
      await page.keyboard.press("j");
      await page.waitForTimeout(800);
      log("j moved to the next conversation", (await pane(page)).shownConversation === second.id);
      await page.keyboard.press("e");
      await page.waitForTimeout(1_500);
      log("e archived it", {
        stillListed: (await rows(page)).some((row) => row.id === second.id),
        composer: await composer(page),
      });
      await page.keyboard.press("s");
      await page.waitForTimeout(800);
      log(
        "s flagged the next one",
        await page.evaluate(() => {
          const open = document.querySelector("[data-conversation-row][data-open]");
          return open?.querySelector("svg.fill-amber, .text-amber, [data-flag]") !== null;
        }),
      );
    });

    await runScenario("forward without typing", async (page) => {
      const { code, other } = await findRows(page);
      await clickRow(page, other.id);
      await page.waitForTimeout(1_000);
      await clickRow(page, code.id);
      await page.waitForTimeout(1_500);
      await page.keyboard.press("f");
      await page.waitForTimeout(800);
      log("forward composer", {
        composer: (await composer(page))?.text.slice(0, 60) ?? null,
        focus: await focusedField(page),
      });
    });
  } finally {
    await browser.close();
  }
}

await main();
