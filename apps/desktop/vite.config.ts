import { defineConfig } from "vite-plus";

const isMainProcessExternal = (id: string) =>
  id === "electron" || id.startsWith("electron/") || id === "original-fs";

export default defineConfig({
  run: {
    tasks: {
      build: {
        command: "vp pack",
        dependsOn: ["@maildust/server#build", "@maildust/web#build"],
        cache: false,
      },
    },
  },
  pack: [
    {
      entry: ["src/main.ts"],
      format: "cjs",
      platform: "node",
      outDir: "dist-electron",
      outExtensions: () => ({ js: ".cjs" }),
      dts: false,
      minify: true,
      sourcemap: true,
      clean: true,
      outputOptions: { codeSplitting: false },
      deps: {
        alwaysBundle: (id: string) => !id.startsWith("node:") && !isMainProcessExternal(id),
        neverBundle: isMainProcessExternal,
        onlyBundle: false,
      },
    },
    {
      entry: ["src/preload.ts"],
      format: "cjs",
      platform: "node",
      outDir: "dist-electron",
      outExtensions: () => ({ js: ".cjs" }),
      dts: false,
      minify: true,
      sourcemap: true,
      clean: false,
      deps: {
        alwaysBundle: (id: string) => id.startsWith("@maildust/"),
        neverBundle: isMainProcessExternal,
        onlyBundle: false,
      },
    },
  ],
});
