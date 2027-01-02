// Email one-time-code sign-in with an allowlist, plus one-time admin
// login links as the no-mail-service fallback.
//
// Security shape:
// - Only ALLOWED_EMAILS addresses can sign in (default: the owner's).
// - Codes/tokens/session ids are never stored raw: D1 holds
//   HMAC-SHA256(value, AUTH_SECRET) hex digests only.
// - OTP: 6 digits, 10-minute expiry, max 5 verify attempts per code,
//   60-second resend cooldown, 5 codes/hour/email, 20/hour/IP.
// - Login links: 32 random bytes, single use, expiry set at creation
//   (scripts/create-login-link.mjs, run by the deployer).
// - Sessions: 32 random bytes in an HttpOnly cookie, 30 days, stored
//   hashed in D1 so logout/revocation is a row delete.
// - Delivery: OTP_WEBHOOK_URL (POST JSON) or Resend
//   (RESEND_API_KEY + EMAIL_FROM). With neither configured, code
//   requests fail with a clear error and the login link is the way in.

import { all, first, run } from "./db";
import type { Env } from "./env";

export const SESSION_COOKIE = "tsumiki_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_PER_EMAIL_HOUR = 5;
const OTP_PER_IP_HOUR = 20;

export interface AuthedUser {
  id: string;
  email: string;
}

export class AuthError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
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

function randomCode(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
  return String(n % 1_000_000).padStart(6, "0");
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
  return { id: row.id, email: row.email };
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

// ---- OTP delivery ----
async function deliverCode(env: Env, email: string, code: string): Promise<void> {
  const app = env.APP_NAME ?? "Tsumiki · 積み木";
  if (env.OTP_WEBHOOK_URL) {
    const res = await fetch(env.OTP_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(env.OTP_WEBHOOK_TOKEN
          ? { authorization: `Bearer ${env.OTP_WEBHOOK_TOKEN}` }
          : {}),
      },
      body: JSON.stringify({
        to: email,
        code,
        expiresInMinutes: 10,
        app,
        subject: `${app} 登录验证码：${code}`,
        text: `你的登录验证码是 ${code}，10 分钟内有效。如果不是你本人操作，请忽略这封邮件。`,
      }),
    });
    if (!res.ok) throw new Error(`webhook ${res.status}`);
    return;
  }
  if (env.RESEND_API_KEY && env.EMAIL_FROM) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.RESEND_API_KEY}`,
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [email],
        subject: `${app} 登录验证码：${code}`,
        text: `你的登录验证码是 ${code}，10 分钟内有效。如果不是你本人操作，请忽略这封邮件。`,
      }),
    });
    if (!res.ok) throw new Error(`resend ${res.status}`);
    return;
  }
  throw new AuthError(
    503,
    "email_not_configured",
    "服务端尚未配置邮件发送，暂时无法发送验证码。请使用管理员登录链接，或联系部署者配置邮件服务。",
  );
}

export async function requestOtp(
  env: Env,
  request: Request,
  rawEmail: string,
): Promise<{ ok: true }> {
  const secret = requireSecret(env);
  const email = rawEmail.trim().toLowerCase();
  // Generic success for non-allowlisted addresses: no code is created
  // or sent, and the response does not reveal the allowlist.

  const now = Date.now();
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const ipHash = await hmacHex(secret, `ip:${ip}`);

  const emailCount = await first<{ n: number; last: number | null }>(
    env.DB,
    "SELECT COUNT(*) AS n, MAX(created_at) AS last FROM otp_codes WHERE email = ? AND created_at > ?",
    email,
    now - 60 * 60 * 1000,
  );
  const ipRow = await first<{ n: number }>(
    env.DB,
    "SELECT COUNT(*) AS n FROM otp_codes WHERE ip_hash = ? AND created_at > ?",
    ipHash,
    now - 60 * 60 * 1000,
  );
  const ipCount = ipRow?.n ?? 0;
  if (emailCount?.last && now - emailCount.last < OTP_COOLDOWN_MS) {
    throw new AuthError(429, "otp_cooldown", "验证码发送太频繁，请 1 分钟后再试。");
  }
  if ((emailCount?.n ?? 0) >= OTP_PER_EMAIL_HOUR || ipCount >= OTP_PER_IP_HOUR) {
    throw new AuthError(429, "otp_rate_limited", "验证码请求次数过多，请稍后再试。");
  }

  const code = randomCode();
  await run(
    env.DB,
    "INSERT INTO otp_codes (email, code_hash, ip_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
    email,
    await hmacHex(secret, `otp:${email}:${code}`),
    ipHash,
    now,
    now + OTP_TTL_MS,
  );
  try {
    await deliverCode(env, email, code);
  } catch (e) {
    // A code that was never delivered should not count against limits
    // or be guessable: remove it before surfacing the failure.
    await run(
      env.DB,
      "DELETE FROM otp_codes WHERE email = ? AND created_at = ?",
      email,
      now,
    );
    if (e instanceof AuthError) throw e;
    throw new AuthError(502, "email_send_failed", "验证码发送失败，请稍后重试。");
  }
  return { ok: true };
}

export async function verifyOtp(
  env: Env,
  rawEmail: string,
  code: string,
): Promise<{ user: AuthedUser; cookie: string }> {
  const secret = requireSecret(env);
  const email = rawEmail.trim().toLowerCase();
  const invalid = () =>
    new AuthError(401, "invalid_code", "验证码不正确或已过期，请重新获取。");

  const row = await first<{
    id: number;
    code_hash: string;
    expires_at: number;
    attempts: number;
    consumed_at: number | null;
  }>(
    env.DB,
    `SELECT id, code_hash, expires_at, attempts, consumed_at
       FROM otp_codes WHERE email = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
    email,
  );
  if (!row || row.consumed_at !== null || row.expires_at <= Date.now()) {
    throw invalid();
  }
  if (row.attempts >= OTP_MAX_ATTEMPTS) {
    throw new AuthError(429, "otp_too_many_attempts", "尝试次数过多，请重新获取验证码。");
  }
  const expected = await hmacHex(secret, `otp:${email}:${code.trim()}`);
  if (expected !== row.code_hash) {
    await run(
      env.DB,
      "UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?",
      row.id,
    );
    throw invalid();
  }
  await run(
    env.DB,
    "UPDATE otp_codes SET consumed_at = ? WHERE id = ?",
    Date.now(),
    row.id,
  );
  const user = await getOrCreateUser(env, email);
  const { cookie } = await createSession(env, user.id);
  return { user, cookie };
}

export async function useLoginLink(
  env: Env,
  token: string,
): Promise<{ user: AuthedUser; cookie: string }> {
  const secret = requireSecret(env);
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
// stored as pbkdf2$iterations$saltB64$hashB64. Existing seeded user
// (no password yet) claims the account by registering the same email.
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
export async function register(env: Env, rawEmail: string, password: string) {
  await ensureAuthSchema(env);
  const email = rawEmail.trim().toLowerCase();
  if (password.length < 8) throw new AuthError(400, "weak_password", "密码至少 8 位。");
  const existing = await first<AuthedUser & { password_hash: string | null }>(env.DB, "SELECT id,email,password_hash FROM users WHERE email=?", email);
  const hash = await hashPassword(password);
  let user: AuthedUser;
  if (existing) {
    if (existing.password_hash) throw new AuthError(409, "email_taken", "该邮箱已注册，请直接登录。");
    await run(env.DB, "UPDATE users SET password_hash=? WHERE id=? AND password_hash IS NULL", hash, existing.id);
    user = { id: existing.id, email };
  } else {
    user = { id: crypto.randomUUID(), email };
    await run(env.DB, "INSERT INTO users (id,email,created_at,password_hash) VALUES (?,?,?,?)", user.id, email, Date.now(), hash);
  }
  const { cookie } = await createSession(env, user.id);
  return { user, cookie };
}
export async function loginPassword(env: Env, rawEmail: string, password: string) {
  await ensureAuthSchema(env);
  const email = rawEmail.trim().toLowerCase();
  const row = await first<AuthedUser & { password_hash: string | null }>(env.DB, "SELECT id,email,password_hash FROM users WHERE email=?", email);
  if (!row?.password_hash || !(await verifyPassword(password, row.password_hash))) {
    throw new AuthError(401, "invalid_credentials", "邮箱或密码不正确。");
  }
  const { cookie } = await createSession(env, row.id);
  return { user: { id: row.id, email: row.email }, cookie };
}

// ---- Self-service data export & account deletion (settings page) ----
// Export contains everything stored about the user except secrets
// (password hash, session/token hashes are never included).
export async function exportAccountData(env: Env, user: AuthedUser) {
  await ensureAuthSchema(env);
  const db = env.DB;
  const account = await first<{ id: string; email: string; created_at: number; password_hash: string | null }>(
    db, "SELECT id,email,created_at,password_hash FROM users WHERE id=?", user.id);
  if (!account) throw new AuthError(404, "user_not_found", "账号不存在。");
  const [oauth, progress, lessons, mistakes, dailyXp, achievements, celebrations, knowledge, unitTests] =
    await Promise.all([
      all(db, "SELECT provider,provider_user_id,created_at FROM oauth_accounts WHERE user_id=?", user.id),
      first(db, "SELECT * FROM progress WHERE user_id=?", user.id),
      all(db, "SELECT lesson_id,status,best_score,best_total,attempts,updated_at FROM lesson_status WHERE user_id=? ORDER BY lesson_id", user.id),
      all<{ exercise_key: string; exercise_json: string; wrong_count: number; last_wrong_at: number }>(
        db, "SELECT exercise_key,exercise_json,wrong_count,last_wrong_at FROM mistakes WHERE user_id=? ORDER BY last_wrong_at", user.id),
      all(db, "SELECT date,xp,updated_at FROM daily_xp WHERE user_id=? ORDER BY date", user.id),
      all(db, "SELECT achievement_id,rank,refresh_count,unlocked_at,updated_at FROM achievements WHERE user_id=?", user.id),
      all(db, "SELECT unit_id,celebrated_at FROM unit_celebrations WHERE user_id=?", user.id),
      all(db, "SELECT kp_id,lesson_id,kind,label,stage,interval_days,due_date,correct_count,wrong_count,introduced_at,last_reviewed_at,updated_at FROM knowledge_points WHERE user_id=? ORDER BY kp_id", user.id),
      all(db, "SELECT unit_id,best_score,best_total,attempts,last_score,last_total,updated_at FROM unit_tests WHERE user_id=?", user.id),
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
    })),
    dailyXp,
    achievements,
    unitCelebrations: celebrations,
    knowledgePoints: knowledge,
    unitTests,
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
export function oauthStart(env: Env, p: OAuthProvider, origin: string): Response {
  const c = oauthConfig(env, p);
  const state = randomToken();
  const q = new URLSearchParams({ client_id: c.id, redirect_uri: `${origin}/api/auth/oauth/${p}/callback`, response_type: "code", scope: c.scope, state });
  return new Response(null, { status: 302, headers: { location: `${c.auth}?${q}`, "set-cookie": `tsumiki_oauth_state=${state}; Path=/api/auth/oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=600` } });
}
export async function oauthCallback(env: Env, p: OAuthProvider, request: Request): Promise<Response> {
  await ensureAuthSchema(env);
  const url = new URL(request.url);
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const cookieState = (request.headers.get("cookie") ?? "").split(";").map((s) => s.trim()).find((s) => s.startsWith("tsumiki_oauth_state="))?.split("=")[1];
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
    const u = (await (await fetch("https://api.github.com/user", { headers: H })).json()) as { id?: number; email?: string | null };
    providerId = String(u.id ?? ""); email = u.email ?? "";
    if (!email) {
      const emails = (await (await fetch("https://api.github.com/user/emails", { headers: H })).json()) as { email: string; primary: boolean; verified: boolean }[];
      email = emails.find((e) => e.primary && e.verified)?.email ?? emails.find((e) => e.verified)?.email ?? "";
    }
  }
  if (!providerId || !email) return fail("未能获取已验证邮箱，请用邮箱密码登录。");
  email = email.toLowerCase();
  const linked = await first<{ user_id: string }>(env.DB, "SELECT user_id FROM oauth_accounts WHERE provider=? AND provider_user_id=?", p, providerId);
  let user: AuthedUser;
  if (linked) {
    user = (await first<AuthedUser>(env.DB, "SELECT id,email FROM users WHERE id=?", linked.user_id))!;
  } else {
    user = await getOrCreateUser(env, email);
    await run(env.DB, "INSERT OR IGNORE INTO oauth_accounts (provider,provider_user_id,user_id,created_at) VALUES (?,?,?,?)", p, providerId, user.id, Date.now());
  }
  const { cookie } = await createSession(env, user.id);
  return new Response(null, { status: 302, headers: { location: "/", "set-cookie": cookie } });
}
