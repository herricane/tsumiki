// Tsumiki · 積み木 — Cloudflare Worker entry point.
//
// One Worker serves everything from a single origin:
//   /api/*  JSON API (auth + learner progress, D1-backed)
//   /*      the built web app (Workers Static Assets, SPA fallback)
//
// API surface (all POST JSON unless noted; progress routes need a
// session cookie):
//   GET  /api/health
//   POST /api/auth/request-otp   retired -> 410 Gone
//   POST /api/auth/verify-otp    retired -> 410 Gone
//   POST /api/auth/register      {email, password, turnstileToken?}
//   POST /api/auth/login         {email, password, turnstileToken?}
//   POST /api/auth/forgot-password {email}  (always neutral ok)
//   POST /api/auth/reset-password  {token, newPassword}
//   POST /api/auth/login-link    {token}              -> session cookie
//   POST /api/auth/logout
//   POST /api/auth/logout-all    (revoke every session)
//   GET  /api/auth/me            (+ hasPassword / oauthProviders)
//   POST /api/account/password   {currentPassword?, newPassword}
//   POST /api/state              (getState)
//   POST /api/lessons/complete   (completeLesson)
//   POST /api/lessons/skip       (skipLesson)
//   POST /api/lessons/skip-to    (skipToLesson)
//   GET  /api/mistakes?limit=10  (getMistakes)
//   POST /api/review/finish      (finishReview)
//   POST /api/srs/finish         (finishSrsReview)
//   POST /api/writing/record     (recordWritingPractice)
//   POST /api/settings           (updateSettings)
//   POST /api/progress/reset     (resetProgress)
//   POST /api/account/export     (self-service data export)
//   POST /api/account/delete     (self-service account deletion)
//   POST /api/reports/question   (in-app question feedback)

import { z } from "zod";
import {
  accountSecurity,
  AuthError,
  changePassword,
  clearSessionCookie,
  deleteAccount,
  exportAccountData,
  forgotPassword,
  loginPassword,
  logout,
  logoutAll,
  oauthCallback,
  oauthProviders,
  oauthStart,
  register,
  requireUser,
  resetPassword,
  pruneAuthRecords,
  turnstileSiteKey,
  useLoginLink,
} from "./auth";
import type { Env } from "./env";
import {
  completeLesson,
  completeLessonRequest,
  finishReview,
  finishReviewRequest,
  finishSrsReview,
  finishSrsReviewRequest,
  getMistakes,
  getState,
  getStateRequest,
  questionReportRequest,
  recordWritingPractice,
  recordWritingRequest,
  ReportRateLimitError,
  ReportValidationError,
  submitQuestionReport,
  resetProgress,
  skipLesson,
  skipLessonRequest,
  skipToLesson,
  skipToLessonRequest,
  updateSettings,
  updateSettingsRequest,
} from "./logic";

// Security headers for API responses. The page itself gets the same
// set (plus CSP) from web/public/_headers; CSP is meaningless on a
// JSON body, so it lives only there. No HSTS: workers.dev is shared
// infrastructure and preload-style commitments are irreversible.
export const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), geolocation=(), payment=(), usb=()",
  "cross-origin-opener-policy": "same-origin",
  // Plain HSTS for this host only: no includeSubDomains, no preload
  // (preload would be irreversible on shared workers.dev).
  "strict-transport-security": "max-age=31536000",
};

function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
      ...headers,
    },
  });
}

function errorJson(status: number, code: string, message: string): Response {
  return json({ error: code, message }, status);
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new AuthError(400, "invalid_json", "请求格式不正确。");
  }
}

async function parseBody<T extends z.ZodTypeAny>(
  request: Request,
  schema: T,
): Promise<z.infer<T>> {
  const result = schema.safeParse(await readJson(request));
  if (!result.success) {
    throw new AuthError(400, "invalid_request", "请求参数不正确。");
  }
  return result.data;
}

const loginLinkSchema = z.object({ token: z.string().min(1).max(200) });
const passwordSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(200),
  turnstileToken: z.string().max(4096).optional(),
});
const changePasswordSchema = z.object({
  currentPassword: z.string().max(200).optional(),
  newPassword: z.string().min(1).max(200),
});
const forgotPasswordSchema = z.object({ email: z.string().email().max(254) });
const resetPasswordSchema = z.object({
  token: z.string().min(1).max(200),
  newPassword: z.string().min(1).max(200),
});

async function handleApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  // CSRF guard: mutating requests must be same-origin when the
  // browser sends an Origin header (SameSite=Lax is the second wall).
  if (method !== "GET" && method !== "HEAD") {
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== url.host) {
      return errorJson(403, "forbidden_origin", "请求来源不正确。");
    }
    const fetchSite = request.headers.get("sec-fetch-site");
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      return errorJson(403, "forbidden_origin", "请求来源不正确。");
    }
  }

  try {
    if (path === "/api/health" && method === "GET") {
      return json({ ok: true, app: env.APP_NAME ?? "Tsumiki · 積み木" });
    }
    // Retired email-code sign-in: answer 410 so stale clients get a
    // clear signal instead of a mysterious 404.
    if (
      (path === "/api/auth/request-otp" || path === "/api/auth/verify-otp") &&
      method === "POST"
    ) {
      return errorJson(410, "otp_retired", "邮箱验证码登录已停用，请用邮箱密码登录。");
    }
    if (path === "/api/auth/login-link" && method === "POST") {
      const { token } = await parseBody(request, loginLinkSchema);
      const { user, cookie } = await useLoginLink(env, request, token);
      return json({ ok: true, user }, 200, { "set-cookie": cookie });
    }
    if (path === "/api/auth/register" && method === "POST") {
      const { email, password, turnstileToken } = await parseBody(request, passwordSchema);
      const { user, cookie } = await register(env, request, email, password, turnstileToken);
      return json({ ok: true, user }, 200, { "set-cookie": cookie });
    }
    if (path === "/api/auth/login" && method === "POST") {
      const { email, password, turnstileToken } = await parseBody(request, passwordSchema);
      const { user, cookie } = await loginPassword(env, request, email, password, turnstileToken);
      return json({ ok: true, user }, 200, { "set-cookie": cookie });
    }
    if (path === "/api/auth/forgot-password" && method === "POST") {
      const { email } = await parseBody(request, forgotPasswordSchema);
      // Always the same neutral ok (no account-existence oracle).
      return json(await forgotPassword(env, request, email, ctx));
    }
    if (path === "/api/auth/reset-password" && method === "POST") {
      const { token, newPassword } = await parseBody(request, resetPasswordSchema);
      const result = await resetPassword(env, request, token, newPassword);
      // All sessions were revoked server-side; clear this cookie too.
      return json(result, 200, { "set-cookie": clearSessionCookie() });
    }
    if (path === "/api/auth/providers" && method === "GET") {
      return json({ ...oauthProviders(env), turnstileSiteKey: turnstileSiteKey(env) });
    }
    const oauthMatch = path.match(/^\/api\/auth\/oauth\/(google|github)(\/callback)?$/);
    if (oauthMatch && method === "GET") {
      const provider = oauthMatch[1] as "google" | "github";
      const res = oauthMatch[2]
        ? await oauthCallback(env, provider, request)
        : await oauthStart(env, provider, url.origin, request, url.searchParams.get("bind") === "1");
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
      return new Response(res.body, { status: res.status, headers });
    }
    if (path === "/api/auth/logout" && method === "POST") {
      await logout(env, request);
      return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
    }
    if (path === "/api/auth/me" && method === "GET") {
      const user = await requireUser(env, request);
      const security = await accountSecurity(env, user);
      return json({ user, hasPassword: security.hasPassword, oauthProviders: security.oauthProviders });
    }
    if (path === "/api/auth/logout-all" && method === "POST") {
      const user = await requireUser(env, request);
      const result = await logoutAll(env, user);
      return json(result, 200, { "set-cookie": clearSessionCookie() });
    }
    if (path === "/api/account/password" && method === "POST") {
      const user = await requireUser(env, request);
      const body = await parseBody(request, changePasswordSchema);
      const { cookie, ...result } = await changePassword(env, request, user, body);
      return json(result, 200, { "set-cookie": cookie });
    }

    // Everything below needs a session.
    const progressRoutes = new Set([
      "/api/state",
      "/api/lessons/complete",
      "/api/lessons/skip",
      "/api/lessons/skip-to",
      "/api/mistakes",
      "/api/review/finish",
      "/api/srs/finish",
      "/api/writing/record",
      "/api/settings",
      "/api/progress/reset",
      "/api/account/export",
      "/api/account/delete",
      "/api/reports/question",
    ]);
    if (!progressRoutes.has(path)) {
      return errorJson(404, "not_found", "接口不存在。");
    }
    const user = await requireUser(env, request);
    const db = env.DB;

    if (path === "/api/mistakes" && method === "GET") {
      const raw = Number(url.searchParams.get("limit") ?? "10");
      const limit = Number.isFinite(raw)
        ? Math.min(50, Math.max(1, Math.trunc(raw)))
        : 10;
      return json(await getMistakes(db, user.id, limit));
    }
    if (method !== "POST") {
      return errorJson(405, "method_not_allowed", "请求方法不正确。");
    }
    switch (path) {
      case "/api/state":
        return json(await getState(db, user.id, await parseBody(request, getStateRequest), user.sessionEpoch, env.CURRENT_CATALOG_HASH));
      case "/api/lessons/complete":
        return json(await completeLesson(db, user.id, await parseBody(request, completeLessonRequest)));
      case "/api/lessons/skip":
        return json(await skipLesson(db, user.id, await parseBody(request, skipLessonRequest)));
      case "/api/lessons/skip-to":
        return json(await skipToLesson(db, user.id, await parseBody(request, skipToLessonRequest)));
      case "/api/review/finish":
        return json(await finishReview(db, user.id, await parseBody(request, finishReviewRequest)));
      case "/api/srs/finish":
        return json(await finishSrsReview(db, user.id, await parseBody(request, finishSrsReviewRequest)));
      case "/api/writing/record":
        return json(await recordWritingPractice(db, user.id, await parseBody(request, recordWritingRequest)));
      case "/api/settings":
        return json(await updateSettings(db, user.id, await parseBody(request, updateSettingsRequest)));
      case "/api/account/export":
        await readJson(request).catch(() => ({}));
        return json(await exportAccountData(env, user));
      case "/api/account/delete": {
        const body = await parseBody(request, z.object({
          password: z.string().max(200).optional(),
          confirm: z.string().max(50).optional(),
        }));
        const result = await deleteAccount(env, user, body);
        return json(result, 200, { "set-cookie": clearSessionCookie() });
      }
      case "/api/reports/question":
        try {
          return json(
            await submitQuestionReport(
              db,
              user.id,
              await parseBody(request, questionReportRequest),
            ),
          );
        } catch (e) {
          if (e instanceof ReportValidationError) {
            return errorJson(400, "invalid_request", e.message);
          }
          if (e instanceof ReportRateLimitError) {
            const res = errorJson(429, "rate_limited", e.message);
            res.headers.set("retry-after", String(e.retryAfterSec));
            return res;
          }
          throw e;
        }
      case "/api/progress/reset":
        await readJson(request).catch(() => ({}));
        return json(await resetProgress(db, user.id));
      default:
        return errorJson(404, "not_found", "接口不存在。");
    }
  } catch (e) {
    if (e instanceof AuthError) {
      const res = errorJson(e.status, e.code, e.message);
      if (e.retryAfterSec) res.headers.set("retry-after", String(e.retryAfterSec));
      return res;
    }
    console.error("api error", path, e);
    return errorJson(500, "internal_error", "服务端出错，请稍后重试。");
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return handleApi(request, env, ctx);
    }
    // Static assets + SPA fallback (configured in wrangler.toml).
    // Page security headers (incl. CSP) come from web/public/_headers.
    return env.ASSETS.fetch(request);
  },
  // Daily Cron Trigger: prune expired auth records/sessions so the
  // 7-day retention promise holds even at zero traffic.
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await pruneAuthRecords(env);
  },
} satisfies ExportedHandler<Env>;
