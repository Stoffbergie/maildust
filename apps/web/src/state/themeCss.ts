import { themeCssValueFetches, themeCssWithoutDeclarations } from "@maildust/shared/themeCss";

type RuleParent = Pick<CSSStyleSheet, "cssRules" | "deleteRule">;

let themeSheet: CSSStyleSheet | null = null;
let appliedCss: string | null = null;

function isRuleParent(rule: CSSRule): rule is CSSRule & RuleParent {
  return "cssRules" in rule && "deleteRule" in rule && !(rule instanceof CSSKeyframesRule);
}

/** The longhands a var() shorthand leaves reading "" until the browser substitutes it. */
function pendingLonghands(style: CSSStyleDeclaration): Array<string> {
  return Array.from({ length: style.length }, (_, index) => style.item(index)).filter(
    (property) => !property.startsWith("--") && style.getPropertyValue(property) === "",
  );
}

/** Every declaration block the browser finds in `text`, parsed apart from the theme sheet. */
function parsedStyles(text: string): Array<CSSStyleDeclaration> {
  const styles: Array<CSSStyleDeclaration> = [];
  const collect = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if ("style" in rule && rule.style instanceof CSSStyleDeclaration) styles.push(rule.style);
      if ("cssRules" in rule && rule.cssRules instanceof CSSRuleList) collect(rule.cssRules);
    }
  };
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  collect(sheet.cssRules);
  return styles;
}

/**
 * Whether a shorthand `style` leaves pending can load a file. Its text shows in cssText until a
 * later declaration overrides one of its longhands; `hiddenFetches` counts one that then does not
 * come back from parsing cssText.
 */
function pendingShorthandFetches(style: CSSStyleDeclaration, hiddenFetches: boolean): boolean {
  const pending = pendingLonghands(style);
  if (pending.length === 0) return false;
  const text = style.cssText;
  if (themeCssValueFetches(text)) return true;
  if (!hiddenFetches) return false;
  const shown = new Set(parsedStyles(`x{${text}}`).flatMap(pendingLonghands));
  return pending.some((longhand) => !shown.has(longhand));
}

function withoutFetchingShorthands(css: string): string {
  return themeCssWithoutDeclarations(css, (candidate) =>
    [...parsedStyles(candidate), ...parsedStyles(`x{${candidate}}`)].some((style) =>
      pendingShorthandFetches(style, true),
    ),
  );
}

function stripDeclarations(rule: CSSRule): boolean {
  if (!("style" in rule) || !(rule.style instanceof CSSStyleDeclaration)) return false;
  for (let item = rule.style.length - 1; item >= 0; item -= 1) {
    const property = rule.style.item(item);
    if (themeCssValueFetches(rule.style.getPropertyValue(property))) {
      rule.style.removeProperty(property);
    }
  }
  if (pendingShorthandFetches(rule.style, false)) {
    for (const longhand of pendingLonghands(rule.style)) rule.style.removeProperty(longhand);
  }
  return true;
}

/** Keeps only rule shapes it can check, so an at-rule that could load a file is dropped. */
function stripFetches(parent: RuleParent): void {
  for (let index = parent.cssRules.length - 1; index >= 0; index -= 1) {
    const rule = parent.cssRules[index];
    if (rule === undefined) continue;
    const hasStyle = stripDeclarations(rule);
    if (rule instanceof CSSKeyframesRule) {
      for (const frame of rule.cssRules) stripDeclarations(frame);
    } else if (isRuleParent(rule)) {
      stripFetches(rule);
    } else if (rule instanceof CSSPropertyRule) {
      if (themeCssValueFetches(rule.initialValue ?? "")) parent.deleteRule(index);
    } else if (
      !hasStyle &&
      !(rule instanceof CSSLayerStatementRule) &&
      !(rule instanceof CSSNamespaceRule)
    ) {
      parent.deleteRule(index);
    }
  }
}

/** Sanitizes a theme's CSS so it contains no rules or values that could fetch external files. */
export function sanitizeThemeCss(css: string): string {
  if (css.trim() === "") return "";
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(withoutFetchingShorthands(css));
    stripFetches(sheet);
    return Array.from(sheet.cssRules, (rule) => rule.cssText).join("");
  } catch {
    return "";
  }
}

/**
 * Applies a theme's own CSS after the app's styles, without anything that could load a file: the
 * browser parses it first, so escapes are decoded before the same checks T3 Code makes. Mail drawn
 * in a message frame is a separate document, which it never reaches.
 */
export function applyThemeCss(css: string): void {
  if (css === appliedCss) return;
  if (themeSheet === null) {
    themeSheet = window.maildustBootThemeCss ?? new CSSStyleSheet();
    if (!document.adoptedStyleSheets.includes(themeSheet)) {
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, themeSheet];
    }
  }
  try {
    themeSheet.replaceSync(withoutFetchingShorthands(css));
    stripFetches(themeSheet);
    appliedCss = css;
  } catch {
    themeSheet.replaceSync("");
    appliedCss = "";
  }
}
