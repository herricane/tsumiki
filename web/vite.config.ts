import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import siteConfig from "../site.config.json";

// The Worker serves web/dist and /api/* from one origin in production.
// In development, proxy /api to a locally running Worker
// (`cd ../worker && npx wrangler dev`, default port 8787).
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      // index.html brand/SEO strings come from site.config.json (the
      // single config source); non-production builds get noindex so
      // preview deploys are never indexed.
      name: "site-config-html",
      transformIndexHtml(html, ctx) {
        const raw = siteConfig as unknown as Record<string, string>;
        const esc = (v: string) =>
          v.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
        const c = Object.fromEntries(
          Object.entries(raw).map(([k, v]) => [k, typeof v === "string" ? esc(v) : v]),
        ) as Record<string, string>;
        c.productionOrigin = (c.productionOrigin ?? "").replace(/\/$/, "");
        let out = html
          .replaceAll("%SITE_TITLE%", c.title ?? "")
          .replaceAll("%SITE_DESCRIPTION%", c.description ?? "")
          .replaceAll("%SITE_OG_TITLE%", c.ogTitle ?? "")
          .replaceAll("%SITE_OG_DESCRIPTION%", c.ogDescription ?? "")
          .replaceAll("%SITE_ORIGIN%", c.productionOrigin ?? "");
        if ((globalThis as { process?: { env?: Record<string,string> } }).process?.env?.SITE_PREVIEW === "1" || ctx.server) {
          out = out.replace(
            "</head>",
            '    <meta name="robots" content="noindex" />\n  </head>',
          );
        }
        if (out.includes("%SITE_")) throw new Error("unreplaced %SITE_ placeholder in index.html");
        return out;
      },
    },
  ],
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
