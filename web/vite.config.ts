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
  },
});
