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

/** The font the interface is set in, with the faces a message frame needs to use it too. */
export interface LoadedInterfaceFont {
  readonly id: InterfaceFontId;
  readonly stack: string;
  readonly faces: string;
}

export const interfaceFontAtom = Atom.make<LoadedInterfaceFont>({
  id: "system",
  stack: SYSTEM_STACK,
  faces: "",
}).pipe(Atom.keepAlive);

function fontById(id: unknown): InterfaceFontChoice {
  return INTERFACE_FONTS.find((font) => font.id === id) ?? DEFAULT_FONT;
}

function fontFace(family: string, file: string, unicodeRange: string): string {
  return `@font-face{font-family:"${family}";font-style:normal;font-weight:100 900;font-display:block;src:url(${file}) format("woff2");unicode-range:${unicodeRange}}`;
}

async function loadFont(font: InterfaceFontChoice): Promise<LoadedInterfaceFont> {
  const files = await font.loadFiles();
  if (font.family === null || files === null) {
    return { id: font.id, stack: SYSTEM_STACK, faces: "" };
  }
  const faces =
    fontFace(font.family, files.latin, LATIN_RANGE) +
    fontFace(font.family, files.latinExtended, LATIN_EXTENDED_RANGE);
  return { id: font.id, stack: `"${font.family}", ${SYSTEM_STACK}`, faces };
}

function styleElement(): HTMLStyleElement {
  const existing = document.getElementById(STYLE_ELEMENT_ID);
  if (existing instanceof HTMLStyleElement) return existing;
  const created = document.createElement("style");
  created.id = STYLE_ELEMENT_ID;
  document.head.append(created);
  return created;
}

async function applyFont(font: InterfaceFontChoice): Promise<void> {
  const loaded = await loadFont(font);
  styleElement().textContent = loaded.faces;
  if (font.family !== null) await document.fonts.load(`400 14px "${font.family}"`);
  document.documentElement.style.setProperty("--font-sans", loaded.stack);
  appAtomRegistry.set(interfaceFontAtom, loaded);
}

/** Sets the interface in the font chosen on an earlier run, before the app first paints. */
export function applySavedInterfaceFont(): Promise<void> {
  return applyFont(fontById(readUiState(STORAGE_KEY)));
}

/** Sets the interface in another font at once and remembers it for the next launch. */
export async function chooseInterfaceFont(id: InterfaceFontId): Promise<void> {
  writeUiState(STORAGE_KEY, id);
  await applyFont(fontById(id));
}

export function interfaceFontState(id: InterfaceFontId): string | null {
  return appAtomRegistry.get(interfaceFontAtom).id === id ? "in use" : null;
}
