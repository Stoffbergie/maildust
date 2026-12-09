import { Atom } from "effect/reactivity";

import { readUiState, writeUiState } from "../lib/uiState";
import { appAtomRegistry } from "../rpc/atomRegistry";

const LATIN_RANGE =
  "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXTENDED_RANGE =
  "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";
const SYSTEM_STACK = "-apple-system, BlinkMacSystemFont, system-ui, sans-serif";
const STORAGE_KEY = "interface.font";
const STYLE_ELEMENT_ID = "interface-font";

/** A variable font's two files, bundled into the app as data so no page or frame fetches them. */
interface FontFiles {
  readonly latin: string;
  readonly latinExtended: string;
}

export type InterfaceFontId = "hanken" | "system" | "inter" | "geist" | "plex" | "source";

interface InterfaceFontChoice {
  readonly id: InterfaceFontId;
  readonly name: string;
  /** The family the bundled files are registered under; null for the Mac's own font. */
  readonly family: string | null;
  readonly loadFiles: () => Promise<FontFiles | null>;
}

async function bundledFiles(
  latin: Promise<{ default: string }>,
  latinExtended: Promise<{ default: string }>,
): Promise<FontFiles> {
  const [latinModule, latinExtendedModule] = await Promise.all([latin, latinExtended]);
  return { latin: latinModule.default, latinExtended: latinExtendedModule.default };
}

/** The fonts the interface can be set in while one is being chosen. The first is the default. */
export const INTERFACE_FONTS: ReadonlyArray<InterfaceFontChoice> = [
  {
    id: "hanken",
    name: "Hanken Grotesk",
    family: "Hanken Grotesk",
    loadFiles: () =>
      bundledFiles(
        import("@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2?inline"),
        import("@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-ext-wght-normal.woff2?inline"),
      ),
  },
  {
    id: "system",
    name: "SF Pro",
    family: null,
    loadFiles: async () => null,
  },
  {
    id: "inter",
    name: "Inter",
    family: "Inter",
    loadFiles: () =>
      bundledFiles(
        import("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline"),
        import("@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?inline"),
      ),
  },
  {
    id: "geist",
    name: "Geist",
    family: "Geist",
    loadFiles: () =>
      bundledFiles(
        import("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline"),
        import("@fontsource-variable/geist/files/geist-latin-ext-wght-normal.woff2?inline"),
      ),
  },
  {
    id: "plex",
    name: "IBM Plex Sans",
    family: "IBM Plex Sans",
    loadFiles: () =>
      bundledFiles(
        import("@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2?inline"),
        import("@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-ext-wght-normal.woff2?inline"),
      ),
  },
  {
    id: "source",
    name: "Source Sans 3",
    family: "Source Sans 3",
    loadFiles: () =>
      bundledFiles(
        import("@fontsource-variable/source-sans-3/files/source-sans-3-latin-wght-normal.woff2?inline"),
        import("@fontsource-variable/source-sans-3/files/source-sans-3-latin-ext-wght-normal.woff2?inline"),
      ),
  },
];

const DEFAULT_FONT: InterfaceFontChoice = INTERFACE_FONTS[0] as InterfaceFontChoice;

/** One file of the interface's font, as bytes, ready to give a message frame. */
export interface FrameFontFace {
  readonly family: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly unicodeRange: string;
}

/**
 * The font the interface is set in, with the faces a message frame needs to use it too: as bytes,
 * so a frame has them the moment it is written and fetches nothing.
 */
export interface LoadedInterfaceFont {
  readonly id: InterfaceFontId;
  readonly stack: string;
  readonly frameFaces: ReadonlyArray<FrameFontFace>;
}

const SYSTEM_LOADED_FONT: LoadedInterfaceFont = {
  id: "system",
  stack: SYSTEM_STACK,
  frameFaces: [],
};

export const interfaceFontAtom = Atom.make<LoadedInterfaceFont>(SYSTEM_LOADED_FONT).pipe(
  Atom.keepAlive,
);

function bytesOf(dataUrl: string): Uint8Array<ArrayBuffer> {
  const text = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index);
  return bytes;
}

const SYSTEM_FONT: InterfaceFontChoice = INTERFACE_FONTS.find(
  (font) => font.id === "system",
) as InterfaceFontChoice;

function fontById(id: unknown): InterfaceFontChoice | undefined {
  return INTERFACE_FONTS.find((font) => font.id === id);
}

function fontFace(family: string, file: string, unicodeRange: string): string {
  return `@font-face{font-family:"${family}";font-style:normal;font-weight:100 900;font-display:block;src:url(${file}) format("woff2");unicode-range:${unicodeRange}}`;
}

/** A font whose faces are loaded and waiting, in a style element of their own, to be shown. */
interface PreparedFont {
  readonly loaded: LoadedInterfaceFont;
  readonly style: HTMLStyleElement | null;
}

const FONT_LOAD_LIMIT_MILLIS = 1_000;

/** The work's result, or a failure once it has taken longer than a bundled font ever should. */
function withinLoadLimit<T>(work: Promise<T>, fontName: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${fontName} took too long to load`));
    }, FONT_LOAD_LIMIT_MILLIS);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function prepareFont(font: InterfaceFontChoice): Promise<PreparedFont> {
  const files = await withinLoadLimit(font.loadFiles(), font.name);
  if (font.family === null || files === null) {
    return { loaded: SYSTEM_LOADED_FONT, style: null };
  }
  const family = font.family;
  const faces =
    fontFace(family, files.latin, LATIN_RANGE) +
    fontFace(family, files.latinExtended, LATIN_EXTENDED_RANGE);
  const style = document.createElement("style");
  style.textContent = faces;
  document.head.append(style);
  try {
    const ready = await withinLoadLimit(document.fonts.load(`400 14px "${family}"`), font.name);
    if (ready.length === 0) throw new Error(`${font.name} did not load`);
  } catch (error) {
    style.remove();
    throw error;
  }
  let frameFaces: ReadonlyArray<FrameFontFace> | null = null;
  const loaded: LoadedInterfaceFont = {
    id: font.id,
    stack: `"${family}", ${SYSTEM_STACK}`,
    get frameFaces() {
      frameFaces ??= [
        { family, bytes: bytesOf(files.latin), unicodeRange: LATIN_RANGE },
        {
          family,
          bytes: bytesOf(files.latinExtended),
          unicodeRange: LATIN_EXTENDED_RANGE,
        },
      ];
      return frameFaces;
    },
  };
  return { loaded, style };
}

let latestRequest = 0;

function applyPreparedFont(prepared: PreparedFont, fontId: InterfaceFontId, remember: boolean) {
  document.getElementById(STYLE_ELEMENT_ID)?.remove();
  if (prepared.style !== null) prepared.style.id = STYLE_ELEMENT_ID;
  document.documentElement.style.setProperty("--font-sans", prepared.loaded.stack);
  appAtomRegistry.set(interfaceFontAtom, prepared.loaded);
  if (remember) writeUiState(STORAGE_KEY, fontId);
}

/**
 * Loads a font and then shows it, unless a later request was made meanwhile. The faces, the stack
 * and, when asked, the saved choice change together, so what is on screen is always one font.
 */
async function showFont(font: InterfaceFontChoice, remember: boolean): Promise<void> {
  latestRequest += 1;
  if (font.family === null) {
    applyPreparedFont({ loaded: SYSTEM_LOADED_FONT, style: null }, font.id, remember);
    return;
  }
  const request = latestRequest;
  const prepared = await prepareFont(font);
  if (request !== latestRequest) {
    prepared.style?.remove();
    return;
  }
  applyPreparedFont(prepared, font.id, remember);
}

/**
 * Sets the interface in the font chosen on an earlier run, before the app first paints. A font
 * that fails falls back to the default and then to the Mac's own font, so this never fails.
 */
export async function applySavedInterfaceFont(): Promise<void> {
  const saved = fontById(readUiState(STORAGE_KEY));
  const candidates = new Set([saved ?? DEFAULT_FONT, DEFAULT_FONT, SYSTEM_FONT]);
  for (const font of candidates) {
    try {
      await showFont(font, false);
      return;
    } catch (error) {
      console.error(`The ${font.name} font could not be loaded`, error);
    }
  }
}

/** Sets the interface in another font once it has loaded, and remembers it for the next launch. */
export async function chooseInterfaceFont(id: InterfaceFontId): Promise<void> {
  const font = fontById(id);
  if (font !== undefined) await showFont(font, true);
}

export function interfaceFontState(id: InterfaceFontId): string | null {
  return appAtomRegistry.get(interfaceFontAtom).id === id ? "in use" : null;
}
