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

import { first, run } from "./db";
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

export function allowedEmails(env: Env): string[] {
  return (env.ALLOWED_EMAILS ?? "xu6648@gmail.com")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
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
  if (!allowedEmails(env).includes(email)) return { ok: true };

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
  if (!allowedEmails(env).includes(email)) throw invalid();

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
  if (!allowedEmails(env).includes(row.email)) throw invalid();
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
