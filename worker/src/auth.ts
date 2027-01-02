// Email + password accounts (open registration), Google/GitHub OAuth,
// password reset by emailed single-use link (Resend), and one-time
// admin login links as the no-mail-service fallback.
// The old email one-time-code sign-in is retired: its routes answer
// 410 Gone (see index.ts) and no code is issued or verified here.
//
// Security shape:
// - Passwords: PBKDF2-HMAC-SHA256, 100k iterations, per-user salt.
// - Tokens/session ids are never stored raw: D1 holds
//   HMAC-SHA256(value, AUTH_SECRET) hex digests only.
// - Abuse guard on login/register/login-link: Workers Rate Limiting
//   bindings (per IP / per email, per minute) plus D1 attempt records
//   keyed by HMAC hashes of the email/IP (never raw identifiers),
//   kept 7 days. Login failures cool down progressively per
//   (email, IP) pair so a stranger cannot lock the owner out from
//   elsewhere; thresholds are generous for humans (see PROJECT.md).
// - Unknown-email logins run a dummy PBKDF2 verify so response time
//   does not reveal whether an account exists.
// - Optional Turnstile bot check when both keys are configured.
// - Sessions: 32 random bytes in an HttpOnly cookie, 30 days, stored
//   hashed in D1 so logout/revocation is a row delete.

import { all, first, run } from "./db";
import { ensureMistakeStreakColumns } from "./logic";
import type { Env } from "./env";

export const SESSION_COOKIE = "tsumiki_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// Abuse-guard thresholds (PROJECT.md §1): generous for humans,
// expensive for scripts. Cooldowns apply per (email, IP) pair.
const ATTEMPT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_COOLDOWNS: Array<[failures: number, cooldownMs: number]> = [
  [12, 15 * 60 * 1000],
  [8, 5 * 60 * 1000],
  [5, 60 * 1000],
];
const REGISTER_PER_IP_HOUR = 20;
// Password-reset mail caps (per submitted email / per IP, per hour).
// Excess requests still answer neutrally, they just send nothing,
// so the caps cannot be used to probe account existence.
const RESET_PER_EMAIL_HOUR = 3;
const RESET_PER_IP_HOUR = 10;
const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
// Global per-email login-failure ceiling (distributed stuffing cap).
// High enough that locking a victim out needs sustained effort, and
// the window slides so recovery is automatic.
const LOGIN_FAIL_PER_EMAIL_HOUR = 40;
const MAX_SESSIONS_PER_USER = 10;
const COMMON_PASSWORDS = new Set([
  "12345678", "123456789", "1234567890", "password", "password1",
  "qwerty123", "11111111", "00000000", "abc12345", "iloveyou",
  "admin123", "letmein123", "88888888", "66666666", "a1234567",
  "1234567a", "password123", "qwertyuiop", "1q2w3e4r", "zxcvbnm123",
]);

export interface AuthedUser {
  id: string;
  email: string;
  // Opaque per-session epoch (truncated HMAC of the session token).
  // The client keys its local progress snapshot by userId+epoch so a
  // response issued for one account/session can never be persisted
  // as another account's snapshot (audit B4). Only set by requireUser.
  sessionEpoch?: string;
}

export class AuthError extends Error {
  status: number;
  code: string;
  retryAfterSec?: number;
  constructor(status: number, code: string, message: string, retryAfterSec?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}


function requireSecret(env: Env): string {
  if (!env.AUTH_SECRET) {
    throw new AuthError(
      500,
      "auth_not_configured",
      "服务端尚未配置 AUTH_SECRET，无法登录。请联系部署者。",
    );
  }
  return env.AUTH_SECRET;
}

async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function getOrCreateUser(
  env: Env,
  email: string,
): Promise<AuthedUser> {
  const existing = await first<AuthedUser>(
    env.DB,
    "SELECT id, email FROM users WHERE email = ?",
    email,
  );
  if (existing) return existing;
  const user = { id: crypto.randomUUID(), email };
  await run(
    env.DB,
    "INSERT OR IGNORE INTO users (id, email, created_at) VALUES (?, ?, ?)",
    user.id,
    email,
    Date.now(),
  );
  const created = await first<AuthedUser>(
    env.DB,
    "SELECT id, email FROM users WHERE email = ?",
    email,
  );
  if (!created) throw new Error("无法创建用户");
  return created;
}

async function createSession(
  env: Env,
  userId: string,
): Promise<{ cookie: string }> {
  const token = randomToken();
  const now = Date.now();
  await run(
    env.DB,
    "INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
    await hmacHex(requireSecret(env), `session:${token}`),
    userId,
    now,
    now + SESSION_TTL_MS,
    now,
  );
  // Cap live sessions per account; oldest are evicted first.
  await run(
    env.DB,
    `DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN
       (SELECT token_hash FROM sessions WHERE user_id = ?
        ORDER BY created_at DESC LIMIT ?)`,
    userId, userId, MAX_SESSIONS_PER_USER,
  );
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return {
    cookie: `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`,
  };
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function sessionTokenFrom(request: Request): string | null {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return rest.join("=") || null;
  }
  return null;
}

export async function requireUser(
  env: Env,
  request: Request,
): Promise<AuthedUser> {
  const token = sessionTokenFrom(request);
  if (!token || !env.AUTH_SECRET) {
    throw new AuthError(401, "unauthorized", "请先登录。");
  }
  const row = await first<AuthedUser & { expires_at: number }>(
    env.DB,
    `SELECT u.id, u.email, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`,
    await hmacHex(env.AUTH_SECRET, `session:${token}`),
  );
  if (!row || row.expires_at <= Date.now()) {
    throw new AuthError(401, "unauthorized", "登录已过期，请重新登录。");
  }
  const sessionEpoch = (
    await hmacHex(env.AUTH_SECRET, `session-epoch:${token}`)
  ).slice(0, 24);
  return { id: row.id, email: row.email, sessionEpoch };
}

export async function logout(env: Env, request: Request): Promise<void> {
  const token = sessionTokenFrom(request);
  if (token && env.AUTH_SECRET) {
    await run(
      env.DB,
      "DELETE FROM sessions WHERE token_hash = ?",
      await hmacHex(env.AUTH_SECRET, `session:${token}`),
    );
  }
}

export async function useLoginLink(
  env: Env,
  request: Request,
  token: string,
): Promise<{ user: AuthedUser; cookie: string }> {
  const secret = requireSecret(env);
  await ensureAuthSchema(env);
  await guardRateLimit(env, request, "login_link");
  const invalid = () =>
    new AuthError(401, "invalid_link", "登录链接无效或已过期，请重新获取。");
  if (!token) throw invalid();
  const tokenHash = await hmacHex(secret, `login-link:${token}`);
  const row = await first<{
    email: string;
    expires_at: number;
    used_at: number | null;
  }>(
    env.DB,
    "SELECT email, expires_at, used_at FROM login_tokens WHERE token_hash = ?",
    tokenHash,
  );
  if (!row || row.used_at !== null || row.expires_at <= Date.now()) {
    throw invalid();
  }
  // Single use: claim the token before issuing the session.
  const claimed = await run(
    env.DB,
    "UPDATE login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL",
    Date.now(),
    tokenHash,
  );
  if ((claimed.meta.changes ?? 0) === 0) throw invalid();
  const user = await getOrCreateUser(env, row.email);
  const { cookie } = await createSession(env, user.id);
  return { user, cookie };
}

// ---- Email + password & OAuth (open registration) ----
// Passwords: PBKDF2-HMAC-SHA256, 100k iterations, per-user salt,
// stored as pbkdf2$iterations$saltB64$hashB64. Registration only
// creates new accounts; it never claims an existing one (audit B1).
let migrated = false;
async function ensureAuthSchema(env: Env): Promise<void> {
  if (migrated) return;
  const cols = await env.DB.prepare("PRAGMA table_info(users)").all<{name:string}>();
  if (!cols.results.some((c) => c.name === "password_hash")) {
    await env.DB.prepare("ALTER TABLE users ADD COLUMN password_hash TEXT").run();
  }
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS oauth_accounts (
    provider TEXT NOT NULL, provider_user_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL,
    PRIMARY KEY (provider, provider_user_id))`).run();
  // Abuse-guard records. Identifiers are HMAC hashes only (email/IP),
  // never raw values; rows older than the retention window are pruned
  // opportunistically on write.
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS auth_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    identifier_hash TEXT NOT NULL,
    ip_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL)`).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_auth_attempts_kind_id_time ON auth_attempts(kind, identifier_hash, created_at)",
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_auth_attempts_ip_time ON auth_attempts(ip_hash, created_at)",
  ).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS login_failures (
    pair_hash TEXT PRIMARY KEY,
    fail_count INTEGER NOT NULL DEFAULT 0,
    window_start INTEGER NOT NULL,
    locked_until INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL)`).run();
  // Password-reset tokens: HMAC hash only, single use, 30 min TTL.
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS password_reset_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER)`).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens(user_id)",
  ).run();
  // In-app question feedback (see logic.ts submitQuestionReport).
  // Created here too so export/delete never hit a missing table.
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS question_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id),
    category TEXT NOT NULL CHECK (category IN ('wrong_answer','wrong_audio','unclear','other')),
    note TEXT NOT NULL DEFAULT '',
    exercise_key TEXT NOT NULL,
    lesson_id TEXT NOT NULL,
    exercise_type TEXT NOT NULL,
    prompt TEXT NOT NULL DEFAULT '',
    expected_answer TEXT NOT NULL DEFAULT '',
    audio_text TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','ignored')),
    created_at INTEGER NOT NULL)`).run();
  migrated = true;
}
function b64(bytes: Uint8Array): string {
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, key, 256);
  return `pbkdf2$100000$${b64(salt)}$${b64(new Uint8Array(bits))}`;
}
async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, iter, saltB64, hashB64] = stored.split("$");
  if (!iter || !saltB64 || !hashB64) return false;
  const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: Number(iter), hash: "SHA-256" }, key, 256);
  const got = b64(new Uint8Array(bits));
  let diff = got.length ^ hashB64.length;
  for (let i = 0; i < Math.min(got.length, hashB64.length); i++) diff |= got.charCodeAt(i) ^ hashB64.charCodeAt(i);
  return diff === 0;
}

// ---- Abuse guard: rate limits, login cooldown, Turnstile ----
// Identifiers are only ever stored/compared as HMAC hashes.
function clientIp(request: Request): string {
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  // IPv6: key on the /64 prefix so rotating addresses inside one
  // allocation cannot mint fresh rate-limit buckets.
  if (ip.includes(":")) {
    const parts = ip.split(":");
    return parts.slice(0, 4).join(":") + "::/64";
  }
  return ip;
}

async function identifierHash(env: Env, kind: string, value: string): Promise<string> {
  return hmacHex(requireSecret(env), `${kind}:${value}`);
}

async function recordAttempt(
  env: Env,
  kind: string,
  identifierHashValue: string,
  ipHash: string,
): Promise<void> {
  const now = Date.now();
  try {
    await run(
      env.DB,
      "INSERT INTO auth_attempts (kind, identifier_hash, ip_hash, created_at) VALUES (?, ?, ?, ?)",
      kind,
      identifierHashValue,
      ipHash,
      now,
    );
  } catch (e) {
    // Audit writes are fail-open: exhausting D1 write quota must not
    // by itself take login down (session writes still gate success).
    console.warn("auth attempt record failed", e);
    return;
  }
  // Retention prune (7 days) is probabilistic (~1/50 writes) plus a
  // daily Cron Trigger, so anonymous traffic cannot amplify D1
  // writes with a DELETE pair on every request.
  if (crypto.getRandomValues(new Uint8Array(1))[0]! < 5) {
    await pruneAuthRecords(env);
  }
}

/** Daily Cron Trigger + probabilistic prune share this. */
export async function pruneAuthRecords(env: Env): Promise<void> {
  await ensureAuthSchema(env);
  const cutoff = Date.now() - ATTEMPT_RETENTION_MS;
  // Bounded batches so cleanup itself cannot spike write quota.
  await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_attempts WHERE id IN (SELECT id FROM auth_attempts WHERE created_at < ? LIMIT 1000)").bind(cutoff),
    env.DB.prepare("DELETE FROM login_failures WHERE pair_hash IN (SELECT pair_hash FROM login_failures WHERE updated_at < ? LIMIT 1000)").bind(cutoff),
    env.DB.prepare("DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at <= ? LIMIT 1000)").bind(Date.now()),
    env.DB.prepare("DELETE FROM otp_codes WHERE id IN (SELECT id FROM otp_codes WHERE expires_at < ? LIMIT 1000)").bind(cutoff),
    env.DB.prepare("DELETE FROM login_tokens WHERE token_hash IN (SELECT token_hash FROM login_tokens WHERE expires_at < ? LIMIT 1000)").bind(cutoff),
    env.DB.prepare("DELETE FROM password_reset_tokens WHERE token_hash IN (SELECT token_hash FROM password_reset_tokens WHERE expires_at < ? LIMIT 1000)").bind(cutoff),
  ]);
}

async function countAttempts(
  env: Env,
  kind: string,
  column: "identifier_hash" | "ip_hash",
  hash: string,
  sinceMs: number,
): Promise<number> {
  const row = await first<{ n: number }>(
    env.DB,
    `SELECT COUNT(*) AS n FROM auth_attempts WHERE kind = ? AND ${column} = ? AND created_at > ?`,
    kind,
    hash,
    Date.now() - sinceMs,
  );
  return row?.n ?? 0;
}

function tooMany(message: string, retryAfterSec = 60): AuthError {
  return new AuthError(429, "rate_limited", message, retryAfterSec);
}

/**
 * Coarse per-minute limits via Workers Rate Limiting bindings.
 * Bindings are optional (local/self-hosted runs may lack them);
 * D1 counters below still apply. Keys are hashes, never raw email/IP.
 */
async function guardRateLimit(
  env: Env,
  request: Request,
  kind: "login" | "register" | "login_link" | "forgot" | "reset",
  email?: string,
): Promise<{ ipHash: string; emailHash: string | null }> {
  const ipHash = await identifierHash(env, "ip", clientIp(request));
  const emailHash = email ? await identifierHash(env, "email", email) : null;
  // NOTE: no per-email pre-auth limiter. Counting every attempt
  // against the email key would let anyone lock the account owner
  // out by flooding their address; email-level abuse is capped by
  // the D1 failure ceiling in loginPassword instead.
  // forgot/reset reuse the existing bindings (same free-plan wall):
  // forgot shares the login-link bucket, reset shares login's.
  const checks: Array<[RateLimit | undefined, string]> =
    kind === "login" || kind === "reset"
      ? [[env.LOGIN_IP_LIMITER, `ip:${ipHash}`]]
      : kind === "register"
        ? [[env.REGISTER_IP_LIMITER, `ip:${ipHash}`]]
        : [[env.LOGIN_LINK_IP_LIMITER, `ip:${ipHash}`]];
  for (const [limiter, key] of checks) {
    if (!limiter) {
      const host = new URL(request.url).hostname;
      if (host !== "localhost" && host !== "127.0.0.1") {
        console.warn(`rate limit binding missing for ${kind}; D1 wall only`);
      }
      continue;
    }
    const { success } = await limiter.limit({ key });
    if (!success) throw tooMany("操作太频繁，请稍等一分钟再试。");
  }
  return { ipHash, emailHash };
}

/**
 * Optional Turnstile verification. Disabled unless BOTH the public
 * site key (var) and the secret key are configured, so production
 * without keys behaves exactly as before.
 */
async function verifyTurnstile(
  env: Env,
  request: Request,
  token: string | undefined,
): Promise<void> {
  if (!env.TURNSTILE_SITE_KEY || !env.TURNSTILE_SECRET_KEY) return;
  if (!token) {
    throw new AuthError(400, "turnstile_required", "请先完成人机验证。");
  }
  interface Siteverify { success?: boolean; hostname?: string; "error-codes"?: string[] }
  let data: Siteverify | null = null;
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        secret: env.TURNSTILE_SECRET_KEY,
        response: token,
        // siteverify rejects a non-IP remoteip; omit when unknown
        // (local dev has no cf-connecting-ip header).
        ...(clientIp(request) !== "unknown"
          ? { remoteip: clientIp(request) }
          : {}),
      }),
    });
    data = (await res.json().catch(() => null)) as Siteverify | null;
  } catch (e) {
    console.warn("turnstile siteverify unreachable", e);
    data = null;
  }
  if (!data) {
    // Upstream unreachable: fail closed, but say it is temporary
    // (503) rather than blaming the user (400).
    throw new AuthError(503, "turnstile_unavailable", "人机验证服务暂时不可用，请稍后重试。");
  }
  // Official test secrets answer with hostname "example.com"; accept
  // that only on localhost so a misconfigured production secret can
  // never become a bypass.
  const reqHost = new URL(request.url).hostname;
  const isLocalTest =
    env.TURNSTILE_SECRET_KEY === "1x0000000000000000000000000000000AA" &&
    (reqHost === "localhost" || reqHost === "127.0.0.1");
  const hostOk = isLocalTest || !data.hostname || data.hostname === reqHost;
  if (!data.success || !hostOk) {
    console.warn("turnstile verify failed", data["error-codes"] ?? "no-response");
    throw new AuthError(400, "turnstile_failed", "人机验证未通过，请重试。");
  }
}

export function turnstileSiteKey(env: Env): string | null {
  return env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY
    ? env.TURNSTILE_SITE_KEY
    : null;
}

// Login-failure cooldown, keyed by the (email, IP) pair hash.
async function checkLoginCooldown(env: Env, pairHash: string): Promise<void> {
  const row = await first<{ locked_until: number }>(
    env.DB,
    "SELECT locked_until FROM login_failures WHERE pair_hash = ?",
    pairHash,
  );
  const remaining = (row?.locked_until ?? 0) - Date.now();
  if (remaining > 0) {
    const minutes = Math.max(1, Math.ceil(remaining / 60000));
    throw tooMany(`登录失败次数较多，请 ${minutes} 分钟后再试。`, Math.ceil(remaining / 1000));
  }
}

async function noteLoginFailure(env: Env, pairHash: string): Promise<void> {
  const now = Date.now();
  const row = await first<{ fail_count: number; window_start: number }>(
    env.DB,
    "SELECT fail_count, window_start FROM login_failures WHERE pair_hash = ?",
    pairHash,
  );
  const inWindow = row && now - row.window_start < LOGIN_FAIL_WINDOW_MS;
  const count = inWindow ? row.fail_count + 1 : 1;
  const windowStart = inWindow ? row.window_start : now;
  const cooldown = LOGIN_COOLDOWNS.find(([n]) => count >= n)?.[1] ?? 0;
  await run(
    env.DB,
    `INSERT INTO login_failures (pair_hash, fail_count, window_start, locked_until, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(pair_hash) DO UPDATE SET
       fail_count = excluded.fail_count,
       window_start = excluded.window_start,
       locked_until = excluded.locked_until,
       updated_at = excluded.updated_at`,
    pairHash,
    count,
    windowStart,
    cooldown ? now + cooldown : 0,
    now,
  );
}

async function clearLoginFailures(env: Env, pairHash: string): Promise<void> {
  await run(env.DB, "DELETE FROM login_failures WHERE pair_hash = ?", pairHash);
}

// Fixed dummy hash so unknown-email logins pay the same PBKDF2 cost
// as real ones (no timing oracle for account existence).
const DUMMY_PASSWORD_HASH =
  "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

function assertPasswordStrength(password: string, email: string): void {
  if (password.length < 8) throw new AuthError(400, "weak_password", "密码至少 8 位。");
  if (COMMON_PASSWORDS.has(password.toLowerCase()) || password.toLowerCase() === email.split("@")[0]) {
    throw new AuthError(400, "weak_password", "这个密码太常见了，请换一个。");
  }
}

export async function register(
  env: Env,
  request: Request,
  rawEmail: string,
  password: string,
  turnstileToken?: string,
) {
  await ensureAuthSchema(env);
  const email = rawEmail.trim().toLowerCase();
  assertPasswordStrength(password, email);
  const { ipHash, emailHash } = await guardRateLimit(env, request, "register", email);
  await verifyTurnstile(env, request, turnstileToken);
  const existing = await first<AuthedUser & { password_hash: string | null }>(env.DB, "SELECT id,email,password_hash FROM users WHERE email=?", email);
  // Existing-email conflicts answer 409 without consuming any quota,
  // so nobody can burn a victim's registration allowance. Registration
  // NEVER claims an existing account (audit B1): a passwordless
  // account (OAuth / login-link / seed) can only gain a password from
  // an authenticated session in Settings, never by re-registering.
  if (existing) {
    throw new AuthError(
      409,
      "email_taken",
      existing.password_hash
        ? "该邮箱已注册，请直接登录。"
        : "该邮箱已注册，请用原登录方式登录；如需设置密码，登录后在设置页设置。",
    );
  }
  // D1 second wall: successful registrations per IP per hour
  // (shared-NAT friendly; scripts still hit the per-minute binding).
  const ipCount = await countAttempts(env, "register", "ip_hash", ipHash, 60 * 60 * 1000);
  if (ipCount >= REGISTER_PER_IP_HOUR) {
    throw tooMany("注册太频繁，请稍后再试。", 3600);
  }
  const hash = await hashPassword(password);
  const user: AuthedUser = { id: crypto.randomUUID(), email };
  try {
    await run(env.DB, "INSERT INTO users (id,email,created_at,password_hash) VALUES (?,?,?,?)", user.id, email, Date.now(), hash);
  } catch {
    // Lost a concurrent-registration race on the unique email.
    throw new AuthError(409, "email_taken", "该邮箱已注册，请直接登录。");
  }
  await recordAttempt(env, "register", emailHash!, ipHash);
  const { cookie } = await createSession(env, user.id);
  return { user, cookie };
}
export async function loginPassword(
  env: Env,
  request: Request,
  rawEmail: string,
  password: string,
  turnstileToken?: string,
) {
  await ensureAuthSchema(env);
  const email = rawEmail.trim().toLowerCase();
  const { ipHash, emailHash } = await guardRateLimit(env, request, "login", email);
  await verifyTurnstile(env, request, turnstileToken);
  const pairHash = await identifierHash(env, "login-pair", `${emailHash}:${ipHash}`);
  await checkLoginCooldown(env, pairHash);
  // Distributed-stuffing ceiling: only trips when failures come
  // from many distinct IPs, so one attacker cannot lock the owner
  // out (their own pair cooldown already throttles a single IP).
  const emailFailRow = await first<{ n: number; ips: number }>(
    env.DB,
    `SELECT COUNT(*) AS n, COUNT(DISTINCT ip_hash) AS ips FROM auth_attempts
      WHERE kind = 'login_fail' AND identifier_hash = ? AND created_at > ?`,
    emailHash!,
    Date.now() - 60 * 60 * 1000,
  );
  if ((emailFailRow?.n ?? 0) >= LOGIN_FAIL_PER_EMAIL_HOUR && (emailFailRow?.ips ?? 0) >= 5) {
    throw tooMany("该账号登录失败次数较多，请稍后再试。", 600);
  }
  const row = await first<AuthedUser & { password_hash: string | null }>(env.DB, "SELECT id,email,password_hash FROM users WHERE email=?", email);
  // Always pay the PBKDF2 cost, account or not (timing equalization).
  const ok = await verifyPassword(password, row?.password_hash ?? DUMMY_PASSWORD_HASH);
  if (!row?.password_hash || !ok) {
    await noteLoginFailure(env, pairHash);
    await recordAttempt(env, "login_fail", emailHash!, ipHash);
    throw new AuthError(401, "invalid_credentials", "邮箱或密码不正确。");
  }
  await clearLoginFailures(env, pairHash);
  const { cookie } = await createSession(env, row.id);
  return { user: { id: row.id, email: row.email }, cookie };
}

// ---- Account security: change/set password, revoke sessions ----
// What the settings page needs to render the right form.
export async function accountSecurity(env: Env, user: AuthedUser) {
  await ensureAuthSchema(env);
  const row = await first<{ password_hash: string | null }>(
    env.DB, "SELECT password_hash FROM users WHERE id=?", user.id);
  const oauth = await all<{ provider: string }>(
    env.DB, "SELECT provider FROM oauth_accounts WHERE user_id=?", user.id);
  return {
    email: user.email,
    hasPassword: Boolean(row?.password_hash),
    oauthProviders: oauth.map((o) => o.provider),
  };
}

/**
 * Change password (current password required), or set a first
 * password for OAuth-only accounts (no current password exists).
 * Other sessions are revoked; the current session stays signed in.
 */
export async function changePassword(
  env: Env,
  request: Request,
  user: AuthedUser,
  input: { currentPassword?: string; newPassword: string },
): Promise<{ ok: true; hadPassword: boolean; cookie: string }> {
  await ensureAuthSchema(env);
  const row = await first<{ password_hash: string | null }>(
    env.DB, "SELECT password_hash FROM users WHERE id=?", user.id);
  if (!row) throw new AuthError(404, "user_not_found", "账号不存在。");
  assertPasswordStrength(input.newPassword, user.email);
  if (!row.password_hash) {
    // Setting a first password turns a possibly-stolen session into
    // permanent control, so require a fresh sign-in (<= 30 min).
    const token = sessionTokenFrom(request);
    const sess = token && env.AUTH_SECRET
      ? await first<{ created_at: number }>(
          env.DB, "SELECT created_at FROM sessions WHERE token_hash=?",
          await hmacHex(env.AUTH_SECRET, `session:${token}`))
      : null;
    if (!sess || Date.now() - sess.created_at > 30 * 60 * 1000) {
      throw new AuthError(401, "reauth_required", "为安全起见，请重新登录后再设置密码。");
    }
  }
  if (row.password_hash) {
    if (!input.currentPassword || !(await verifyPassword(input.currentPassword, row.password_hash))) {
      throw new AuthError(401, "invalid_credentials", "当前密码不正确。");
    }
    if (await verifyPassword(input.newPassword, row.password_hash)) {
      throw new AuthError(400, "same_password", "新密码不能与当前密码相同。");
    }
  }
  await run(env.DB, "UPDATE users SET password_hash=? WHERE id=?",
    await hashPassword(input.newPassword), user.id);
  // Revoke ALL sessions (including this one) and rotate: issue a
  // fresh session cookie so any copied old cookie dies here.
  await run(env.DB, "DELETE FROM sessions WHERE user_id=?", user.id);
  const { cookie } = await createSession(env, user.id);
  return { ok: true, hadPassword: Boolean(row.password_hash), cookie };
}

/** Sign out everywhere: revoke all sessions for the account. */
export async function logoutAll(env: Env, user: AuthedUser): Promise<{ ok: true }> {
  await ensureAuthSchema(env);
  await run(env.DB, "DELETE FROM sessions WHERE user_id=?", user.id);
  return { ok: true };
}

// ---- Password reset by email (Resend) ----
// The forgot endpoint always answers the same neutral success,
// whether or not the account exists, the caps are hit, or mail is
// unconfigured. The lookup/token/mail work runs in waitUntil so
// response timing cannot reveal account existence either. Tokens
// are 32 random bytes, stored as HMAC hashes, single use, 30 min.
function resetLinkOrigin(env: Env, request: Request): string | null {
  if (env.APP_ORIGIN) return env.APP_ORIGIN.replace(/\/$/, "");
  const url = new URL(request.url);
  // Local development mails link back to the dev server; every
  // other host canonicalizes to the production domain so a link
  // can never be poisoned via an alternate routed hostname.
  // Self-hosters set APP_ORIGIN to their own origin.
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
    return url.origin;
  }
  // No fallback at all (foundation plan 3.1, GPT Sol review): a fork
  // that forgets APP_ORIGIN must not mail reset tokens to a
  // request-influenced origin. Caller skips sending; response stays
  // neutral.
  return null;
}

async function sendResetMail(env: Env, email: string, link: string): Promise<boolean> {
  const base = (env.RESEND_API_BASE_URL ?? "https://api.resend.com").replace(/\/$/, "");
  const text = [
    "你好，",
    "",
    `我们收到了重置${env.APP_NAME ?? "Tsumiki"} 账号密码的请求。点击下面的链接设置新密码：`,
    "",
    link,
    "",
    "链接 30 分钟内有效，且只能使用一次。重置成功后，你在所有设备上的登录都会失效，需要用新密码重新登录。",
    "",
    "如果这不是你本人的操作，请忽略这封邮件，你的密码不会被修改。",
    "",
    `${env.APP_NAME ?? "Tsumiki"}`,
  ].join("\n");
  const html = [
    "<p>你好，</p>",
    `<p>我们收到了重置${env.APP_NAME ?? "Tsumiki"} 账号密码的请求。点击下面的链接设置新密码：</p>`,
    `<p><a href="${link}">重置密码</a></p>`,
    `<p style="color:#666;font-size:13px">${link}</p>`,
    "<p>链接 30 分钟内有效，且只能使用一次。重置成功后，你在所有设备上的登录都会失效，需要用新密码重新登录。</p>",
    "<p>如果这不是你本人的操作，请忽略这封邮件，你的密码不会被修改。</p>",
    `<p>${env.APP_NAME ?? "Tsumiki"}</p>`,
  ].join("\n");
  const res = await fetch(`${base}/emails`, {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from: env.RESET_FROM ?? `${env.APP_NAME ?? "Tsumiki"} <no-reply@${new URL(link).hostname}>`,
      to: [email],
      subject: `重置你的 ${env.APP_SHORT_NAME ?? env.APP_NAME ?? "Tsumiki"} 密码`,
      text,
      html,
    }),
  });
  if (!res.ok) {
    // Never log the link/token; status alone is enough to debug.
    console.warn("resend send failed", res.status);
    return false;
  }
  return true;
}

export async function forgotPassword(
  env: Env,
  request: Request,
  rawEmail: string,
  ctx: ExecutionContext,
): Promise<{ ok: true }> {
  await ensureAuthSchema(env);
  const email = rawEmail.trim().toLowerCase();
  const { ipHash, emailHash } = await guardRateLimit(env, request, "forgot", email);
  // D1 second wall, counted for every submitted address (account or
  // not) so the counts themselves reveal nothing. Requests already
  // over a cap are NOT recorded, so flooding an address cannot keep
  // its window full forever — the cap drains an hour after the last
  // accepted request.
  const [emailCount, ipCount] = await Promise.all([
    countAttempts(env, "password_reset", "identifier_hash", emailHash!, 60 * 60 * 1000),
    countAttempts(env, "password_reset", "ip_hash", ipHash, 60 * 60 * 1000),
  ]);
  const overCap = emailCount >= RESET_PER_EMAIL_HOUR || ipCount >= RESET_PER_IP_HOUR;
  if (!overCap) await recordAttempt(env, "password_reset", emailHash!, ipHash);
  const work = async () => {
    try {
      if (overCap) return;
      if (!env.RESEND_API_KEY) {
        console.warn("forgot-password: RESEND_API_KEY not configured, mail skipped");
        return;
      }
      // Global mail budget (approximate, like the other counters):
      // Resend free tier is 100/day; skip sending past ~80 sent in
      // 24h so a distributed flood cannot burn the quota real
      // users need (attempts are hashed, kind=password_reset_mail).
      const sentRow = await first<{ n: number }>(
        env.DB,
        "SELECT COUNT(*) AS n FROM auth_attempts WHERE kind='password_reset_mail' AND created_at>?",
        Date.now() - 24 * 60 * 60 * 1000,
      );
      if ((sentRow?.n ?? 0) >= 80) {
        console.warn("forgot-password: daily mail budget reached, mail skipped");
        return;
      }
      // Policy: any account may recover via its registered inbox,
      // including passwordless OAuth accounts (their email was
      // verified by the provider; inbox control is the proof).
      const user = await first<AuthedUser>(
        env.DB, "SELECT id,email FROM users WHERE email=?", email);
      if (!user) return;
      const token = randomToken();
      const now = Date.now();
      // A fresh request invalidates earlier unused links.
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE password_reset_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL",
        ).bind(now, user.id),
        env.DB.prepare(
          "INSERT INTO password_reset_tokens (token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)",
        ).bind(
          await hmacHex(requireSecret(env), `password-reset:${token}`),
          user.id, now, now + RESET_TOKEN_TTL_MS,
        ),
      ]);
      const link = `${resetLinkOrigin(env, request)}/reset-password?token=${encodeURIComponent(token)}`;
      if (await sendResetMail(env, user.email, link)) {
        await recordAttempt(env, "password_reset_mail", emailHash!, ipHash);
      }
    } catch (e) {
      // Neutral response already sent; log the error class only,
      // never the raw object (it must not carry link/token/email).
      console.warn("forgot-password work failed", e instanceof Error ? e.name : "unknown");
    }
  };
  ctx.waitUntil(work());
  return { ok: true };
}

export async function resetPassword(
  env: Env,
  request: Request,
  token: string,
  newPassword: string,
): Promise<{ ok: true }> {
  await ensureAuthSchema(env);
  await guardRateLimit(env, request, "reset");
  const invalid = () =>
    new AuthError(400, "invalid_token", "重置链接无效或已过期，请重新申请。");
  if (!token) throw invalid();
  const tokenHash = await hmacHex(requireSecret(env), `password-reset:${token}`);
  const row = await first<{ user_id: string; email: string; expires_at: number; used_at: number | null }>(
    env.DB,
    `SELECT t.user_id, u.email, t.expires_at, t.used_at
       FROM password_reset_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = ?`,
    tokenHash,
  );
  if (!row || row.used_at !== null || row.expires_at <= Date.now()) throw invalid();
  // Validate + hash the new password BEFORE touching the token, so
  // a weak password does not burn the link and no slow work sits
  // between claiming the token and committing the reset.
  assertPasswordStrength(newPassword, row.email);
  const passwordHash = await hashPassword(newPassword);
  const now = Date.now();
  // One atomic batch: every write is guarded on this token still
  // being unused and unexpired, and the claim itself is one of the
  // statements — a concurrent reset with the same token serializes
  // behind this transaction and then matches zero rows everywhere.
  const guard = `EXISTS (SELECT 1 FROM password_reset_tokens
                   WHERE token_hash=? AND used_at IS NULL AND expires_at>?)`;
  const results = await env.DB.batch([
    // Kill other live links first, under the same guard: replaying
    // a spent token matches zero rows here too, so it cannot kill
    // a fresh link the owner just requested.
    env.DB.prepare(
      `UPDATE password_reset_tokens SET used_at=?
        WHERE user_id=? AND token_hash<>? AND used_at IS NULL AND ${guard}`,
    ).bind(now, row.user_id, tokenHash, tokenHash, now),
    env.DB.prepare(`UPDATE users SET password_hash=? WHERE id=? AND ${guard}`)
      .bind(passwordHash, row.user_id, tokenHash, now),
    env.DB.prepare(`DELETE FROM sessions WHERE user_id=? AND ${guard}`)
      .bind(row.user_id, tokenHash, now),
    env.DB.prepare(
      "UPDATE password_reset_tokens SET used_at=? WHERE token_hash=? AND used_at IS NULL AND expires_at>?",
    ).bind(now, tokenHash, now),
  ]);
  if ((results[3]?.meta.changes ?? 0) === 0) throw invalid();
  return { ok: true };
}

// ---- Self-service data export & account deletion (settings page) ----
// Export contains everything stored about the user except secrets
// (password hash, session/token hashes are never included).
export async function exportAccountData(env: Env, user: AuthedUser) {
  await ensureAuthSchema(env);
  await ensureMistakeStreakColumns(env.DB);
  const db = env.DB;
  const account = await first<{ id: string; email: string; created_at: number; password_hash: string | null }>(
    db, "SELECT id,email,created_at,password_hash FROM users WHERE id=?", user.id);
  if (!account) throw new AuthError(404, "user_not_found", "账号不存在。");
  const [oauth, progress, lessons, mistakes, dailyXp, achievements, celebrations, knowledge, unitTests, questionReports] =
    await Promise.all([
      all(db, "SELECT provider,provider_user_id,created_at FROM oauth_accounts WHERE user_id=?", user.id),
      first(db, "SELECT * FROM progress WHERE user_id=?", user.id),
      all(db, "SELECT lesson_id,status,best_score,best_total,attempts,updated_at FROM lesson_status WHERE user_id=? ORDER BY lesson_id", user.id),
      all<{ exercise_key: string; exercise_json: string; wrong_count: number; last_wrong_at: number; correct_streak: number; last_correct_date: string | null }>(
        db, "SELECT exercise_key,exercise_json,wrong_count,last_wrong_at,correct_streak,last_correct_date FROM mistakes WHERE user_id=? ORDER BY last_wrong_at", user.id),
      all(db, "SELECT date,xp,updated_at FROM daily_xp WHERE user_id=? ORDER BY date", user.id),
      all(db, "SELECT achievement_id,rank,refresh_count,unlocked_at,updated_at FROM achievements WHERE user_id=?", user.id),
      all(db, "SELECT unit_id,celebrated_at FROM unit_celebrations WHERE user_id=?", user.id),
      all(db, "SELECT kp_id,lesson_id,kind,label,stage,interval_days,due_date,correct_count,wrong_count,introduced_at,last_reviewed_at,updated_at FROM knowledge_points WHERE user_id=? ORDER BY kp_id", user.id),
      all(db, "SELECT unit_id,best_score,best_total,attempts,last_score,last_total,updated_at FROM unit_tests WHERE user_id=?", user.id),
      all(db, "SELECT id,category,note,exercise_key,lesson_id,exercise_type,prompt,expected_answer,audio_text,mode,status,created_at FROM question_reports WHERE user_id=? ORDER BY created_at", user.id),
    ]);
  return {
    exportedAt: new Date().toISOString(),
    account: {
      id: account.id,
      email: account.email,
      createdAt: account.created_at,
      hasPassword: account.password_hash !== null,
      oauthAccounts: oauth,
    },
    progress,
    lessons,
    mistakes: mistakes.map((m) => ({
      exerciseKey: m.exercise_key,
      exercise: JSON.parse(m.exercise_json) as unknown,
      wrongCount: m.wrong_count,
      lastWrongAt: m.last_wrong_at,
      correctStreak: m.correct_streak,
      lastCorrectDate: m.last_correct_date,
    })),
    dailyXp,
    achievements,
    unitCelebrations: celebrations,
    knowledgePoints: knowledge,
    unitTests,
    questionReports,
  };
}

// Deletes every row belonging to the user, atomically. Accounts with a
// password must re-enter it; OAuth-only accounts confirm with the
// exact phrase. The caller clears the session cookie.
export async function deleteAccount(
  env: Env,
  user: AuthedUser,
  input: { password?: string; confirm?: string },
): Promise<{ ok: true }> {
  await ensureAuthSchema(env);
  const row = await first<{ email: string; password_hash: string | null }>(
    env.DB, "SELECT email,password_hash FROM users WHERE id=?", user.id);
  if (!row) throw new AuthError(404, "user_not_found", "账号不存在。");
  if (input.confirm !== "删除账号") {
    throw new AuthError(400, "confirm_required", "请输入「删除账号」确认。");
  }
  if (row.password_hash) {
    if (!input.password || !(await verifyPassword(input.password, row.password_hash))) {
      throw new AuthError(401, "invalid_credentials", "密码不正确，账号未删除。");
    }
  }
  const db = env.DB;
  const byUser = (table: string) => db.prepare(`DELETE FROM ${table} WHERE user_id=?`).bind(user.id);
  await db.batch([
    byUser("mistakes"),
    byUser("lesson_status"),
    byUser("daily_xp"),
    byUser("achievements"),
    byUser("unit_celebrations"),
    byUser("knowledge_points"),
    byUser("unit_tests"),
    byUser("progress"),
    byUser("sessions"),
    byUser("oauth_accounts"),
    byUser("password_reset_tokens"),
    byUser("question_reports"),
    db.prepare("DELETE FROM login_tokens WHERE email=?").bind(row.email),
    db.prepare("DELETE FROM otp_codes WHERE email=?").bind(row.email),
    db.prepare("DELETE FROM users WHERE id=?").bind(user.id),
  ]);
  return { ok: true };
}

// OAuth: authorization-code flow. State cookie guards CSRF.
export type OAuthProvider = "google" | "github";
function oauthConfig(env: Env, p: OAuthProvider) {
  const c = p === "google"
    ? { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET, auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", scope: "openid email profile" }
    : { id: env.GITHUB_CLIENT_ID, secret: env.GITHUB_CLIENT_SECRET, auth: "https://github.com/login/oauth/authorize", token: "https://github.com/login/oauth/access_token", scope: "read:user user:email" };
  if (!c.id || !c.secret) throw new AuthError(503, "oauth_not_configured", `${p === "google" ? "Google" : "GitHub"} 登录尚未配置，请用邮箱密码登录。`);
  return c as typeof c & { id: string; secret: string };
}
export function oauthProviders(env: Env) {
  return { google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) };
}
export async function oauthStart(env: Env, p: OAuthProvider, origin: string, request: Request, bind = false): Promise<Response> {
  const c = oauthConfig(env, p);
  const state = randomToken();
  const q = new URLSearchParams({ client_id: c.id, redirect_uri: `${origin}/api/auth/oauth/${p}/callback`, response_type: "code", scope: c.scope, state });
  // bind=1 marks an explicit "link this provider to my signed-in
  // account" flow started from Settings (audit B2). Initiation
  // requires a session and the state cookie carries that userId, so
  // signing out/in as someone else mid-flow cannot redirect the
  // link onto the wrong account.
  let cookieValue = state;
  if (bind) {
    let sessionUser: AuthedUser;
    try {
      sessionUser = await requireUser(env, request);
    } catch {
      return new Response(null, { status: 302, headers: { location: `/?auth_error=${encodeURIComponent("绑定前请先登录。")}` } });
    }
    cookieValue = `${state}.bind.${sessionUser.id}`;
  }
  return new Response(null, { status: 302, headers: { location: `${c.auth}?${q}`, "set-cookie": `tsumiki_oauth_state=${cookieValue}; Path=/api/auth/oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=600` } });
}
export async function oauthCallback(env: Env, p: OAuthProvider, request: Request): Promise<Response> {
  await ensureAuthSchema(env);
  const url = new URL(request.url);
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const cookieRaw = (request.headers.get("cookie") ?? "").split(";").map((s) => s.trim()).find((s) => s.startsWith("tsumiki_oauth_state="))?.split("=")[1] ?? "";
  const bindMatch = cookieRaw.match(/^(.+)\.bind\.(.+)$/);
  const bindIntent = bindMatch !== null;
  const bindUserId = bindMatch?.[2] ?? null;
  const cookieState = bindMatch ? bindMatch[1] : cookieRaw;
  const fail = (msg: string) => new Response(null, { status: 302, headers: { location: `/?auth_error=${encodeURIComponent(msg)}` } });
  if (!code || !state || state !== cookieState) return fail("第三方登录校验失败，请重试。");
  const c = oauthConfig(env, p);
  const tokenRes = await fetch(c.token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, code, redirect_uri: `${url.origin}/api/auth/oauth/${p}/callback`, grant_type: "authorization_code" }) });
  const tok = (await tokenRes.json().catch(() => null)) as { access_token?: string } | null;
  if (!tok?.access_token) return fail("第三方登录失败，请重试。");
  const H = { authorization: `Bearer ${tok.access_token}`, accept: "application/json", "user-agent": "tsumiki" };
  let providerId = "", email = "";
  if (p === "google") {
    const u = (await (await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: H })).json()) as { sub?: string; email?: string; email_verified?: boolean };
    providerId = u.sub ?? ""; email = u.email_verified ? (u.email ?? "") : "";
  } else {
    const u = (await (await fetch("https://api.github.com/user", { headers: H })).json()) as { id?: number };
    providerId = String(u.id ?? "");
    // Always take a verified address from /user/emails; /user.email
    // carries no verified flag and must not be trusted (audit B2).
    const emails = (await (await fetch("https://api.github.com/user/emails", { headers: H })).json()) as { email: string; primary: boolean; verified: boolean }[];
    email = emails.find((e) => e.primary && e.verified)?.email ?? emails.find((e) => e.verified)?.email ?? "";
  }
  if (!providerId || !email) return fail("未能获取已验证邮箱，请用邮箱密码登录。");
  email = email.toLowerCase();
  const linked = await first<{ user_id: string }>(env.DB, "SELECT user_id FROM oauth_accounts WHERE provider=? AND provider_user_id=?", p, providerId);
  const providerName = p === "google" ? "Google" : "GitHub";
  if (bindIntent) {
    // Explicit linking from Settings: the provider identity attaches
    // to whoever holds the current session, regardless of email.
    let sessionUser: AuthedUser;
    try {
      sessionUser = await requireUser(env, request);
    } catch {
      return fail("绑定前请先登录。");
    }
    if (sessionUser.id !== bindUserId) {
      return fail("绑定已取消：当前登录账号与发起绑定时不一致。");
    }
    if (linked && linked.user_id !== sessionUser.id) {
      return fail(`该 ${providerName} 账号已绑定其他账号，无法重复绑定。`);
    }
    if (!linked) {
      await run(env.DB, "INSERT INTO oauth_accounts (provider,provider_user_id,user_id,created_at) VALUES (?,?,?,?)", p, providerId, sessionUser.id, Date.now());
    }
    return new Response(null, { status: 302, headers: { location: `/?oauth_bound=${p}` } });
  }
  let user: AuthedUser;
  if (linked) {
    user = (await first<AuthedUser>(env.DB, "SELECT id,email FROM users WHERE id=?", linked.user_id))!;
  } else {
    // First OAuth sign-in never merges into an existing account by
    // email (audit B2): email ownership was never verified for
    // password accounts, so auto-merge would hand the account to
    // whoever pre-registered or controls the provider address.
    const existing = await first<AuthedUser>(env.DB, "SELECT id,email FROM users WHERE email=?", email);
    if (existing) {
      return fail(`该邮箱已注册，请先用邮箱密码登录，再到设置页绑定 ${providerName}。`);
    }
    user = { id: crypto.randomUUID(), email };
    try {
      // Atomic: a half-created passwordless user with no provider
      // link would block every later OAuth attempt on that email.
      await env.DB.batch([
        env.DB.prepare("INSERT INTO users (id,email,created_at) VALUES (?,?,?)").bind(user.id, email, Date.now()),
        env.DB.prepare("INSERT INTO oauth_accounts (provider,provider_user_id,user_id,created_at) VALUES (?,?,?,?)").bind(p, providerId, user.id, Date.now()),
      ]);
    } catch {
      return fail("第三方登录失败，请重试。");
    }
  }
  const { cookie } = await createSession(env, user.id);
  return new Response(null, { status: 302, headers: { location: "/", "set-cookie": cookie } });
}
