// content/<lang>/course.json is the single hand-written source;
// web/src/content.json is generated from it at build time.
import { readFileSync, writeFileSync } from "node:fs";
const config = JSON.parse(readFileSync("site.config.json", "utf8"));
const src = `content/${config.targetLanguage}/course.json`;
writeFileSync("web/src/content.json", readFileSync(src));
console.log(`synced ${src} -> web/src/content.json`);
