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

/** A picture whose new ground hides black or white that showed on the sender's. */
export interface PictureOnNewGround {
  readonly image: HTMLImageElement;
  readonly groundIsDark: boolean;
  /** The colour the picture sat on as sent, to keep behind it when its tone is not known. */
  readonly backing: string;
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
  /** True when its background picture is a small tile repeated across it: a texture. */
  readonly isTexture: boolean;
  /** True when its colour is drawn as a gradient of that one colour, which a new one replaces. */
  readonly isGradientColor: boolean;
  readonly color: Rgba;
  /** The text colour as the sender's styles gave it, kept when the text is to look as sent. */
  readonly colorValue: string;
  readonly hasInlineColor: boolean;
  readonly borders: ReadonlyArray<{ readonly side: BorderSide; readonly color: Rgba }>;
  readonly fontFamily: string;
  readonly fontWeight: number;
  readonly width: number;
  readonly height: number;
  readonly hasOwnText: boolean;
  /** A table cell is part of a table, never a control of its own. */
  readonly isTableCell: boolean;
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
const BLACK: Rgb = { r: 0, g: 0, b: 0 };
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
/** A background picture this share of the message's height covers the page: it is paper. */
const PICTURE_PAGE_SHARE = 0.9;
/** A repeated background tile no larger than this, in pixels, is a texture. */
const TEXTURE_MAX_TILE = 64;
/** At most this many page colours are told apart; a message with more is matched against these. */
const MAX_PAPER_COLORS = 8;
/** A gradient longer than this, or with more stops, is a picture: one colour is written briefly. */
const MAX_GRADIENT_LENGTH = 400;
const MAX_GRADIENT_STOPS = 8;
/** How far a colour's lightness moves at each step of the search for a readable one. */
const LIGHTNESS_STEP = 0.02;
const PAGE_MIN_WIDTH = 320;
/** A block this thin is a rule drawn with a background. */
const RULE_THICKNESS = 3;
const ACCENT_MAX_HEIGHT = 140;
const ACCENT_MAX_WIDTH_SHARE = 0.6;
const READABLE_CONTRAST = 4.5;
/** A panel that stood this little off its page was only a step up from it. */
const SUBTLE_PANEL_CONTRAST = 1.25;
/** Text smaller than this is a preview line hidden in the message, not text to read. */
const MIN_SHOWN_TEXT_SIZE = 4;
const BODY_TEXT_CONTRAST = 7;
const SOFT_TEXT_CONTRAST = 4;
/** Text this close to its background was hidden on purpose and stays hidden. */
const HIDDEN_CONTRAST = 1.1;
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

/** A computed `oklch()` or `oklab()` colour, which keeps its own notation in a computed style. */
function parseOklabFamily(value: string, numbers: ReadonlyArray<string>): Rgba {
  const number = (index: number) => {
    const raw = numbers[index] ?? "0";
    return raw.endsWith("%") ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw);
  };
  const lightness = number(0);
  const isPolar = value.startsWith("oklch(");
  const chroma = isPolar ? number(1) : Math.hypot(number(1), number(2));
  const hue = isPolar ? (number(2) * Math.PI) / 180 : Math.atan2(number(2), number(1));
  const alpha = numbers[3] === undefined ? 1 : number(3);
  const shown = fromOklch({ l: lightness, c: chroma, h: hue });
  return { r: shown.r, g: shown.g, b: shown.b, a: alpha };
}

/** A colour from a theme token, written as hex, or from a computed style, written as `rgb()`. */
function parseColor(value: string): Rgba {
  const trimmed = value.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) return parseHexColor(trimmed.slice(1));
  const numbers = trimmed.match(/-?[\d.]+(?:e-?\d+)?%?/g);
  if (numbers === null || numbers.length < 3) return TRANSPARENT;
  if (trimmed.startsWith("oklch(") || trimmed.startsWith("oklab(")) {
    return parseOklabFamily(trimmed, numbers);
  }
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

/** One colour laid over another that may itself be see-through. */
function layered(top: Rgba, under: Rgba): Rgba {
  const alpha = top.a + under.a * (1 - top.a);
  if (alpha === 0) return TRANSPARENT;
  const channel = (front: number, back: number) =>
    (front * top.a + back * under.a * (1 - top.a)) / alpha;
  return {
    r: channel(top.r, under.r),
    g: channel(top.g, under.g),
    b: channel(top.b, under.b),
    a: alpha,
  };
}

/** A colour as it is written: whole channels between 0 and 255. */
function written(color: Rgb): Rgb {
  const part = (value: number) => Math.round(Math.min(255, Math.max(0, value)));
  return { r: part(color.r), g: part(color.g), b: part(color.b) };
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

/** Whether white reads better on the colour than black does: the rule a theme's tone follows. */
function isDarkSide(color: Rgb): boolean {
  return contrast(color, WHITE) > contrast(color, BLACK);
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

const COLOR_FUNCTION = /([a-z-]+)\(([^()]*)\)/g;

/**
 * The colour a gradient paints when every stop, laid over the element's own background colour,
 * comes to the same colour: a way senders set a colour that mail programs leave alone. Null for a
 * picture, a gradient of several colours, or one too long to be a colour written plainly.
 */
function singleColorGradient(backgroundImage: string, background: Rgba): Rgba | null {
  const isShort = backgroundImage.length <= MAX_GRADIENT_LENGTH;
  if (!isShort || !backgroundImage.startsWith("linear-gradient(")) return null;
  const inside = backgroundImage.slice("linear-gradient(".length, -1);
  if (inside.includes("currentcolor")) return null;
  let shown: Rgba | null = null;
  let stops = 0;
  COLOR_FUNCTION.lastIndex = 0;
  for (
    let match = COLOR_FUNCTION.exec(inside);
    match !== null;
    match = COLOR_FUNCTION.exec(inside)
  ) {
    if (match[1] !== "rgb" && match[1] !== "rgba") return null;
    stops += 1;
    if (stops > MAX_GRADIENT_STOPS) return null;
    const layer = layered(parseColor(match[0]), background);
    const color = { ...written(layer), a: layer.a };
    if (shown !== null && (!isSameColor(color, shown) || Math.abs(color.a - shown.a) > 0.01)) {
      return null;
    }
    shown = color;
  }
  return shown;
}

/** Whether a background picture is a small tile repeated across the element: a texture. */
function isTextureTile(style: CSSStyleDeclaration): boolean {
  if (style.backgroundRepeat !== "repeat") return false;
  const tile = /^(\d+(?:\.\d+)?)px(?: (\d+(?:\.\d+)?)px)?$/.exec(style.backgroundSize);
  if (tile === null) return false;
  const width = Number(tile[1]);
  const height = Number(tile[2] ?? tile[1]);
  return width <= TEXTURE_MAX_TILE && height <= TEXTURE_MAX_TILE;
}

/** Whether an element's own text is shown, leaving out text hidden as a preview line. */
function isShownText(style: CSSStyleDeclaration): boolean {
  const isHidden =
    style.visibility === "hidden" ||
    style.opacity === "0" ||
    Number.parseFloat(style.fontSize) < MIN_SHOWN_TEXT_SIZE;
  return !isHidden;
}

const NOTHING = { textColor: null };

const NO_BORDERS: Snapshot["borders"] = [];

function bordersOf(style: CSSStyleDeclaration): Snapshot["borders"] {
  if (style.borderStyle === "none") return NO_BORDERS;
  return BORDER_SIDES.flatMap((side) => {
    const width = Number.parseFloat(style.getPropertyValue(`border-${side}-width`));
    const drawn = width > 0 && style.getPropertyValue(`border-${side}-style`) !== "none";
    if (!drawn) return [];
    return [{ side, color: parseColor(style.getPropertyValue(`border-${side}-color`)) }];
  });
}

function fillKey(color: Rgba): string {
  const shown = written(color);
  return `${shown.r},${shown.g},${shown.b},${Math.round(color.a * 100)}`;
}

/** Stands for a background too long to read per element: it is the sender's picture. */
const LONG_BACKGROUND = "url(long-background)";

/**
 * The style rules of a document's sheets, including those inside `@media` and `@supports`. The
 * frame's rules belong to its own window, so they are told apart by what they hold.
 */
function styleRules(document: Document): ReadonlyArray<CSSStyleRule> {
  const rules: Array<CSSStyleRule> = [];
  const visit = (list: CSSRuleList) => {
    for (const rule of list) {
      if ("selectorText" in rule && "style" in rule) rules.push(rule as CSSStyleRule);
      else if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      visit(sheet.cssRules);
    } catch {}
  }
  return rules;
}

/**
 * The selectors of the sender's rules that set a background picture too long to be a colour,
 * such as a gradient of a thousand stops. Reading such a background's computed value costs its
 * whole length on every element it applies to, so these are found once, rule by rule, and the
 * elements they match are taken for pictures without reading it. Null when there are none.
 */
function longBackgroundSelector(document: Document): string | null {
  const selectors: Array<string> = [];
  for (const rule of styleRules(document)) {
    const image = rule.style.getPropertyValue("background-image");
    if (image.length <= MAX_GRADIENT_LENGTH) continue;
    try {
      document.documentElement.matches(rule.selectorText);
      selectors.push(rule.selectorText);
    } catch {}
  }
  return selectors.length === 0 ? null : selectors.join(",");
}

const DARK_SCHEME = /prefers-color-scheme\s*:\s*dark/i;
const INHERITS = /^(inherit|unset|currentcolor|revert|revert-layer)$/i;

function activeRuleSelector(
  document: Document,
  property: string,
  onlyDark: boolean,
): string | null {
  const view = document.defaultView as (Window & typeof globalThis) | null;
  if (view === null) return null;
  const selectors: Array<string> = [];
  const visit = (list: CSSRuleList, isDark: boolean) => {
    for (const rule of list) {
      if ("selectorText" in rule) {
        const styleRule = rule as CSSStyleRule;
        if (onlyDark && !isDark) continue;
        const value = styleRule.style.getPropertyValue(property).trim();
        const inheritsColor = property === "color" && INHERITS.test(value);
        if (value === "" || inheritsColor) continue;
        try {
          document.documentElement.matches(styleRule.selectorText);
          selectors.push(styleRule.selectorText);
        } catch {}
      } else if ("cssRules" in rule) {
        const isSupports = rule instanceof view.CSSSupportsRule;
        if (isSupports && !view.CSS.supports(rule.conditionText)) continue;
        const condition = "media" in rule ? (rule as CSSMediaRule).media.mediaText : "";
        if (condition !== "" && !view.matchMedia(condition).matches) continue;
        visit((rule as CSSGroupingRule).cssRules, isDark || DARK_SCHEME.test(condition));
      }
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      visit(sheet.cssRules, false);
    } catch {}
  }
  return selectors.length === 0 ? null : selectors.join(",");
}

/**
 * Reads every shown element's own styles in one pass, before any of them is changed, so the
 * layout is worked out once and never between a change and a read. Each element's computed style
 * is read once, and its size only when it paints a fill or a picture.
 */
function readSnapshots(root: HTMLElement): Map<HTMLElement, Snapshot> {
  const view = root.ownerDocument.defaultView;
  const snapshots = new Map<HTMLElement, Snapshot>();
  if (view === null) return snapshots;
  const gradients = new Map<string, Rgba | null>();
  const gradientColorOf = (image: string, background: Rgba): Rgba | null => {
    if (image.length > MAX_GRADIENT_LENGTH) return null;
    const key = `${image}|${fillKey(background)}`;
    const known = gradients.get(key);
    if (known !== undefined) return known;
    const found = singleColorGradient(image, background);
    gradients.set(key, found);
    return found;
  };
  const longBackgrounds = longBackgroundSelector(root.ownerDocument);
  const backgroundImageOf = (element: HTMLElement, style: CSSStyleDeclaration) => {
    const isLong = longBackgrounds !== null && element.matches(longBackgrounds);
    return isLong ? LONG_BACKGROUND : style.backgroundImage;
  };
  const read = (element: HTMLElement): { readonly textColor: Rgba | null } => {
    const style = view.getComputedStyle(element);
    if (style.display === "none") return NOTHING;
    const ownText = hasOwnText(element);
    const colorValue = style.color;
    const inlineColor = element.style.getPropertyValue("color").trim();
    const color = parseColor(colorValue);
    let textColor = ownText && isShownText(style) ? color : null;
    for (const child of element.children) {
      if (!("style" in child && "offsetWidth" in child)) continue;
      const inside = read(child as HTMLElement);
      textColor = textColor ?? inside.textColor;
    }
    const backgroundImage = backgroundImageOf(element, style);
    const backgroundColor = parseColor(style.backgroundColor);
    const gradientColor =
      backgroundImage === "none" ? null : gradientColorOf(backgroundImage, backgroundColor);
    const isGradientColor = gradientColor !== null;
    const background = gradientColor ?? backgroundColor;
    const hasBackgroundImage = backgroundImage !== "none" && !isGradientColor;
    const paintsBackdrop = background.a > 0 || hasBackgroundImage;
    snapshots.set(element, {
      background,
      hasBackgroundImage,
      isTexture: hasBackgroundImage && isTextureTile(style),
      isGradientColor,
      color,
      colorValue,
      hasInlineColor: inlineColor !== "" && !INHERITS.test(inlineColor),
      borders: bordersOf(style),
      fontFamily: ownText ? style.fontFamily : "",
      fontWeight: ownText ? Number.parseInt(style.fontWeight, 10) || 400 : 400,
      width: paintsBackdrop ? element.offsetWidth : 0,
      height: paintsBackdrop ? element.offsetHeight : 0,
      hasOwnText: ownText,
      isTableCell: element.tagName === "TD" || element.tagName === "TH",
      textColor,
    });
    return { textColor };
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
 * Whether a background picture is the sender's paper under text, to give way as paper does: one
 * that covers the page, or a small tile repeated as a texture. Any other picture, such as a hero
 * photo with a headline on it, is the sender's own and stays, with the text on it as sent.
 */
function isPictureAsPaper(snapshot: Snapshot, pageHeight: number): boolean {
  if (!snapshot.hasBackgroundImage || snapshot.textColor === null) return false;
  const coversPage =
    snapshot.height >= pageHeight * PICTURE_PAGE_SHARE && snapshot.width >= PAGE_MIN_WIDTH;
  return coversPage || snapshot.isTexture;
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
 * colour and a picture are kept as they are. A white or grey strip behind a logo is paper like any
 * other, so a card's logo row takes the card's fill; the logo on it is decided for its new ground
 * before the message is shown.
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
  const isPaper = () =>
    isOnGround &&
    snapshot.width >= PAGE_MIN_WIDTH &&
    page.paperColors.some((paper) => isSameColor(paper, original));
  if (isPageSized(snapshot, page.height) || isPaper()) {
    const paint = isSameColor(parent.shown, ground) ? "transparent" : palette.ground;
    return {
      surface: { original, shown: ground, treatment: "themed", level: 0, onPicture: false },
      paint,
    };
  }
  const isDarkVariantPanel = options.keepPanels && luminance(original) < 0.5;
  if (isDarkVariantPanel) return kept;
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

interface Walk {
  readonly color: Rgb;
  readonly reached: boolean;
  readonly steps: number;
}

/** The colour's hue, moved one way in lightness until it stands `ratio` off the surface. */
function walkLightness(start: Oklch, surface: Rgb, ratio: number, direction: 1 | -1): Walk {
  let lightness = start.l;
  let color = written(fromOklch(start));
  for (let steps = 1; lightness > 0 && lightness < 1; steps += 1) {
    lightness = Math.min(1, Math.max(0, lightness + direction * LIGHTNESS_STEP));
    color = written(fromOklch({ l: lightness, c: start.c, h: start.h }));
    if (contrast(color, surface) >= ratio) return { color, reached: true, steps };
  }
  const end = direction === 1 ? WHITE : BLACK;
  return { color: end, reached: contrast(end, surface) >= ratio, steps: Number.POSITIVE_INFINITY };
}

/**
 * The same hue, moved lighter or darker, whichever reaches it sooner, until it stands `ratio` off
 * the surface, checked as the colour is written. When neither way reaches it, the way that comes
 * closest. Null when the colour already stands that far off.
 */
function readableOn(color: Rgb, surface: Rgb, ratio: number): string | null {
  if (contrast(written(color), surface) >= ratio) return null;
  const start = toOklch(color);
  const lighter = walkLightness(start, surface, ratio, 1);
  const darker = walkLightness(start, surface, ratio, -1);
  if (lighter.reached && darker.reached) {
    return css(lighter.steps <= darker.steps ? lighter.color : darker.color);
  }
  if (lighter.reached) return css(lighter.color);
  if (darker.reached) return css(darker.color);
  const lighterStandsOff = contrast(lighter.color, surface) >= contrast(darker.color, surface);
  return css(lighterStandsOff ? lighter.color : darker.color);
}

function greyTextColor(snapshot: Snapshot, stoodOut: number, palette: ThemePalette): string {
  if (stoodOut >= BODY_TEXT_CONTRAST) {
    return snapshot.fontWeight >= HEADING_WEIGHT ? palette.strong : palette.text;
  }
  return stoodOut >= SOFT_TEXT_CONTRAST ? palette.soft : palette.quiet;
}

/**
 * The colour for an element's text, always written so it never follows a colour changed above it.
 * Grey text takes the app's text colour that stands as far from its ground as the sender's did;
 * coloured text keeps its hue and stands as far off, up to the app's body text. Either is made
 * readable on the surface it ends up on, as a solid colour, so see-through text is judged on what
 * is really behind it. On a colour of the sender's, the sender's is kept and moved only as far as
 * reading it needs; on a picture it is kept as sent.
 */
function chooseTextColor(
  snapshot: Snapshot,
  surface: Surface,
  palette: ThemePalette,
  isMadeForDark: () => boolean,
): string {
  if (surface.treatment === "kept" && surface.onPicture) return snapshot.colorValue;
  const color = over(snapshot.color, surface.original);
  let stoodOut = contrast(color, surface.original);
  if (surface.treatment === "kept") {
    if (stoodOut < HIDDEN_CONTRAST) return snapshot.colorValue;
    return readableOn(color, surface.shown, READABLE_CONTRAST) ?? css(color);
  }
  if (stoodOut < HIDDEN_CONTRAST && isMadeForDark()) {
    stoodOut = contrast(over(snapshot.color, surface.shown), surface.shown);
  }
  if (stoodOut < HIDDEN_CONTRAST) return css(surface.shown);
  if (!isNeutral(color)) {
    const bodyText = contrast(parseColor(palette.text), surface.shown);
    const ratio = Math.max(READABLE_CONTRAST, Math.min(stoodOut, bodyText));
    return readableOn(color, surface.shown, ratio) ?? css(color);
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

function hidesATone(surface: Surface): boolean {
  if (surface.treatment === "kept") return false;
  return [BLACK, WHITE].some((tone) => {
    const shown = contrast(tone, surface.shown);
    return shown < READABLE_CONTRAST && shown < contrast(tone, surface.original);
  });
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
 * The document has to be laid out, with the sender's colours still in place, when this runs. The
 * frame takes the app's colour scheme first, so colours a sender wrote for each scheme are read
 * as they will be shown. Returns the pictures whose new ground hides black or white that showed on
 * the sender's, which may need looking at.
 */
export function adaptMessageToTheme(
  document: Document,
  palette: ThemePalette,
  options: AdaptOptions,
): ReadonlyArray<PictureOnNewGround> {
  const body = document.body;
  const pictures: Array<PictureOnNewGround> = [];
  if (body === null) return pictures;
  set(document.documentElement, "color-scheme", palette.isDark ? "dark" : "light");
  const view = document.defaultView;
  const sendersPage = view?.getComputedStyle(document.documentElement).backgroundColor ?? "";
  const snapshots = readSnapshots(body);
  const height = body.scrollHeight;
  const width = body.scrollWidth;
  set(document.documentElement, "background-color", "transparent");
  const paperColors: Array<Rgb> = [];
  for (const snapshot of snapshots.values()) {
    if (paperColors.length >= MAX_PAPER_COLORS) break;
    const isPaper = snapshot.background.a === 1 && isPageSized(snapshot, height);
    const isNew = !paperColors.some((paper) => isSameColor(paper, snapshot.background));
    if (isPaper && isNew) paperColors.push(snapshot.background);
  }
  const page: Page = { width, height, paperColors };
  const darkTextColors = palette.isDark ? activeRuleSelector(document, "color", true) : null;
  const darkPictureSwaps = palette.isDark ? activeRuleSelector(document, "display", true) : null;
  const textColors = darkTextColors === null ? null : activeRuleSelector(document, "color", false);
  const setsOwnColor = (element: HTMLElement) =>
    snapshots.get(element)?.hasInlineColor === true ||
    (textColors !== null && element.matches(textColors));
  const isShownByDarkVariant = (element: HTMLElement) =>
    darkPictureSwaps !== null && element.closest(darkPictureSwaps) !== null;
  const isColoredByDarkVariant = (element: HTMLElement) => {
    if (darkTextColors === null) return false;
    let node = element;
    while (!node.matches(darkTextColors)) {
      const parent = node.parentElement;
      if (parent === null || setsOwnColor(node)) return false;
      const inheritsColor = snapshots.get(parent)?.colorValue === snapshots.get(node)?.colorValue;
      if (!inheritsColor) return false;
      node = parent;
    }
    return true;
  };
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
    const dropsPicture = isPictureAsPaper(read, page.height);
    if (dropsPicture) set(element, "background-image", "none");
    const snapshot = dropsPicture ? { ...read, hasBackgroundImage: false } : read;
    const { surface, paint } = chooseSurface(snapshot, parent, themed, page, palette, options);
    set(element, "background-color", paint);
    if (paint !== null && snapshot.isGradientColor) set(element, "background-image", "none");
    if (snapshot.hasOwnText) {
      const isMadeForDark = () => isColoredByDarkVariant(element);
      const color = chooseTextColor(snapshot, surface, palette, isMadeForDark);
      set(element, "color", color);
    }
    for (const border of snapshot.borders) {
      const color = chooseBorderColor(border.color, parent, palette);
      set(element, `border-${border.side}-color`, color);
    }
    if (snapshot.hasOwnText && takesAppFont(snapshot.fontFamily, options.fonts)) {
      set(element, "font-family", palette.fontFamily);
    }
    if (element.tagName === "IMG" && hidesATone(surface)) {
      pictures.push({
        image: element as HTMLImageElement,
        groundIsDark: isDarkSide(surface.shown),
        backing: css(isShownByDarkVariant(element) ? surface.shown : surface.original),
      });
    }
    const nextThemed = surface.treatment === "kept" ? themed : surface;
    for (const child of element.children) apply(child as HTMLElement, surface, nextThemed);
  };
  apply(body, root, root);
  return pictures;
}
