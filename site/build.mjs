import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sourceDir = fileURLToPath(new URL("./public", import.meta.url));
const outputDir = fileURLToPath(new URL("./dist", import.meta.url));

function minifyCss(css) {
  let out = "";
  let quote = "";
  let inComment = false;
  let pendingSpace = false;

  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i];
    const next = css[i + 1];

    if (inComment) {
      if (ch === "*" && next === "/") {
        inComment = false;
        i += 1;
      }
      continue;
    }

    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < css.length) {
        out += next;
        i += 1;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      inComment = true;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (pendingSpace) {
        out += " ";
        pendingSpace = false;
      }
      quote = ch;
      out += ch;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f") {
      pendingSpace = out.length > 0;
      continue;
    }

    if (ch === "{" || ch === "}" || ch === ";" || ch === ",") {
      pendingSpace = false;
      if (ch === "}" && out.endsWith(";")) {
        out = out.slice(0, -1);
      }
      out += ch;
      continue;
    }

    if (pendingSpace) {
      const prev = out[out.length - 1];
      if (prev !== "{" && prev !== "}" && prev !== ";" && prev !== "," && prev !== ":") {
        out += " ";
      }
      pendingSpace = false;
    }

    out += ch;
  }

  return out;
}

rmSync(outputDir, { recursive: true, force: true });
cpSync(sourceDir, outputDir, { recursive: true });

for (const entry of readdirSync(outputDir, { withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".html")) {
    continue;
  }
  const filePath = join(outputDir, entry.name);
  const html = readFileSync(filePath, "utf8");
  const minified = html.replace(/<style>([\s\S]*?)<\/style>/g, (_match, css) => {
    return `<style>${minifyCss(css)}</style>`;
  });
  writeFileSync(filePath, minified);
}
