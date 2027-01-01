#!/usr/bin/env node
// Create a one-time admin login link (the no-mail-service way in).
//
// Usage:
//   AUTH_SECRET=<same secret as the Worker> \
//     node scripts/create-login-link.mjs \
//       --email xu6648@gmail.com \
//       --base-url https://tsumiki.<your-subdomain>.workers.dev \
//       [--hours 24] [--out login-link.sql]
//
// The script prints the login URL once and writes SQL that stores
// only the token's HMAC hash in D1. Apply it with:
//   npx wrangler d1 execute tsumiki --remote --file=login-link.sql
// (use --local instead for local development).
// The link opens the login page; the user confirms with a button
// press, and the token is burned on first use.

import { createHmac, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const email = (arg("email") ?? "").trim().toLowerCase();
const baseUrl = (arg("base-url") ?? "").replace(/\/$/, "");
const hours = Number(arg("hours", "24"));
const out = arg("out", "login-link.sql");
const secret = process.env.AUTH_SECRET;

if (!email || !baseUrl || !secret || !Number.isFinite(hours) || hours <= 0) {
  console.error(
    "Usage: AUTH_SECRET=... node scripts/create-login-link.mjs --email <email> --base-url <https://...> [--hours 24] [--out login-link.sql]",
  );
  process.exit(1);
}

const token = randomBytes(32).toString("base64url");
const tokenHash = createHmac("sha256", secret)
  .update(`login-link:${token}`)
  .digest("hex");
const now = Date.now();
const expiresAt = now + Math.round(hours * 60 * 60 * 1000);
const esc = (s) => s.replace(/'/g, "''");

const sql = `-- One-time login link for ${email}; expires ${new Date(expiresAt).toISOString()}.
INSERT INTO login_tokens (token_hash, email, created_at, expires_at)
VALUES ('${tokenHash}', '${esc(email)}', ${now}, ${expiresAt});
`;
writeFileSync(out, sql);

console.log(`Wrote ${out} — apply it to D1, then open this link (valid ${hours}h, single use):`);
console.log(`${baseUrl}/?token=${token}`);
