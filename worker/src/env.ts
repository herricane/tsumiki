export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  // Workers Rate Limiting bindings (free plan). Optional so local /
  // self-hosted runs without the bindings still work; D1 attempt
  // counters remain as the second wall either way.
  LOGIN_IP_LIMITER?: RateLimit;
  REGISTER_IP_LIMITER?: RateLimit;
  LOGIN_LINK_IP_LIMITER?: RateLimit;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  APP_NAME?: string;
  APP_SHORT_NAME?: string;
  /** Hash of the current KP catalog (web KP_CATALOG_HASH). Only a
   *  catalog upload matching it may retire/restore SRS points. */
  CURRENT_CATALOG_HASH?: string;
  /** Secret: HMAC key for session / login-token / attempt hashing. Required. */
  AUTH_SECRET?: string;
  /**
   * Optional Turnstile (bot check) on login/register. Both must be set
   * to enable: TURNSTILE_SITE_KEY is the public widget key (a var),
   * TURNSTILE_SECRET_KEY is a Worker secret. Unset = fully disabled.
   */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /**
   * Optional Resend API key (Worker secret) for password-reset
   * mail. Unset = forgot-password answers neutrally but sends
   * nothing (self-hosted runs without mail keep working).
   */
  RESEND_API_KEY?: string;
  /** Sender for reset mail, e.g. "My Site <no-reply@example.com>". */
  RESET_FROM?: string;
  /**
   * Canonical origin for links in reset mail. Unset = the
   * production host for known Tsumiki hosts, else request origin.
   */
  APP_ORIGIN?: string;
  /** Resend API base override (local mail-capture testing only). */
  RESEND_API_BASE_URL?: string;
}
