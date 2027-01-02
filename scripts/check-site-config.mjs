// wrangler vars must match site.config.json (single config source).
import { readFileSync } from "node:fs";
const c = JSON.parse(readFileSync("site.config.json", "utf8"));
let bad = 0;
for (const f of ["wrangler.toml", "worker/wrangler.toml"]) {
  const t = readFileSync(f, "utf8");
  for (const [k, v] of [["APP_NAME", c.siteName], ["APP_SHORT_NAME", c.siteNameShort], ["APP_ORIGIN", c.productionOrigin]]) {
    if (!t.includes(`${k} = "${v}"`)) { console.error(`${f}: ${k} != site.config (${v})`); bad++; }
  }
}
if (!c.productionOrigin) { console.error("productionOrigin missing"); bad++; }
process.exit(bad ? 1 : 0);
