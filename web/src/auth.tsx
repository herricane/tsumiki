// Sign-in gate for the standalone build. Nothing of the course UI
// renders until /api/auth/me confirms a session: signed-out visitors
// see only this page. Sign-in is email + password (open registration),
// optional Google/GitHub OAuth, or a one-time admin login link
// (?token=… in the URL, confirmed with a button press so mail
// scanners prefetching the link cannot burn it). When the Worker has
// Turnstile keys configured, /api/auth/providers returns a site key
// and the login/register form shows the bot-check widget.

import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { ApiError, apiGet, apiPost } from "./api";
import { preloadApp } from "./app-lazy";
import { siGithub, siGoogle } from "simple-icons";
import { HomeIcon } from "./icons";
import {
  ACHIEVEMENTS,
  AchievementMedallion,
  AchievementName,
  RANK_NAMES,
  rankColor,
  rankInkColor,
} from "./game";
import { FEATURES as SITE_FEATURES, SITE } from "./site-config";
import {
  clearSnapshot,
  forgetAuth,
  identityChangedElsewhere,
  rememberAuth,
  rememberedEmail,
} from "./snapshot";

interface Me {
  user: { id: string; email: string; sessionEpoch?: string };
}

export function AuthGate({ children }: { children: ReactNode }) {
  // Optimistic: a browser that was signed in renders the app (and fires
  // /api/state) immediately, in parallel with the session check, instead
  // of serializing me -> state behind a spinner on every entry. A failed
  // check drops to the signed-out pages and wipes the local snapshot.
  const [state, setState] = useState<"loading" | "in" | "out">(() =>
    rememberedEmail() ? "in" : "loading",
  );

  useEffect(() => {
    let cancelled = false;
    apiGet<Me>("/api/auth/me")
      .then((me) => {
        rememberAuth(me.user.email, me.user.id, me.user.sessionEpoch ?? null);
        if (!cancelled) setState("in");
      })
      .catch(() => {
        forgetAuth();
        if (!cancelled) setState("out");
      });
    // Another tab signing in/out as a different account invalidates
    // everything this tab rendered from the old identity (audit B4).
    const onStorage = (event: StorageEvent) => {
      if (identityChangedElsewhere(event)) window.location.reload();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      cancelled = true;
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // Password-reset links must render even when this browser still
  // holds a session (the reset revokes it server-side anyway).
  const path = window.location.pathname;
  if (path === "/reset-password" || path === "/forgot-password") {
    return <SignedOut />;
  }
  if (state === "loading") {
    return (
      <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
        <p className="px-4 py-20 text-center text-[var(--dim)]">正在加载…</p>
      </div>
    );
  }
  if (state === "out") return <SignedOut />;
  return <>{children}</>;
}

type View = "home" | "login" | "register" | "forgot" | "reset";
const VIEW_PATHS: Record<View, string> = {
  home: "/",
  login: "/login",
  register: "/register",
  forgot: "/forgot-password",
  reset: "/reset-password",
};
function SignedOut() {
  const [view, setView] = useState<View>(() => {
    const p = window.location.pathname;
    if (p === "/login") return "login";
    if (p === "/register") return "register";
    if (p === "/forgot-password") return "forgot";
    if (p === "/reset-password") return "reset";
    return "home";
  });
  const go = (v: View) => {
    setView(v);
    window.history.pushState(null, "", VIEW_PATHS[v]);
    window.scrollTo(0, 0);
  };
  if (view === "forgot") return <ForgotPage go={go} />;
  if (view === "reset") return <ResetPage go={go} />;
  if (view !== "home") return <LoginPage mode={view} go={go} />;
  return <Landing go={go} />;
}

const FEATURES: [string, string][] = SITE_FEATURES.kana ? [
  ["听说读写，一课全练", "认读、听辨、听写、拼句、跟读、描红笔顺，每课十余题轮换，不只点选。"],
  ["为中文母语者标坑", "音调高低线、形近易混词警示（如「安い」是便宜不是安全）、音读训读标注，读错之前先提醒。"],
  ["间隔复习，不靠自觉", "每个知识点按 1→3→7→14→30→60 天排期，到期自动混进新课，错题进错题本回炉。"],
  ["游戏感只激励", "连对、经验、每日目标、九段位印章成就。没有能量限制，没有广告，答错不扣分。"],
] : [
  ["听说读写，一课全练", "认读、听辨、拼句、跟读轮换，每课十余题，不只点选。"],
  ["间隔复习，不靠自觉", "每个知识点按 1→3→7→14→30→60 天排期，到期自动混进新课，错题进错题本回炉。"],
  ["游戏感只激励", "连对、经验、每日目标、九段位印章成就。没有能量限制，没有广告，答错不扣分。"],
];

// Hero demo previews: real lesson mechanics, not screenshots.
// Tabs switch the preview; the kana blocks beside it are pure
// decoration (slow drift + hover highlight, no click action —
// user feedback 2027-01-02). The three demos are the product's
// differentiators — pitch line, kanji look-alikes that mislead
// Chinese readers, and the nine-tier achievement seals (stroke
// order dropped 2027-01-02: not a pain point for Chinese readers).
const DEMOS = [
  {
    tab: "音调高低线",
    tag: "听辨 · 音调",
    glyph: "ねこ",
    note: "每个新词都标音调高低线：线在上读高、落下读低，听辨题专练长音、促音和音调对立。",
  },
  {
    tab: "形近易混词",
    tag: "新词 · 警示",
    glyph: "安い",
    note: "和中文长得像、意思却不同的词先提醒：安い 是便宜，不是安全。",
  },
  {
    tab: "成就印章",
    tag: "成就 · 段位",
    glyph: "賞",
    note: `${ACHIEVEMENTS.length} 个成就各有九个段位，印章颜色随段位而变；段位只升不降，登顶英杰后带上 ∞。`,
  },
] as const;

// Listening-choice options for the pitch demo: uniform format, the
// pitch explanation lives in the diagram above, not in an option.
const PITCH_OPTIONS = [
  { text: "猫", state: "ok" },
  { text: "犬", state: "" },
  { text: "鸟", state: "bad" },
] as const;

const LOOKALIKE_OPTIONS = [
  { text: "便宜", state: "ok" },
  { text: "安全", state: "bad" },
  { text: "安静", state: "" },
] as const;

// ねこ is 頭高型: ね high, こ low. Textbook-style annotation: the
// kana are the subject, the pitch mark is a thin line hugging the
// top of each mora — one small step down, vermilion tick at the fall.
function PitchDemo() {
  return (
    <div>
      <div className="w-[112px]" role="img"
        aria-label="ねこ 的音调：ね 读高，こ 读低，音调在两拍之间落下">
        <svg width="112" height="14" viewBox="0 0 112 14" className="block" aria-hidden>
          <path d="M3 4 H55" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M55 4 V11" stroke="var(--vermilion)" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M55 11 H109" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <p className="jp-serif flex text-[44px] font-semibold leading-tight" aria-hidden>
          <span className="w-[56px] text-center">ね</span>
          <span className="w-[56px] text-center">こ</span>
        </p>
      </div>
      <p className="mt-1 text-xs text-[var(--dim)]">
        假名上方细线：在线上读高，落下读低
      </p>
    </div>
  );
}

// Achievement demo mirrors the real wall: the same medallion,
// tier pips, progress bar and nine-tier legend (game.tsx), with a
// sample 連勝 at 黄金 so the seal colors read at a glance.
function AchievementDemo() {
  const def = ACHIEVEMENTS[0];
  const def2 = ACHIEVEMENTS[1];
  const rank = 3;
  const value = 71;
  if (!def) return null;
  const reachedAt = def.thresholds[rank - 1] ?? 0;
  const nextTarget = def.thresholds[rank] ?? value;
  const progress = Math.round(((value - reachedAt) / (nextTarget - reachedAt)) * 100);
  return (
    <div>
      <div className="flex items-center gap-4">
        <AchievementMedallion def={def} rank={rank} size={72} />
        <div className="min-w-0 flex-1">
          {/* Same fixed three-row layout as the real wall: name /
              rank+pips / condition (2027-01-02). */}
          <p className="jp-serif text-xl font-semibold leading-snug">
            <AchievementName def={def} />
          </p>
          <p className="mt-1.5 flex items-center gap-3">
            <span className="text-sm font-semibold leading-none" style={{ color: rankInkColor(rank) }}>
              黄金
            </span>
            <span aria-hidden className="flex items-center gap-1">
              {RANK_NAMES.map((name, i) => (
                <span key={name} className="h-1.5 w-1.5 rounded-full"
                  style={{ background: i < rank ? rankInkColor(i + 1) : "var(--border)" }} />
              ))}
            </span>
          </p>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">{def.condition}</p>
          <span aria-hidden className="mt-3 block h-[3px] bg-[var(--border)]">
            <span className="block h-full" style={{ width: `${progress}%`, background: rankInkColor(rank) }} />
          </span>
          <p className="mt-1.5 text-sm tabular-nums text-[var(--dim)]">
            {value} 连对 · 距{RANK_NAMES[rank]} {nextTarget}，还差 {nextTarget - value}
          </p>
        </div>
      </div>
      {def2 && (
        <div className="mt-6 flex items-center gap-4 border-t border-[var(--border)] pt-5">
          <AchievementMedallion def={def2} rank={2} size={48} />
          <div className="min-w-0 flex-1">
            <p className="jp-serif text-lg font-semibold leading-snug">
              <AchievementName def={def2} />
            </p>
            <p className="mt-1 flex items-center gap-3">
              <span className="shrink-0 whitespace-nowrap text-sm font-semibold leading-none" style={{ color: rankInkColor(2) }}>
                白银
              </span>
              <span className="text-sm text-[var(--dim)]">{def2.condition}</span>
            </p>
          </div>
        </div>
      )}
      <ol aria-label="段位阶梯：青铜、白银、黄金、白金、翡翠、钻石、大师、宗师、英杰，英杰之后无限刷新"
        className="mt-6 flex flex-wrap items-center gap-x-3.5 gap-y-2.5">
        {RANK_NAMES.map((name, i) => (
          <li key={name} className="flex items-center gap-1.5 text-[13px]">
            <span aria-hidden className="h-3.5 w-3.5 shrink-0 rounded-full"
              style={{
                background: rankColor(i + 1),
                boxShadow: i === 8
                  ? "inset 0 0 0 1.5px var(--on-rank-9)"
                  : "inset 0 0 0 1px color-mix(in srgb, var(--text) 22%, transparent)",
              }} />
            <span className={i + 1 === rank ? "font-semibold" : "text-[var(--dim)]"}>
              {name}
              {i === RANK_NAMES.length - 1 && " ∞"}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

const KANA_COLUMN = ["う", "く", "す", "つ", "ぬ", "ふ", "む", "ゆ", "る"];
const BLOCK_FILLS = [
  "bg-[var(--block-blue)] text-[var(--on-block-blue)]",
  "bg-[var(--block-yellow)] text-[var(--on-block-yellow)]",
  "bg-[var(--block-green)] text-[var(--on-block-green)]",
];
// Hover highlight reuses the old click-active fills (block rotation,
// seal vermilion for つ), passed to CSS as custom properties.
const BLOCK_HOVER = [
  ["var(--block-blue)", "var(--on-block-blue)"],
  ["var(--block-yellow)", "var(--on-block-yellow)"],
  ["var(--block-green)", "var(--on-block-green)"],
] as const;
// Per-block drift: small amplitudes, staggered phase/duration so the
// column floats gently instead of bobbing in unison.
const KANA_DRIFT = [
  { x: 3, y: -5, dur: 4.2, delay: -0.6 },
  { x: -4, y: -4, dur: 5.0, delay: -1.8 },
  { x: 4, y: -6, dur: 3.8, delay: -2.9 },
  { x: -3, y: -5, dur: 4.7, delay: -1.1 },
  { x: 3, y: -4, dur: 4.5, delay: -3.6 },
  { x: -4, y: -6, dur: 4.0, delay: -2.2 },
  { x: 4, y: -5, dur: 5.0, delay: -0.3 },
  { x: -3, y: -4, dur: 3.6, delay: -3.1 },
  { x: 3, y: -6, dur: 4.8, delay: -2.0 },
] as const;

function Landing({ go }: { go: (v: View) => void }) {
  const [demo, setDemo] = useState(0);
  const effDemo = SITE_FEATURES.kana ? demo : 2;
  return (
    <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 pt-5">
        <p className="flex items-center gap-2.5 text-lg font-semibold">
          <span aria-hidden className="jp-serif block-hard-sm flex h-9 w-9 items-center justify-center rounded-[4px] bg-[var(--seal)] text-lg font-bold text-white">つ</span>
          <span className="jp-serif">{SITE.brandGlyph}</span> <span className="text-[var(--dim)]">{SITE.siteNameShort}</span>
        </p>
        <nav className="flex items-baseline gap-6 text-base">
          <button type="button" onClick={() => go("login")} className="hvr-link min-h-11 text-[var(--accent)]">登录</button>
          <button type="button" onClick={() => go("register")} className="hvr-link min-h-11 text-[var(--accent)]">注册</button>
        </nav>
      </header>
      <main className="view-in mx-auto w-full max-w-6xl px-6 pb-safe">
        <section className="grid items-center gap-12 pt-12 md:pt-16 lg:grid-cols-[1.02fr_0.98fr] lg:gap-16 lg:pt-20">
          <div>
            {SITE_FEATURES.kana ? <p className="zh-serif text-lg text-[var(--dim)]"><span className="jp-serif">つみき</span> · 像搭积木一样学日语</p> : <p className="zh-serif text-lg text-[var(--dim)]">像搭积木一样学{SITE.targetLanguageName}</p>}
            <h1 className="zh-serif mt-3 text-[40px] font-semibold leading-tight md:text-[56px]">
              一课一块，<br />把{SITE.targetLanguageName}搭起来。
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-[var(--dim)]">
              {SITE_FEATURES.kana
                ? "从五十音到 N5 的互动课程：听说读写全覆盖、音调标注、间隔复习、段位成就。没有能量限制，没有广告，只有学习、答题、升级的正反馈。"
                : SITE.description}
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-6">
              <button type="button" onClick={() => go("register")}
                className="btn-block hvr-primary min-h-12 rounded-[4px] bg-[var(--accent)] px-8 py-3.5 text-base font-semibold text-[var(--on-accent)]">
                开始学习
              </button>
              <button type="button" onClick={() => go("login")}
                className="hvr-link min-h-11 text-base text-[var(--accent)] underline underline-offset-4">
                已有账号，登录
              </button>
            </div>
            {SITE_FEATURES.kana && <dl className="mt-12 flex gap-7 md:gap-12" aria-label="课程规模">
              {[
                ["66", "课 · 11 单元", "var(--block-blue)"],
                ["969", "道互动练习", "var(--block-yellow)"],
                ["674", "词 · N5 全覆盖", "var(--block-green)"],
              ].map(([num, label, color]) => (
                <div key={num}>
                  <dd className="zh-serif text-[40px] font-semibold leading-none tabular-nums md:text-[48px]">{num}</dd>
                  <span aria-hidden className="mt-2.5 block h-1 w-10" style={{ background: color }} />
                  <dt className="mt-2 whitespace-nowrap text-[13px] text-[var(--dim)]">{label}</dt>
                </div>
              ))}
            </dl>}
          </div>

          {/* Visual subject: a real answer preview beside the u-column
              kana blocks. Blocks are decorative only — slow drift,
              hover highlight on desktop, no click/tap action; the
              tabs under the preview switch demos. Phone: blocks
              fold to a wrapped row on top. */}
          <div className="flex flex-col-reverse gap-5 lg:flex-row lg:items-stretch lg:justify-end lg:gap-6">
            <div className="block-hard w-full max-w-md rounded-[6px] border border-[var(--border)] bg-[var(--surface)] p-6 lg:self-center">
              {/* All three panels share one grid cell, so the card
                  height is always the tallest panel's — switching
                  tabs never resizes the card (user feedback
                  2027-01-02). Inactive panels fade/slide out. */}
              <div className="grid">
                {(SITE_FEATURES.kana ? [0, 1, 2] : [2]).map((i) => {
                  const p = DEMOS[i] ?? DEMOS[0];
                  const active = effDemo === i;
                  return (
                    <div key={p.tab} aria-hidden={!active} inert={!active}
                      className={`demo-panel col-start-1 row-start-1 flex flex-col justify-between ${active ? "demo-panel-active" : "pointer-events-none"}`}>
                      <p className="text-sm font-semibold text-[var(--yamabuki-text)]">{p.tag}</p>
                      <div className="mt-2">
                        {i === 0 ? (
                          <PitchDemo />
                        ) : i === 2 ? (
                          <AchievementDemo />
                        ) : (
                          <div>
                            <p className="jp-serif text-[48px] font-semibold leading-tight">{p.glyph}</p>
                            <p className="mt-1 text-sm text-[var(--dim)]">
                              <span className="jp">やすい</span> · い形容词
                            </p>
                          </div>
                        )}
                      </div>
                      {i !== 2 && (
                        <ul className="mt-5 space-y-2.5">
                          {(i === 0 ? PITCH_OPTIONS : LOOKALIKE_OPTIONS).map((o) => (
                            <li key={o.text}
                              className={`flex min-h-11 items-center gap-2 rounded-[4px] border px-4 py-2.5 text-base ${
                                o.state === "ok"
                                  ? "border-[var(--good-graphic)] bg-[var(--good-soft)] font-semibold text-[var(--good)]"
                                  : o.state === "bad"
                                    ? "border-[var(--bad-graphic)] bg-[var(--bad-soft)] text-[var(--bad)]"
                                    : "border-[var(--border)]"
                              }`}>
                              <span aria-hidden className="w-4 shrink-0 font-bold">{o.state === "ok" ? "✓" : o.state === "bad" ? "✕" : ""}</span>
                              {o.text}
                            </li>
                          ))}
                        </ul>
                      )}
                      {i === 0 && (
                        <p className="mt-5 border-t border-[var(--border)] pt-3.5 text-sm leading-relaxed text-[var(--dim)]">
                          听辨还会练：<span className="jp font-semibold text-[var(--text)]">おばさん</span> 与
                          <span className="jp font-semibold text-[var(--text)]">おばあさん</span> 只差一个长音
                        </p>
                      )}
                      {i === 1 && (
                        <p className="mt-5 border-t border-[var(--border)] pt-3.5 text-sm leading-relaxed text-[var(--dim)]">
                          课里还会标：<span className="jp-serif font-semibold text-[var(--text)]">会社</span> 是公司，
                          <span className="jp-serif font-semibold text-[var(--text)]">手紙</span> 是信
                        </p>
                      )}
                      <p className="pt-4 text-sm leading-relaxed text-[var(--dim)]">{p.note}</p>
                    </div>
                  );
                })}
              </div>
              {SITE_FEATURES.kana && <div className="mt-5 flex gap-5 border-t border-[var(--border)] pt-3" role="tablist" aria-label="演示切换">
                {DEMOS.map((t, i) => (
                  <button key={t.tab} type="button" role="tab" aria-selected={demo === i}
                    onClick={() => setDemo(i)}
                    className={`hvr-link min-h-11 text-sm ${demo === i ? "font-semibold text-[var(--accent)] underline decoration-2 underline-offset-8" : "text-[var(--dim)]"}`}>
                    {t.tab}
                  </button>
                ))}
              </div>}
            </div>
            {SITE_FEATURES.kana && <div className="flex flex-wrap gap-2 lg:flex-col lg:flex-nowrap lg:justify-center" aria-hidden="true">
              {KANA_COLUMN.map((k, i) => {
                const drift = KANA_DRIFT[i] ?? KANA_DRIFT[0];
                const hover = k === "つ" ? ["var(--seal)", "#ffffff"] as const : (BLOCK_HOVER[i % 3] ?? BLOCK_HOVER[0]);
                return (
                  <span key={k}
                    style={{
                      "--drift-x": `${drift.x}px`,
                      "--drift-y": `${drift.y}px`,
                      "--drift-dur": `${drift.dur}s`,
                      "--drift-delay": `${drift.delay}s`,
                      "--kana-hover-bg": hover[0],
                      "--kana-hover-fg": hover[1],
                    } as CSSProperties}
                    className={`kana-block ${i % 3 === 1 ? "kana-offset" : ""} jp-serif flex h-11 w-11 items-center justify-center rounded-[4px] text-xl font-semibold lg:h-12 lg:w-12 lg:text-2xl ${
                      k === "つ"
                        ? "block-hard-sm bg-[var(--seal)] text-white"
                        : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
                    }`}>
                    {k}
                  </span>
                );
              })}
            </div>}
          </div>
        </section>
        <section className="mt-20 border-t border-[var(--border)] pt-10 md:mt-24">
          <div className="grid gap-x-12 gap-y-10 md:grid-cols-2">
            {FEATURES.map(([title, body], i) => (
              <div key={title}>
                <h2 className="zh-serif flex items-center gap-2.5 text-xl font-semibold">
                  <span aria-hidden className={`h-3 w-3 shrink-0 rounded-[2px] ${BLOCK_FILLS[i % 3]?.split(" ")[0]}`} />
                  {title}
                </h2>
                <p className="mt-2 leading-relaxed text-[var(--dim)]">{body}</p>
              </div>
            ))}
          </div>
        </section>
        <section className="mt-20 border-t border-[var(--border)] py-10">
          <p className="zh-serif text-2xl font-semibold">{SITE_FEATURES.kana ? "从五十音，一块一块往上搭" : `从第一课开始，一块一块往上搭`}</p>
          <p className="mt-2 max-w-2xl leading-relaxed text-[var(--dim)]">
            {SITE_FEATURES.kana ? "假名、判断句、形容词、动词活用、比较、授受与自他——按 OpenJLPT N5 词表，674 词全覆盖，按语法阶梯一课一课往上搭，进度在手机和电脑之间同步。" : "按语法阶梯一课一课往上搭，进度在手机和电脑之间同步。"}
          </p>
          <button type="button" onClick={() => go("register")}
            className="btn-block hvr-primary mt-8 min-h-12 rounded-[4px] bg-[var(--accent)] px-8 py-3.5 text-base font-semibold text-[var(--on-accent)]">
            免费注册，开始第一课
          </button>
        </section>
        <footer className="flex flex-wrap gap-x-6 gap-y-2 border-t border-[var(--border)] py-8 text-sm text-[var(--dim)]">
          <a href="/privacy" className="hvr-link text-[var(--accent)]">隐私政策</a>
          <a href="/terms" className="hvr-link text-[var(--accent)]">用户协议</a>
          {SITE_FEATURES.kana && <span>課程数据：OpenJLPT · KanjiVG · Kanjium（CC BY-SA）</span>}
        </footer>
      </main>
    </div>
  );
}


// Brand marks from simple-icons (standard library, not hand-drawn).
// Google in its brand blue, GitHub monochrome in currentColor, per
// each brand's single-color usage guidance.
function BrandIcon({ path, color }: { path: string; color?: string }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"
      fill={color ?? "currentColor"} className="shrink-0">
      <path d={path} />
    </svg>
  );
}

// Optional Turnstile bot check. Rendered only when the Worker
// reports a site key; without keys this component never mounts and
// the form behaves exactly as before.
declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string;
      reset: (id?: string) => void;
      remove: (id?: string) => void;
    };
  }
}

function TurnstileWidget({
  siteKey,
  onToken,
}: {
  siteKey: string;
  onToken: (token: string) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const render = () => {
      if (cancelled || !boxRef.current || !window.turnstile || widgetId.current) return;
      widgetId.current = window.turnstile.render(boxRef.current, {
        sitekey: siteKey,
        theme: "auto",
        callback: (token: string) => onToken(token),
        "expired-callback": () => onToken(""),
        "error-callback": () => onToken(""),
      });
    };
    if (window.turnstile) {
      render();
    } else {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = render;
      document.head.appendChild(script);
    }
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) {
        window.turnstile.remove(widgetId.current);
        widgetId.current = null;
      }
    };
    // onToken is stable enough (setState); re-render only per site key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteKey]);
  return <div ref={boxRef} className="mt-4" aria-label="人机验证" />;
}

const inputClass =
  "mt-1.5 min-h-11 w-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";
const primaryClass =
  "btn-block hvr-primary mt-5 min-h-11 w-full rounded-[4px] bg-[var(--accent)] px-6 py-3 text-base font-medium text-[var(--on-accent)] disabled:opacity-50";
const linkClass =
  "hvr-link mt-2 inline-flex min-h-11 items-center text-base text-[var(--accent)] underline underline-offset-4";

function AuthShell({ title, sub, go, children }: {
  title: string;
  sub: string;
  go: (v: View) => void;
  children: ReactNode;
}) {
  return (
    <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
      <main className="view-in mx-auto w-full max-w-md px-6 pb-safe pt-10 md:pt-14">
        <button type="button" onClick={() => go("home")} className="hvr-link flex min-h-11 items-center gap-1.5 text-base text-[var(--accent)]"><HomeIcon /> {SITE.siteNameShort} 首页</button>
        <h1 className="zh-serif mt-2 text-[32px] font-semibold leading-snug">{title}</h1>
        <p className="mt-2 text-base leading-relaxed text-[var(--dim)]">{sub}</p>
        {children}
        <footer className="mt-10 flex flex-wrap gap-x-6 gap-y-2 border-t border-[var(--border)] py-6 text-sm text-[var(--dim)]">
          <a href="/privacy" className="hvr-link text-[var(--accent)]">隐私政策</a>
          <a href="/terms" className="hvr-link text-[var(--accent)]">用户协议</a>
        </footer>
      </main>
    </div>
  );
}

function ForgotPage({ go }: { go: (v: View) => void }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  function submit(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError("");
    apiPost("/api/auth/forgot-password", { email: email.trim() })
      .then(() => setSent(true))
      .catch((e) => setError(e instanceof ApiError ? e.message : "出了点问题，请稍后重试。"))
      .finally(() => setBusy(false));
  }

  return (
    <AuthShell title="找回密码" sub="输入注册时用的邮箱，我们会发送一封带重置链接的邮件。" go={go}>
      {sent ? (
        <div className="mt-6">
          <p role="status" className="text-base leading-relaxed">
            如该邮箱已注册，重置链接已发送到该邮箱，请查收。链接 30 分钟内有效，只能使用一次；没收到的话检查一下垃圾邮件箱。
          </p>
          <button type="button" onClick={() => go("login")} className={linkClass}>
            返回登录
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-6">
          <label htmlFor="forgot-email" className="text-base font-medium">邮箱</label>
          <input id="forgot-email" type="email" autoComplete="email" required value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={inputClass} />
          <button type="submit" disabled={busy} className={primaryClass}>
            {busy ? "正在发送…" : "发送重置链接"}
          </button>
          <button type="button" disabled={busy} onClick={() => go("login")} className={linkClass}>
            想起来了，返回登录
          </button>
          {error && (
            <p role="alert" className="mt-6 text-base text-[var(--bad)]">{error}</p>
          )}
        </form>
      )}
    </AuthShell>
  );
}

function ResetPage({ go }: { go: (v: View) => void }) {
  const [token] = useState(() =>
    new URLSearchParams(window.location.search).get("token") ?? "",
  );
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (password !== confirm) {
      setError("两次输入的密码不一致。");
      return;
    }
    setBusy(true);
    setError("");
    apiPost("/api/auth/reset-password", { token, newPassword: password })
      .then(() => {
        // Reset revoked every session; drop the local identity too
        // and scrub the spent token from the address bar.
        forgetAuth();
        clearSnapshot();
        window.history.replaceState(null, "", "/reset-password");
        setDone(true);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "出了点问题，请稍后重试。"))
      .finally(() => setBusy(false));
  }

  return (
    <AuthShell title="设置新密码" sub="重置成功后，你在所有设备上的登录都会失效，需要用新密码重新登录。" go={go}>
      {done ? (
        <div className="mt-6">
          <p role="status" className="text-base leading-relaxed">
            密码已重置，请用新密码登录。
          </p>
          <button type="button" onClick={() => go("login")} className={linkClass}>
            去登录
          </button>
        </div>
      ) : !token ? (
        <div className="mt-6">
          <p role="alert" className="text-base leading-relaxed">
            这个链接缺少重置凭证，可能已过期或被截断。请重新申请一封找回邮件。
          </p>
          <button type="button" onClick={() => go("forgot")} className={linkClass}>
            重新申请重置链接
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-6">
          <label htmlFor="reset-password" className="text-base font-medium">新密码</label>
          <input id="reset-password" type="password" required minLength={8} value={password}
            autoComplete="new-password"
            onChange={(e) => setPassword(e.target.value)} placeholder="至少 8 位" className={inputClass} />
          <label htmlFor="reset-confirm" className="mt-4 block text-base font-medium">再次输入新密码</label>
          <input id="reset-confirm" type="password" required minLength={8} value={confirm}
            autoComplete="new-password"
            onChange={(e) => setConfirm(e.target.value)} placeholder="至少 8 位" className={inputClass} />
          <button type="submit" disabled={busy} className={primaryClass}>
            {busy ? "正在重置…" : "重置密码"}
          </button>
          <button type="button" disabled={busy} onClick={() => go("forgot")} className={linkClass}>
            链接过期了？重新申请
          </button>
          {error && (
            <p role="alert" className="mt-6 text-base text-[var(--bad)]">{error}</p>
          )}
        </form>
      )}
    </AuthShell>
  );
}

function LoginPage({ mode: initialMode, go }: { mode: "login" | "register"; go: (v: View) => void }) {
  const [token] = useState(() =>
    new URLSearchParams(window.location.search).get("token"),
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [providers, setProviders] = useState<{google:boolean;github:boolean;turnstileSiteKey:string|null}>({google:false,github:false,turnstileSiteKey:null});
  const [turnstileToken, setTurnstileToken] = useState("");
  useEffect(() => { apiGet<{google:boolean;github:boolean;turnstileSiteKey:string|null}>("/api/auth/providers").then(setProviders).catch(()=>{}); }, []);
  // Warm the signed-in app chunk while the form is being filled, so a
  // successful sign-in does not wait on its download.
  useEffect(() => {
    const t = window.setTimeout(preloadApp, 800);
    return () => window.clearTimeout(t);
  }, []);
  const [busy, setBusy] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState("");
  const [notice] = useState(() => new URLSearchParams(window.location.search).get("auth_error") ?? "");

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "出了点问题，请稍后重试。");
      setTurnstileToken("");
      window.turnstile?.reset();
    } finally {
      setBusy(false);
    }
  }

  function submitPassword(ev: FormEvent) {
    ev.preventDefault();
    if (mode === "register" && !agreed) {
      setError("请先阅读并同意《用户协议》和《隐私政策》。");
      return;
    }
    if (providers.turnstileSiteKey && !turnstileToken) {
      setError("请先完成人机验证。");
      return;
    }
    void run(async () => {
      const res = await apiPost<{ user?: { id: string; email: string } }>(
        mode === "register" ? "/api/auth/register" : "/api/auth/login",
        {
          email: email.trim(), password,
          ...(providers.turnstileSiteKey ? { turnstileToken } : {}),
        },
      );
      rememberAuth(res.user?.email ?? email, res.user?.id ?? null, null);
      window.location.reload();
    });
  }

  function useLoginLink() {
    void run(async () => {
      await apiPost("/api/auth/login-link", { token });
      clearSnapshot();
      // Drop the spent token from the address bar before reloading.
      window.history.replaceState(null, "", window.location.pathname);
      window.location.reload();
    });
  }

  return (
    <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
      <main className="view-in mx-auto w-full max-w-md px-6 pb-safe pt-10 md:pt-14">
        <button type="button" onClick={() => go("home")} className="hvr-link flex min-h-11 items-center gap-1.5 text-base text-[var(--accent)]"><HomeIcon /> {SITE.siteNameShort} 首页</button>
        <h1 className="zh-serif mt-2 text-[32px] font-semibold leading-snug">
          {mode === "register" ? "注册账号" : "登录"}
        </h1>
        <p className="mt-2 text-base leading-relaxed text-[var(--dim)]">
          用邮箱注册登录，学习进度在手机和电脑之间同步。
          {mode === "register" && "忘记密码时可用邮箱找回，请确保邮箱是你本人可用的。"}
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

        <form onSubmit={submitPassword} className="mt-6">
          <label htmlFor="login-email" className="text-base font-medium">邮箱</label>
          <input id="login-email" type="email" autoComplete="email" required value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={inputClass} />
          <label htmlFor="login-password" className="mt-4 block text-base font-medium">密码</label>
          <input id="login-password" type="password" required minLength={8} value={password}
            autoComplete={mode === "register" ? "new-password" : "current-password"}
            onChange={(e) => setPassword(e.target.value)} placeholder="至少 8 位" className={inputClass} />
          {mode === "register" && (
            <div className="mt-4 flex min-h-11 items-start gap-2.5">
              <input id="register-agree" type="checkbox" checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
                className="mt-1 h-5 w-5 shrink-0 accent-[var(--accent)]" />
              <p className="text-sm leading-6 text-[var(--dim)]">
                <label htmlFor="register-agree">我已阅读并同意</label>
                《<a href="/terms" target="_blank" rel="noreferrer" className="text-[var(--accent)] underline underline-offset-4">用户协议</a>》
                和
                《<a href="/privacy" target="_blank" rel="noreferrer" className="text-[var(--accent)] underline underline-offset-4">隐私政策</a>》
              </p>
            </div>
          )}
          {providers.turnstileSiteKey && (
            <TurnstileWidget siteKey={providers.turnstileSiteKey} onToken={setTurnstileToken} />
          )}
          <button type="submit" disabled={busy || (mode === "register" && !agreed)} className={primaryClass}>
            {busy ? "请稍候…" : mode === "register" ? "注册并登录" : "登录"}
          </button>
          <div className="flex flex-wrap items-center gap-x-6">
            <button type="button" disabled={busy}
              onClick={() => { const next = mode === "login" ? "register" : "login"; setMode(next); window.history.pushState(null, "", `/${next}`); setError(""); }}
              className={linkClass}>
              {mode === "login" ? "还没有账号？注册" : "已有账号？登录"}
            </button>
            {mode === "login" && (
              <button type="button" disabled={busy} onClick={() => go("forgot")} className={linkClass}>
                忘记密码？
              </button>
            )}
          </div>
        </form>
        {(providers.google || providers.github) && (
          <div className="mt-6 flex gap-3 border-t border-[var(--border)] pt-5">
            {providers.google && (
              <a href="/api/auth/oauth/google" aria-label="用 Google 账号登录"
                onClick={(e) => { if (mode === "register" && !agreed) { e.preventDefault(); setError("请先阅读并同意《用户协议》和《隐私政策》。"); } }}
                className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 whitespace-nowrap border border-[var(--border)] px-4 py-2.5 text-base">
                <BrandIcon path={siGoogle.path} color={`#${siGoogle.hex}`} /> Google
              </a>
            )}
            {providers.github && (
              <a href="/api/auth/oauth/github" aria-label="用 GitHub 账号登录"
                onClick={(e) => { if (mode === "register" && !agreed) { e.preventDefault(); setError("请先阅读并同意《用户协议》和《隐私政策》。"); } }}
                className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 whitespace-nowrap border border-[var(--border)] px-4 py-2.5 text-base">
                <BrandIcon path={siGithub.path} /> GitHub
              </a>
            )}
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
        <footer className="mt-10 flex flex-wrap gap-x-6 gap-y-2 border-t border-[var(--border)] py-6 text-sm text-[var(--dim)]">
          <a href="/privacy" className="hvr-link text-[var(--accent)]">隐私政策</a>
          <a href="/terms" className="hvr-link text-[var(--accent)]">用户协议</a>
        </footer>
      </main>
    </div>
  );
}
