import {
  MAIL_METHODS,
  THEME_BACKGROUND_PATH,
  THEME_BACKGROUND_REVISION_PARAM,
  THEME_BACKGROUND_THEME_PARAM,
  THEME_BACKGROUND_VARIABLE,
  type ThemeAppearance,
  type ThemeEntry,
  type ThemeMode,
  type ThemeState,
} from "@maildust/contracts";
import { BUILT_IN_THEMES, DEFAULT_THEME_ID } from "@maildust/shared/builtInThemes";
import {
  THEME_TOKENS,
  type ThemePaint,
  paintTheme,
  themeAppearances,
} from "@maildust/shared/themePalette";
import * as Exit from "effect/Exit";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { readUiState, writeUiState } from "../lib/uiState";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { resolveServerUrl } from "../rpc/connection";
import { mailRuntime, runMail } from "../rpc/runtime";
import { failureOf } from "./loadable";
import { applyThemeCss, sanitizeThemeCss } from "./themeCss";
import { colorSchemeAtom, paintedPaletteAtom, paletteAtom } from "./ui";

const DARK_QUERY = "(prefers-color-scheme: dark)";
/** The paint saved for the next launch, which `public/theme-boot.js` applies before first paint. */
const PAINT_KEY = "theme.paint";
const RESUBSCRIBE = Schedule.spaced("1 second");

/** One appearance's paint as it is saved for the next launch. */
interface SavedPaint {
  readonly themeId: string;
  readonly tone: ThemeAppearance;
  /** The colour the desktop window is filled with before the page draws. */
  readonly window: string;
  readonly rule: string;
  /** The theme's own CSS, applied by the app once it runs, before it draws anything. */
  readonly css?: string;
  /** Sanitized theme CSS safe for `theme-boot.js` to adopt before the app scripts run. */
  readonly sanitizedCss?: string;
  /** Which version of the image beside the theme file to show, when there is one. */
  readonly background?: string;
}

interface SavedPaints {
  readonly mode: ThemeMode;
  readonly light: SavedPaint;
  readonly dark: SavedPaint;
}

declare global {
  interface Window {
    /** The palette `theme-boot.js` applied before the app's scripts ran, taken over by the app. */
    maildustBootPalette?: CSSStyleSheet;
    /** The sanitized theme CSS `theme-boot.js` applied before the app's scripts ran. */
    maildustBootThemeCss?: CSSStyleSheet;
  }
}

const BUILT_IN_ENTRIES: ReadonlyArray<ThemeEntry> = BUILT_IN_THEMES.map((theme) => ({
  id: theme.id,
  source: "builtIn",
  file: theme.file,
}));

/** The themes and the current choice, from the server, which keeps the one choice for every window. */
export const themeStateAtom = mailRuntime
  .atom(
    Stream.unwrap(
      MailClient.MailClient.useSync((client) => client[MAIL_METHODS.themesSubscribe]({})),
    ).pipe(Stream.retry(RESUBSCRIBE)),
  )
  .pipe(Atom.keepAlive);

let paletteSheet: CSSStyleSheet | null = null;
let shownCss = "";
let paintedRule = "";
let cssSuspended = false;
let gateScreens = 0;

function applyShownCss() {
  applyThemeCss(cssSuspended || gateScreens > 0 ? "" : shownCss);
}

/** Sets theme CSS aside while a first-run or problem screen shows; the returned function ends it. */
export function holdThemeCssBack(): () => void {
  gateScreens += 1;
  applyShownCss();
  return () => {
    gateScreens -= 1;
    applyShownCss();
  };
}
let shownState: ThemeState | null = null;

function systemAppearance(): ThemeAppearance {
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

function paletteRule(paint: ThemePaint): string {
  const declarations = THEME_TOKENS.map((token) => `--${token}:${paint.tokens[token]}`);
  return `:root{color-scheme:${paint.tone};${declarations.join(";")}}`;
}

/** The default's own window colour is its ground as drawn under the grain. */
function windowColor(themeId: string, paint: ThemePaint): string {
  if (themeId !== DEFAULT_THEME_ID) return paint.tokens.ground;
  return paint.tone === "dark" ? "#0d0d0d" : "#fbfbfb";
}

/** A theme's paint for one appearance, falling back to the default when it has none. */
function resolvePaint(
  themes: ReadonlyArray<ThemeEntry>,
  themeId: string,
  appearance: ThemeAppearance,
): SavedPaint {
  const chosen = themes.find((theme) => theme.id === themeId);
  const painted = chosen === undefined ? null : paintTheme(chosen.file, appearance);
  if (chosen !== undefined && painted !== null) {
    const sanitized = chosen.file.css === undefined ? "" : sanitizeThemeCss(chosen.file.css);
    const sanitizedCss =
      sanitized !== "" && sanitizeThemeCss(sanitized) === sanitized ? sanitized : "";
    return {
      themeId: chosen.id,
      tone: painted.tone,
      window: windowColor(chosen.id, painted),
      rule: paletteRule(painted),
      ...(chosen.file.css === undefined ? {} : { css: chosen.file.css }),
      ...(sanitizedCss === "" ? {} : { sanitizedCss }),
      ...(chosen.background === undefined ? {} : { background: chosen.background }),
    };
  }
  const fallback = BUILT_IN_ENTRIES.find((theme) => theme.id === DEFAULT_THEME_ID);
  const paint = fallback === undefined ? null : paintTheme(fallback.file, appearance);
  return {
    themeId: DEFAULT_THEME_ID,
    tone: paint?.tone ?? appearance,
    window: paint === null ? "#0d0d0d" : windowColor(DEFAULT_THEME_ID, paint),
    rule: paint === null ? "" : paletteRule(paint),
  };
}

function shownAppearance(mode: ThemeMode): ThemeAppearance {
  return mode === "system" ? systemAppearance() : mode;
}

/** The address of the image beside the theme file, which theme CSS shows as `--theme-background-image`. */
function backgroundUrl(paint: SavedPaint): string | null {
  if (paint.background === undefined) return null;
  return resolveServerUrl(THEME_BACKGROUND_PATH, {
    [THEME_BACKGROUND_THEME_PARAM]: paint.themeId,
    [THEME_BACKGROUND_REVISION_PARAM]: paint.background,
  });
}

function paletteValues(sheet: CSSStyleSheet): Readonly<Record<string, string>> {
  const rule = sheet.cssRules[0];
  if (!(rule instanceof CSSStyleRule)) return {};
  const names = Array.from(rule.style);
  return Object.fromEntries(names.map((name) => [name, rule.style.getPropertyValue(name).trim()]));
}

/** Paints the window: every token, and the tone the page and mail follow. */
function applyPaint(paint: SavedPaint) {
  if (paletteSheet === null) {
    paletteSheet = window.maildustBootPalette ?? new CSSStyleSheet();
    if (!document.adoptedStyleSheets.includes(paletteSheet)) {
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, paletteSheet];
    }
  }
  paletteSheet.replaceSync(paint.rule);
  const root = document.documentElement;
  root.dataset.theme = paint.themeId;
  root.dataset.appearance = paint.tone;
  root.classList.toggle("dark", paint.tone === "dark");
  const background = backgroundUrl(paint);
  if (background === null) root.style.removeProperty(THEME_BACKGROUND_VARIABLE);
  else root.style.setProperty(THEME_BACKGROUND_VARIABLE, `url("${background}")`);
  shownCss = paint.css ?? "";
  applyShownCss();
  if (appAtomRegistry.get(colorSchemeAtom) !== paint.tone) {
    appAtomRegistry.set(colorSchemeAtom, paint.tone);
  }
  if (paintedRule !== paint.rule) {
    paintedRule = paint.rule;
    appAtomRegistry.set(paintedPaletteAtom, paletteValues(paletteSheet));
  }
}

function paintsFor(state: ThemeState): SavedPaints {
  return {
    mode: state.choice.appearance,
    light: resolvePaint(state.themes, state.choice.light, "light"),
    dark: resolvePaint(state.themes, state.choice.dark, "dark"),
  };
}

function savedPaints(): SavedPaints | null {
  const saved = readUiState(PAINT_KEY) as SavedPaints | null;
  if (saved === null || typeof saved !== "object") return null;
  if (typeof saved.light?.rule !== "string" || typeof saved.dark?.rule !== "string") return null;
  return saved;
}

function show(paints: SavedPaints) {
  applyPaint(paints[shownAppearance(paints.mode)]);
}

function showState(state: ThemeState) {
  shownState = state;
  const paints = paintsFor(state);
  show(paints);
  writeUiState(PAINT_KEY, paints);
}

const DEFAULT_STATE: ThemeState = {
  choice: { appearance: "system", light: DEFAULT_THEME_ID, dark: DEFAULT_THEME_ID },
  themes: BUILT_IN_ENTRIES,
};

/**
 * Paints the window in the chosen theme before the app draws: the paint saved last time, or the
 * default. Then follows the server's choice and the system's light or dark.
 */
export function startTheme(): () => void {
  show(savedPaints() ?? paintsFor(DEFAULT_STATE));
  const query = window.matchMedia(DARK_QUERY);
  const followSystem = () => {
    const fallback = savedPaints() ?? paintsFor(DEFAULT_STATE);
    show(shownState === null ? fallback : paintsFor(shownState));
  };
  query.addEventListener("change", followSystem);
  const unmount = appAtomRegistry.mount(themeStateAtom);
  const unsubscribe = appAtomRegistry.subscribe(themeStateAtom, (result) => {
    if (result._tag === "Success") showState(result.value);
  });
  const unsubscribePalette = appAtomRegistry.subscribe(paletteAtom, (palette) => {
    const suspended = palette.open && palette.mode === "theme";
    if (suspended === cssSuspended) return;
    cssSuspended = suspended;
    applyShownCss();
  });
  return () => {
    query.removeEventListener("change", followSystem);
    unsubscribePalette();
    unsubscribe();
    unmount();
  };
}

/**
 * A variable as the app painted it: a colour from the theme's palette, or one the app set on the
 * root, such as the interface font. Never what theme CSS overrides, so mail gets checked colours.
 */
export function paintedValue(name: string): string {
  const rule = paletteSheet?.cssRules[0];
  const painted = rule instanceof CSSStyleRule ? rule.style.getPropertyValue(name).trim() : "";
  if (painted !== "") return painted;
  return document.documentElement.style.getPropertyValue(name).trim();
}

/** The current state, or the built-in themes and the default choice before the server answers. */
export function currentThemeState(): ThemeState {
  return shownState ?? DEFAULT_STATE;
}

/** The theme painted now: the chosen one for the appearance shown, or the default when it is gone. */
export function shownThemeId(): string {
  const state = currentThemeState();
  const appearance = shownThemeAppearance();
  const chosen = state.choice[appearance];
  const paintable = state.themes.some(
    (theme) => theme.id === chosen && themeAppearances(theme.file).includes(appearance),
  );
  return paintable ? chosen : DEFAULT_THEME_ID;
}

/** The appearance shown now: light or dark, after following the system. */
export function shownThemeAppearance(): ThemeAppearance {
  return shownAppearance(currentThemeState().choice.appearance);
}

/** A change shows through `themes.subscribe`, in order, so only a refusal is shown here. */
function afterChange(exit: Exit.Exit<ThemeState, unknown>) {
  if (Exit.isSuccess(exit)) return;
  const failure = failureOf(exit);
  const description =
    failure instanceof Error ? failure.message : "Maildust's server did not answer.";
  showToast({ title: "Couldn't change the theme", description, tone: "error" });
}

/** Makes a theme current in every window, for each appearance it has. */
export async function chooseTheme(themeId: string) {
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.themesSelect]({ themeId })),
  );
  afterChange(exit);
}

/** Follows the system's light or dark, or holds every window in one. */
export async function chooseAppearance(appearance: ThemeMode) {
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.themesSetAppearance]({ appearance })),
  );
  afterChange(exit);
}
