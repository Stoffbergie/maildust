// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off globalFetch:off -- A development script that drives a headless browser.
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";

import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";

import { BENCH_ROOT } from "./paths.ts";
import { installProbe, type ProbeResult } from "./probe.ts";
import { freeMemoryShare, startServices } from "./services.ts";

const HEADLESS_SHELL = `${NodeOs.homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const VIEWPORT = { width: 1512, height: 945 };
export const OBSERVE_MILLIS = 3_000;
/** How long the speed protocol watches each message after it is visible. */
const SPEED_WATCH_MILLIS = 2_000;
let watchMillis = OBSERVE_MILLIS;
const VISIBLE_TIMEOUT_MILLIS = 15_000;
const MIN_FREE_MEMORY = 0.2;
/** A pixel counts as changed when a channel moved this much; a message changed past this many. */
const PIXEL_THRESHOLD = 24;
export const CHANGED_PIXELS = 16;
/**
 * Content that still changes half a second after the settled shot moves by design, like an
 * animated picture whatever its file type; it is left out of the comparison.
 */
const ANIMATION_CHECK_MILLIS = 500;
const ANIMATION_MARGIN = 4;

export interface SampledSender {
  readonly sender: string;
  readonly look: string;
}

type Mode = "cold" | "neighbour" | "warmed" | "neverSeen";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Measurement {
  readonly sender: string;
  readonly plannedLook: string;
  readonly pass: "A" | "B";
  readonly mode: Mode;
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly visible: boolean;
  readonly openMillis: number | null;
  readonly screenshotLagMillis: number | null;
  readonly changedPixels: number | null;
  readonly changedPixelsPane: number | null;
  readonly changedArea?: Box | null;
  /** Pixels that changed outside every picture's box: text, colours or fonts. */
  readonly textPixels?: number;
  /** Pixels that changed inside pictures' boxes: pictures painting into kept space. */
  readonly picturePixels?: number;
  readonly watchMillis?: number;
  readonly heightChanges: number;
  readonly shiftScore: number;
  readonly probe: ProbeResult | null;
  readonly repeat: boolean;
  /** Whether opening it had to ask the server for the conversation or its message. */
  readonly fetchedAtOpen?: boolean;
}

/** When the page last asked the server for a conversation or a message, by the page's clock. */
const readerRequests = new WeakMap<Page, Array<number>>();

interface Options {
  readonly build: string;
  readonly label: string;
  readonly sampleFile: string;
  readonly limit: number;
  readonly batch: number;
  readonly onlySender: string | null;
  readonly colorScheme: "dark" | "light";
}

function readOptions(): Options {
  const value = (name: string) => {
    const index = process.argv.indexOf(`--${name}`);
    return index === -1 ? undefined : process.argv[index + 1];
  };
  return {
    build: value("build") ?? "current",
    label: value("label") ?? "run",
    sampleFile: value("sample") ?? `${BENCH_ROOT}/sample.json`,
    limit: Number(value("limit") ?? "100000"),
    batch: Number(value("batch") ?? "15"),
    onlySender: value("sender") ?? null,
    colorScheme: value("scheme") === "light" ? "light" : "dark",
  };
}

async function settleList(page: Page): Promise<ReadonlyArray<{ id: string; unread: boolean }>> {
  let previous = "";
  let stableSince = Date.now();
  const startedAt = Date.now();
  while (Date.now() - startedAt < 10_000) {
    const rows = await page.$$eval("[data-list-pane] [data-conversation-row]", (elements) =>
      elements.map((element) => ({
        id: element.getAttribute("data-conversation-id") ?? "",
        unread: element.hasAttribute("data-unread"),
        top: element.getBoundingClientRect().top,
      })),
    );
    const loading = await page.$("[data-list-loading]");
    const sorted = rows.toSorted((left, right) => left.top - right.top);
    const signature = JSON.stringify(sorted.map((row) => [row.id, row.unread]));
    if (signature !== previous || loading !== null) {
      previous = signature;
      stableSince = Date.now();
    } else if (Date.now() - stableSince > 700 && sorted.length > 0) {
      return sorted.map(({ id, unread }) => ({ id, unread }));
    }
    await page.waitForTimeout(100);
  }
  return [];
}

async function search(page: Page, address: string) {
  const field = page.locator("[data-search-field]");
  if ((await field.count()) === 0) {
    await page.keyboard.press("Escape");
    await page.keyboard.press("/");
  }
  await field.fill("");
  await field.fill(address);
  await page.waitForTimeout(400);
  return settleList(page);
}

async function capture(cdp: CDPSession, clip: Box): Promise<string> {
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    clip: { ...clip, scale: 1 },
    fromSurface: true,
  });
  return shot.data;
}

async function saveThumbnail(cdp: CDPSession, clip: Box, path: string) {
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "jpeg",
    quality: 70,
    clip: { ...clip, scale: 0.5 },
    fromSurface: true,
  });
  NodeFs.writeFileSync(path, Buffer.from(shot.data, "base64"));
}

interface ChangedPixels {
  readonly body: number;
  readonly pane: number;
  /** Where in the pane the changed pixels are, or null when none changed. */
  readonly area: Box | null;
}

/**
 * Counts the pixels that differ between two shots of the same box, in the message's body and in
 * the whole pane, leaving out the given holes. Identical shots are not decoded at all.
 */
async function countChanged(
  page: Page,
  first: string,
  second: string,
  body: Box,
  holes: ReadonlyArray<Box>,
): Promise<ChangedPixels> {
  if (first === second) return { body: 0, pane: 0, area: null };
  return page.evaluate(
    async ({ first, second, body, holes, threshold }) => {
      const decode = async (data: string) => {
        const response = await fetch(`data:image/png;base64,${data}`);
        return createImageBitmap(await response.blob());
      };
      const [left, right] = await Promise.all([decode(first), decode(second)]);
      const width = Math.min(left.width, right.width);
      const height = Math.min(left.height, right.height);
      const read = (bitmap: ImageBitmap) => {
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext("2d");
        if (context === null) return new Uint8ClampedArray();
        context.drawImage(bitmap, 0, 0);
        context.fillStyle = "#f0f";
        for (const hole of holes) context.fillRect(hole.x, hole.y, hole.width, hole.height);
        return context.getImageData(0, 0, width, height).data;
      };
      const a = read(left);
      const b = read(right);
      let pane = 0;
      let inBody = 0;
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      const bodyTop = Math.floor(body.y);
      const bodyBottom = Math.ceil(body.y + body.height);
      const bodyLeft = Math.floor(body.x);
      const bodyRight = Math.ceil(body.x + body.width);
      for (let offset = 0; offset < a.length; offset += 4) {
        const difference = Math.max(
          Math.abs((a[offset] ?? 0) - (b[offset] ?? 0)),
          Math.abs((a[offset + 1] ?? 0) - (b[offset + 1] ?? 0)),
          Math.abs((a[offset + 2] ?? 0) - (b[offset + 2] ?? 0)),
        );
        if (difference <= threshold) continue;
        pane += 1;
        const pixel = offset / 4;
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        if (x >= bodyLeft && x < bodyRight && y >= bodyTop && y < bodyBottom) inBody += 1;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
      const area =
        maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
      return { body: inBody, pane, area };
    },
    { first, second, body, holes, threshold: PIXEL_THRESHOLD },
  );
}

interface Regions {
  readonly pane: Box;
  readonly body: Box | null;
  readonly moving: ReadonlyArray<Box>;
  readonly pictures?: ReadonlyArray<Box>;
  readonly viewHeight: number;
}

function grow(box: Box, margin: number): Box {
  return {
    x: box.x - margin,
    y: box.y - margin,
    width: box.width + 2 * margin,
    height: box.height + 2 * margin,
  };
}

function relative(box: Box, origin: Box): Box {
  return { x: box.x - origin.x, y: box.y - origin.y, width: box.width, height: box.height };
}

async function measureOpen(
  page: Page,
  cdp: CDPSession,
  conversationId: string,
  act: () => Promise<void>,
  context: {
    readonly sender: SampledSender;
    readonly pass: "A" | "B";
    readonly mode: Mode;
    readonly shotsFolder: string;
    readonly repeat: boolean;
  },
): Promise<Measurement> {
  let markVisible: () => void = () => undefined;
  const visibleSignal = new Promise<void>((resolve) => {
    markVisible = resolve;
  });
  (page as unknown as { benchSignal: () => void }).benchSignal = () => markVisible();
  await page.evaluate((id) => {
    (window as unknown as { mailbridgeBench: { arm: (id: string) => void } }).mailbridgeBench.arm(
      id,
    );
  }, conversationId);
  const askedAt = Date.now();
  await act();
  const timedOut = await Promise.race([
    visibleSignal.then(() => false),
    page.waitForTimeout(VISIBLE_TIMEOUT_MILLIS).then(() => true),
  ]);
  const base = {
    sender: context.sender.sender,
    plannedLook: context.sender.look,
    pass: context.pass,
    mode: context.mode,
    conversationId,
    repeat: context.repeat,
  };
  if (timedOut) {
    await page.screenshot({ path: `${context.shotsFolder}/never-${conversationId}.png` });
    const probe = await page.evaluate(() =>
      (
        window as unknown as { mailbridgeBench: { result: () => ProbeResult | null } }
      ).mailbridgeBench.result(),
    );
    return {
      ...base,
      messageId: probe?.messageId ?? null,
      visible: false,
      openMillis: null,
      screenshotLagMillis: null,
      changedPixels: null,
      changedPixelsPane: null,
      heightChanges: 0,
      shiftScore: 0,
      probe,
    };
  }
  const visibleSeenAt = Date.now();
  const fetchedAtOpen = (readerRequests.get(page) ?? []).some(
    (sentAt) => sentAt >= askedAt && sentAt <= visibleSeenAt,
  );
  const firstRegions = (await page.evaluate(() =>
    (
      window as unknown as { mailbridgeBench: { regions: () => unknown } }
    ).mailbridgeBench.regions(),
  )) as Regions | null;
  const pane = firstRegions?.pane ?? { x: 0, y: 0, width: VIEWPORT.width, height: VIEWPORT.height };
  const clip: Box = {
    x: pane.x,
    y: pane.y,
    width: pane.width,
    height: Math.min(pane.height, VIEWPORT.height - pane.y),
  };
  const first = await capture(cdp, clip);
  const screenshotLagMillis = Date.now() - visibleSeenAt;
  const remaining = watchMillis - (Date.now() - visibleSeenAt);
  if (remaining > 0) await page.waitForTimeout(remaining);
  const second = await capture(cdp, clip);
  await page.waitForTimeout(ANIMATION_CHECK_MILLIS);
  const third = await capture(cdp, clip);
  const settledRegions = (await page.evaluate(() =>
    (
      window as unknown as { mailbridgeBench: { regions: () => unknown } }
    ).mailbridgeBench.regions(),
  )) as Regions | null;
  const probe = await page.evaluate(() =>
    (
      window as unknown as { mailbridgeBench: { result: () => ProbeResult | null } }
    ).mailbridgeBench.result(),
  );
  const stillMoving = await countChanged(page, second, third, relative(clip, clip), []);
  const holes = [
    ...(settledRegions?.moving ?? []).map((box) => relative(box, clip)),
    ...(stillMoving.area === null ? [] : [grow(stillMoving.area, ANIMATION_MARGIN)]),
  ];
  const bodyBox = settledRegions?.body ?? firstRegions?.body ?? null;
  const bodyRegion = bodyBox === null ? relative(clip, clip) : relative(bodyBox, clip);
  const changed = await countChanged(page, first, second, bodyRegion, holes);
  const pictureHoles = (settledRegions?.pictures ?? []).map((box) => relative(box, clip));
  const textOnly = await countChanged(page, first, second, bodyRegion, [...holes, ...pictureHoles]);
  const changedPixels = changed.body;
  const changedPixelsPane = changed.pane;
  const messageId = probe?.messageId ?? null;
  if (messageId !== null && changedPixels > CHANGED_PIXELS) {
    const shot = `${context.shotsFolder}/${messageId}-${context.mode}`;
    NodeFs.writeFileSync(`${shot}-first.png`, Buffer.from(first, "base64"));
    NodeFs.writeFileSync(`${shot}-settled.png`, Buffer.from(second, "base64"));
  }
  if (messageId !== null) {
    await saveThumbnail(cdp, clip, `${context.shotsFolder}/${messageId}-${context.mode}.jpg`);
  }
  const heights = probe?.frameHeights ?? [];
  const heightChanges = heights.filter((entry) => entry.at > 0).length;
  const shiftScore = (probe?.shifts ?? []).reduce((total, shift) => total + shift.value, 0);
  return {
    ...base,
    messageId,
    visible: true,
    openMillis:
      probe?.askAt !== null && probe?.visibleAt !== null && probe !== null
        ? (probe.visibleAt ?? 0) - (probe.askAt ?? 0)
        : Date.now() - askedAt,
    screenshotLagMillis,
    changedPixels,
    changedPixelsPane,
    changedArea: changed.area,
    textPixels: textOnly.body,
    picturePixels: Math.max(0, changed.body - textOnly.body),
    watchMillis,
    heightChanges,
    shiftScore,
    probe,
    fetchedAtOpen,
  };
}

async function openApp(browser: Browser, appUrl: string, colorScheme: "dark" | "light") {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    colorScheme,
  });
  const page = await context.newPage();
  await page.addInitScript(installProbe);
  const fontIndex = process.argv.indexOf("--font");
  if (fontIndex !== -1) {
    await page.addInitScript(
      (font) => {
        localStorage.setItem("mailbridge:ui:interface.font", JSON.stringify(font));
      },
      process.argv[fontIndex + 1] ?? "hanken",
    );
  }
  if (process.argv.includes("--console")) {
    page.on("console", (message) => console.log(`    page: ${message.text().slice(0, 160)}`));
  }
  const requests: Array<number> = [];
  readerRequests.set(page, requests);
  page.on("websocket", (socket) => {
    socket.on("framesent", (frame) => {
      const payload = typeof frame.payload === "string" ? frame.payload : "";
      if (/"messages\.(detail|conversation)"/.test(payload)) requests.push(Date.now());
    });
  });
  await page.exposeFunction("benchVisible", () => {
    (page as unknown as { benchSignal?: () => void }).benchSignal?.();
  });
  await page.goto(appUrl);
  await page.waitForSelector("[data-conversation-row]", { timeout: 60_000 });
  await page.waitForTimeout(1_500);
  const cdp = await context.newCDPSession(page);
  return { context, page, cdp };
}

function rowCenter(page: Page, conversationId: string) {
  return page.$eval(
    `[data-list-pane] [data-conversation-row][data-conversation-id="${conversationId}"]`,
    (element) => {
      element.scrollIntoView({ block: "center" });
      const box = element.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    },
  );
}

interface Pair {
  readonly first: string;
  readonly second: string | null;
}

/** The first two neighbouring rows the owner has already read, or a lone read first row. */
function readPair(rows: ReadonlyArray<{ id: string; unread: boolean }>): Pair | null {
  for (let index = 0; index + 1 < rows.length; index += 1) {
    const here = rows[index];
    const next = rows[index + 1];
    if (here !== undefined && next !== undefined && !here.unread && !next.unread) {
      return { first: here.id, second: next.id };
    }
  }
  const only = rows[0];
  if (only !== undefined && !only.unread && rows.length === 1)
    return { first: only.id, second: null };
  return null;
}

async function runPass(
  browser: Browser,
  appUrl: string,
  senders: ReadonlyArray<SampledSender>,
  pass: "A" | "B",
  output: number,
  shotsFolder: string,
  stopFile: string,
  colorScheme: "dark" | "light",
) {
  const { context, page, cdp } = await openApp(browser, appUrl, colorScheme);
  const seen = new Set<string>();
  const write = (measurement: Measurement) => {
    NodeFs.writeSync(output, `${JSON.stringify(measurement)}\n`);
    const status = measurement.visible
      ? `${measurement.openMillis?.toFixed(0)}ms ${measurement.changedPixels}px h${measurement.heightChanges}`
      : "never visible";
    console.log(
      `  ${pass} ${measurement.mode.padEnd(9)} ${measurement.plannedLook.padEnd(8)} ${status}`,
    );
  };
  try {
    for (const sender of senders) {
      if (NodeFs.existsSync(stopFile)) break;
      const rows = await search(page, sender.sender);
      const pair = readPair(rows);
      if (pair === null) continue;
      const opening = pass === "A" ? pair.first : (pair.second ?? null);
      const neighbour = pass === "A" ? pair.second : pair.first;
      if (opening === null) continue;
      const center = await rowCenter(page, opening);
      const cold = await measureOpen(
        page,
        cdp,
        opening,
        async () => {
          await page.mouse.click(center.x, center.y);
        },
        { sender, pass, mode: "cold", shotsFolder, repeat: seen.has(opening) },
      );
      seen.add(opening);
      write(cold);
      if (neighbour === null) continue;
      const key = pass === "A" ? "j" : "k";
      const next = await measureOpen(
        page,
        cdp,
        neighbour,
        async () => {
          await page.keyboard.press(key);
        },
        { sender, pass, mode: "neighbour", shotsFolder, repeat: seen.has(neighbour) },
      );
      seen.add(neighbour);
      write(next);
    }
  } finally {
    await context.close();
  }
}

interface ListRow {
  readonly id: string;
  readonly unread: boolean;
  readonly inView: boolean;
}

async function listRows(page: Page): Promise<ReadonlyArray<ListRow>> {
  return page.evaluate(() => {
    const pane = document.querySelector("[data-list-pane]")?.getBoundingClientRect();
    return [...document.querySelectorAll("[data-list-pane] [data-conversation-row]")]
      .map((element) => {
        const box = element.getBoundingClientRect();
        return {
          id: element.getAttribute("data-conversation-id") ?? "",
          unread: element.hasAttribute("data-unread"),
          inView: pane !== undefined && box.top >= pane.top + 60 && box.bottom <= pane.bottom,
          top: box.top,
        };
      })
      .toSorted((left, right) => left.top - right.top)
      .map(({ id, unread, inView }) => ({ id, unread, inView }));
  });
}

async function openRowId(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document
        .querySelector("[data-list-pane] [data-conversation-row][data-open]")
        ?.getAttribute("data-conversation-id") ?? null,
  );
}

async function scrollList(page: Page, by: number) {
  await page.evaluate((distance) => {
    for (const element of document.querySelectorAll("[data-list-pane] *")) {
      if (element.scrollHeight > element.clientHeight + 10) element.scrollTop += distance;
    }
  }, by);
}

/**
 * The speed protocol. Warmed: read rows in view in the real inbox, clicked once they have had a
 * moment to warm, never a prepared neighbour. Neighbour: J from there. Never seen: a sender
 * searched for and the first read result clicked the moment it appears.
 */
async function runSpeed(
  browser: Browser,
  appUrl: string,
  senders: ReadonlyArray<SampledSender>,
  output: number,
  shotsFolder: string,
  stopFile: string,
  counts: { readonly warmed: number; readonly neverSeen: number },
) {
  const { context, page, cdp } = await openApp(browser, appUrl, "dark");
  const measured = new Set<string>();
  const write = (measurement: Measurement) => {
    NodeFs.writeSync(output, `${JSON.stringify(measurement)}\n`);
    measured.add(measurement.conversationId);
    const status = measurement.visible
      ? `${measurement.openMillis?.toFixed(0)}ms text ${measurement.textPixels}px pictures ${measurement.picturePixels}px h${measurement.heightChanges}`
      : "never visible";
    console.log(`  ${measurement.mode.padEnd(9)} ${status}`);
  };
  const sender = { sender: "inbox", look: "unknown" };
  try {
    await page.waitForTimeout(1_500);
    for (const entry of senders.slice(0, counts.neverSeen)) {
      if (NodeFs.existsSync(stopFile)) break;
      const before = JSON.stringify((await listRows(page)).map((row) => row.id));
      const field = page.locator("[data-search-field]");
      if ((await field.count()) === 0) await page.keyboard.press("/");
      await field.fill(entry.sender);
      let rows: ReadonlyArray<ListRow> = [];
      for (let attempt = 0; attempt < 100; attempt += 1) {
        rows = await listRows(page);
        const loading = await page.$("[data-list-loading]");
        if (
          loading === null &&
          rows.length > 0 &&
          JSON.stringify(rows.map((row) => row.id)) !== before
        )
          break;
        await page.waitForTimeout(20);
      }
      const target = rows.find((row) => !row.unread && !measured.has(row.id));
      if (target === undefined) continue;
      const center = await rowCenter(page, target.id);
      const neverSeen = await measureOpen(
        page,
        cdp,
        target.id,
        async () => {
          await page.mouse.click(center.x, center.y);
        },
        { sender: entry, pass: "B", mode: "neverSeen", shotsFolder, repeat: false },
      );
      write(neverSeen);
    }
    const searchField = page.locator("[data-search-field]");
    if ((await searchField.count()) > 0) {
      await searchField.fill("");
      await page.keyboard.press("Escape");
    }
    await page.waitForTimeout(4_000);
    let warmedDone = 0;
    let scrolls = 0;
    while (warmedDone < counts.warmed && scrolls < 60 && !NodeFs.existsSync(stopFile)) {
      const rows = await listRows(page);
      const open = await openRowId(page);
      const openIndex = rows.findIndex((row) => row.id === open);
      const candidate = rows.find(
        (row, index) =>
          row.inView &&
          !row.unread &&
          !measured.has(row.id) &&
          (openIndex === -1 || index >= openIndex + 2 || index <= openIndex - 2),
      );
      if (candidate === undefined) {
        await scrollList(page, 400);
        scrolls += 1;
        await page.waitForTimeout(2_500);
        continue;
      }
      const center = await rowCenter(page, candidate.id);
      const warmed = await measureOpen(
        page,
        cdp,
        candidate.id,
        async () => {
          await page.mouse.click(center.x, center.y);
        },
        { sender, pass: "A", mode: "warmed", shotsFolder, repeat: false },
      );
      write(warmed);
      warmedDone += 1;
      const after = await listRows(page);
      const index = after.findIndex((row) => row.id === candidate.id);
      const next = after[index + 1];
      if (next !== undefined && !next.unread && !measured.has(next.id)) {
        const neighbour = await measureOpen(
          page,
          cdp,
          next.id,
          async () => {
            await page.keyboard.press("j");
          },
          { sender, pass: "A", mode: "neighbour", shotsFolder, repeat: false },
        );
        write(neighbour);
      }
      await page.waitForTimeout(1_200);
    }
    const kake = { sender: "onboarding@welcome.kake.co", look: "designed" };
    await page.keyboard.press("/");
    await page.locator("[data-search-field]").fill(kake.sender);
    await page.waitForTimeout(3_000);
    const kakeRows = (await listRows(page)).filter((row) => !row.unread);
    const kakeFirst = kakeRows[0];
    const kakeSecond = kakeRows[1];
    if (kakeFirst !== undefined) {
      const center = await rowCenter(page, kakeFirst.id);
      write(
        await measureOpen(
          page,
          cdp,
          kakeFirst.id,
          async () => {
            await page.mouse.click(center.x, center.y);
          },
          { sender: kake, pass: "A", mode: "warmed", shotsFolder, repeat: false },
        ),
      );
      if (kakeSecond !== undefined) {
        await page.waitForTimeout(1_500);
        write(
          await measureOpen(
            page,
            cdp,
            kakeSecond.id,
            async () => {
              await page.keyboard.press("j");
            },
            { sender: kake, pass: "A", mode: "neighbour", shotsFolder, repeat: false },
          ),
        );
      }
    }
  } finally {
    await context.close();
  }
}

async function main() {
  const options = readOptions();
  const runFolder = `${BENCH_ROOT}/runs/${options.label}`;
  const shotsFolder = `${runFolder}/shots`;
  const stopFile = `${runFolder}/STOP`;
  NodeFs.rmSync(stopFile, { force: true });
  NodeFs.mkdirSync(shotsFolder, { recursive: true });
  const sample = JSON.parse(NodeFs.readFileSync(options.sampleFile, "utf8")) as {
    readonly senders: ReadonlyArray<SampledSender>;
  };
  const senders = sample.senders
    .filter((entry) => options.onlySender === null || entry.sender === options.onlySender)
    .slice(0, options.limit);
  const services = await startServices(`${BENCH_ROOT}/builds/${options.build}`);
  let output: number | null = null;
  try {
    output = NodeFs.openSync(`${runFolder}/results.jsonl`, "a");
    if (process.argv.includes("--speed")) {
      watchMillis = SPEED_WATCH_MILLIS;
      const browser = await chromium.launch({
        executablePath: HEADLESS_SHELL,
        headless: true,
        args: ["--blink-settings=preferredColorScheme=0"],
      });
      try {
        await runSpeed(browser, services.appUrl, senders, output, shotsFolder, stopFile, {
          warmed: Number(process.argv[process.argv.indexOf("--warmed") + 1] ?? "40") || 40,
          neverSeen: options.limit,
        });
      } finally {
        await browser.close();
      }
      return;
    }
    for (let start = 0; start < senders.length; start += options.batch) {
      if (NodeFs.existsSync(stopFile)) {
        console.log("Stopping: asked to stop.");
        break;
      }
      const free = freeMemoryShare();
      if (free < MIN_FREE_MEMORY) {
        console.log(`Stopping: only ${(free * 100).toFixed(0)}% of memory is free.`);
        break;
      }
      const batch = senders.slice(start, start + options.batch);
      console.log(
        `Batch ${start / options.batch + 1}: senders ${start + 1} to ${start + batch.length}`,
      );
      for (const pass of ["A", "B"] as const) {
        const browser = await chromium.launch({
          executablePath: HEADLESS_SHELL,
          headless: true,
          args: [`--blink-settings=preferredColorScheme=${options.colorScheme === "dark" ? 0 : 1}`],
        });
        try {
          await runPass(
            browser,
            services.appUrl,
            batch,
            pass,
            output,
            shotsFolder,
            stopFile,
            options.colorScheme,
          );
        } catch (error) {
          console.log(`  pass ${pass} failed: ${String(error).slice(0, 200)}`);
        } finally {
          await browser.close();
        }
      }
    }
  } finally {
    if (output !== null) NodeFs.closeSync(output);
    await services.stop();
  }
}

if (import.meta.main) await main();
