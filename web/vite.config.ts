import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Worker serves web/dist and /api/* from one origin in production.
// In development, proxy /api to a locally running Worker
// (`cd ../worker && npx wrangler dev`, default port 8787).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": "http://localhost:8787",
    },
  },
  build: {
    // Course content (content.json / strokes.json) and the audio sprite
    // ship with the bundle; the sprite is emitted as a separate asset.
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        // Split stable vendor + course-data chunks from app code: with
        // immutable /assets caching, a code-only deploy no longer makes
        // returning visitors redownload React or the 900KB course JSON.
        manualChunks(id) {
          // Only React is needed by every page; other deps (react-query,
          // lucide) belong to the lazy signed-in chunk and must not be
          // forced into the landing page's first download.
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id))
            return "vendor";
          if (id.endsWith("content.json") || id.endsWith("audio-manifest.json"))
            return "course-data";
          return undefined;
        },
      },
    },
  },
});
