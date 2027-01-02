// Tsumiki · 積み木 — Cloudflare Worker entry point.
//
// One Worker serves everything from a single origin:
//   /api/*  JSON API (auth + learner progress, D1-backed)
//   /*      the built web app (Workers Static Assets, SPA fallback)
//
// API surface (all POST JSON unless noted; progress routes need a
// session cookie):
//   GET  /api/health
//   POST /api/auth/request-otp   {email}
//   POST /api/auth/verify-otp    {email, code}        -> session cookie
//   POST /api/auth/login-link    {token}              -> session cookie
//   POST /api/auth/logout
//   GET  /api/auth/me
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

import { z } from "zod";
import {
  AuthError,
  clearSessionCookie,
  deleteAccount,
  exportAccountData,
  loginPassword,
  logout,
  oauthCallback,
  oauthProviders,
  oauthStart,
  register,
  requestOtp,
  requireUser,
  useLoginLink,
  verifyOtp,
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
  recordWritingPractice,
  recordWritingRequest,
  resetProgress,
  skipLesson,
  skipLessonRequest,
  skipToLesson,
  skipToLessonRequest,
  updateSettings,
  updateSettingsRequest,
} from "./logic";

function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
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

const emailSchema = z.object({ email: z.string().email().max(254) });
const verifySchema = z.object({
  email: z.string().email().max(254),
  code: z.string().regex(/^\d{6}$/),
});
const loginLinkSchema = z.object({ token: z.string().min(1).max(200) });
const passwordSchema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200) });

async function handleApi(request: Request, env: Env): Promise<Response> {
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
  }

  try {
    if (path === "/api/health" && method === "GET") {
      return json({ ok: true, app: env.APP_NAME ?? "Tsumiki · 積み木" });
    }
    if (path === "/api/auth/request-otp" && method === "POST") {
      const { email } = await parseBody(request, emailSchema);
      return json(await requestOtp(env, request, email));
    }
    if (path === "/api/auth/verify-otp" && method === "POST") {
      const { email, code } = await parseBody(request, verifySchema);
      const { user, cookie } = await verifyOtp(env, email, code);
      return json({ ok: true, user }, 200, { "set-cookie": cookie });
    }
    if (path === "/api/auth/login-link" && method === "POST") {
      const { token } = await parseBody(request, loginLinkSchema);
      const { user, cookie } = await useLoginLink(env, token);
      return json({ ok: true, user }, 200, { "set-cookie": cookie });
    }
    if (path === "/api/auth/register" && method === "POST") {
      const { email, password } = await parseBody(request, passwordSchema);
      const { user, cookie } = await register(env, email, password);
      return json({ ok: true, user }, 200, { "set-cookie": cookie });
    }
    if (path === "/api/auth/login" && method === "POST") {
      const { email, password } = await parseBody(request, passwordSchema);
      const { user, cookie } = await loginPassword(env, email, password);
      return json({ ok: true, user }, 200, { "set-cookie": cookie });
    }
    if (path === "/api/auth/providers" && method === "GET") {
      return json(oauthProviders(env));
    }
    const oauthMatch = path.match(/^\/api\/auth\/oauth\/(google|github)(\/callback)?$/);
    if (oauthMatch && method === "GET") {
      const provider = oauthMatch[1] as "google" | "github";
      return oauthMatch[2] ? oauthCallback(env, provider, request) : oauthStart(env, provider, url.origin);
    }
    if (path === "/api/auth/logout" && method === "POST") {
      await logout(env, request);
      return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
    }
    if (path === "/api/auth/me" && method === "GET") {
      const user = await requireUser(env, request);
      return json({ user });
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
        return json(await getState(db, user.id, await parseBody(request, getStateRequest)));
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
      case "/api/progress/reset":
        await readJson(request).catch(() => ({}));
        return json(await resetProgress(db, user.id));
      default:
        return errorJson(404, "not_found", "接口不存在。");
    }
  } catch (e) {
    if (e instanceof AuthError) return errorJson(e.status, e.code, e.message);
    console.error("api error", path, e);
    return errorJson(500, "internal_error", "服务端出错，请稍后重试。");
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return handleApi(request, env);
    }
    // Static assets + SPA fallback (configured in wrangler.toml).
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
