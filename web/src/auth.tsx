// Sign-in gate for the standalone build. Nothing of the course UI
// renders until /api/auth/me confirms a session: signed-out visitors
// see only this page. Sign-in is an email one-time code (allowlisted
// addresses only, enforced by the Worker), or a one-time admin login
// link (?token=… in the URL, confirmed with a button press so mail
// scanners prefetching the link cannot burn it).

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, apiGet, apiPost } from "./api";

interface Me {
  user: { id: string; email: string };
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"loading" | "in" | "out">("loading");

  useEffect(() => {
    let cancelled = false;
    apiGet<Me>("/api/auth/me")
      .then(() => {
        if (!cancelled) setState("in");
      })
      .catch(() => {
        if (!cancelled) setState("out");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (state === "loading") {
    return (
      <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
        <p className="px-4 py-20 text-center text-[var(--dim)]">正在加载…</p>
      </div>
    );
  }
  if (state === "out") return <LoginPage />;
  return <>{children}</>;
}

function LoginPage() {
  const [token] = useState(() =>
    new URLSearchParams(window.location.search).get("token"),
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"login" | "register">("login");
  const [providers, setProviders] = useState<{google:boolean;github:boolean}>({google:false,github:false});
  useEffect(() => { apiGet<{google:boolean;github:boolean}>("/api/auth/providers").then(setProviders).catch(()=>{}); }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice] = useState(() => new URLSearchParams(window.location.search).get("auth_error") ?? "");

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "出了点问题，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }

  function submitPassword(ev: FormEvent) {
    ev.preventDefault();
    void run(async () => {
      await apiPost(mode === "register" ? "/api/auth/register" : "/api/auth/login", {
        email: email.trim(), password,
      });
      window.location.reload();
    });
  }

  function useLoginLink() {
    void run(async () => {
      await apiPost("/api/auth/login-link", { token });
      // Drop the spent token from the address bar before reloading.
      window.history.replaceState(null, "", window.location.pathname);
      window.location.reload();
    });
  }

  const inputClass =
    "mt-2 min-h-12 w-full border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";
  const primaryClass =
    "hvr-primary mt-6 min-h-12 w-full bg-[var(--accent)] px-6 py-3.5 text-base font-medium text-[var(--on-accent)] disabled:opacity-50";

  return (
    <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
      <main className="view-in mx-auto w-full max-w-md px-6 pb-safe pt-16 md:pt-24">
        <p className="jp-serif text-lg text-[var(--dim)]">積み木 · つみき</p>
        <h1 className="jp-serif mt-2 text-[34px] font-semibold leading-snug">
          Tsumiki
        </h1>
        <p className="mt-3 text-base leading-relaxed text-[var(--dim)]">
          用邮箱注册登录，学习进度在手机和电脑之间同步。
        </p>

        {token ? (
          <div className="mt-10 border-t border-[var(--border)] pt-8">
            <p className="text-base leading-relaxed">
              这是一条一次性登录链接。点击下面的按钮完成登录，链接用过即失效。
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={useLoginLink}
              className={primaryClass}
            >
              {busy ? "正在登录…" : "用此链接登录"}
            </button>
            <p className="mt-4 text-sm text-[var(--dim)]">
              链接已过期？也可以在下方用邮箱密码登录。
            </p>
          </div>
        ) : null}

        <form onSubmit={submitPassword} className="mt-10">
          <label htmlFor="login-email" className="text-base font-medium">邮箱</label>
          <input id="login-email" type="email" autoComplete="email" required value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={inputClass} />
          <label htmlFor="login-password" className="mt-5 block text-base font-medium">密码</label>
          <input id="login-password" type="password" required minLength={8} value={password}
            autoComplete={mode === "register" ? "new-password" : "current-password"}
            onChange={(e) => setPassword(e.target.value)} placeholder="至少 8 位" className={inputClass} />
          <button type="submit" disabled={busy} className={primaryClass}>
            {busy ? "请稍候…" : mode === "register" ? "注册并登录" : "登录"}
          </button>
          <button type="button" disabled={busy}
            onClick={() => { setMode(mode === "login" ? "register" : "login"); setError(""); }}
            className="hvr-link mt-4 min-h-11 text-base text-[var(--accent)] underline underline-offset-4">
            {mode === "login" ? "还没有账号？注册" : "已有账号？登录"}
          </button>
        </form>
        {(providers.google || providers.github) && (
          <div className="mt-8 border-t border-[var(--border)] pt-6">
            {providers.google && <a href="/api/auth/oauth/google" className="mt-3 block min-h-12 border border-[var(--border)] px-6 py-3.5 text-center text-base">用 Google 账号登录</a>}
            {providers.github && <a href="/api/auth/oauth/github" className="mt-3 block min-h-12 border border-[var(--border)] px-6 py-3.5 text-center text-base">用 GitHub 账号登录</a>}
          </div>
        )}

        {notice && (
          <p role="status" className="mt-6 text-base text-[var(--accent)]">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-6 text-base text-[var(--bad)]">
            {error}
          </p>
        )}
      </main>
    </div>
  );
}
