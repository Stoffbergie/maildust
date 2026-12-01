import { tanstackRouter } from "@tanstack/router-plugin/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

const port = Number(process.env.PORT ?? 5733);
const serverPort = Number(process.env.MAILBRIDGE_PORT ?? 4773);

export default defineConfig({
  plugins: [tanstackRouter({ autoCodeSplitting: true }), react({ compiler: true }), tailwindcss()],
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
