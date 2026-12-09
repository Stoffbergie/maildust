// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalTimers:off globalDate:off -- Drives the built app in headless Chromium to guard held-key navigation and server idle CPU.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import { chromium } from "playwright-core";

import { roundMetric, type MetricCheck, type MetricSample, type SuiteOutput } from "./types.ts";

const START_TIMEOUT_MILLIS = 20_000;
const IDLE_WINDOW_MILLIS = 2_000;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate a loopback port.")));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

async function waitForHttpOk(url: string, deadline: number): Promise<void> {
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function findInDirectory(root: string, filename: string): string | null {
  if (!NodeFs.existsSync(root)) return null;
  for (const entry of NodeFs.readdirSync(root, { withFileTypes: true })) {
    const full = NodePath.join(root, entry.name);
    if (entry.isFile() && entry.name === filename) return full;
    if (entry.isDirectory()) {
      const nested = findInDirectory(full, filename);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function findChromeBinary(): string {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv !== undefined && fromEnv !== "" && NodeFs.existsSync(fromEnv)) return fromEnv;

  const playwrightPath = chromium.executablePath();
  if (NodeFs.existsSync(playwrightPath)) return playwrightPath;

  for (const cacheDir of [
    NodePath.join(NodeOs.homedir(), ".cache/ms-playwright"),
    NodePath.join(NodeOs.homedir(), "Library/Caches/ms-playwright"),
    NodePath.join(NodeOs.homedir(), ".t3/tools/chrome-headless-shell"),
  ]) {
    const found = findInDirectory(cacheDir, "chrome-headless-shell");
    if (found !== null) return found;
  }

  for (const systemPath of [
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]) {
    if (NodeFs.existsSync(systemPath)) return systemPath;
  }

  throw new Error(
    "No headless Chromium binary found. Set CHROME_PATH or run: pnpm --filter @maildust/scripts exec playwright-core install chromium-headless-shell",
  );
}

function processCpuMillis(pid: number): number | null {
  if (process.platform === "linux") {
    try {
      const stat = NodeFs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const closeParen = stat.lastIndexOf(")");
      if (closeParen === -1) return null;
      const fields = stat.slice(closeParen + 2).split(" ");
      const utime = Number(fields[11] ?? 0);
      const stime = Number(fields[12] ?? 0);
      return ((utime + stime) / 100) * 1000;
    } catch {
      return null;
    }
  }
  const result = NodeChildProcess.spawnSync("ps", ["-p", String(pid), "-o", "time="], {
    encoding: "utf8",
  });
  if (result.status !== 0) return null;
  const match = /(\d+):(\d+(?:\.\d+)?)/.exec(result.stdout.trim());
  if (match === null) return null;
  return (Number(match[1]) * 60 + Number(match[2])) * 1000;
}

function stopGroup(child: NodeChildProcess.ChildProcess | undefined): void {
  const pid = child?.pid;
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {}
}

interface HoldMetrics {
  readonly frames: number;
  readonly p95RafMs: number;
  readonly maxRafMs: number;
  readonly framesOver100ms: number;
  readonly iframesDuringHold: number;
  readonly domParsesDuringHold: number;
  readonly wsSendsDuringHold: number;
  readonly markReadDuringHold: number;
  readonly startOpenId: string | null;
  readonly midHighlightId: string | null;
  readonly beforeKeyUpId: string | null;
  readonly finalOpenId: string | null;
  readonly shownMatchesRow: boolean;
}

interface CdpClient {
  readonly send: (
    method: string,
    params?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  readonly close: () => void;
}

async function connectCdp(chrome: NodeChildProcess.ChildProcess): Promise<CdpClient> {
  const wsUrl = await new Promise<string>((resolve, reject) => {
    let buffer = "";
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffer);
      if (match?.[1] !== undefined) resolve(match[1]);
    };
    chrome.stderr?.on("data", onData);
    chrome.stdout?.on("data", onData);
    chrome.once("exit", (code) => reject(new Error(`Headless Chrome exited (${code})`)));
  });

  const listUrl = wsUrl
    .replace("ws://", "http://")
    .replace(/\/devtools\/browser\/.*/, "/json/list");
  const targets = (await (await fetch(listUrl)).json()) as ReadonlyArray<{
    readonly type: string;
    readonly webSocketDebuggerUrl: string;
  }>;
  const pageTarget = targets.find((target) => target.type === "page");
  if (pageTarget === undefined) throw new Error("No page target found in headless Chrome.");

  const socket = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("CDP WebSocket failed")), {
      once: true,
    });
  });

  let nextId = 1;
  const pending = new Map<
    number,
    {
      readonly resolve: (value: Record<string, unknown>) => void;
      readonly reject: (error: Error) => void;
    }
  >();

  socket.addEventListener("message", (event) => {
    const payload = JSON.parse(String(event.data)) as {
      readonly id?: number;
      readonly result?: Record<string, unknown>;
      readonly error?: { readonly message: string };
    };
    if (payload.id === undefined) return;
    const entry = pending.get(payload.id);
    if (entry === undefined) return;
    pending.delete(payload.id);
    if (payload.error !== undefined) entry.reject(new Error(payload.error.message));
    else entry.resolve(payload.result ?? {});
  });

  return {
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId;
        nextId += 1;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      }),
    close: () => socket.close(),
  };
}

async function evaluate<T>(cdp: CdpClient, expression: string): Promise<T> {
  const response = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  const result = response.result as { readonly value?: T } | undefined;
  return result?.value as T;
}

async function waitForDom(cdp: CdpClient, predicate: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const matched = await evaluate<boolean>(cdp, `Boolean(${predicate})`);
    if (matched) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for DOM predicate: ${predicate}`);
}

async function runHoldPass(
  cdp: CdpClient,
  repeats: number,
  intervalMs: number,
): Promise<HoldMetrics> {
  const startOpenId = await evaluate<string | null>(
    cdp,
    `document.querySelector('[data-conversation-row][data-open]')?.getAttribute('data-conversation-id') ?? null`,
  );

  await evaluate<void>(
    cdp,
    `(() => {
      window.__perf.rafGaps = [];
      window.__perf.domParses = 0;
      window.__perf.iframeCreates = 0;
      window.__perf.wsSends = 0;
      window.__perf.markRead = 0;
      window.__perf.lastRaf = performance.now();
      window.__perf.active = true;
    })()`,
  );

  let midHighlightId: string | null = null;
  const midStep = Math.floor(repeats / 2);
  for (let index = 0; index < repeats; index += 1) {
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "ArrowDown",
      code: "ArrowDown",
      windowsVirtualKeyCode: 40,
      nativeVirtualKeyCode: 125,
      autoRepeat: index > 0,
    });
    if (index === midStep) {
      midHighlightId = await evaluate<string | null>(
        cdp,
        `document.querySelector('[data-conversation-row][data-open]')?.getAttribute('data-conversation-id') ?? null`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  const during = await evaluate<{
    readonly beforeKeyUpId: string | null;
    readonly iframesDuringHold: number;
    readonly domParsesDuringHold: number;
    readonly wsSendsDuringHold: number;
    readonly markReadDuringHold: number;
    readonly rafGaps: ReadonlyArray<number>;
  }>(
    cdp,
    `(() => {
      window.__perf.active = false;
      return {
        beforeKeyUpId: document.querySelector('[data-conversation-row][data-open]')?.getAttribute('data-conversation-id') ?? null,
        iframesDuringHold: window.__perf.iframeCreates,
        domParsesDuringHold: window.__perf.domParses,
        wsSendsDuringHold: window.__perf.wsSends,
        markReadDuringHold: window.__perf.markRead,
        rafGaps: window.__perf.rafGaps.slice(),
      };
    })()`,
  );

  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "ArrowDown",
    code: "ArrowDown",
    windowsVirtualKeyCode: 40,
    nativeVirtualKeyCode: 125,
  });
  await new Promise((resolve) => setTimeout(resolve, 450));

  const settled = await evaluate<{
    readonly finalOpenId: string | null;
    readonly shownMatchesRow: boolean;
  }>(
    cdp,
    `(() => {
      const openRow = document.querySelector('[data-conversation-row][data-open]');
      const finalOpenId = openRow?.getAttribute('data-conversation-id') ?? null;
      const rowSubject = openRow?.querySelector('p')?.textContent?.trim() ?? '';
      const shownLayer = document.querySelector('[data-reader-scroll][data-role="shown"]');
      const shownHeading = shownLayer?.querySelector('h1, h2, [data-subject]')?.textContent?.trim() ?? '';
      return {
        finalOpenId,
        shownMatchesRow: rowSubject !== '' && shownHeading !== '' && (shownHeading.includes(rowSubject) || rowSubject.includes(shownHeading)),
      };
    })()`,
  );

  const sortedGaps = [...during.rafGaps].sort((left, right) => left - right);
  const p95Index = Math.min(sortedGaps.length - 1, Math.floor(sortedGaps.length * 0.95));

  return {
    frames: sortedGaps.length,
    p95RafMs: sortedGaps.length === 0 ? 0 : (sortedGaps[p95Index] ?? 0),
    maxRafMs: sortedGaps.length === 0 ? 0 : (sortedGaps[sortedGaps.length - 1] ?? 0),
    framesOver100ms: sortedGaps.filter((gap) => gap > 100).length,
    iframesDuringHold: during.iframesDuringHold,
    domParsesDuringHold: during.domParsesDuringHold,
    wsSendsDuringHold: during.wsSendsDuringHold,
    markReadDuringHold: during.markReadDuringHold,
    startOpenId,
    midHighlightId,
    beforeKeyUpId: during.beforeKeyUpId,
    finalOpenId: settled.finalOpenId,
    shownMatchesRow: settled.shownMatchesRow,
  };
}

/** Runs end-to-end held-ArrowDown navigation and server idle CPU checks against the built fake stack. */
export async function runNavSuite(repoRoot: string): Promise<SuiteOutput> {
  const startedAt = performance.now();
  const serverEntry = NodePath.join(repoRoot, "apps/server/dist/bin.mjs");
  const webDist = NodePath.join(repoRoot, "apps/web/dist");
  if (!NodeFs.existsSync(serverEntry) || !NodeFs.existsSync(webDist)) {
    throw new Error('Built server/web outputs not found. Run "pnpm build" first.');
  }

  const chromeBin = findChromeBinary();
  const tempHome = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "maildust-perf-nav-"));
  const serverPort = await freePort();
  const webPort = await freePort();
  const token = NodeCrypto.randomBytes(24).toString("base64url");

  let serverProc: NodeChildProcess.ChildProcess | undefined;
  let webProc: NodeChildProcess.ChildProcess | undefined;
  let chromeProc: NodeChildProcess.ChildProcess | undefined;
  let cdp: CdpClient | undefined;

  try {
    serverProc = NodeChildProcess.spawn(process.execPath, [serverEntry], {
      cwd: repoRoot,
      env: {
        ...process.env,
        HOME: tempHome,
        MAILDUST_PORT: String(serverPort),
        MAILDUST_TOKEN: token,
        MAILDUST_MODE: "fake",
        MAILDUST_FAKE_ARRIVAL_SECONDS: "0",
      },
      stdio: "ignore",
      detached: true,
    });

    webProc = NodeChildProcess.spawn(
      "pnpm",
      ["exec", "vp", "preview", "--outDir", webDist, "--port", String(webPort), "--strictPort"],
      {
        cwd: NodePath.join(repoRoot, "apps/web"),
        env: {
          ...process.env,
          MAILDUST_PORT: String(serverPort),
          PORT: String(webPort),
        },
        stdio: "ignore",
        detached: true,
      },
    );

    const deadline = Date.now() + START_TIMEOUT_MILLIS;
    await waitForHttpOk(`http://127.0.0.1:${serverPort}/health`, deadline);
    await waitForHttpOk(`http://localhost:${webPort}/`, deadline);

    chromeProc = NodeChildProcess.spawn(
      chromeBin,
      [
        "--remote-debugging-port=0",
        "--no-sandbox",
        "--disable-gpu",
        "--headless=new",
        "about:blank",
      ],
      { stdio: ["ignore", "pipe", "pipe"], detached: true },
    );

    cdp = await connectCdp(chromeProc);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await cdp.send("Page.navigate", { url: `http://localhost:${webPort}/#token=${token}` });

    await waitForDom(
      cdp,
      `document.querySelector('[data-conversation-row]') || [...document.querySelectorAll('[data-gate] button')].some(b => /keep|everything/i.test(b.textContent || ''))`,
    );
    await evaluate<void>(
      cdp,
      `(() => {
        const keep = [...document.querySelectorAll('[data-gate] button')].find(b => /keep|everything/i.test(b.textContent || ''));
        if (keep) keep.click();
      })()`,
    );
    await waitForDom(
      cdp,
      `!document.querySelector('[data-gate]') && document.querySelectorAll('[data-conversation-row]').length >= 10 && document.querySelector('[data-reader-scroll][data-role="shown"]')`,
    );
    await new Promise((resolve) => setTimeout(resolve, 400));

    await evaluate<void>(
      cdp,
      `(() => {
        window.__perf = {
          rafGaps: [],
          lastRaf: performance.now(),
          active: false,
          domParses: 0,
          iframeCreates: 0,
          wsSends: 0,
          markRead: 0,
        };
        const origParse = DOMParser.prototype.parseFromString;
        DOMParser.prototype.parseFromString = function(...args) {
          if (window.__perf.active) window.__perf.domParses++;
          return origParse.apply(this, args);
        };
        const origCreate = Document.prototype.createElement;
        Document.prototype.createElement = function(tag, ...rest) {
          if (window.__perf.active && String(tag).toLowerCase() === 'iframe') window.__perf.iframeCreates++;
          return origCreate.call(this, tag, ...rest);
        };
        const origSend = WebSocket.prototype.send;
        WebSocket.prototype.send = function(data, ...rest) {
          if (window.__perf.active) {
            window.__perf.wsSends++;
            if (typeof data === 'string' && data.includes('"messages.act"')) window.__perf.markRead++;
          }
          return origSend.call(this, data, ...rest);
        };
        function tick(now) {
          if (window.__perf.active) window.__perf.rafGaps.push(now - window.__perf.lastRaf);
          window.__perf.lastRaf = now;
          requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      })()`,
    );

    const fastHold = await runHoldPass(cdp, 35, 33);

    const beforeTapId = fastHold.finalOpenId;
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "ArrowUp",
      code: "ArrowUp",
      windowsVirtualKeyCode: 38,
      nativeVirtualKeyCode: 126,
      autoRepeat: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const afterTapId = await evaluate<string | null>(
      cdp,
      `document.querySelector('[data-conversation-row][data-open]')?.getAttribute('data-conversation-id') ?? null`,
    );
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "ArrowUp",
      code: "ArrowUp",
      windowsVirtualKeyCode: 38,
      nativeVirtualKeyCode: 126,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));

    const slowHold = await runHoldPass(cdp, 12, 120);

    await new Promise((resolve) => setTimeout(resolve, 300));
    const cpuBefore = serverProc.pid === undefined ? null : processCpuMillis(serverProc.pid);
    await new Promise((resolve) => setTimeout(resolve, IDLE_WINDOW_MILLIS));
    const cpuAfter = serverProc.pid === undefined ? null : processCpuMillis(serverProc.pid);
    const serverIdleCpuMs =
      cpuBefore !== null && cpuAfter !== null ? Math.max(0, cpuAfter - cpuBefore) : 0;

    const samples: ReadonlyArray<MetricSample> = [
      {
        id: "nav.hold33Iframes",
        group: "nav",
        value: roundMetric(fastHold.iframesDuringHold, "count"),
        unit: "count",
      },
      {
        id: "nav.hold33DomParses",
        group: "nav",
        value: roundMetric(fastHold.domParsesDuringHold, "count"),
        unit: "count",
      },
      {
        id: "nav.hold33MarkRead",
        group: "nav",
        value: roundMetric(fastHold.markReadDuringHold, "count"),
        unit: "count",
      },
      {
        id: "nav.hold33WsSends",
        group: "nav",
        value: roundMetric(fastHold.wsSendsDuringHold, "count"),
        unit: "count",
      },
      {
        id: "nav.hold33P95RafMs",
        group: "nav",
        value: roundMetric(fastHold.p95RafMs, "ms"),
        unit: "ms",
      },
      {
        id: "nav.hold33FramesOver100Ms",
        group: "nav",
        value: roundMetric(fastHold.framesOver100ms, "count"),
        unit: "count",
      },
      {
        id: "nav.hold120Iframes",
        group: "nav",
        value: roundMetric(slowHold.iframesDuringHold, "count"),
        unit: "count",
      },
      {
        id: "nav.hold120MarkRead",
        group: "nav",
        value: roundMetric(slowHold.markReadDuringHold, "count"),
        unit: "count",
      },
      {
        id: "nav.serverIdleCpu2sMs",
        group: "nav",
        value: roundMetric(serverIdleCpuMs, "ms"),
        unit: "ms",
      },
    ];

    const highlightMovedDuringHold =
      fastHold.startOpenId !== null &&
      fastHold.midHighlightId !== null &&
      fastHold.beforeKeyUpId !== null &&
      fastHold.startOpenId !== fastHold.midHighlightId &&
      fastHold.midHighlightId !== fastHold.beforeKeyUpId;

    const singleTapImmediate =
      beforeTapId !== null && afterTapId !== null && beforeTapId !== afterTapId;

    const checks: ReadonlyArray<MetricCheck> = [
      {
        id: "nav.highlightTracksHold",
        group: "nav",
        passed: highlightMovedDuringHold,
        detail: highlightMovedDuringHold
          ? `Highlight tracked cleanly (${fastHold.startOpenId} -> ${fastHold.midHighlightId} -> ${fastHold.beforeKeyUpId})`
          : `Highlight did not move during hold (${fastHold.startOpenId} -> ${fastHold.midHighlightId} -> ${fastHold.beforeKeyUpId})`,
      },
      {
        id: "nav.readerMatchesLandedRow",
        group: "nav",
        passed: fastHold.shownMatchesRow && slowHold.shownMatchesRow,
        detail:
          fastHold.shownMatchesRow && slowHold.shownMatchesRow
            ? "Reader opened and matched landed conversation after keyup"
            : `Reader mismatch after keyup (fast=${fastHold.shownMatchesRow}, slow=${slowHold.shownMatchesRow})`,
      },
      {
        id: "nav.singleTapImmediate",
        group: "nav",
        passed: singleTapImmediate,
        detail: singleTapImmediate
          ? `Single-tap ArrowUp opened immediately (${beforeTapId} -> ${afterTapId})`
          : `Single-tap ArrowUp did not move immediately (${beforeTapId} -> ${afterTapId})`,
      },
    ];

    return {
      samples,
      checks,
      durationMs: performance.now() - startedAt,
    };
  } finally {
    cdp?.close();
    stopGroup(chromeProc);
    stopGroup(webProc);
    stopGroup(serverProc);
    NodeFs.rmSync(tempHome, { recursive: true, force: true });
  }
}
