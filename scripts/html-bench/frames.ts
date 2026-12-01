// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off -- A development script that reports to its terminal.
import * as NodeOs from "node:os";

import { chromium, type Page } from "playwright-core";

import { BENCH_ROOT } from "./paths.ts";
import { startServices } from "./services.ts";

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
  readonly check: (page: Page, log: (label: string, value: unknown) => void) => Promise<void>;
}

/**
 * Opens the made-up mailbox with one message's body swapped for `html` and its style sheets
 * served by the local resource route as given, and records every request a frame makes to the
 * sheets' own addresses, which should be none.
 */
async function run(build: string, testCase: Case) {
  console.log(`\n== ${testCase.name}`);
  const services = await startServices(`${BENCH_ROOT}/builds/${build}`, "fake");
  const browser = await chromium.launch({ executablePath: HEADLESS_SHELL, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1512, height: 945 } });
    const direct: Array<string> = [];
    const throughServer: Array<string> = [];
    page.on("request", (request) => {
      if (TEST_HOSTS.test(request.url())) direct.push(request.url());
    });
    await page.route(/\/message-resource\?/, async (route) => {
      const address = new URL(route.request().url());
      const url = address.searchParams.get("url") ?? "";
      const sheet = testCase.sheets[url];
      if (sheet === undefined) return route.continue();
      throughServer.push(url);
      await new Promise((resolve) => setTimeout(resolve, sheet.delayMillis));
      await route.fulfill({ status: 200, contentType: "text/css; charset=utf-8", body: sheet.css });
    });
    await page.routeWebSocket(/\/ws/, (socket) => {
      const server = socket.connectToServer();
      const details = new Set<string>();
      socket.onMessage((message) => {
        const request = JSON.parse(String(message)) as {
          _tag?: string;
          id?: unknown;
          tag?: string;
        };
        if (request._tag === "Request" && request.tag === "messages.detail") {
          details.add(String(request.id));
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
        if (isCarrier && answer.exit?.value?.body !== undefined) {
          answer.exit.value.body.html = testCase.html;
          socket.send(JSON.stringify(answer));
          return;
        }
        socket.send(message);
      });
    });
    await page.goto(services.appUrl);
    await page.waitForSelector("[data-conversation-row]", { timeout: 60_000 });
    await page.waitForTimeout(1_500);
    const row = page.locator("[data-list-pane] [data-conversation-row]", {
      hasText: CARRIER_SUBJECT,
    });
    await row.first().click();
    await page.waitForSelector("[data-reader-scroll][data-role=shown][data-settled]", {
      timeout: 5_000,
    });
    const log = (label: string, value: unknown) =>
      console.log(`${label}: ${JSON.stringify(value)}`);
    await testCase.check(page, log);
    log("asked through the local server", throughServer);
    log("asked by the frame itself", direct);
  } finally {
    await browser.close();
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

const CASES: ReadonlyArray<Case> = [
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

const build = process.argv[2] ?? "current";
const only = process.argv[3];
for (const testCase of CASES) {
  if (only === undefined || testCase.name.includes(only)) await run(build, testCase);
}
