// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A development script that measures memory.
import * as NodeChildProcess from "node:child_process";
import * as NodeOs from "node:os";

import { chromium } from "playwright-core";

import { BENCH_ROOT } from "./paths.ts";
import { startServices } from "./services.ts";

const HEADLESS_SHELL = `${NodeOs.homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`;

/** Resident memory of every headless browser process, in megabytes. */
function browserMegabytes(): number {
  const output = NodeChildProcess.execFileSync("ps", ["-axo", "rss=,command="], {
    encoding: "utf8",
  });
  return output
    .split("\n")
    .filter((line) => line.includes("chrome-headless-shell"))
    .reduce((total, line) => total + Number(line.trim().split(/\s+/)[0] ?? 0) / 1024, 0);
}

/** Opens one conversation and reports memory once its prepared neighbours have settled. */
async function measure(build: string) {
  const services = await startServices(`${BENCH_ROOT}/builds/${build}`);
  const browser = await chromium.launch({ executablePath: HEADLESS_SHELL, headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1512, height: 945 },
      colorScheme: "dark",
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    await page.goto(services.appUrl);
    await page.waitForSelector("[data-conversation-row]");
    await page.waitForTimeout(6_000);
    const read = await page.$$eval(
      "[data-list-pane] [data-conversation-row]:not([data-unread])",
      (rows) => rows.map((row) => row.getAttribute("data-conversation-id")),
    );
    const target = read[3];
    if (target !== undefined && target !== null) {
      await page.locator(`[data-conversation-row][data-conversation-id="${target}"]`).click();
    }
    await page.waitForTimeout(12_000);
    const metrics = await cdp.send("Performance.getMetrics");
    const metric = (name: string) =>
      metrics.metrics.find((entry) => entry.name === name)?.value ?? 0;
    const layers = await page.$$eval("[data-reader-scroll]", (all) => all.length);
    console.log(
      `${build}: ${layers} conversations mounted, ${metric("Documents")} documents, ${metric("Nodes")} nodes, JS heap ${(metric("JSHeapUsedSize") / 1e6).toFixed(0)} MB, browser ${browserMegabytes().toFixed(0)} MB`,
    );
  } finally {
    await browser.close();
    await services.stop();
  }
}

for (const build of process.argv.slice(2)) await measure(build);
