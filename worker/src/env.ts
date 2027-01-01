export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  APP_NAME?: string;
  /** Secret: HMAC key for OTP / session / login-token hashing. Required. */
  AUTH_SECRET?: string;
  /** Secret (optional): POST {to, code, expiresInMinutes, app} here to deliver codes. */
  OTP_WEBHOOK_URL?: string;
  /** Secret (optional): bearer token sent to OTP_WEBHOOK_URL. */
  OTP_WEBHOOK_TOKEN?: string;
  /** Secret (optional): Resend API key; alternative code delivery. */
  RESEND_API_KEY?: string;
  /** Sender for Resend delivery, e.g. "日语学习 <login@example.com>". */
  EMAIL_FROM?: string;
}
