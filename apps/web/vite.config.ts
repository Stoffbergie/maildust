// @effect-diagnostics nodeBuiltinImport:off -- The build copies the PDF preview's own files.
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { defineConfig, type Plugin } from "vite-plus";

const PDF_ASSET_ROOT = NodePath.join(import.meta.dirname, "node_modules/pdfjs-dist");
const PDF_ASSET_PREFIX = "pdfjs";
const PDF_ASSET_FOLDERS: Readonly<Record<string, (name: string) => boolean>> = {
  cmaps: (name) => name.endsWith(".bcmap") || name.startsWith("LICENSE"),
  standard_fonts: (name) =>
    name.endsWith(".pfb") || name.endsWith(".ttf") || name.startsWith("LICENSE"),
  wasm: (name) => name.endsWith("_nowasm_fallback.js") || name.startsWith("LICENSE"),
};

function pdfAssetFiles(): ReadonlyArray<{ readonly published: string; readonly source: string }> {
  return Object.entries(PDF_ASSET_FOLDERS).flatMap(([folder, wanted]) =>
    NodeFS.readdirSync(NodePath.join(PDF_ASSET_ROOT, folder))
      .filter(wanted)
      .map((name) => ({
        published: `${PDF_ASSET_PREFIX}/${folder}/${name}`,
        source: NodePath.join(PDF_ASSET_ROOT, folder, name),
      })),
  );
}

/**
 * The PDF preview's character maps, standard fonts and the decoders used instead of WebAssembly,
 * served from the app's own origin under `/pdfjs/`, as the packaged app's policy allows.
 */
function pdfAssets(): Plugin {
  return {
    name: "maildust-pdf-assets",
    configureServer(server) {
      const files = new Map(pdfAssetFiles().map((file) => [`/${file.published}`, file.source]));
      server.middlewares.use((request, response, next) => {
        const source = files.get((request.url ?? "").split("?")[0] ?? "");
        if (source === undefined) return next();
        const type = source.endsWith(".js") ? "text/javascript" : "application/octet-stream";
        response.setHeader("content-type", type);
        response.end(NodeFS.readFileSync(source));
      });
    },
    generateBundle() {
      for (const file of pdfAssetFiles()) {
        this.emitFile({
          type: "asset",
          fileName: file.published,
          source: NodeFS.readFileSync(file.source),
        });
      }
    },
  };
}

const port = Number(process.env.PORT ?? 5733);
const serverPort = Number(process.env.MAILDUST_PORT ?? 4773);

export default defineConfig({
  plugins: [
    tanstackRouter({ autoCodeSplitting: true }),
    react({ compiler: true }),
    tailwindcss(),
    pdfAssets(),
  ],
  resolve: {
    tsconfigPaths: true,
    dedupe: ["react", "react-dom"],
  },
  server: {
    host: "localhost",
    port,
    strictPort: true,
    proxy: {
      "/ws": { target: `http://127.0.0.1:${serverPort}`, ws: true, changeOrigin: false },
      "/sender-icon": { target: `http://127.0.0.1:${serverPort}`, changeOrigin: false },
      "/message-picture": { target: `http://127.0.0.1:${serverPort}`, changeOrigin: false },
      "/message-resource": { target: `http://127.0.0.1:${serverPort}`, changeOrigin: false },
      "/attachment-picture": { target: `http://127.0.0.1:${serverPort}`, changeOrigin: false },
      "/attachment-file": { target: `http://127.0.0.1:${serverPort}`, changeOrigin: false },
      "/theme-background": { target: `http://127.0.0.1:${serverPort}`, changeOrigin: false },
    },
  },
  css: {
    devSourcemap: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
  },
});
