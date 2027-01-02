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
}
