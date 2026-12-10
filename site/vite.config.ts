// @effect-diagnostics nodeBuiltinImport:off -- Build-time Vite config reads the headers template directly.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite-plus";

const HEADERS_TEMPLATE_PATH = resolve(import.meta.dirname, "_headers");
const CSP_HASHES_TOKEN = "%%CSP_SCRIPT_HASHES%%";

function sha256Hash(source: string): string {
  return `'sha256-${createHash("sha256").update(source, "utf8").digest("base64")}'`;
}

function toUtf8(source: string | Uint8Array): string {
  return typeof source === "string" ? source : Buffer.from(source).toString("utf8");
}

function inlineAssetsAndCsp(): Plugin {
  return {
    name: "maildust-site-inline-and-csp",
    enforce: "post",
    generateBundle(_options, bundle) {
      const inlinedFiles = new Set<string>();
      const scriptHashes = new Set<string>();

      for (const item of Object.values(bundle)) {
        if (item.type !== "asset" || !item.fileName.endsWith(".html")) {
          continue;
        }
        let html = toUtf8(item.source);

        html = html.replace(
          /<link\s+rel="stylesheet"[^>]*href="\/([^"]+\.css)"[^>]*>/g,
          (tag, fileName: string) => {
            const asset = bundle[fileName];
            if (!asset || asset.type !== "asset") {
              return tag;
            }
            inlinedFiles.add(fileName);
            return `<style>${toUtf8(asset.source).trim()}</style>`;
          },
        );

        html = html.replace(
          /<script\s+type="module"[^>]*src="\/([^"]+\.js)"[^>]*><\/script>/g,
          (tag, fileName: string) => {
            const chunk = bundle[fileName];
            if (!chunk || chunk.type !== "chunk") {
              return tag;
            }
            inlinedFiles.add(fileName);
            return `<script type="module">${chunk.code.trim()}</script>`;
          },
        );

        if (/<script[^>]*\bsrc=/.test(html)) {
          this.error(`External <script src=...> was not inlined in ${item.fileName}`);
        }

        for (const match of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
          const attrs = match[1] ?? "";
          const body = match[2] ?? "";
          if (attrs.includes("application/ld+json")) {
            continue;
          }
          scriptHashes.add(sha256Hash(body));
        }

        item.source = html;
      }

      for (const fileName of inlinedFiles) {
        delete bundle[fileName];
      }

      const template = readFileSync(HEADERS_TEMPLATE_PATH, "utf8");
      if (!template.includes(CSP_HASHES_TOKEN)) {
        this.error(`Missing ${CSP_HASHES_TOKEN} placeholder in ${HEADERS_TEMPLATE_PATH}`);
      }
      const hashes = Array.from(scriptHashes).join(" ");
      this.emitFile({
        type: "asset",
        fileName: "_headers",
        source: template.replace(CSP_HASHES_TOKEN, hashes),
      });
    },
  };
}

export default defineConfig({
  plugins: [inlineAssetsAndCsp()],
  build: {
    assetsInlineLimit: 0,
    modulePreload: false,
    cssMinify: "lightningcss",
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        notFound: resolve(import.meta.dirname, "404.html"),
      },
    },
  },
});
