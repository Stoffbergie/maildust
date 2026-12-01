// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A development script that drives a headless browser.
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";

import * as Effect from "effect/Effect";
import { chromium, type Page } from "playwright-core";

import { BENCH_ROOT } from "./paths.ts";
import { changeOf, readKinds, readRun } from "./summarize.ts";
import { indexedMessages, openStoreReadOnly, readBody } from "./store.ts";

const HEADLESS_SHELL = `${NodeOs.homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const AS_SENT_WIDTH = 812;
const AS_SENT_HEIGHT = 945;

export interface Tile {
  readonly image: string;
  readonly caption: string;
  /** A second picture shown beside the first, such as the message as sent. */
  readonly beside?: string | undefined;
  readonly flagged?: boolean | undefined;
}

/** Shows a message's HTML as a plain light browser page shows it, the way its sender saw it. */
export async function renderAsSent(page: Page, html: string, path: string) {
  await page.setViewportSize({ width: AS_SENT_WIDTH, height: AS_SENT_HEIGHT });
  await page
    .setContent(
      `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><style>html{color-scheme:light;background:#fff}body{margin:8px}</style></head><body>${html}</body></html>`,
      { waitUntil: "load", timeout: 15_000 },
    )
    .catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path, type: "jpeg", quality: 70, scale: "css", animations: "disabled" });
}

/** Lays pictures out in a grid with a caption under each and writes the grid as one picture. */
export async function composeSheet(
  page: Page,
  title: string,
  tiles: ReadonlyArray<Tile>,
  path: string,
) {
  const dataUrl = (file: string) =>
    NodeFs.existsSync(file)
      ? `data:image/jpeg;base64,${NodeFs.readFileSync(file).toString("base64")}`
      : "";
  const cells = tiles
    .map((tile) => {
      const beside =
        tile.beside === undefined ? "" : `<img class="beside" src="${dataUrl(tile.beside)}">`;
      return `<figure class="${tile.flagged === true ? "flagged" : ""}"><div class="pair"><img src="${dataUrl(tile.image)}">${beside}</div><figcaption>${tile.caption}</figcaption></figure>`;
    })
    .join("");
  const hasPairs = tiles.some((tile) => tile.beside !== undefined);
  const columns = hasPairs ? 4 : 6;
  await page.setViewportSize({ width: columns * 260 + 40, height: 800 });
  await page.setContent(
    `<!doctype html><html><head><style>
body{margin:20px;background:#222;color:#ddd;font:12px system-ui}
h1{font-size:16px;margin:0 0 12px}
main{display:grid;grid-template-columns:repeat(${columns},1fr);gap:10px}
figure{margin:0;padding:4px;background:#333;border:2px solid transparent}
figure.flagged{border-color:#e8806f}
.pair{display:flex;gap:4px;height:240px;overflow:hidden;align-items:flex-start}
.pair img{flex:1;min-width:0;width:100%;object-fit:cover;object-position:top}
.pair img.beside{border-left:2px solid #f2a93b}
figcaption{margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
</style></head><body><h1>${title}</h1><main>${cells}</main></body></html>`,
  );
  await page.screenshot({ path, type: "jpeg", quality: 75, fullPage: true });
}

/** Renders the given rows as sent, for looking at a group of messages by hand. */
async function main() {
  const rowIds = new Set(
    (process.argv[process.argv.indexOf("--rows") + 1] ?? "").split(",").map(Number),
  );
  const name = process.argv[process.argv.indexOf("--name") + 1] ?? "look";
  const folder = `${BENCH_ROOT}/look/${name}`;
  NodeFs.mkdirSync(folder, { recursive: true });
  const store = openStoreReadOnly();
  const browser = await chromium.launch({ executablePath: HEADLESS_SHELL, headless: true });
  try {
    const page = await browser.newPage();
    const tiles: Array<Tile> = [];
    for (const message of indexedMessages(store)) {
      if (!rowIds.has(message.rowId)) continue;
      const body = await Effect.runPromise(readBody(store, message));
      const path = `${folder}/${message.rowId}.jpg`;
      await renderAsSent(page, body?.html ?? "", path);
      tiles.push({
        image: path,
        caption: `${message.rowId} ${message.sender.split("@")[1] ?? ""}`,
      });
    }
    await composeSheet(page, name, tiles, `${folder}.jpg`);
    console.log(`${folder}.jpg`);
  } finally {
    await browser.close();
    store.mail.close();
  }
}

const TILES_PER_SHEET = 48;

/**
 * Contact sheets for a run: per kind of message, the settled reader as each message was shown,
 * with any that changed after showing outlined. Designed mail is paired with how it looks as
 * sent in a plain light page.
 */
async function runSheets(label: string) {
  const runFolder = `${BENCH_ROOT}/runs/${label}`;
  const sheetsFolder = `${runFolder}/sheets`;
  const asSentFolder = `${BENCH_ROOT}/as-sent`;
  NodeFs.mkdirSync(sheetsFolder, { recursive: true });
  NodeFs.mkdirSync(asSentFolder, { recursive: true });
  const kindOf = readKinds();
  const measurements = readRun(label).filter(
    (entry) => entry.mode === "neighbour" && entry.messageId !== null && !entry.repeat,
  );
  const wantedAsSent = new Set(
    measurements
      .filter((entry) => kindOf(entry.messageId) !== "written")
      .map((entry) => Number(entry.messageId))
      .filter((rowId) => !NodeFs.existsSync(`${asSentFolder}/${rowId}.jpg`)),
  );
  const store = openStoreReadOnly();
  const browser = await chromium.launch({ executablePath: HEADLESS_SHELL, headless: true });
  try {
    const page = await browser.newPage();
    if (wantedAsSent.size > 0) {
      for (const message of indexedMessages(store)) {
        if (!wantedAsSent.has(message.rowId)) continue;
        const body = await Effect.runPromise(readBody(store, message));
        await renderAsSent(page, body?.html ?? "", `${asSentFolder}/${message.rowId}.jpg`);
      }
    }
    for (const kind of ["written", "notice", "designed"] as const) {
      const ofKind = measurements.filter((entry) => kindOf(entry.messageId) === kind);
      for (let start = 0; start < ofKind.length; start += TILES_PER_SHEET) {
        const tiles: Array<Tile> = ofKind.slice(start, start + TILES_PER_SHEET).map((entry) => {
          const change = changeOf(entry);
          const domain = entry.sender.split("@")[1] ?? "";
          return {
            image: `${runFolder}/shots/${entry.messageId}-${entry.mode}.jpg`,
            beside: kind !== "written" ? `${asSentFolder}/${entry.messageId}.jpg` : undefined,
            caption: `${entry.messageId} ${domain} ${entry.probe?.look ?? ""}${change === null ? "" : ` changed: ${change.join(", ")}`}`,
            flagged: change !== null,
          };
        });
        const sheet = `${sheetsFolder}/${kind}-${start / TILES_PER_SHEET + 1}.jpg`;
        await composeSheet(page, `${label}: ${kind}`, tiles, sheet);
        console.log(sheet);
      }
    }
  } finally {
    await browser.close();
    store.mail.close();
  }
}

if (process.argv.includes("--rows")) await main();
const runIndex = process.argv.indexOf("--run");
if (runIndex !== -1) await runSheets(process.argv[runIndex + 1] ?? "");
