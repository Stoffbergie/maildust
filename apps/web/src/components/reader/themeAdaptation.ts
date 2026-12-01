/** The app's colours a designed message is re-set in. Every colour is a CSS colour string. */
export interface ThemePalette {
  /** The ground behind the message. */
  readonly ground: string;
  /** Surfaces raised off the ground, the first for a panel and the second for one inside it. */
  readonly raised: readonly [string, string];
  readonly hairline: string;
  /** Body text. */
  readonly text: string;
  /** Headings, and the fill of a control that stood out in black or white. */
  readonly strong: string;
  /** Text the sender set a step quieter than body text. */
  readonly soft: string;
  /** Text the sender set faint. */
  readonly quiet: string;
  readonly fontFamily: string;
  readonly isDark: boolean;
}

export interface AdaptOptions {
  /**
   * True when the message is shown in a dark variant its sender made. Its dark panels were chosen
   * for the pictures on them, so its page and any panel left light are re-set and the rest stay.
   */
  readonly keepPanels: boolean;
  /**
   * Which of the sender's fonts become the app's own: only the stock ones a sender names as a
   * fallback, or every one but a fixed-width font, for mail a person wrote.
   */
  readonly fonts: "stock" | "all";
}

/** A picture whose ground changed from light to dark, or the other way, under it. */
export interface PictureOnNewGround {
  readonly image: HTMLImageElement;
  readonly groundIsDark: boolean;
}

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface Rgba extends Rgb {
  readonly a: number;
}

interface Oklch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

type BorderSide = "top" | "right" | "bottom" | "left";

/** What the sender's styles gave an element, read before anything is changed. */
interface Snapshot {
  readonly background: Rgba;
  readonly hasBackgroundImage: boolean;
  /** True when its colour is drawn as a gradient of that one colour, which a new one replaces. */
  readonly isGradientColor: boolean;
  readonly color: Rgba;
  readonly borders: ReadonlyArray<{ readonly side: BorderSide; readonly color: Rgba }>;
  readonly fontFamily: string;
  readonly fontWeight: number;
  readonly width: number;
  readonly height: number;
  readonly hasOwnText: boolean;
  /** A table cell is part of a table, never a control of its own. */
  readonly isTableCell: boolean;
  /** True when it is the backdrop of pictures and holds no text: a logo band, an icon tile. */
  readonly showsOnlyPictures: boolean;
  /** The colour of the first text inside it, or null when it holds none. */
  readonly textColor: Rgba | null;
}

/**
 * What is behind an element's content. `themed` surfaces were re-set in the app's colours, an
 * `inverse` one is a control that stood out in black or white, and a `kept` one is the sender's
 * own colour or picture, on which the sender's text colours stay, made readable on a colour.
 */
interface Surface {
  readonly original: Rgb;
  readonly shown: Rgb;
  readonly treatment: "themed" | "inverse" | "kept";
  readonly level: number;
  /** True when a picture is behind the content, so the colour under its text is not known. */
  readonly onPicture: boolean;
}

const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const TRANSPARENT: Rgba = { r: 0, g: 0, b: 0, a: 0 };
const BORDER_SIDES: ReadonlyArray<BorderSide> = ["top", "right", "bottom", "left"];

/** Below this chroma a colour reads as a grey, white or black. */
const NEUTRAL_CHROMA = 0.035;
/** A coloured background this light is a tint, not a brand colour. */
const TINT_LIGHTNESS = 0.86;
const TINTED_SURFACE_LIGHTNESS = 0.27;
const TINTED_SURFACE_CHROMA = 0.06;
/** A block at least this share of the message's height is the page, not a panel on it. */
const PAGE_HEIGHT_SHARE = 0.5;
const PAGE_MIN_WIDTH = 320;
/** A block this thin is a rule drawn with a background. */
const RULE_THICKNESS = 3;
const ACCENT_MAX_HEIGHT = 140;
const ACCENT_MAX_WIDTH_SHARE = 0.6;
const READABLE_CONTRAST = 4.5;
/** A panel that stood this little off its page was only a step up from it. */
const SUBTLE_PANEL_CONTRAST = 1.25;
const PICTURE_TAGS = new Set(["IMG", "PICTURE", "VIDEO", "CANVAS"]);
/** Text this dark, or this light, tells which tone the picture behind it was made in. */
const DARK_TEXT_LUMINANCE = 0.18;
const LIGHT_TEXT_LUMINANCE = 0.5;
/** Text smaller than this is a preview line hidden in the message, not text to read. */
const MIN_SHOWN_TEXT_SIZE = 4;
const BODY_TEXT_CONTRAST = 7;
const SOFT_TEXT_CONTRAST = 4;
/** Text this close to its background was hidden on purpose and stays hidden. */
const HIDDEN_CONTRAST = 1.3;
const HEADING_WEIGHT = 600;
/** Fonts every Mac has, which a sender names as a fallback and not as a choice. */
const STOCK_SANS = new Set([
  "arial",
  "helvetica",
  "helvetica neue",
  "sans-serif",
  "system-ui",
  "-apple-system",
  "blinkmacsystemfont",
  "segoe ui",
  "roboto",
  "verdana",
  "tahoma",
  "trebuchet ms",
  "lucida grande",
  "ui-sans-serif",
]);

/** Fonts kept in mail a person wrote, because their text lines up in columns. */
const FIXED_WIDTH = new Set([
  "monospace",
  "ui-monospace",
  "courier",
  "courier new",
  "menlo",
  "monaco",
  "consolas",
  "sf mono",
  "sfmono-regular",
]);

function parseHexColor(hex: string): Rgba {
  const short = hex.length <= 4;
  const pair = (index: number) => {
    const digits = short ? (hex[index] ?? "0").repeat(2) : hex.slice(index * 2, index * 2 + 2);
    return Number.parseInt(digits, 16);
  };
  const hasAlpha = hex.length === 4 || hex.length === 8;
  return { r: pair(0), g: pair(1), b: pair(2), a: hasAlpha ? pair(3) / 255 : 1 };
}

/** A colour from a theme token, written as hex, or from a computed style, written as `rgb()`. */
function parseColor(value: string): Rgba {
  const trimmed = value.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) return parseHexColor(trimmed.slice(1));
  const numbers = trimmed.match(/-?[\d.]+(?:e-?\d+)?%?/g);
  if (numbers === null || numbers.length < 3) return TRANSPARENT;
  const isUnitScale = trimmed.startsWith("color(");
  const channel = (index: number) => {
    const raw = Number.parseFloat(numbers[index] ?? "0");
    return isUnitScale ? raw * 255 : raw;
  };
  const alphaText = numbers[3];
  let alpha = 1;
  if (alphaText !== undefined) {
    alpha = alphaText.endsWith("%") ? Number.parseFloat(alphaText) / 100 : Number(alphaText);
  }
  return { r: channel(0), g: channel(1), b: channel(2), a: alpha };
}

function css(color: Rgb): string {
  const part = (value: number) => Math.round(Math.min(255, Math.max(0, value)));
  return `rgb(${part(color.r)}, ${part(color.g)}, ${part(color.b)})`;
}

function over(top: Rgba, under: Rgb): Rgb {
  return {
    r: top.r * top.a + under.r * (1 - top.a),
    g: top.g * top.a + under.g * (1 - top.a),
    b: top.b * top.a + under.b * (1 - top.a),
  };
}

function toLinear(channel: number): number {
  const unit = channel / 255;
  return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}

function fromLinear(linear: number): number {
  const unit = linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;
  return unit * 255;
}

function toOklch(color: Rgb): Oklch {
  const r = toLinear(color.r);
  const g = toLinear(color.g);
  const b = toLinear(color.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const greenRed = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const blueYellow = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    l: lightness,
    c: Math.hypot(greenRed, blueYellow),
    h: Math.atan2(blueYellow, greenRed),
  };
}

function fromOklch(color: Oklch): Rgb {
  const greenRed = color.c * Math.cos(color.h);
  const blueYellow = color.c * Math.sin(color.h);
  const l = (color.l + 0.3963377774 * greenRed + 0.2158037573 * blueYellow) ** 3;
  const m = (color.l - 0.1055613458 * greenRed - 0.0638541728 * blueYellow) ** 3;
  const s = (color.l - 0.0894841775 * greenRed - 1.291485548 * blueYellow) ** 3;
  return {
    r: fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  };
}

function luminance(color: Rgb): number {
  return 0.2126 * toLinear(color.r) + 0.7152 * toLinear(color.g) + 0.0722 * toLinear(color.b);
}

function contrast(first: Rgb, second: Rgb): number {
  const lighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

function isSameColor(first: Rgb, second: Rgb): boolean {
  return (
    Math.abs(first.r - second.r) + Math.abs(first.g - second.g) + Math.abs(first.b - second.b) < 4
  );
}

function isNeutral(color: Rgb): boolean {
  return toOklch(color).c < NEUTRAL_CHROMA;
}

function hasOwnText(element: Element): boolean {
  for (const node of element.childNodes) {
    if (node.nodeType === 3 && (node.nodeValue ?? "").trim() !== "") return true;
  }
  return false;
}

/**
 * The colour of a gradient drawn in one colour throughout, a way senders set a colour that mail
 * programs leave alone, or null for a picture or a gradient of several colours.
 */
function singleColorGradient(backgroundImage: string): Rgba | null {
  if (!backgroundImage.startsWith("linear-gradient(") || backgroundImage.includes("url(")) {
    return null;
  }
  const colors = backgroundImage.match(/rgba?\([^)]*\)/g) ?? [];
  const first = colors[0];
  if (first === undefined || colors.some((color) => color !== first)) return null;
  return parseColor(first);
}

/** Whether an element shows text of its own, leaving out text hidden as a preview line. */
function showsText(element: Element, style: CSSStyleDeclaration): boolean {
  const isHidden =
    style.visibility === "hidden" ||
    style.opacity === "0" ||
    Number.parseFloat(style.fontSize) < MIN_SHOWN_TEXT_SIZE;
  return !isHidden && hasOwnText(element);
}

interface Contents {
  readonly textColor: Rgba | null;
  /** True when it holds a picture that nothing inside it paints a background behind. */
  readonly hasBarePicture: boolean;
}

const NOTHING: Contents = { textColor: null, hasBarePicture: false };

function snapshotOf(
  element: HTMLElement,
  style: CSSStyleDeclaration,
  contents: Contents,
): Snapshot {
  const borders = BORDER_SIDES.flatMap((side) => {
    const width = Number.parseFloat(style.getPropertyValue(`border-${side}-width`));
    const drawn = width > 0 && style.getPropertyValue(`border-${side}-style`) !== "none";
    if (!drawn) return [];
    return [{ side, color: parseColor(style.getPropertyValue(`border-${side}-color`)) }];
  });
  const gradientColor = singleColorGradient(style.backgroundImage);
  const isGradientColor = gradientColor !== null;
  return {
    background: gradientColor ?? parseColor(style.backgroundColor),
    hasBackgroundImage: style.backgroundImage !== "none" && !isGradientColor,
    isGradientColor,
    color: parseColor(style.color),
    borders,
    fontFamily: style.fontFamily,
    fontWeight: Number.parseInt(style.fontWeight, 10) || 400,
    width: element.offsetWidth,
    height: element.offsetHeight,
    hasOwnText: hasOwnText(element),
    isTableCell: element.tagName === "TD" || element.tagName === "TH",
    showsOnlyPictures: contents.hasBarePicture && contents.textColor === null,
    textColor: contents.textColor,
  };
}

/** Reads every shown element's own styles in one pass, before any of them is changed. */
function readSnapshots(root: HTMLElement): Map<HTMLElement, Snapshot> {
  const view = root.ownerDocument.defaultView;
  const snapshots = new Map<HTMLElement, Snapshot>();
  if (view === null) return snapshots;
  const read = (element: HTMLElement): Contents => {
    const style = view.getComputedStyle(element);
    if (style.display === "none") return NOTHING;
    let textColor = showsText(element, style) ? parseColor(style.color) : null;
    let hasBarePicture = PICTURE_TAGS.has(element.tagName);
    for (const child of element.children) {
      if (!("style" in child && "offsetWidth" in child)) continue;
      const inside = read(child as HTMLElement);
      textColor = textColor ?? inside.textColor;
      hasBarePicture = hasBarePicture || inside.hasBarePicture;
    }
    const snapshot = snapshotOf(element, style, { textColor, hasBarePicture });
    snapshots.set(element, snapshot);
    const paintsBackdrop = snapshot.background.a > 0 || snapshot.hasBackgroundImage;
    return { textColor, hasBarePicture: hasBarePicture && !paintsBackdrop };
  };
  read(root);
  return snapshots;
}

interface Page {
  readonly width: number;
  readonly height: number;
  /** The colours the sender used as paper: every block as wide as a page in one is page too. */
  readonly paperColors: ReadonlyArray<Rgb>;
}

function isPageSized(snapshot: Snapshot, pageHeight: number): boolean {
  return snapshot.height >= pageHeight * PAGE_HEIGHT_SHARE && snapshot.width >= PAGE_MIN_WIDTH;
}

/**
 * Whether a background picture is the sender's paper under text, to give way as paper does:
 * a light picture behind dark text in a dark theme, which would be a light slab on the ground,
 * or a dark page behind light text in a light theme. A picture behind text of its own tone, and
 * a dark band in a light theme, stay as the sender made them.
 */
function isPictureAsPaper(snapshot: Snapshot, pageHeight: number, palette: ThemePalette): boolean {
  if (!snapshot.hasBackgroundImage || snapshot.textColor === null) return false;
  const text = luminance(over(snapshot.textColor, WHITE));
  if (palette.isDark) return text < DARK_TEXT_LUMINANCE;
  return text > LIGHT_TEXT_LUMINANCE && isPageSized(snapshot, pageHeight);
}

interface SurfaceChoice {
  readonly surface: Surface;
  /** The background to give the element, or null to leave the sender's. */
  readonly paint: string | null;
}

/** A small black or white block on a contrasting page: a button, a badge, a chip. */
function isAccent(snapshot: Snapshot, original: Rgb, parent: Surface, page: Page): boolean {
  return (
    !snapshot.isTableCell &&
    contrast(original, parent.original) >= READABLE_CONTRAST &&
    snapshot.height <= ACCENT_MAX_HEIGHT &&
    snapshot.width <= page.width * ACCENT_MAX_WIDTH_SHARE
  );
}

/** A grey that stands as far off a surface as the sender's block stood off its own. */
function greyWithContrast(against: Rgb, ratio: number): Rgb {
  const base = luminance(against);
  const lighter = base < 0.5;
  const target = lighter ? ratio * (base + 0.05) - 0.05 : (base + 0.05) / ratio - 0.05;
  const channel = fromLinear(Math.min(1, Math.max(0, target)));
  return { r: channel, g: channel, b: channel };
}

function tintedSurface(original: Rgb): Rgb {
  const { c, h } = toOklch(original);
  return fromOklch({ l: TINTED_SURFACE_LIGHTNESS, c: Math.min(c, TINTED_SURFACE_CHROMA), h });
}

/**
 * Decides what an element's own background becomes. Greys, whites and blacks are the sender's
 * paper, panels and ink: the page becomes the app's ground, a panel a raised surface, a block
 * drawn in grey a grey that stands out as much, and a small black or white control the app's
 * strongest fill. A light tint becomes a dark surface of the same hue in a dark theme. A brand
 * colour, a picture, and a band made for the pictures on it, such as a logo, are kept as they
 * are; a tile narrower than a page behind an icon is part of the panel it is on.
 *
 * A panel on a kept surface, such as a card begun on a brand band, is decided against the
 * nearest re-set surface around it, `themed`, so it takes the same colour as the rest of the
 * card does on the page and never stays as the sender's paper on the app's ground. In a dark
 * variant whose panels are kept, a panel on a kept panel is kept with it.
 */
function chooseSurface(
  snapshot: Snapshot,
  parent: Surface,
  themed: Surface,
  page: Page,
  palette: ThemePalette,
  options: AdaptOptions,
): SurfaceChoice {
  if (snapshot.hasBackgroundImage) {
    const original = over(snapshot.background, parent.original);
    return {
      surface: { ...parent, original, shown: original, treatment: "kept", onPicture: true },
      paint: null,
    };
  }
  if (snapshot.background.a === 0) return { surface: parent, paint: null };
  const original = over(snapshot.background, parent.original);
  if (isSameColor(original, parent.original)) {
    return { surface: parent, paint: parent.treatment === "kept" ? null : "transparent" };
  }
  const neutral = isNeutral(original);
  const isLightTint = !neutral && palette.isDark && toOklch(original).l >= TINT_LIGHTNESS;
  const onPicture = parent.onPicture && snapshot.background.a < 1;
  const kept: SurfaceChoice = {
    surface: { ...parent, original, shown: original, treatment: "kept", onPicture },
    paint: null,
  };
  if (!neutral && !isLightTint) return kept;
  const isOnKept = parent.treatment === "kept";
  const accent = isAccent(snapshot, original, parent, page);
  const base = isOnKept && !accent && !options.keepPanels ? themed : parent;
  if (base !== parent && isSameColor(original, base.original)) {
    return { surface: base, paint: css(base.shown) };
  }
  const ground = parseColor(palette.ground);
  const isOnGround = base.treatment === "themed" && base.level === 0;
  const isPaper =
    isOnGround &&
    snapshot.width >= PAGE_MIN_WIDTH &&
    page.paperColors.some((paper) => isSameColor(paper, original));
  if (isPageSized(snapshot, page.height) || isPaper) {
    const paint = isSameColor(parent.shown, ground) ? "transparent" : palette.ground;
    return {
      surface: { original, shown: ground, treatment: "themed", level: 0, onPicture: false },
      paint,
    };
  }
  const isDarkVariantPanel = options.keepPanels && luminance(original) < 0.5;
  const isPictureBand = snapshot.showsOnlyPictures && snapshot.width >= PAGE_MIN_WIDTH;
  if (isDarkVariantPanel || isPictureBand) return kept;
  if (Math.min(snapshot.width, snapshot.height) <= RULE_THICKNESS) {
    const hairlineContrast = contrast(parseColor(palette.hairline), parseColor(palette.ground));
    return { surface: parent, paint: css(greyWithContrast(parent.shown, hairlineContrast)) };
  }
  if (isLightTint) {
    const shown = tintedSurface(original);
    return {
      surface: { original, shown, treatment: "themed", level: base.level + 1, onPicture: false },
      paint: css(shown),
    };
  }
  const stoodOut = contrast(original, base.original);
  if (accent) {
    const shown = parseColor(palette.strong);
    return {
      surface: { original, shown, treatment: "inverse", level: parent.level, onPicture: false },
      paint: palette.strong,
    };
  }
  if (stoodOut >= SUBTLE_PANEL_CONTRAST && stoodOut < READABLE_CONTRAST) {
    const shown = greyWithContrast(base.shown, stoodOut);
    return {
      surface: { original, shown, treatment: "themed", level: base.level + 1, onPicture: false },
      paint: css(shown),
    };
  }
  const level = Math.min(base.level + 1, palette.raised.length);
  const raised = palette.raised[level - 1] ?? palette.raised[0];
  return {
    surface: { original, shown: parseColor(raised), treatment: "themed", level, onPicture: false },
    paint: raised,
  };
}

/** The same hue, moved lighter or darker until it stands `ratio` off the surface. */
function readableOn(color: Rgb, surface: Rgb, ratio: number): string | null {
  if (contrast(color, surface) >= ratio) return null;
  const step = luminance(surface) < 0.5 ? 0.04 : -0.04;
  const { l, c, h } = toOklch(color);
  let lightness = l;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    lightness = Math.min(1, Math.max(0, lightness + step));
    const candidate = fromOklch({ l: lightness, c, h });
    if (contrast(candidate, surface) >= ratio) return css(candidate);
  }
  return css(fromOklch({ l: lightness, c, h }));
}

function greyTextColor(snapshot: Snapshot, stoodOut: number, palette: ThemePalette): string {
  if (stoodOut >= BODY_TEXT_CONTRAST) {
    return snapshot.fontWeight >= HEADING_WEIGHT ? palette.strong : palette.text;
  }
  return stoodOut >= SOFT_TEXT_CONTRAST ? palette.soft : palette.quiet;
}

/**
 * The colour for an element's text. Grey text takes the app's text colour that stands as far
 * from its ground as the sender's did; coloured text keeps its hue and stands as far off, up to
 * the app's body text. Either is made readable on the surface it ends up on. On a colour the sender's own is kept, moved only as far as reading
 * it needs; on a picture it is left alone.
 */
function chooseTextColor(snapshot: Snapshot, surface: Surface, palette: ThemePalette) {
  if (surface.treatment === "kept" && surface.onPicture) return null;
  const color = over(snapshot.color, surface.original);
  const stoodOut = contrast(color, surface.original);
  if (surface.treatment === "kept") {
    return stoodOut < HIDDEN_CONTRAST ? null : readableOn(color, surface.shown, READABLE_CONTRAST);
  }
  if (stoodOut < HIDDEN_CONTRAST) return css(surface.shown);
  if (!isNeutral(color)) {
    const bodyText = contrast(parseColor(palette.text), surface.shown);
    const ratio = Math.max(READABLE_CONTRAST, Math.min(stoodOut, bodyText));
    return readableOn(color, surface.shown, ratio);
  }
  const themed = parseColor(greyTextColor(snapshot, stoodOut, palette));
  if (contrast(themed, surface.shown) >= READABLE_CONTRAST) return css(themed);
  const ground = parseColor(palette.ground);
  const strong = parseColor(palette.strong);
  const groundReadsBetter = contrast(ground, surface.shown) > contrast(strong, surface.shown);
  return groundReadsBetter ? palette.ground : palette.strong;
}

function chooseBorderColor(color: Rgba, parent: Surface, palette: ThemePalette): string | null {
  if (parent.treatment === "kept" || color.a === 0) return null;
  const original = over(color, parent.original);
  if (!isNeutral(original)) return null;
  const stoodOut = contrast(original, parent.original);
  if (stoodOut < 1.08) return "transparent";
  return stoodOut >= READABLE_CONTRAST ? palette.quiet : palette.hairline;
}

function firstFamily(fontFamily: string): string {
  const first = fontFamily.split(",")[0] ?? "";
  return first
    .trim()
    .replace(/^["']|["']$/g, "")
    .toLowerCase();
}

function takesAppFont(fontFamily: string, fonts: AdaptOptions["fonts"]): boolean {
  const family = firstFamily(fontFamily);
  if (fonts === "all") return !FIXED_WIDTH.has(family);
  return STOCK_SANS.has(family);
}

function changedSides(surface: Surface): boolean {
  if (surface.treatment === "kept") return false;
  return luminance(surface.original) >= 0.5 !== luminance(surface.shown) >= 0.5;
}

function set(element: HTMLElement, property: string, value: string | null) {
  if (value !== null) element.style.setProperty(property, value, "important");
}

/**
 * Re-sets a designed message in the app's theme, in place. The sender's paper becomes the app's
 * ground, panels become raised surfaces, rules become hairlines, grey text takes the app's text
 * colours and stock fonts become the app's own. Brand colours, coloured buttons, pictures and
 * chosen fonts stay as the sender made them, with coloured text kept readable.
 *
 * The document has to be laid out, with the sender's colours still in place, when this runs.
 * Returns the pictures now on a ground of the other tone, which may need looking at.
 */
export function adaptMessageToTheme(
  document: Document,
  palette: ThemePalette,
  options: AdaptOptions,
): ReadonlyArray<PictureOnNewGround> {
  const body = document.body;
  const pictures: Array<PictureOnNewGround> = [];
  if (body === null) return pictures;
  const snapshots = readSnapshots(body);
  const view = document.defaultView;
  const sendersPage = view?.getComputedStyle(document.documentElement).backgroundColor ?? "";
  set(document.documentElement, "background-color", "transparent");
  set(document.documentElement, "color-scheme", palette.isDark ? "dark" : "light");
  const height = body.scrollHeight;
  const paperColors = [...snapshots.values()]
    .filter((snapshot) => snapshot.background.a === 1 && isPageSized(snapshot, height))
    .map((snapshot) => snapshot.background);
  const page: Page = { width: body.scrollWidth, height, paperColors };
  const root: Surface = {
    original: over(parseColor(sendersPage), WHITE),
    shown: parseColor(palette.ground),
    treatment: "themed",
    level: 0,
    onPicture: false,
  };
  const apply = (element: HTMLElement, parent: Surface, themed: Surface) => {
    const read = snapshots.get(element);
    if (read === undefined) return;
    const dropsPicture = isPictureAsPaper(read, page.height, palette);
    if (dropsPicture) set(element, "background-image", "none");
    const snapshot = dropsPicture ? { ...read, hasBackgroundImage: false } : read;
    const { surface, paint } = chooseSurface(snapshot, parent, themed, page, palette, options);
    set(element, "background-color", paint);
    if (paint !== null && snapshot.isGradientColor) set(element, "background-image", "none");
    if (snapshot.hasOwnText) set(element, "color", chooseTextColor(snapshot, surface, palette));
    for (const border of snapshot.borders) {
      const color = chooseBorderColor(border.color, parent, palette);
      set(element, `border-${border.side}-color`, color);
    }
    if (snapshot.hasOwnText && takesAppFont(snapshot.fontFamily, options.fonts)) {
      set(element, "font-family", palette.fontFamily);
    }
    if (element.tagName === "IMG" && changedSides(surface)) {
      pictures.push({
        image: element as HTMLImageElement,
        groundIsDark: luminance(surface.shown) < 0.5,
      });
    }
    const nextThemed = surface.treatment === "kept" ? themed : surface;
    for (const child of element.children) apply(child as HTMLElement, surface, nextThemed);
  };
  apply(body, root, root);
  return pictures;
}
