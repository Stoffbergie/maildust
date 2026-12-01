// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A development script that measures memory.
import * as NodeChildProcess from "node:child_process";
import * as NodeOs from "node:os";

import { chromium, type CDPSession, type Page } from "playwright-core";

import { BENCH_ROOT } from "./paths.ts";
import { startServices } from "./services.ts";

const HEADLESS_SHELL = `${NodeOs.homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`;

interface Reading {
  readonly renderer: number;
  readonly browser: number;
  readonly heap: number;
  readonly documents: number;
  readonly nodes: number;
  readonly layers: number;
}

/** Resident memory of the headless browser's renderer processes, and of all its processes, in MB. */
function residentMegabytes(): { readonly renderer: number; readonly browser: number } {
  const output = NodeChildProcess.execFileSync("ps", ["-axo", "rss=,command="], {
    encoding: "utf8",
  });
  let renderer = 0;
  let browser = 0;
  for (const line of output.split("\n")) {
    if (!line.includes("chrome-headless-shell")) continue;
    const megabytes = Number(line.trim().split(/\s+/)[0] ?? 0) / 1024;
    browser += megabytes;
    if (line.includes("--type=renderer")) renderer += megabytes;
  }
  return { renderer, browser };
}

async function read(page: Page, cdp: CDPSession): Promise<Reading> {
  await cdp.send("HeapProfiler.collectGarbage");
  await page.waitForTimeout(1_000);
  const counters = await cdp.send("Memory.getDOMCounters");
  const heap = await cdp.send("Runtime.getHeapUsage");
  const layers = await page.$$eval("[data-reader-scroll]", (all) => all.length);
  return {
    ...residentMegabytes(),
    heap: heap.usedSize / 1e6,
    documents: counters.documents,
    nodes: counters.nodes,
    layers,
  };
}

function describe(label: string, reading: Reading): string {
  return `${label}: renderer ${reading.renderer.toFixed(0)} MB, browser ${reading.browser.toFixed(0)} MB, JS heap ${reading.heap.toFixed(1)} MB, ${reading.documents} documents, ${reading.nodes} nodes, ${reading.layers} conversations mounted`;
}

/**
 * Opens the inbox and one conversation and reads memory at rest; then scrolls a few hundred rows
 * and opens fifty conversations and reads it again, to see whether anything grows.
 */
async function measure(build: string, options: { readonly blockPictures: boolean }) {
  const services = await startServices(`${BENCH_ROOT}/builds/${build}`);
  try {
    const browser = await chromium.launch({ executablePath: HEADLESS_SHELL, headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1512, height: 945 },
        colorScheme: "dark",
      });
      if (options.blockPictures) {
        await page.route(
          /\.(png|jpe?g|gif|webp|svg)(\?|$)|\/message-picture|\/sender-icon/i,
          (route) => route.abort(),
        );
      }
      const cdp = await page.context().newCDPSession(page);
      await page.goto(services.appUrl);
      await page.waitForSelector("[data-conversation-row]");
      await page.waitForTimeout(6_000);
      const rows = await page.$$eval(
        "[data-list-pane] [data-conversation-row]:not([data-unread])",
        (all) => all.map((row) => row.getAttribute("data-conversation-id")),
      );
      const openIndex = process.argv.indexOf("--open");
      const chosen = openIndex === -1 ? undefined : process.argv[openIndex + 1];
      const first = chosen !== undefined && rows.includes(chosen) ? chosen : rows[2];
      if (first !== undefined && first !== null) {
        await page.locator(`[data-conversation-row][data-conversation-id="${first}"]`).click();
      }
      await page.waitForTimeout(20_000);
      const label = `${build}${options.blockPictures ? " without pictures" : ""}`;
      console.log(describe(`${label}, at rest`, await read(page, cdp)));
      if (process.argv.includes("--soak")) {
        const opensIndex = process.argv.indexOf("--opens");
        const toOpen = opensIndex === -1 ? 50 : Number(process.argv[opensIndex + 1]);
        let opened = 0;
        let nextReading = 25;
        for (let step = 0; step < toOpen * 2 && opened < toOpen; step += 1) {
          const readRows = await page.$$eval(
            "[data-list-pane] [data-conversation-row]:not([data-unread])",
            (all) => all.map((row) => row.getAttribute("data-conversation-id")),
          );
          for (const id of readRows.slice(0, 3)) {
            if (id === null || opened >= toOpen) continue;
            await page
              .locator(`[data-conversation-row][data-conversation-id="${id}"]`)
              .click({ timeout: 2_000 })
              .catch(() => undefined);
            opened += 1;
            await page.waitForTimeout(250);
          }
          await page.evaluate(() => {
            for (const element of document.querySelectorAll("[data-list-pane] *")) {
              if (element.scrollHeight > element.clientHeight + 10) element.scrollTop += 500;
            }
          });
          await page.waitForTimeout(400);
          if (opened >= nextReading && opened < toOpen) {
            console.log(describe(`${label}, after ${opened} opened`, await read(page, cdp)));
            nextReading += 25;
          }
        }
        await page.waitForTimeout(10_000);
        console.log(
          describe(`${label}, after ${opened} opened and a long scroll`, await read(page, cdp)),
        );
      }
    } finally {
      await browser.close();
    }
  } finally {
    await services.stop();
  }
}

const blockPictures = process.argv.includes("--no-pictures");
const builds = process.argv
  .slice(2)
  .filter(
    (argument, index, all) =>
      !argument.startsWith("--") && all[index - 1] !== "--opens" && all[index - 1] !== "--open",
  );
for (const build of builds) {
  await measure(build, { blockPictures });
}
