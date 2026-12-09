import fc from "fast-check";
import { type DefaultTreeAdapterMap, parse, serialize } from "parse5";
import { describe, expect, it } from "vite-plus/test";

import { htmlToPlainText, sanitizeMessageHtml } from "./messageHtml.ts";

type Node = DefaultTreeAdapterMap["node"];

const NO_IMAGES = { inlineImages: new Map<string, string>() };

const tagName = fc.constantFrom(
  "a",
  "div",
  "p",
  "span",
  "table",
  "td",
  "tr",
  "img",
  "link",
  "style",
  "script",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "base",
  "meta",
  "svg",
  "math",
  "title",
  "textarea",
  "noscript",
  "template",
  "plaintext",
  "xmp",
  "body",
  "html",
  "head",
  "blockquote",
  "pre",
  "font",
  "select",
  "option",
  "noembed",
  "frameset",
  "animate",
  "set",
  "use",
  "foreignObject",
  "mglyph",
  "malignmark",
);

const attributeName = fc.constantFrom(
  "href",
  "src",
  "style",
  "onclick",
  "onerror",
  "onload",
  "ONMOUSEOVER",
  "class",
  "rel",
  "type",
  "srcdoc",
  "action",
  "formaction",
  "xlink:href",
  "background",
  "id",
  "http-equiv",
  "content",
  "target",
);

const attributeValue = fc.constantFrom(
  "javascript:alert(1)",
  " JaVaScRiPt:alert(1)",
  "java\tscript:alert(1)",
  "&#106;avascript:alert(1)",
  "vbscript:x",
  "java&#x09;script:alert(1)",
  "&#x6A;avascript:alert(1)",
  "\u0001javascript:alert(1)",
  "url(&#106;avascript:alert(1))",
  "background:\\75 rl(javascript:alert(1))",
  "background:u\\rl(javascript:alert(1))",
  "x:expr/**/ession(alert(1))",
  "data:text/html,<script>alert(1)</script>",
  "https://example.com/a.png",
  "cid:part1",
  "stylesheet",
  "x:expression(alert(1))",
  "background:url(javascript:alert(1))",
  "behavior:url(x.htc)",
  "-moz-binding:url(x)",
  "refresh",
  "0;url=javascript:alert(1)",
  '"><script>alert(1)</script>',
  "</noscript><img src=x onerror=alert(1)>",
  "</style><img src=x onerror=alert(1)>",
  "</title><img src=x onerror=alert(1)>",
  "</textarea><img src=x onerror=alert(1)>",
  "--><img src=x onerror=alert(1)>",
  "' onerror='alert(1)",
  "//evil.example/x",
  "\\\\evil.example\\x",
  "",
);

const text = fc.constantFrom(
  "hello",
  "<",
  ">",
  "&",
  "&lt;script&gt;",
  "</style><script>alert(1)</script>",
  "<\\/style><script>alert(1)<\\/script>",
  "<\\2f style><img src=x onerror=alert(1)>",
  "<!--",
  "-->",
  "<![CDATA[",
  "]]>",
  "<!DOCTYPE html>",
  "<?xml?>",
  "\u0000",
  "</",
  "<script>alert(1)</script>",
  "<img src=x onerror=alert(1)>",
  "@import 'javascript:alert(1)';",
  "@import '//evil.example/x.css';",
  "@import url(//evil.example/x.css);",
  "a{background:url(javascript:alert(1))}",
);

const attribute = fc
  .tuple(attributeName, attributeValue, fc.constantFrom('"', "'", ""))
  .map(([name, value, quote]) => ` ${name}=${quote}${value}${quote}`);

const { markup } = fc.letrec<{ markup: string; element: string }>((tie) => ({
  markup: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    text,
    fc.array(tie("element"), { maxLength: 4 }).map((parts) => parts.join("")),
    tie("element"),
  ),
  element: fc
    .tuple(
      tagName,
      fc.array(attribute, { maxLength: 3 }),
      tie("markup"),
      fc.constantFrom("close", "open", "selfClose"),
    )
    .map(([name, attributes, inner, closing]) => {
      const open = `<${name}${attributes.join("")}`;
      if (closing === "selfClose") return `${open}/>${inner}`;
      if (closing === "open") return `${open}>${inner}`;
      return `${open}>${inner}</${name}>`;
    }),
}));

const FORBIDDEN_ELEMENTS = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "base",
  "meta",
  "frame",
  "frameset",
  "svg",
  "math",
  "template",
  "noscript",
  "textarea",
  "select",
]);

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const LINK_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

function asBrowserReadsIt(address: string): string {
  return address.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "");
}

function isSafeSheet(address: string): boolean {
  const normalized = asBrowserReadsIt(address);
  if (/^[/\\]{2}/.test(normalized)) return false;
  const scheme = SCHEME.exec(normalized)?.[1]?.toLowerCase();
  return scheme === undefined || scheme === "http" || scheme === "https";
}

function isSafeLink(address: string): boolean {
  const normalized = asBrowserReadsIt(address);
  if (/^[/\\]{2}/.test(normalized)) return false;
  const scheme = SCHEME.exec(normalized)?.[1];
  return scheme === undefined || LINK_SCHEMES.has(scheme.toLowerCase());
}
const SAFE_SOURCE = /^(https?:|data:image\/|data:)/i;

const CSS_IMPORT = /@import\s+(['"])(.*?)\1/gi;
const CSS_ADDRESS = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;

function cssProblems(css: string): Array<string> {
  const problems: Array<string> = [];
  if (/expression\s*\(|behavior\s*:|-moz-binding|<\/style/i.test(css)) problems.push(`css ${css}`);
  for (const [, , address] of css.matchAll(CSS_IMPORT)) {
    if (!/^https?:/i.test(address ?? "")) problems.push(`css import ${address}`);
  }
  for (const [, , address] of css.matchAll(CSS_ADDRESS)) {
    if (!/^(https?:|data:)/i.test(address ?? "")) problems.push(`css address ${address}`);
  }
  return problems;
}

function problemsIn(node: Node, found: Array<string>) {
  if ("tagName" in node) {
    if (FORBIDDEN_ELEMENTS.has(node.tagName)) found.push(`element ${node.tagName}`);
    for (const attribute of node.attrs) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim();
      if (name.startsWith("on")) found.push(`handler ${name}`);
      if (name === "srcdoc" || name === "formaction" || name === "action") {
        found.push(`attribute ${name}`);
      }
      if (name === "href" && node.tagName === "a" && !isSafeLink(value)) {
        found.push(`link ${value}`);
      }
      if (name === "href" && node.tagName === "link" && !isSafeSheet(value)) {
        found.push(`sheet ${value}`);
      }
      if ((name === "src" || name === "background") && !SAFE_SOURCE.test(value)) {
        found.push(`source ${value}`);
      }
      if (name === "style") found.push(...cssProblems(value));
    }
    if (node.tagName === "link") {
      const rel = node.attrs.find((attribute) => attribute.name === "rel")?.value ?? "";
      if (rel.toLowerCase() !== "stylesheet") found.push(`link rel ${rel}`);
    }
  }
  if ("tagName" in node && node.tagName === "style") {
    const css = node.childNodes.map((child) => ("value" in child ? child.value : "")).join("");
    found.push(...cssProblems(css));
  }
  if ("childNodes" in node) {
    for (const child of node.childNodes) problemsIn(child, found);
  }
  if ("content" in node) problemsIn(node.content, found);
}

function problemsInDocument(html: string): Array<string> {
  const found: Array<string> = [];
  const frame = `<!doctype html><html><head></head><body>${html}</body></html>`;
  problemsIn(parse(frame, { scriptingEnabled: false }), found);
  return found;
}

describe("sanitizeMessageHtml", () => {
  it("never leaves a script, handler, unsafe address or escaping element", () => {
    fc.assert(
      fc.property(markup, (html) => {
        const sanitized = sanitizeMessageHtml(html, NO_IMAGES);
        if (sanitized === null) return;
        expect(problemsInDocument(sanitized)).toEqual([]);
      }),
      { numRuns: 3000 },
    );
  });

  it("never lets CSS escape stripping break out of a style element", () => {
    const payloads = [
      "<style>a{}<\\/style><script>alert(1)<\\/script></style>",
      "<style>a{}<\\/style><img src=x onerror=alert(1)></style>",
      "<style>a{}<\\/style><form action=https://evil.example></form></style>",
    ];
    for (const payload of payloads) {
      const sanitized = sanitizeMessageHtml(payload, NO_IMAGES);
      expect(sanitized).not.toBeNull();
      expect(problemsInDocument(sanitized ?? "")).toEqual([]);
      expect(sanitized).toMatch(/^<style>[^<]*<\/style>$/);
    }
  });

  it("reparses to an identical tree inside the reader frame", () => {
    fc.assert(
      fc.property(markup, (html) => {
        const sanitized = sanitizeMessageHtml(html, NO_IMAGES);
        if (sanitized === null) return;
        const frame = `<!doctype html><html><head></head><body>${sanitized}</body></html>`;
        const firstTree = serialize(parse(frame, { scriptingEnabled: false }));
        const secondTree = serialize(parse(firstTree, { scriptingEnabled: false }));
        expect(secondTree).toBe(firstTree);
      }),
      { numRuns: 1000 },
    );
  });

  it("never throws on any string", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 300 }), (html) => {
        sanitizeMessageHtml(html, NO_IMAGES);
        htmlToPlainText(html);
      }),
      { numRuns: 2000 },
    );
  });
});
