import "culori/css";

import type { ThemeAppearance, ThemeFile } from "@maildust/contracts";
import { converter, formatHex, parse, toGamut, wcagContrast } from "culori/fn";

/** Every colour the interface is drawn with, by its CSS variable name without the dashes. */
export const THEME_TOKENS = [
  "ground",
  "soft",
  "open",
  "faint",
  "hairline",
  "hairline-strong",
  "fg",
  "fg-read",
  "fg-body",
  "icon",
  "secondary",
  "muted",
  "sender-read",
  "row-quiet",
  "amber",
  "danger",
  "composer",
  "composer-border",
  "composer-divider",
  "chip",
  "send",
  "popover",
  "popover-border",
  "popover-chosen",
  "pill-border",
  "paper",
  "preview-ground",
  "shadow-composer-value",
  "shadow-popover-value",
  "scrollbar-thumb",
  "scrollbar-thumb-hover",
] as const;

export type ThemeToken = (typeof THEME_TOKENS)[number];
export type ThemeTokens = Readonly<Record<ThemeToken, string>>;

/** The colours drawn for one appearance of a theme, and whether its ground is dark. */
export interface ThemePaint {
  readonly tokens: ThemeTokens;
  readonly tone: ThemeAppearance;
}

/** Maildust's own look, the default theme: true neutral greys. `index.css` holds the same values. */
export const DEFAULT_TOKENS: Readonly<Record<ThemeAppearance, ThemeTokens>> = {
  light: {
    ground: "#fcfcfc",
    soft: "#efefef",
    open: "#f1f1f1",
    faint: "#f5f5f5",
    hairline: "#ebebeb",
    "hairline-strong": "#dcdcdc",
    fg: "#171717",
    "fg-read": "#3b3b3b",
    "fg-body": "#2b2b2b",
    icon: "#525252",
    secondary: "#5f5f5f",
    muted: "#696969",
    "sender-read": "#575757",
    "row-quiet": "#666666",
    amber: "#b87406",
    danger: "#b2382a",
    composer: "#ffffff",
    "composer-border": "#e3e3e3",
    "composer-divider": "#ededed",
    chip: "#efefef",
    send: "#e9e9e9",
    popover: "#ffffff",
    "popover-border": "#e0e0e0",
    "popover-chosen": "#efefef",
    "pill-border": "#dcdcdc",
    paper: "#ffffff",
    "preview-ground": "#ebebeb",
    "shadow-composer-value": "0 4px 12px rgb(23 23 23 / 6%), 0 28px 70px rgb(23 23 23 / 16%)",
    "shadow-popover-value": "0 2px 6px rgb(23 23 23 / 6%), 0 16px 40px rgb(23 23 23 / 14%)",
    "scrollbar-thumb": "rgb(23 23 23 / 16%)",
    "scrollbar-thumb-hover": "rgb(23 23 23 / 28%)",
  },
  dark: {
    ground: "#0a0a0a",
    soft: "#171717",
    open: "#151515",
    faint: "#121212",
    hairline: "#121212",
    "hairline-strong": "#222222",
    fg: "#eeeeee",
    "fg-read": "#b6b6b6",
    "fg-body": "#d4d4d4",
    icon: "#a3a3a3",
    secondary: "#8f8f8f",
    muted: "#858585",
    "sender-read": "#9e9e9e",
    "row-quiet": "#878787",
    amber: "#f2a93b",
    danger: "#e8806f",
    composer: "#111111",
    "composer-border": "#222222",
    "composer-divider": "#1a1a1a",
    chip: "#1c1c1c",
    send: "#262626",
    popover: "#141414",
    "popover-border": "#262626",
    "popover-chosen": "#1c1c1c",
    "pill-border": "#2a2a2a",
    paper: "#fafafa",
    "preview-ground": "#090909",
    "shadow-composer-value": "0 4px 14px rgb(0 0 0 / 35%), 0 28px 70px rgb(0 0 0 / 55%)",
    "shadow-popover-value": "0 2px 8px rgb(0 0 0 / 35%), 0 16px 40px rgb(0 0 0 / 50%)",
    "scrollbar-thumb": "rgb(238 238 238 / 14%)",
    "scrollbar-thumb-hover": "rgb(238 238 238 / 26%)",
  },
};

type ColorToken = Exclude<
  ThemeToken,
  "shadow-composer-value" | "shadow-popover-value" | "scrollbar-thumb" | "scrollbar-thumb-hover"
>;

/** T3 Code's colour roles that Maildust draws with, and the token each one sets. */
export const ROLE_TOKENS: Readonly<Record<string, ColorToken>> = {
  canvas: "ground",
  text: "fg",
  textMuted: "secondary",
  accent: "icon",
  border: "hairline",
  input: "hairline-strong",
  surface: "composer",
  surfaceOverlay: "popover",
  error: "danger",
  warning: "amber",
};

/** Fills a theme does not set are the default's steps, taken from the fill they sit on. */
const FILL_BASES: ReadonlyArray<readonly [ColorToken, ColorToken]> = [
  ["soft", "ground"],
  ["open", "ground"],
  ["faint", "ground"],
  ["hairline", "ground"],
  ["hairline-strong", "ground"],
  ["composer", "ground"],
  ["popover", "ground"],
  ["chip", "ground"],
  ["send", "ground"],
  ["pill-border", "ground"],
  ["preview-ground", "ground"],
  ["composer-border", "composer"],
  ["composer-divider", "composer"],
  ["popover-border", "popover"],
  ["popover-chosen", "popover"],
];

const FILL_BASE_OF = Object.fromEntries(FILL_BASES) as Readonly<Record<ColorToken, ColorToken>>;

/** Fills text is drawn on. Every text step keeps 4.5:1 on each one it can sit on. */
const TEXT_FILLS: ReadonlyArray<ColorToken> = [
  "ground",
  "faint",
  "open",
  "soft",
  "composer",
  "popover",
  "popover-chosen",
  "chip",
];
const PRIMARY_TEXT_FILLS: ReadonlyArray<ColorToken> = [...TEXT_FILLS, "send"];

const TEXT_STEPS: ReadonlyArray<ColorToken> = [
  "fg-body",
  "fg-read",
  "sender-read",
  "icon",
  "secondary",
  "row-quiet",
  "muted",
];

export const READABLE = 4.5;
const PRIMARY_READABLE = 7;
const FLAG_VISIBLE = 3;
const HOVER_BRIGHTNESS = 1.1;

const toOklch = converter("oklch");
const toRgb = converter("rgb");
const intoGamut = toGamut("rgb", "oklch");

/** A colour in OKLCH: lightness 0 to 1, chroma, and hue in degrees. */
interface Lch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

function parseOklch(value: string): Lch | null {
  const parsed = parse(value.trim());
  if (parsed === undefined) return null;
  const color = toOklch(parsed);
  if (!Number.isFinite(color.l) || !Number.isFinite(color.c)) return null;
  return { l: color.l, c: color.c, h: color.h ?? 0 };
}

function hexOf(color: Lch): string {
  return formatHex(intoGamut({ mode: "oklch", l: color.l, c: color.c, h: color.h }));
}

function contrast(first: string, second: string): number {
  return wcagContrast(first, second);
}

function isDarkGround(ground: string): boolean {
  return contrast(ground, "#000000") < contrast(ground, "#ffffff");
}

/** True when the text colour keeps `minimum` against every one of the fills. */
function readsOn(text: string, fills: ReadonlyArray<string>, minimum: number): boolean {
  return fills.every((fill) => contrast(text, fill) >= minimum);
}

/**
 * The colour moved in lightness only, toward white on a dark ground or black on a light one,
 * just as far as it needs to keep `minimum` on every fill. Its hue stays.
 */
function readableOn(
  value: string,
  fills: ReadonlyArray<string>,
  minimum: number,
  tone: ThemeAppearance,
): string {
  return movedUntil(value, (candidate) => readsOn(candidate, fills, minimum), tone);
}

function movedUntil(
  value: string,
  reads: (candidate: string) => boolean,
  tone: ThemeAppearance,
): string {
  if (reads(value)) return value;
  const color = parseOklch(value);
  if (color === null) return value;
  let near = color.l;
  let far = tone === "dark" ? 1 : 0;
  let best = hexOf({ ...color, l: far });
  for (let step = 0; step < 20; step += 1) {
    const middle = (near + far) / 2;
    const candidate = hexOf({ ...color, l: middle });
    if (reads(candidate)) {
      best = candidate;
      far = middle;
    } else {
      near = middle;
    }
  }
  return best;
}

function rgbOf(value: string) {
  const parsed = parse(value);
  return toRgb(parsed === undefined ? { mode: "rgb", r: 0, g: 0, b: 0 } : parsed);
}

function mixedHex(from: string, to: string, share: number): string {
  const start = rgbOf(from);
  const end = rgbOf(to);
  return formatHex({
    mode: "rgb",
    r: start.r + (end.r - start.r) * share,
    g: start.g + (end.g - start.g) * share,
    b: start.b + (end.b - start.b) * share,
  });
}

/**
 * A text colour that keeps `minimum` on every fill: moved in lightness when that is enough, so it
 * keeps its hue, and otherwise toward the primary text, which keeps it on every fill already.
 */
function readableStep(
  value: string,
  text: string,
  fills: ReadonlyArray<string>,
  minimum: number,
  tone: ThemeAppearance,
): string {
  const moved = readableOn(value, fills, minimum, tone);
  if (readsOn(moved, fills, minimum)) return moved;
  let near = 0;
  let far = 1;
  let best = text;
  for (let step = 0; step < 20; step += 1) {
    const middle = (near + far) / 2;
    const candidate = mixedHex(value, text, middle);
    if (readsOn(candidate, fills, minimum)) {
      best = candidate;
      far = middle;
    } else {
      near = middle;
    }
  }
  return best;
}

/**
 * A fill a theme set too close to its text is moved toward the ground, just far enough for the
 * primary text to keep 4.5:1 on it, so every quieter step can keep it too.
 */
function fillUnder(
  fill: string,
  ground: string,
  text: string,
  reads: (text: string, fill: string) => boolean,
): string {
  if (reads(text, fill)) return fill;
  const from = parseOklch(fill);
  const to = parseOklch(ground);
  if (from === null || to === null) return ground;
  if (!reads(text, ground)) return awayFrom(text, to, reads);
  let near = 0;
  let far = 1;
  let best = ground;
  for (let step = 0; step < 20; step += 1) {
    const middle = (near + far) / 2;
    const candidate = hexOf({
      l: from.l + (to.l - from.l) * middle,
      c: from.c + (to.c - from.c) * middle,
      h: from.h,
    });
    if (reads(text, candidate)) {
      best = candidate;
      far = middle;
    } else {
      near = middle;
    }
  }
  return best;
}

function awayFrom(
  text: string,
  ground: Lch,
  reads: (text: string, fill: string) => boolean,
): string {
  const textLightness = lightnessOf(text);
  const end = textLightness > ground.l ? 0 : 1;
  let near = 0;
  let far = 1;
  let best = hexOf({ l: end, c: 0, h: ground.h });
  for (let step = 0; step < 20; step += 1) {
    const middle = (near + far) / 2;
    const candidate = hexOf({
      l: ground.l + (end - ground.l) * middle,
      c: ground.c,
      h: ground.h,
    });
    if (reads(text, candidate)) {
      best = candidate;
      far = middle;
    } else {
      near = middle;
    }
  }
  return best;
}

function readsAtRest(text: string, fill: string): boolean {
  return contrast(text, fill) >= READABLE;
}

/** A soft button is drawn 10% brighter on hover, its text with it. */
function brightened(value: string): string {
  const color = rgbOf(value);
  return formatHex({
    mode: "rgb",
    r: Math.min(1, color.r * HOVER_BRIGHTNESS),
    g: Math.min(1, color.g * HOVER_BRIGHTNESS),
    b: Math.min(1, color.b * HOVER_BRIGHTNESS),
  });
}

function readsAtRestAndOnHover(text: string, fill: string): boolean {
  return readsAtRest(text, fill) && readsAtRest(brightened(text), brightened(fill));
}

function carriesText(token: ColorToken): boolean {
  return PRIMARY_TEXT_FILLS.includes(token);
}

function readsOnFill(token: ColorToken): (text: string, fill: string) => boolean {
  return token === "send" ? readsAtRestAndOnHover : readsAtRest;
}

function lightnessOf(value: string): number {
  return parseOklch(value)?.l ?? 0;
}

/** The default's step from `base` to `token`, taken onto this theme's `base` in its own hue. */
function stepFrom(base: string, token: ColorToken, tone: ThemeAppearance): string {
  const reference = DEFAULT_TOKENS[tone];
  const color = parseOklch(base);
  if (color === null) return reference[token];
  const delta = lightnessOf(reference[token]) - lightnessOf(reference[FILL_BASE_OF[token]]);
  return hexOf({ ...color, l: Math.min(1, Math.max(0, color.l + delta)) });
}

/** A text step as far from the primary text toward the ground as the default's step is. */
function textStep(fg: string, ground: string, token: ColorToken, tone: ThemeAppearance): string {
  const reference = DEFAULT_TOKENS[tone];
  const share =
    (lightnessOf(reference.fg) - lightnessOf(reference[token])) /
    (lightnessOf(reference.fg) - lightnessOf(reference.ground));
  const text = parseOklch(fg);
  const under = parseOklch(ground);
  if (text === null || under === null) return reference[token];
  return hexOf({
    l: text.l + (under.l - text.l) * share,
    c: text.c + (under.c - text.c) * share,
    h: text.c >= under.c ? text.h : under.h,
  });
}

function primaryText(ground: string, tone: ThemeAppearance): string {
  const under = parseOklch(ground);
  const reference = parseOklch(DEFAULT_TOKENS[tone].fg);
  if (under === null || reference === null) return DEFAULT_TOKENS[tone].fg;
  const fg = hexOf({ l: reference.l, c: Math.min(under.c, 0.02), h: under.h });
  return readableOn(fg, [ground], PRIMARY_READABLE, tone);
}

function rgbChannels(value: string): string {
  const parsed = parse(value);
  if (parsed === undefined) return "0 0 0";
  const color = toRgb(parsed);
  const channel = (amount: number) => Math.round(Math.min(1, Math.max(0, amount)) * 255);
  return `${channel(color.r)} ${channel(color.g)} ${channel(color.b)}`;
}

function shadowsAndScrollbars(fg: string, tone: ThemeAppearance) {
  const text = rgbChannels(fg);
  if (tone === "dark") {
    return {
      "shadow-composer-value": DEFAULT_TOKENS.dark["shadow-composer-value"],
      "shadow-popover-value": DEFAULT_TOKENS.dark["shadow-popover-value"],
      "scrollbar-thumb": `rgb(${text} / 14%)`,
      "scrollbar-thumb-hover": `rgb(${text} / 26%)`,
    };
  }
  return {
    "shadow-composer-value": `0 4px 12px rgb(${text} / 6%), 0 28px 70px rgb(${text} / 16%)`,
    "shadow-popover-value": `0 2px 6px rgb(${text} / 6%), 0 16px 40px rgb(${text} / 14%)`,
    "scrollbar-thumb": `rgb(${text} / 16%)`,
    "scrollbar-thumb-hover": `rgb(${text} / 28%)`,
  };
}

/** The colours one appearance of a theme file names: its seeds and the roles Maildust uses. */
function namedColors(file: ThemeFile, appearance: ThemeAppearance) {
  const colors = appearance === file.appearance ? file.colors : file.variants?.[appearance];
  const named = new Map<ColorToken, string>();
  for (const [role, value] of Object.entries(colors ?? {})) {
    const token = ROLE_TOKENS[role];
    const color = parseOklch(value);
    if (token !== undefined && color !== null) named.set(token, hexOf(color));
  }
  if (appearance === file.appearance) {
    const canvas = parseOklch(file.canvas ?? "");
    const accent = parseOklch(file.accent ?? "");
    if (canvas !== null) named.set("ground", hexOf(canvas));
    if (accent !== null) named.set("icon", hexOf(accent));
  }
  return named;
}

/** The appearances a theme file has colours for: its own, and a variant's when it has one. */
export function themeAppearances(file: ThemeFile): ReadonlyArray<ThemeAppearance> {
  const other: ThemeAppearance = file.appearance === "dark" ? "light" : "dark";
  return file.variants?.[other] === undefined ? [file.appearance] : [file.appearance, other];
}

/**
 * Every token for one appearance of a theme. The colours the file names are used as given, the
 * rest are the default's steps taken onto its ground, and then every text step is moved just far
 * enough to keep 4.5:1 on each fill it can sit on, whatever the palette. Null when the file has
 * nothing for that appearance.
 */
export function paintTheme(file: ThemeFile, appearance: ThemeAppearance): ThemePaint | null {
  if (!themeAppearances(file).includes(appearance)) return null;
  const named = namedColors(file, appearance);
  const ground = named.get("ground") ?? DEFAULT_TOKENS[appearance].ground;
  const tone: ThemeAppearance = isDarkGround(ground) ? "dark" : "light";
  const tokens: Record<string, string> = { ground };
  tokens.fg = readableOn(named.get("fg") ?? primaryText(ground, tone), [ground], READABLE, tone);
  for (const [token, base] of FILL_BASES) {
    const fill = named.get(token) ?? stepFrom(tokens[base] ?? ground, token, tone);
    tokens[token] = carriesText(token)
      ? fillUnder(fill, ground, tokens.fg, readsOnFill(token))
      : fill;
  }
  const primaryFills = PRIMARY_TEXT_FILLS.map(fillOf(tokens));
  const fg = movedUntil(
    tokens.fg,
    (candidate) =>
      readsOn(candidate, primaryFills, READABLE) &&
      readsAtRestAndOnHover(candidate, fillOf(tokens)("send")),
    tone,
  );
  tokens.fg = fg;
  for (const token of PRIMARY_TEXT_FILLS) {
    tokens[token] = fillUnder(fillOf(tokens)(token), ground, fg, readsOnFill(token));
  }
  const textFills = TEXT_FILLS.map(fillOf(tokens));
  for (const token of TEXT_STEPS) {
    const step = named.get(token) ?? textStep(fg, ground, token, tone);
    const fills = token === "fg-body" ? PRIMARY_TEXT_FILLS.map(fillOf(tokens)) : textFills;
    tokens[token] = readableStep(step, fg, fills, READABLE, tone);
  }
  const reference = DEFAULT_TOKENS[tone];
  const danger = named.get("danger") ?? reference.danger;
  const dangerFills = (["ground", "soft", "composer", "popover", "chip"] as const).map(
    fillOf(tokens),
  );
  tokens.danger = readableStep(danger, fg, dangerFills, READABLE, tone);
  const flag = named.get("amber") ?? reference.amber;
  const flagFills = (["ground", "soft", "open", "faint"] as const).map(fillOf(tokens));
  tokens.amber = readableStep(flag, fg, flagFills, FLAG_VISIBLE, tone);
  tokens.paper = reference.paper;
  return {
    tokens: { ...tokens, ...shadowsAndScrollbars(fg, tone) } as ThemeTokens,
    tone,
  };
}

function fillOf(tokens: Record<string, string>) {
  return (token: ColorToken) => tokens[token] ?? tokens.ground ?? "#000000";
}
