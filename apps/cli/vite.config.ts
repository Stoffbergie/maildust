import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: { maildust: "src/bin.ts" },
    outDir: "dist",
    format: "esm",
    platform: "node",
    minify: true,
    sourcemap: true,
    clean: true,
    deps: {
      alwaysBundle: (id: string) => !id.startsWith("node:"),
      onlyBundle: false,
    },
    banner: { js: "#!/usr/bin/env node\n" },
  },
});
