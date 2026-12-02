import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  build: {
    outDir: "dist",
    emptyOutDir: false,
    lib: {
      entry: "src/sw.ts",
      formats: ["iife"],
      name: "aerosServiceWorker",
      fileName: () => "sw.js",
    },
  },
});
