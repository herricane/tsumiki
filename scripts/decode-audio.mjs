// Restore the pre-generated audio sprite from its base64 text parts.
// The binary mp3 is stored as base64 text (split into parts) so it can
// travel through text-only tooling; run once after cloning, before
// `npm run build` in web/.
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
const dir = new URL("../web/src/assets/ja-audio.mp3.b64.parts/", import.meta.url);
const mp3 = new URL("../web/src/assets/ja-audio.mp3", import.meta.url);
if (!existsSync(mp3)) {
  const parts = readdirSync(dir).sort();
  const b64 = parts.map((p) => readFileSync(new URL(p, dir), "utf8")).join("");
  writeFileSync(mp3, Buffer.from(b64, "base64"));
  console.log("Wrote web/src/assets/ja-audio.mp3");
} else {
  console.log("web/src/assets/ja-audio.mp3 already exists");
}
