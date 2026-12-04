// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A development script that reports to its terminal.
import * as NodeFs from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOs from "node:os";

import { chromium, type Page } from "playwright-core";

/**
 * Runs the theme pass on made-up messages in a headless browser, straight from its source, and
 * checks what each case is about; with `--time`, measures the pass on hostile messages instead.
 * `--source <file>` runs another version of the pass, to compare.
 *
 *   node scripts/html-bench/themePass.ts [--time] [--source <file>] [name filter]
 */

const HEADLESS_SHELL = `${NodeOs.homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const DEFAULT_SOURCE = `${import.meta.dirname}/../../apps/web/src/components/reader/themeAdaptation.ts`;
const TIMED_RUNS = 5;

type Scheme = "dark" | "light";

const PALETTES = {
  dark: {
    ground: "#0a0a0a",
    raised: ["#171717", "#1c1c1c"],
    hairline: "#222222",
    text: "#d4d4d4",
    strong: "#eeeeee",
    soft: "#a3a3a3",
    quiet: "#8f8f8f",
    fontFamily: "sans-serif",
    isDark: true,
  },
  light: {
    ground: "#fcfcfc",
    raised: ["#efefef", "#efefef"],
    hairline: "#dcdcdc",
    text: "#2b2b2b",
    strong: "#171717",
    soft: "#525252",
    quiet: "#5f5f5f",
    fontFamily: "sans-serif",
    isDark: false,
  },
} as const;

interface Case {
  readonly name: string;
  readonly html: string;
  readonly scheme?: Scheme;
  readonly keepPanels?: boolean;
  /** Runs in the frame after the pass; returns what is logged and whether the case holds. */
  readonly check: (document: Document) => { readonly holds: boolean; readonly seen: unknown };
}

/** A black shape on a clear background, as a small PNG. */
const DARK_LOGO =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAYAAADwdn+XAAAAJklEQVR4nGNgGAWjYBSMglEwCkbBKBgFo2AUDAgAAAj4AAFGGkYmAAAAAElFTkSuQmCC";

function frameSource(html: string, scheme: Scheme): string {
  return `<!doctype html><html><head><style>:root{color-scheme:${scheme}}html{margin:0;padding:0;background:transparent;overflow:hidden}body{margin:0;padding:0;background:transparent;display:flow-root;font:15px/25px sans-serif;color:#1d1d1f}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>${html}</body></html>`;
}

/** Helpers the checks use inside the frame, written out with each check. */
const HELPERS = `
const rgb = (value) => { const m = /rgba?\\(([^)]+)\\)/.exec(value); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
const channel = (v) => { const u = v / 255; return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4; };
const lum = (c) => 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const blend = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
const ground = () => matchMedia("(prefers-color-scheme: dark)").matches ? [10, 10, 10, 1] : [252, 252, 252, 1];
const behind = (element) => {
  const view = element.ownerDocument.defaultView;
  for (let node = element; node; node = node.parentElement) {
    const color = rgb(view.getComputedStyle(node).backgroundColor);
    if (color && color[3] > 0) return color[3] >= 1 ? color : blend(color, ground());
  }
  return ground();
};
const textContrast = (selector) => {
  const element = document.querySelector(selector);
  const back = behind(element);
  const color = blend(rgb(getComputedStyle(element).color), back);
  return Math.round(ratio(color, back) * 100) / 100;
};
const getComputedStyle = (element) => element.ownerDocument.defaultView.getComputedStyle(element);
`;

const CASES: ReadonlyArray<Case> = [
  {
    name: "1 a hero picture with a dark caption on a white badge keeps its picture and white headline",
    html: `<div style="background:#ffffff"><table width="600" cellpadding="0" cellspacing="0"><tr><td id="hero" style="background:#111111 url(https://pictures.maildust.test/hero.jpg) no-repeat center / cover;height:300px;padding:24px"><span id="caption" style="background:#ffffff;color:#000000;padding:4px">PHOTO: A caption</span><h1 id="headline" style="color:#ffffff">A headline over the photo</h1></td></tr></table><p>Body text after the hero.</p></div>`,
    check: (document) => {
      const hero = document.querySelector("#hero") as HTMLElement;
      const view = document.defaultView as Window;
      const picture = view.getComputedStyle(hero).backgroundImage;
      const headline = view.getComputedStyle(document.querySelector("#headline") as Element).color;
      return {
        holds: picture.includes("url(") && headline === "rgb(255, 255, 255)",
        seen: { picture: picture.slice(0, 40), headline },
      };
    },
  },
  {
    name: "4 a kept band keeps the text colour it inherited",
    html: `<div style="background:#ffffff"><div style="color:#222222">Intro<div id="offer" style="background:#f5b900;padding:12px">Offer</div></div></div>`,
    check: (document) => {
      const seen = new Function("document", `${HELPERS} return { offer: textContrast("#offer") };`)(
        document,
      ) as { offer: number };
      return { holds: seen.offer >= 4.5, seen };
    },
  },
  {
    name: "5 one card with a logo-only first row and a text row takes one fill",
    html: `<div style="background:#eeeeee;padding:24px"><table width="600" cellpadding="16" cellspacing="0" align="center"><tr><td id="logo" bgcolor="#ffffff"><img src="${DARK_LOGO}" width="120" height="60" alt="Logo"></td></tr><tr><td id="text" bgcolor="#ffffff">The body of the card, with words in it.</td></tr></table></div>`,
    check: (document) => {
      const view = document.defaultView as Window;
      const fill = (selector: string) =>
        view.getComputedStyle(document.querySelector(selector) as Element).backgroundColor;
      return {
        holds: fill("#logo") === fill("#text"),
        seen: { logo: fill("#logo"), text: fill("#text") },
      };
    },
  },
  {
    name: "6 text on a kept gold goes the way that reaches 4.5:1",
    html: `<div style="background:#ffffff"><div id="gold" style="background:#d39b00;color:#555555;padding:12px">Text on gold</div></div>`,
    check: (document) => {
      const seen = new Function("document", `${HELPERS} return { gold: textContrast("#gold") };`)(
        document,
      ) as { gold: number };
      return { holds: seen.gold >= 4.5, seen };
    },
  },
  {
    name: "7 translucent text is readable on what is behind it",
    html: `<div style="background:#ffffff"><p id="faint" style="color:rgba(0,0,255,.6)">Translucent blue text</p></div>`,
    check: (document) => {
      const seen = new Function("document", `${HELPERS} return { faint: textContrast("#faint") };`)(
        document,
      ) as { faint: number };
      return { holds: seen.faint >= 4.5, seen };
    },
  },
  {
    name: "8a a transparent gradient over a dark colour reads as the dark colour",
    html: `<div style="background:#ffffff"><div id="panel" style="background-color:#222222;background-image:linear-gradient(transparent,transparent);color:#ffffff;padding:12px">White text on a dark panel</div></div>`,
    check: (document) => {
      const seen = new Function("document", `${HELPERS} return { panel: textContrast("#panel") };`)(
        document,
      ) as { panel: number };
      return { holds: seen.panel >= 4.5, seen };
    },
  },
  {
    name: "8b a gradient with an rgb and an oklch stop is not one colour",
    html: `<div style="background:#ffffff"><div id="mixed" style="background-image:linear-gradient(rgb(255,255,255),oklch(0.5 0.2 30));color:#000000;width:600px;height:120px">Black text on a gradient</div><p style="height:600px">The rest of the message.</p></div>`,
    check: (document) => {
      const view = document.defaultView as Window;
      const mixed = document.querySelector("#mixed") as Element;
      const picture = view.getComputedStyle(mixed).backgroundImage;
      const color = view.getComputedStyle(mixed).color;
      return {
        holds: picture.includes("gradient") && color === "rgb(0, 0, 0)",
        seen: { picture: picture.slice(0, 50), color },
      };
    },
  },
  {
    name: "3 a band drawn with light-dark() is measured in the scheme it is shown in",
    html: `<style>:root{color-scheme:light!important}</style><div style="background:#ffffff"><div id="band" style="background:light-dark(#075ea0,#d5e9f8);color:#ffffff;padding:16px">White text on a light-dark band</div></div>`,
    check: (document) => {
      const seen = new Function("document", `${HELPERS} return { band: textContrast("#band") };`)(
        document,
      ) as { band: number };
      return { holds: seen.band >= 4.5, seen };
    },
  },
  {
    name: "1b a picture that covers the page gives way to the ground, its text re-set",
    html: `<div id="page" style="background:#f4ecff url(https://pictures.maildust.test/paper.png) no-repeat top / cover;padding:40px"><p id="words" style="color:#222222">Words on a picture that is the whole page.</p><p style="height:400px">More of the page.</p></div>`,
    check: (document) => {
      const view = document.defaultView as Window;
      const picture = view.getComputedStyle(
        document.querySelector("#page") as Element,
      ).backgroundImage;
      const seen = new Function("document", `${HELPERS} return { words: textContrast("#words") };`)(
        document,
      ) as { words: number };
      return { holds: picture === "none" && seen.words >= 7, seen: { picture, ...seen } };
    },
  },
  {
    name: "8c a long gradient shared by many cells is read once per rule and kept as a picture",
    html: `<style>.long{background-image:linear-gradient(${Array.from({ length: 200 }, () => "rgb(255,255,255)").join(",")});color:#333333}</style><table width="600">${'<tr><td class="long" id="cell">Cell</td></tr>'.repeat(3)}</table><p style="height:600px">More.</p>`,
    check: (document) => {
      const view = document.defaultView as Window;
      const cell = document.querySelector("#cell") as Element;
      const color = view.getComputedStyle(cell).color;
      return { holds: color === "rgb(51, 51, 51)", seen: { color } };
    },
  },
  {
    name: "5c a grey strip holding only a logo above a card's text takes the theme",
    html: `<div style="background:#ffffff"><table width="600" cellspacing="0" style="border:1px solid #e4e4e4"><tr><td id="strip" style="background-color:#f8f8f8;padding:12px"><img src="${DARK_LOGO}" width="90" height="25" alt="Logo"></td></tr><tr><td style="padding:18px"><span style="color:#262626;font-size:22px">The card's text</span></td></tr></table><p style="height:400px">More.</p></div>`,
    check: (document) => {
      const view = document.defaultView as Window;
      const strip = view.getComputedStyle(document.querySelector("#strip") as Element);
      const seen = new Function(
        "document",
        `${HELPERS} const back = rgb(getComputedStyle(document.querySelector("#strip")).backgroundColor); return { light: lum(back) };`,
      )(document) as { light: number };
      return { holds: seen.light < 0.2, seen: { strip: strip.backgroundColor } };
    },
  },
  {
    name: "5b a logo band on its own stays the sender's band",
    html: `<div style="background:#eeeeee;padding:24px"><table width="600" cellpadding="16" cellspacing="0" align="center"><tr><td id="band" bgcolor="#1d3557"><img src="${DARK_LOGO}" width="120" height="60" alt="Logo"></td></tr><tr><td bgcolor="#ffffff">The body of the card.</td></tr></table></div>`,
    check: (document) => {
      const view = document.defaultView as Window;
      const fill = view.getComputedStyle(
        document.querySelector("#band") as Element,
      ).backgroundColor;
      return { holds: fill === "rgb(29, 53, 87)", seen: { band: fill } };
    },
  },
  {
    name: "9 text a dark variant turns white on paper it leaves white reads in the dark theme",
    html: `<style>@media (prefers-color-scheme: dark){.title h1{color:#ffffff!important}.cells,.cells .value div{color:#ffffff!important}.cells{background-color:rgba(255,255,255,.05)!important}.cells .label div{color:#a1a1a3!important}}</style><div style="background:#ffffff"><div style="max-width:600px"><div class="title"><h1 id="heading" style="color:#191c1f;font-weight:500">A transfer was sent</h1></div><div class="cells" style="background-color:#f4f5f6;color:#191c1f;padding:16px"><div class="label"><div style="color:#717173">Amount:</div></div><div class="value"><div id="value" style="color:#000000">USD100.00</div></div></div><p style="height:400px">More.</p></div></div>`,
    check: (document) => {
      const seen = new Function(
        "document",
        `${HELPERS} return { heading: textContrast("#heading"), value: textContrast("#value") };`,
      )(document) as { heading: number; value: number };
      return { holds: seen.heading >= 4.5 && seen.value >= 4.5, seen };
    },
  },
  {
    name: "9b a preheader in its own white stays hidden in a wrapper a dark variant turns white",
    html: `<style>@media (prefers-color-scheme: dark){.wrapper{color:#ffffff!important}}</style><div style="background:#ffffff"><div class="wrapper" style="color:#191c1f"><div id="preheader" style="color:#ffffff">A preview line for the inbox list</div><p id="body">The message itself.</p></div><p style="height:400px">More.</p></div>`,
    check: (document) => {
      const seen = new Function(
        "document",
        `${HELPERS} return { preheader: textContrast("#preheader"), body: textContrast("#body") };`,
      )(document) as { preheader: number; body: number };
      return { holds: seen.preheader < 1.1 && seen.body >= 4.5, seen };
    },
  },
];

interface TimedCase {
  readonly name: string;
  readonly html: () => string;
}

const TIMED: ReadonlyArray<TimedCase> = [
  {
    name: "a table of 5,000 cells",
    html: () => {
      const row = (index: number) =>
        `<tr>${Array.from({ length: 5 }, (_, cell) => `<td bgcolor="${(index + cell) % 2 === 0 ? "#ffffff" : "#f6f6f6"}" style="color:#333333;padding:4px">Cell ${index}.${cell}</td>`).join("")}</tr>`;
      return `<div style="background:#eeeeee"><table width="600" cellspacing="0">${Array.from({ length: 1_000 }, (_, index) => row(index)).join("")}</table></div>`;
    },
  },
  {
    name: "2,500 white page-sized boxes over 2,500 grey ones",
    html: () => {
      const white = `<div style="position:absolute;inset:0;background:#ffffff"></div>`;
      const grey = (index: number) =>
        `<div style="position:absolute;left:0;top:${index % 1_900}px;width:400px;height:40px;background:rgb(${150 + (index % 60)},${150 + (index % 60)},${150 + (index % 60)})"></div>`;
      return `<div style="position:relative;width:600px;height:2000px">${white.repeat(2_500)}${Array.from({ length: 2_500 }, (_, index) => grey(index)).join("")}<p style="position:relative">Text</p></div>`;
    },
  },
  {
    name: "a 1,000-stop gradient shared by 5,000 cells",
    html: () => {
      const stops = Array.from({ length: 1_000 }, () => "rgb(255,255,255)").join(",");
      const cells = Array.from(
        { length: 1_000 },
        (_, index) =>
          `<tr>${Array.from({ length: 5 }, () => `<td class="g">Cell ${index}</td>`).join("")}</tr>`,
      ).join("");
      return `<style>.g{background-image:linear-gradient(${stops});color:#333333}</style><table width="600" cellspacing="0">${cells}</table>`;
    },
  },
  {
    name: "5,000 cells a dark variant turns white on white paper",
    html: () => {
      const row = (index: number) =>
        `<tr>${Array.from({ length: 5 }, (_, cell) => `<td class="v" style="color:#333333;padding:4px">Cell ${index}.${cell}</td>`).join("")}</tr>`;
      return `<style>@media (prefers-color-scheme: dark){.v{color:#ffffff!important}}</style><div style="background:#ffffff"><table width="600" cellspacing="0">${Array.from({ length: 1_000 }, (_, index) => row(index)).join("")}</table></div>`;
    },
  },
];

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const source = argument("--source") ?? DEFAULT_SOURCE;
const isTiming = process.argv.includes("--time");
const filter = process.argv.slice(2).find((value, index, all) => {
  const previous = all[index - 1];
  return !value.startsWith("--") && previous !== "--source";
});
const passScript = `${NodeModule.stripTypeScriptTypes(NodeFs.readFileSync(source, "utf8"))}\nwindow.adaptMessageToTheme = adaptMessageToTheme;`;

async function preparedPage(page: Page, scheme: Scheme) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.setContent(
    `<!doctype html><html><body style="margin:0;background:${PALETTES[scheme].ground}"><iframe id="frame" style="width:812px;height:900px;border:0;color-scheme:${scheme}"></iframe></body></html>`,
  );
  await page.addScriptTag({ type: "module", content: passScript });
  await page.waitForFunction(() => "adaptMessageToTheme" in window);
}

/** Writes the message into the frame and runs the pass on it, returning how long the pass took. */
function runPass(page: Page, html: string, scheme: Scheme, keepPanels: boolean): Promise<number> {
  return page.evaluate(
    ({ written, palette, keep }) => {
      const frame = document.querySelector("#frame") as HTMLIFrameElement;
      const frameDocument = frame.contentDocument as Document;
      frameDocument.open();
      frameDocument.write(written);
      frameDocument.close();
      void frameDocument.body.offsetHeight;
      const adapt = (window as unknown as { adaptMessageToTheme: Function }).adaptMessageToTheme;
      const started = performance.now();
      adapt(frameDocument, palette, { keepPanels: keep, fonts: "stock" });
      void frameDocument.body.offsetHeight;
      return performance.now() - started;
    },
    { written: frameSource(html, scheme), palette: PALETTES[scheme], keep: keepPanels },
  );
}

const browser = await chromium.launch({ executablePath: HEADLESS_SHELL, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
  if (isTiming) {
    await preparedPage(page, "dark");
    for (const timed of TIMED) {
      if (filter !== undefined && !timed.name.includes(filter)) continue;
      const html = timed.html();
      const runs: Array<number> = [];
      for (let attempt = 0; attempt < TIMED_RUNS; attempt += 1) {
        runs.push(await runPass(page, html, "dark", false));
      }
      runs.sort((first, second) => first - second);
      const median = runs[Math.floor(runs.length / 2)] ?? 0;
      console.log(
        `${timed.name}: median ${median.toFixed(1)} ms (${runs.map((run) => run.toFixed(0)).join(", ")})`,
      );
    }
  } else {
    let failed = 0;
    for (const testCase of CASES) {
      if (filter !== undefined && !testCase.name.includes(filter)) continue;
      const scheme = testCase.scheme ?? "dark";
      await preparedPage(page, scheme);
      await runPass(page, testCase.html, scheme, testCase.keepPanels ?? false);
      const result = await page.evaluate(
        ({ check, helpers }) => {
          const frame = document.querySelector("#frame") as HTMLIFrameElement;
          return new Function("document", "HELPERS", `return (${check})(document);`)(
            frame.contentDocument,
            helpers,
          );
        },
        { check: testCase.check.toString(), helpers: HELPERS },
      );
      const { holds, seen } = result as { holds: boolean; seen: unknown };
      if (!holds) failed += 1;
      console.log(`${holds ? "PASS" : "FAIL"}  ${testCase.name}  ${JSON.stringify(seen)}`);
    }
    console.log(failed === 0 ? "\nevery case holds" : `\n${failed} failed`);
  }
} finally {
  await browser.close();
}
