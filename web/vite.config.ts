import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  base: "./", // The site must work from any folder, such as a GitHub Pages project path.
  server: { proxy: { "/data": "http://127.0.0.1:7432", "/answer": "http://127.0.0.1:7432" } },
  build: {
    outDir: "../internal/site/dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1700, // The layout engine is one large worker file.
    // Fixed names, so writing a site again replaces its files instead of piling up old ones.
    rollupOptions: {
      output: {
        entryFileNames: "assets/[name].js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
});
