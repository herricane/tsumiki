// Restore the pre-generated audio sprite from its base64 text parts.
// The binary mp3 is stored as base64 text (split into parts) so it can
// travel through text-only tooling; run once after cloning, before
// `npm run build` in web/.
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
const cfg = JSON.parse(readFileSync(new URL("../site.config.json", import.meta.url), "utf8"));
const dir = new URL("../web/src/assets/ja-audio.mp3.b64.parts/", import.meta.url);
const mp3 = new URL("../web/src/assets/ja-audio.mp3", import.meta.url);
if (cfg.features?.preGeneratedAudio !== true) {
  console.log("preGeneratedAudio off: skipping audio sprite decode");
} else if (!existsSync(mp3)) {
  const parts = readdirSync(dir).sort();
  const b64 = parts.map((p) => readFileSync(new URL(p, dir), "utf8")).join("");
  writeFileSync(mp3, Buffer.from(b64, "base64"));
  console.log("Wrote web/src/assets/ja-audio.mp3");
} else {
  console.log("web/src/assets/ja-audio.mp3 already exists");
}

// Restore favicon PNGs from base64 text (same text-only constraint).
for (const name of ["apple-touch-icon.png","icon-192.png","icon-512.png","favicon-32.png"]) {
  const png = new URL(`../web/public/${name}`, import.meta.url);
  const b64f = new URL(`../web/public/${name}.b64`, import.meta.url);
  if (!existsSync(png) && existsSync(b64f)) {
    writeFileSync(png, Buffer.from(readFileSync(b64f, "utf8"), "base64"));
    console.log(`Wrote web/public/${name}`);
  }
}
