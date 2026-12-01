// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off -- A development script that reports to its terminal.
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodeZlib from "node:zlib";

import { chromium, type Page } from "playwright-core";

import { BENCH_ROOT } from "./paths.ts";
import { startServices } from "./services.ts";

interface SignaturesAnswer {
  signatures: Array<{ id: string; name: string; html: string; text: string }>;
  accounts: Array<{ signatureIds: Array<string>; selectedId: string | null }>;
}

const HEADLESS_SHELL = `${NodeOs.homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
/** A made-up message whose body each case swaps for its own, on its way from the server. */
const CARRIER_SUBJECT = "Order 48213 has shipped";
const TEST_HOSTS = /\.mailbridge\.test\//;

interface Sheet {
  readonly css: string;
  readonly delayMillis: number;
}

interface Case {
  readonly name: string;
  readonly html: string;
  readonly sheets: Readonly<Record<string, Sheet>>;
  /** Fonts the local server holds, by address. */
  readonly fonts?: Readonly<Record<string, Uint8Array>>;
  /** A signature put on every account, in place of the made-up ones. */
  readonly signatureHtml?: string;
  /** Signatures for the accounts: the first account gets the first, every other the last. */
  readonly signaturesByAccount?: ReadonlyArray<string>;
  /** How many messages the made-up message's conversation is answered with, its list row saying one. */
  readonly conversationLength?: number;
  /** How long the made-up message's detail is held back on its way from the server. */
  readonly detailDelayMillis?: number;
  /** The app's colour scheme; light by default. */
  readonly colorScheme?: "dark" | "light";
  /** A picture served at its address, and how long the local server takes to hand it over. */
  readonly picture?: {
    readonly url: string;
    readonly bytes: Uint8Array;
    readonly serverDelayMillis: number;
  };
  /** How the case gets to what it checks; by default it opens the message. */
  readonly open?: (page: Page) => Promise<void>;
  readonly check: (page: Page, log: (label: string, value: unknown) => void) => Promise<void>;
}

/** A real web font to serve as a sender's: the app's own typeface file. */
const SENDER_FONT = NodeFs.readFileSync(
  `${import.meta.dirname}/../../node_modules/.pnpm/@fontsource-variable+hanken-grotesk@5.3.0/node_modules/@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2`,
);

async function openMessage(page: Page) {
  const row = page.locator("[data-list-pane] [data-conversation-row]", {
    hasText: CARRIER_SUBJECT,
  });
  await row.first().click();
  await page.waitForSelector("[data-reader-scroll][data-role=shown][data-settled]", {
    timeout: 5_000,
  });
}

/**
 * Opens the made-up mailbox with one message's body swapped for `html` and its style sheets
 * served by the local resource route as given, and records every request a frame makes to the
 * sheets' own addresses, which should be none.
 */
async function run(build: string, testCase: Case) {
  console.log(`\n== ${testCase.name}`);
  const services = await startServices(`${BENCH_ROOT}/builds/${build}`, "fake");
  try {
    const browser = await chromium.launch({ executablePath: HEADLESS_SHELL, headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1512, height: 945 },
        colorScheme: testCase.colorScheme ?? "light",
      });
      const picture = testCase.picture;
      if (picture !== undefined) {
        await page.route(picture.url, (route) =>
          route.fulfill({
            status: 200,
            contentType: "image/png",
            body: Buffer.from(picture.bytes),
          }),
        );
        await page.route(/\/message-picture\?/, async (route) => {
          const asked = new URL(route.request().url()).searchParams.get("url");
          if (asked !== picture.url) return route.continue();
          await new Promise((resolve) => setTimeout(resolve, picture.serverDelayMillis));
          await route.fulfill({
            status: 200,
            contentType: "image/png",
            headers: { "access-control-allow-origin": "*" },
            body: Buffer.from(picture.bytes),
          });
        });
      }
      const direct: Array<string> = [];
      const throughServer: Array<string> = [];
      page.on("request", (request) => {
        if (TEST_HOSTS.test(request.url())) direct.push(request.url());
      });
      await page.route(/\/message-resource\?/, async (route) => {
        const address = new URL(route.request().url());
        const url = address.searchParams.get("url") ?? "";
        const font = testCase.fonts?.[url];
        if (font !== undefined) {
          throughServer.push(url);
          return route.fulfill({ status: 200, contentType: "font/woff2", body: Buffer.from(font) });
        }
        const sheet = testCase.sheets[url];
        if (sheet === undefined) return route.continue();
        throughServer.push(url);
        await new Promise((resolve) => setTimeout(resolve, sheet.delayMillis));
        await route.fulfill({
          status: 200,
          contentType: "text/css; charset=utf-8",
          body: sheet.css,
        });
      });
      await page.routeWebSocket(/\/ws/, (socket) => {
        const server = socket.connectToServer();
        const details = new Set<string>();
        const signatureRequests = new Set<string>();
        const conversationRequests = new Set<string>();
        socket.onMessage((message) => {
          const request = JSON.parse(String(message)) as {
            _tag?: string;
            id?: unknown;
            tag?: string;
          };
          if (request._tag === "Request" && request.tag === "messages.detail") {
            details.add(String(request.id));
          }
          if (request._tag === "Request" && request.tag === "messages.conversation") {
            conversationRequests.add(String(request.id));
          }
          if (request._tag === "Request" && request.tag === "signatures.list") {
            signatureRequests.add(String(request.id));
          }
          server.send(message);
        });
        server.onMessage((message) => {
          const text = String(message);
          const answer = JSON.parse(text) as {
            _tag?: string;
            requestId?: unknown;
            exit?: { value?: { body?: { html?: string | null } } };
          };
          const isCarrier =
            answer._tag === "Exit" &&
            details.has(String(answer.requestId)) &&
            text.includes(CARRIER_SUBJECT) &&
            answer.exit?.value?.body !== undefined;
          const length = testCase.conversationLength;
          if (
            length !== undefined &&
            answer._tag === "Exit" &&
            conversationRequests.has(String(answer.requestId)) &&
            text.includes(CARRIER_SUBJECT)
          ) {
            const result = (
              answer.exit as {
                value?: { messages: Array<{ id: string; key: string; isRead: boolean }> };
              }
            ).value;
            const first = result?.messages[0];
            if (result !== undefined && first !== undefined) {
              const copies = Array.from(
                { length: length - result.messages.length },
                (_, index) => ({
                  ...first,
                  id: `${first.id}${index + 100}`,
                  key: `<copy-${index}-${first.key.replace(/[<>]/g, "")}>`,
                  isRead: true,
                }),
              );
              result.messages = [...copies, ...result.messages];
              socket.send(JSON.stringify(answer));
              return;
            }
          }
          const signatureHtmls =
            testCase.signaturesByAccount ??
            (testCase.signatureHtml === undefined ? undefined : [testCase.signatureHtml]);
          if (
            signatureHtmls !== undefined &&
            answer._tag === "Exit" &&
            signatureRequests.has(String(answer.requestId))
          ) {
            const result = (answer.exit as { value?: SignaturesAnswer }).value;
            if (result !== undefined) {
              result.signatures = signatureHtmls.map((html, index) => ({
                id: `frame-case-${index}`,
                name: `Case ${index}`,
                html,
                text: "Signature",
              }));
              result.accounts.forEach((account, index) => {
                const id = `frame-case-${Math.min(index, signatureHtmls.length - 1)}`;
                account.signatureIds = [id];
                account.selectedId = id;
              });
              socket.send(JSON.stringify(answer));
              return;
            }
          }
          if (isCarrier && answer.exit?.value?.body !== undefined) {
            answer.exit.value.body.html = testCase.html;
            const delay = testCase.detailDelayMillis ?? 0;
            const rewritten = JSON.stringify(answer);
            if (delay > 0) setTimeout(() => socket.send(rewritten), delay);
            else socket.send(rewritten);
            return;
          }
          socket.send(message);
        });
      });
      await page.goto(services.appUrl);
      await page.waitForSelector("[data-conversation-row]", { timeout: 60_000 });
      await page.waitForTimeout(1_500);
      await (testCase.open ?? openMessage)(page);
      const log = (label: string, value: unknown) =>
        console.log(`${label}: ${JSON.stringify(value)}`);
      await testCase.check(page, log);
      log("asked through the local server", throughServer);
      log("asked by the frame itself", direct);
    } finally {
      await browser.close();
    }
  } finally {
    await services.stop();
  }
}

/** Reads from the shown message's frame. */
function inFrame<Result>(page: Page, read: (document: Document) => Result): Promise<Result> {
  return page.evaluate((source) => {
    const layer = document.querySelector("[data-reader-scroll][data-role=shown]");
    const frameDocument = layer?.querySelector("iframe")?.contentDocument;
    if (frameDocument === null || frameDocument === undefined) return null;
    return new Function("document", `return (${source})(document);`)(frameDocument);
  }, read.toString()) as Promise<Result>;
}

const CASES: Array<Case> = [
  {
    name: "a sheet that arrives after its wait is never fetched by the frame or applied once shown",
    html: '<link rel="stylesheet" href="https://late.mailbridge.test/late.css"><p id="probe">A late sheet</p>',
    sheets: {
      "https://late.mailbridge.test/late.css": {
        css: "#probe{color:rgb(255, 0, 0)!important;font-size:40px!important}",
        delayMillis: 2_500,
      },
    },
    check: async (page, log) => {
      const read = () =>
        inFrame(page, (document) => {
          const probe = document.getElementById("probe");
          return {
            links: document.querySelectorAll("link").length,
            color: probe === null ? null : getComputedStyle(probe).color,
            fontSize: probe === null ? null : getComputedStyle(probe).fontSize,
          };
        });
      log("when shown", await read());
      await page.waitForTimeout(4_000);
      log("4 s later, after the sheet arrived", await read());
    },
  },
  {
    name: "link-shaped text in a style block, a closing style tag in a held sheet, and a print sheet",
    html: [
      '<style>/* <link rel="stylesheet" href="https://held.mailbridge.test/a.css"> */ #own{letter-spacing:3px}</style>',
      '<link rel="stylesheet" href="https://held.mailbridge.test/a.css">',
      '<link rel="stylesheet" media="print" href="https://held.mailbridge.test/print.css">',
      '<p id="own">Own</p><p id="held">Held</p><p id="print">Print</p>',
    ].join(""),
    sheets: {
      "https://held.mailbridge.test/a.css": {
        css: '#held{letter-spacing:5px}#held::after{content:"</style><i id=\\"injected\\">x</i>"}',
        delayMillis: 0,
      },
      "https://held.mailbridge.test/print.css": {
        css: "#print{letter-spacing:7px}",
        delayMillis: 0,
      },
    },
    check: async (page, log) => {
      log(
        "frame",
        await inFrame(page, (document) => {
          const spacing = (id: string) => {
            const element = document.getElementById(id);
            return element === null ? null : getComputedStyle(element).letterSpacing;
          };
          return {
            links: document.querySelectorAll("link").length,
            styles: [...document.querySelectorAll("body style")].map((style) => ({
              media: style.getAttribute("media"),
              text: (style.textContent ?? "").slice(0, 90),
            })),
            injected: document.getElementById("injected") !== null,
            strayText: [...document.body.childNodes]
              .filter((node) => node.nodeType === 3 && (node.textContent ?? "").trim() !== "")
              .map((node) => (node.textContent ?? "").slice(0, 60)),
            ownSpacing: spacing("own"),
            heldSpacing: spacing("held"),
            printSpacing: spacing("print"),
            heldAfter: (() => {
              const held = document.getElementById("held");
              return held === null ? null : getComputedStyle(held, "::after").content;
            })(),
          };
        }),
      );
    },
  },
];

/** A sender's look that comes only from a linked sheet and a web font. */
const LINKED_LOOK = {
  sheets: {
    "https://held.mailbridge.test/look.css": {
      css: '@font-face{font-family:"Sender Face";src:url(https://font.mailbridge.test/face.woff2) format("woff2")}.look{letter-spacing:6px;font-family:"Sender Face",serif}',
      delayMillis: 0,
    },
  },
  fonts: { "https://font.mailbridge.test/face.woff2": new Uint8Array(SENDER_FONT) },
};

/** What the composer's frames show of the linked look: spacing from the sheet, and the font. */
async function composerFrames(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll("[role=dialog] iframe, [data-composer] iframe")].map((frame) => {
      const frameDocument = (frame as HTMLIFrameElement).contentDocument;
      const look = frameDocument?.querySelector(".look");
      if (
        frameDocument === null ||
        frameDocument === undefined ||
        look === null ||
        look === undefined
      ) {
        return null;
      }
      return {
        where: frame.closest("[data-signature]") === null ? "quoted message" : "signature",
        letterSpacing: getComputedStyle(look).letterSpacing,
        senderFace: [...frameDocument.fonts]
          .filter((face) => face.family.replaceAll('"', "") === "Sender Face")
          .map((face) => face.status),
        fontFamily: getComputedStyle(look).fontFamily,
      };
    }),
  );
}

CASES.push({
  name: "a signature and a quoted message with a linked sheet and a web font",
  html: '<link rel="stylesheet" href="https://held.mailbridge.test/look.css"><p class="look">Quoted message</p>',
  signatureHtml:
    '<link rel="stylesheet" href="https://held.mailbridge.test/signature.css"><p class="look">Signature</p>',
  sheets: {
    ...LINKED_LOOK.sheets,
    "https://held.mailbridge.test/signature.css": {
      css: '@font-face{font-family:"Sender Face";src:url(https://font.mailbridge.test/signature.woff2) format("woff2")}.look{letter-spacing:9px;font-family:"Sender Face",serif}',
      delayMillis: 0,
    },
  },
  fonts: {
    ...LINKED_LOOK.fonts,
    "https://font.mailbridge.test/signature.woff2": new Uint8Array(SENDER_FONT),
  },
  open: async (page) => {
    await openMessage(page);
    await page.keyboard.press("r");
    await page.waitForSelector("[data-quoted]", { timeout: 5_000 });
    await page.locator("[data-quoted] button").first().click();
    await page.waitForTimeout(1_500);
  },
  check: async (page, log) => {
    log("composer frames", await composerFrames(page));
  },
});

/** A sheet the local server is slow to fetch, carrying a web font and a rule that uses it. */
const SLOW_LOOK = {
  sheets: {
    "https://held.mailbridge.test/slow.css": {
      css: '@font-face{font-family:"Sender Face";src:url(https://font.mailbridge.test/slow.woff2) format("woff2")}.look{letter-spacing:6px;font-family:"Sender Face",serif}',
      delayMillis: 2_500,
    },
  },
  fonts: { "https://font.mailbridge.test/slow.woff2": new Uint8Array(SENDER_FONT) },
};

async function shownLook(page: Page) {
  return page.evaluate(() => {
    const layer = document.querySelector("[data-reader-scroll][data-role=shown]");
    const frameDocument = layer?.querySelector("iframe")?.contentDocument;
    const look = frameDocument?.querySelector(".look");
    if (
      frameDocument === null ||
      frameDocument === undefined ||
      look === null ||
      look === undefined
    ) {
      return null;
    }
    return {
      letterSpacing: getComputedStyle(look).letterSpacing,
      senderFace: [...frameDocument.fonts]
        .filter((face) => face.family.replaceAll('"', "") === "Sender Face")
        .map((face) => face.status),
    };
  });
}

async function clickRowWithText(page: Page, text: string) {
  await page.locator("[data-list-pane] [data-conversation-row]", { hasText: text }).first().click();
  await page.waitForTimeout(1_500);
}

CASES.push(
  {
    name: "a slow sheet, then a second open of the same message",
    html: '<link rel="stylesheet" href="https://held.mailbridge.test/slow.css"><p class="look">Slow sheet</p>',
    ...SLOW_LOOK,
    check: async (page, log) => {
      log("first open", await shownLook(page));
      await page.waitForTimeout(5_000);
      await clickRowWithText(page, "Coffee next week?");
      await clickRowWithText(page, CARRIER_SUBJECT);
      log("second open", await shownLook(page));
    },
  },
  {
    name: "switching From between two accounts with different signatures",
    html: "<p>Message</p>",
    sheets: {
      "https://held.mailbridge.test/second.css": {
        css: ".look{letter-spacing:4px}",
        delayMillis: 2_000,
      },
    },
    signaturesByAccount: [
      '<p class="signature">First account signature</p>',
      '<link rel="stylesheet" href="https://held.mailbridge.test/second.css"><p class="signature">Second account signature</p>',
    ],
    open: async (page) => {
      await openMessage(page);
      await page.keyboard.press("r");
      await page.waitForSelector("[data-signature]", { timeout: 5_000 });
      await page.waitForTimeout(1_000);
    },
    check: async (page, log) => {
      const signatureText = () =>
        page.evaluate(() => {
          const frame = document.querySelector(
            "[data-signature] iframe",
          ) as HTMLIFrameElement | null;
          return frame?.contentDocument?.body?.textContent?.trim() ?? null;
        });
      log("before switching", await signatureText());
      const before = await page.locator("[data-from-field]").textContent();
      await page.locator("[data-from-picker]").click();
      const options = page.locator("[data-from-option]");
      await options.first().waitFor({ timeout: 5_000 });
      const count = await options.count();
      for (let index = count - 1; index >= 0; index -= 1) {
        const address = await options.nth(index).getAttribute("data-from-option");
        if (address !== null && before !== null && !before.includes(address)) {
          await options.nth(index).click();
          break;
        }
      }
      log("from before and after", [
        before?.slice(0, 80),
        (await page.locator("[data-from-field]").textContent())?.slice(0, 80),
      ]);
      for (const wait of [50, 250, 1_000, 2_500]) {
        await page.waitForTimeout(wait);
        log(`after switching, +${wait} ms`, await signatureText());
      }
    },
  },
  {
    name: "an oversized neighbour whose detail is held back",
    html: `<div>${"<p>Very long message text that goes on and on.</p>".repeat(6_000)}</div>`,
    detailDelayMillis: 3_000,
    sheets: {},
    open: async (page) => {
      const rows = await page.$$eval("[data-list-pane] [data-conversation-row]", (all) =>
        all
          .map((row) => ({
            id: row.getAttribute("data-conversation-id"),
            text: row.textContent ?? "",
            top: row.getBoundingClientRect().top,
          }))
          .sort((left, right) => left.top - right.top),
      );
      const index = rows.findIndex((row) => row.text.includes(CARRIER_SUBJECT));
      const above = rows[index - 1];
      if (above === undefined || above.id === null)
        throw new Error("No row above the made-up message.");
      await page.locator(`[data-conversation-row][data-conversation-id="${above.id}"]`).click();
      await page.waitForTimeout(6_000);
    },
    check: async (page, log) => {
      log(
        "layers",
        await page.evaluate(
          (subject) =>
            [...document.querySelectorAll("[data-reader-scroll]")].map((layer) => ({
              role: layer.getAttribute("data-role"),
              isTheLargeOne: (layer.textContent ?? "").includes(subject),
              frames: layer.querySelectorAll("iframe").length,
              settled: layer.hasAttribute("data-settled"),
            })),
          CARRIER_SUBJECT,
        ),
      );
      await page.keyboard.press("j");
      await page.waitForTimeout(3_000);
      log(
        "opened with J, frames in the shown layer",
        await page.evaluate(
          () =>
            document
              .querySelector("[data-reader-scroll][data-role=shown]")
              ?.querySelectorAll("iframe").length ?? null,
        ),
      );
    },
  },
);

CASES.push(
  {
    name: "a layer statement after an import keeps its place in the layer order",
    html: '<style>@import url("https://held.mailbridge.test/library.css"); @layer page; @layer page { #order { letter-spacing: 8px } }</style><p id="order">Layer order</p>',
    sheets: {
      "https://held.mailbridge.test/library.css": {
        css: "@layer library { #order { letter-spacing: 2px } }",
        delayMillis: 0,
      },
    },
    check: async (page, log) => {
      log(
        "letter spacing, which the later layer sets to 8px",
        await page.evaluate(() => {
          const frame = document.querySelector("[data-reader-scroll][data-role=shown] iframe");
          const element = (frame as HTMLIFrameElement | null)?.contentDocument?.getElementById(
            "order",
          );
          return element === null || element === undefined
            ? null
            : getComputedStyle(element).letterSpacing;
        }),
      );
    },
  },
  {
    name: "a print-only sheet's font is not given to the frame on screen",
    html: '<link rel="stylesheet" media="print" href="https://held.mailbridge.test/print-font.css"><p class="look">Print font</p>',
    sheets: {
      "https://held.mailbridge.test/print-font.css": {
        css: '@font-face{font-family:"Print Face";src:url(https://font.mailbridge.test/print.woff2) format("woff2")}.look{font-family:"Print Face",serif}',
        delayMillis: 0,
      },
    },
    fonts: { "https://font.mailbridge.test/print.woff2": new Uint8Array(SENDER_FONT) },
    check: async (page, log) => {
      log(
        "faces named Print Face in the frame",
        await page.evaluate(() => {
          const frame = document.querySelector("[data-reader-scroll][data-role=shown] iframe");
          const frameDocument = (frame as HTMLIFrameElement | null)?.contentDocument;
          if (frameDocument === null || frameDocument === undefined) return null;
          return [...frameDocument.fonts]
            .filter((face) => face.family.replaceAll('"', "") === "Print Face")
            .map((face) => face.status);
        }),
      );
    },
  },
);

CASES.push({
  name: "a neighbour whose list row matched one message of a long conversation",
  html: "<p>Short message in a long conversation</p>",
  conversationLength: 25,
  sheets: {},
  open: async (page) => {
    const rows = await page.$$eval("[data-list-pane] [data-conversation-row]", (all) =>
      all
        .map((row) => ({
          id: row.getAttribute("data-conversation-id"),
          text: row.textContent ?? "",
          top: row.getBoundingClientRect().top,
        }))
        .sort((left, right) => left.top - right.top),
    );
    const index = rows.findIndex((row) => row.text.includes(CARRIER_SUBJECT));
    const above = rows[index - 1];
    const carrier = rows[index];
    if (above === undefined || above.id === null || carrier === undefined) {
      throw new Error("No row above the made-up message.");
    }
    await page.evaluate((id) => {
      (window as unknown as { carrierId: string | null }).carrierId = id;
    }, carrier.id);
    await page.locator(`[data-conversation-row][data-conversation-id="${above.id}"]`).click();
    await page.waitForTimeout(5_000);
  },
  check: async (page, log) => {
    log(
      "the long conversation as a neighbour",
      await page.evaluate(() => {
        const id = (window as unknown as { carrierId: string | null }).carrierId;
        const layers = [...document.querySelectorAll("[data-reader-scroll][data-role=staged]")];
        const carrier = layers.find(
          (layer) => layer.querySelector(`[data-conversation="${id}"]`) !== null,
        );
        return {
          listedAs: document
            .querySelector(`[data-conversation-row][data-conversation-id="${id}"]`)
            ?.textContent?.slice(0, 40),
          laidOut: carrier !== undefined,
          frames: carrier?.querySelectorAll("iframe").length ?? 0,
          rows: carrier?.querySelectorAll("[data-message-id]").length ?? 0,
        };
      }),
    );
    await page.keyboard.press("j");
    await page.waitForTimeout(3_000);
    log(
      "messages it shows once opened",
      await page.evaluate(
        () =>
          (
            document
              .querySelector("[data-reader-scroll][data-role=shown]")
              ?.textContent?.match(/Juniper Books/g) ?? []
          ).length,
      ),
    );
  },
});

/** Reads the shown message's frame: its size, its content's, and what a check asks of it. */
async function shownFrame(page: Page, probe: string) {
  return page.evaluate((selector) => {
    const element = document.querySelector(
      "[data-reader-scroll][data-role=shown] iframe",
    ) as HTMLIFrameElement;
    const root = element.contentDocument?.documentElement;
    const target = element.contentDocument?.querySelector(selector);
    const box = target?.getBoundingClientRect();
    return {
      look: element.closest("[data-body]")?.getAttribute("data-look"),
      frame: `${element.clientWidth}x${element.clientHeight}`,
      content: `${root?.scrollWidth}x${root?.scrollHeight}`,
      scale: root?.dataset.scale,
      contained: root?.classList.contains("contain-wide"),
      target:
        box === undefined
          ? null
          : {
              bottom: Math.round(box.bottom),
              right: Math.round(box.right),
              height: Math.round(box.height),
            },
      fits:
        (root?.scrollWidth ?? 0) <= (root?.clientWidth ?? 0) + 1 &&
        (box === undefined ||
          (box.bottom <= element.clientHeight + 0.5 && box.right <= element.clientWidth + 0.5)),
    };
  }, probe);
}

/** A PNG of a black bar on a clear background, as a logo drawn for a white page. */
function blackLogoPng(): Uint8Array {
  return logoPng(() => 0);
}

/** A PNG of a bar half black and half white on a clear background, a logo of mixed tones. */
function mixedLogoPng(): Uint8Array {
  return logoPng((x) => (x < 20 ? 0 : 255));
}

function logoPng(inkAt: (x: number) => number): Uint8Array {
  const width = 40;
  const height = 20;
  const rows: Array<Buffer> = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 4);
    for (let x = 0; x < width; x += 1) {
      const isInk = x >= 6 && x < 34 && y >= 5 && y < 15;
      const ink = inkAt(x);
      row[1 + x * 4] = ink;
      row[1 + x * 4 + 1] = ink;
      row[1 + x * 4 + 2] = ink;
      row[1 + x * 4 + 3] = isInk ? 255 : 0;
    }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(NodeZlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** The logo's filter and backing when the message is shown, and two seconds later. */
async function logoOverTime(page: Page, log: (label: string, value: unknown) => void) {
  const read = () =>
    inFrame(page, (document) => {
      const logo = document.querySelector("#logo") as HTMLElement | null;
      if (logo === null) return null;
      const view = document.defaultView as Window;
      const style = view.getComputedStyle(logo);
      return { filter: style.filter, backing: style.backgroundColor };
    });
  const shown = await read();
  await page.waitForTimeout(2_000);
  const later = await read();
  log("when shown", shown);
  log("two seconds later", later);
  log("unchanged after shown", JSON.stringify(shown) === JSON.stringify(later));
}

const LOGO_URL = "https://pictures.mailbridge.test/logo.png";
const LOGO_MESSAGE = `<table width="600" cellpadding="24" cellspacing="0" style="background:#ffffff"><tr><td style="background-image:linear-gradient(#ffffff,#ffffff)"><img id="logo" src="${LOGO_URL}" width="160" height="80" alt="Logo"></td></tr><tr><td style="color:#333333">A designed message whose logo is black on a clear background.</td></tr></table>`;

/** Enough of a design that the message is shown as its sender made it. */
const DESIGNED = (inner: string) =>
  `<table width="100%" bgcolor="#1d3557" cellpadding="0" cellspacing="0" style="background:#1d3557"><tr><td align="center"><table width="600" bgcolor="#ffffff" style="background:#ffffff;color:#333333;font-family:Arial"><tr><td style="padding:24px;color:#e63946;font-size:22px">Sale</td></tr><tr><td style="padding:24px">${inner}</td></tr><tr><td bgcolor="#f1faee" style="padding:12px;color:#457b9d">Footer</td></tr></table></td></tr></table>`;

CASES.push(
  {
    name: "a black logo whose tone is read in time is turned before the message is shown",
    html: LOGO_MESSAGE,
    sheets: {},
    colorScheme: "dark",
    picture: { url: LOGO_URL, bytes: blackLogoPng(), serverDelayMillis: 0 },
    check: logoOverTime,
  },
  {
    name: "a black logo whose tone is late keeps its white backing and never changes once shown",
    html: LOGO_MESSAGE,
    sheets: {},
    colorScheme: "dark",
    picture: { url: LOGO_URL, bytes: blackLogoPng(), serverDelayMillis: 8_000 },
    check: logoOverTime,
  },
  {
    name: "a black and white logo keeps its white backing on a dark ground",
    html: LOGO_MESSAGE,
    sheets: {},
    colorScheme: "dark",
    picture: { url: LOGO_URL, bytes: mixedLogoPng(), serverDelayMillis: 0 },
    check: logoOverTime,
  },
  {
    name: "a footer placed below a fixed-height container is inside the frame",
    html: '<div style="height:100px;background:#eee">Top<div id="footer" style="position:relative;top:200px">Footer</div></div>',
    sheets: {},
    check: async (page, log) => {
      log("frame", await shownFrame(page, "#footer"));
    },
  },
  {
    name: "a wide quote that is revealed is fitted, not clipped",
    html: `<p>My reply.</p><blockquote type="cite"><div id="wide" style="white-space:nowrap">${"A quoted line that is kept from wrapping. ".repeat(12)}</div></blockquote>`,
    sheets: {},
    check: async (page, log) => {
      log("folded", await shownFrame(page, "#wide"));
      await page
        .locator("[data-reader-scroll][data-role=shown] [data-quote-toggle]")
        .first()
        .click();
      await page.waitForTimeout(600);
      log("revealed", await shownFrame(page, "#wide"));
    },
  },
  {
    name: "a designed message with a panel at 150% width fits",
    html: DESIGNED(
      '<div id="panel" style="width:150%;background:#a8dadc">A panel wider than its column</div>',
    ),
    sheets: {},
    check: async (page, log) => {
      log("frame", await shownFrame(page, "#panel"));
    },
  },
  {
    name: "containment keeps an address's own line breaks",
    html: `<p id="address" style="white-space:pre-line">Line one
Line two
Line three</p><p style="white-space:nowrap">${"A line kept from wrapping. ".repeat(20)}</p>`,
    sheets: {},
    check: async (page, log) => {
      log("frame", await shownFrame(page, "#address"));
    },
  },
);

const build = process.argv[2] ?? "current";
const only = process.argv[3];
for (const testCase of CASES) {
  if (only === undefined || testCase.name.includes(only)) await run(build, testCase);
}
