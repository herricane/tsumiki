// Gamification presentation: the ranked achievement catalog, flame
// icon and badge medallions. Every achievement climbs nine tiers
// （青铜 -> 白银 -> 黄金 -> 白金 -> 翡翠 -> 钻石 -> 大师 -> 宗师 ->
// 英杰） and past 英杰 carries ∞, refreshing every interval of
// (英杰 threshold - 宗师 threshold) forever — there is always a
// next goal, and a rank never demotes. Names carry no numbers; the
// tier does the counting. Badges stay hanko-stamp seals (one glyph
// in a ring); the seal's color is the tier, in muted mineral/metal
// tones that sit with the ink-blue/vermilion register. Locked
// achievements stay gray with the bronze target spelled out.
// Unlock/promotion state is server-persisted (server/src/actions.ts
// holds the same thresholds and judges promotions); this module
// knows how each achievement looks, reads, and where a value stands.

export const RANK_NAMES = [
  "青铜",
  "白银",
  "黄金",
  "白金",
  "翡翠",
  "钻石",
  "大师",
  "宗师",
  "英杰",
] as const;

export function rankName(rank: number): string {
  return RANK_NAMES[rank - 1] ?? "";
}

// Seal colors per tier, defined in theme.css for both modes.
export function rankColor(rank: number): string {
  return `var(--rank-${Math.min(9, Math.max(1, rank))})`;
}
export function onRankColor(rank: number): string {
  return `var(--on-rank-${Math.min(9, Math.max(1, rank))})`;
}
// The tier as small marks on the page ground (rank name text, tier
// pips, progress bar): deepened/lifted variants of the seal color so
// bright tiers （黄金/白金/钻石） stay legible at small sizes.
export function rankInkColor(rank: number): string {
  return `var(--rank-ink-${Math.min(9, Math.max(1, rank))})`;
}

export interface AchievementDef {
  id: string;
  glyph: string;
  name: string;
  // Hiragana reading of the name, shown after it with a ・ separator
  // (連勝・れんしょう) so the wall itself teaches sixteen words.
  kana: string;
  // What the metric counts, in plain words (no numbers).
  condition: string;
  // Unit for values: "18 连对", "距白银还差 2 连对".
  unit: string;
  // Nine tier thresholds, 青铜..英杰. Mirrors the server table.
  thresholds: number[];
}

export const ACHIEVEMENTS: AchievementDef[] = [
  {
    id: "combo",
    glyph: "連",
    name: "連勝",
    kana: "れんしょう",
    condition: "连续答对，跨轮次累计，答错清零",
    unit: "连对",
    thresholds: [10, 20, 50, 100, 200, 350, 500, 750, 1000],
  },
  {
    id: "streak",
    glyph: "継",
    name: "継続",
    kana: "けいぞく",
    condition: "连续学习天数，取历史最长",
    unit: "天",
    thresholds: [3, 7, 14, 30, 60, 100, 180, 365, 730],
  },
  {
    id: "xp",
    glyph: "精",
    name: "精進",
    kana: "しょうじん",
    condition: "累计获得的经验",
    unit: "经验",
    thresholds: [100, 300, 700, 1500, 3000, 6000, 12000, 25000, 50000],
  },
  {
    id: "lessons",
    glyph: "歩",
    name: "歩み",
    kana: "あゆみ",
    condition: "完成的课程",
    unit: "课",
    thresholds: [1, 3, 6, 12, 25, 40, 55, 70, 100],
  },
  {
    id: "perfect",
    glyph: "満",
    name: "満点",
    kana: "まんてん",
    condition: "一轮全部一次答对的次数",
    unit: "次",
    thresholds: [1, 3, 5, 10, 20, 35, 50, 75, 100],
  },
  {
    id: "units",
    glyph: "走",
    name: "完走",
    kana: "かんそう",
    condition: "完整学完的单元",
    unit: "个单元",
    thresholds: [1, 2, 3, 5, 7, 10, 14, 20, 30],
  },
  {
    id: "mistakes",
    glyph: "故",
    name: "温故",
    kana: "おんこ",
    condition: "复习时答对的错题",
    unit: "道",
    thresholds: [10, 25, 50, 100, 200, 400, 700, 1200, 2000],
  },
  {
    id: "srs",
    glyph: "憶",
    name: "記憶",
    kana: "きおく",
    condition: "间隔复习答对的知识点",
    unit: "个",
    thresholds: [30, 75, 150, 300, 600, 1200, 2500, 5000, 10000],
  },
  {
    id: "writing",
    glyph: "書",
    name: "書道",
    kana: "しょどう",
    condition: "写字练习的字数",
    unit: "字",
    thresholds: [20, 50, 100, 200, 400, 700, 1200, 2000, 3500],
  },
  {
    id: "daily-goal",
    glyph: "日",
    name: "日課",
    kana: "にっか",
    condition: "达成每日经验目标的天数",
    unit: "天",
    thresholds: [1, 3, 7, 14, 30, 60, 120, 250, 500],
  },
  {
    id: "listen",
    glyph: "聴",
    name: "聴解",
    kana: "ちょうかい",
    condition: "听力题一次答对的累计数",
    unit: "道",
    thresholds: [20, 50, 100, 200, 400, 700, 1200, 2000, 3500],
  },
  {
    id: "speak",
    glyph: "発",
    name: "発音",
    kana: "はつおん",
    condition: "跟读通过的次数（识别判定或录音自评）",
    unit: "次",
    thresholds: [3, 10, 25, 50, 100, 200, 400, 700, 1200],
  },
  {
    id: "kanji",
    glyph: "漢",
    name: "漢字",
    kana: "かんじ",
    condition: "已掌握单词中出现的汉字（复习间隔达 30 天）",
    unit: "个",
    thresholds: [5, 10, 20, 35, 50, 80, 120, 200, 350],
  },
  {
    id: "words",
    glyph: "単",
    name: "単語",
    kana: "たんご",
    condition: "已掌握的单词（复习间隔达 30 天）",
    unit: "个",
    thresholds: [10, 25, 50, 100, 200, 350, 500, 800, 1200],
  },
  {
    id: "early",
    glyph: "早",
    name: "早起き",
    kana: "はやおき",
    condition: "早上 8 点前完成一轮学习的天数",
    unit: "天",
    thresholds: [1, 3, 7, 14, 30, 60, 120, 250, 500],
  },
  {
    id: "late",
    glyph: "夜",
    name: "夜更かし",
    kana: "よふかし",
    condition: "晚上 10 点后完成一轮学习的天数",
    unit: "天",
    thresholds: [1, 3, 7, 14, 30, 60, 120, 250, 500],
  },
];

export function achievementDef(id: string): AchievementDef | null {
  return ACHIEVEMENTS.find((a) => a.id === id) ?? null;
}

export interface RankState {
  // 0 = not yet bronze, 1..9 = 青铜..英杰.
  rank: number;
  // ∞ refreshes earned past the 英杰 threshold.
  refreshCount: number;
  // Value at which the current tier (or latest refresh) was reached.
  reachedAt: number;
  // Next goal value: next tier threshold, or next ∞ refresh point.
  nextTarget: number;
  // 0..1 progress from reachedAt toward nextTarget.
  progress: number;
}

// Where a metric value stands on an achievement's ladder. Past
// 英杰， refreshes land every (英杰 - 宗师） interval: 連勝 refreshes
// at 1250, 1500, ... and the bar always points at the next one.
export function rankStateFor(def: AchievementDef, value: number): RankState {
  const t = def.thresholds;
  let rank = 0;
  for (const threshold of t) {
    if (value >= threshold) rank++;
    else break;
  }
  if (rank < t.length) {
    const reachedAt = rank === 0 ? 0 : (t[rank - 1] ?? 0);
    const nextTarget = t[rank] ?? reachedAt;
    return {
      rank,
      refreshCount: 0,
      reachedAt,
      nextTarget,
      progress:
        nextTarget > reachedAt
          ? Math.min(1, Math.max(0, (value - reachedAt) / (nextTarget - reachedAt)))
          : 0,
    };
  }
  const top = t[t.length - 1] ?? 0;
  const second = t[t.length - 2] ?? 0;
  const interval = Math.max(1, top - second);
  const refreshCount = Math.floor((value - top) / interval);
  const reachedAt = top + refreshCount * interval;
  const nextTarget = reachedAt + interval;
  return {
    rank,
    refreshCount,
    reachedAt,
    nextTarget,
    progress: Math.min(1, Math.max(0, (value - reachedAt) / interval)),
  };
}

// One promotion as the server reports it.
export interface Promotion {
  id: string;
  rank: number;
  refreshCount: number;
}

// Plain-text name with its reading: 連勝・れんしょう. For aria
// labels and one-line notices; rendered surfaces use AchievementName
// so the kana can sit a size smaller than the kanji.
export function achievementDisplayName(def: AchievementDef): string {
  return `${def.name}・${def.kana}`;
}

// Name + reading for display: the kanji keeps the surrounding size
// and weight, the kana steps down (smaller, regular weight, dimmed)
// so it reads as an annotation beside the seal, not a second title.
export function AchievementName({ def }: { def: AchievementDef }) {
  return (
    <>
      {def.name}
      <span aria-hidden className="font-normal text-[var(--dim)]">
        ・
      </span>
      <span className="jp text-[0.72em] font-normal tracking-wide text-[var(--dim)]">
        {def.kana}
      </span>
    </>
  );
}

// Celebration copy for a promotion: first unlock, tier climb, summit,
// or an ∞ refresh past the summit.
export function promotionText(def: AchievementDef, p: Promotion): string {
  const name = achievementDisplayName(def);
  if (p.rank >= 9 && p.refreshCount > 0) {
    return `「${name}」英杰 ∞ · 第 ${p.refreshCount} 次刷新`;
  }
  if (p.rank >= 9) return `「${name}」晋升英杰 ∞`;
  if (p.rank <= 1) return `解锁成就「${name}」· 青铜`;
  return `「${name}」晋升${rankName(p.rank)}`;
}

// The same celebration copy as rendered text, with the kana reading
// set smaller inside the 「」.
export function PromotionText({
  def,
  p,
}: {
  def: AchievementDef;
  p: Promotion;
}) {
  const name = (
    <>
      「<AchievementName def={def} />」
    </>
  );
  if (p.rank >= 9 && p.refreshCount > 0) {
    return (
      <>
        {name}英杰 ∞ · 第 {p.refreshCount} 次刷新
      </>
    );
  }
  if (p.rank >= 9) return <>{name}晋升英杰 ∞</>;
  if (p.rank <= 1) return <>解锁成就{name}· 青铜</>;
  return (
    <>
      {name}晋升{rankName(p.rank)}
    </>
  );
}

// Small flame for streaks and answer combos. Vermilion when lit.
export function FlameIcon({
  size = 16,
  lit = true,
}: {
  size?: number;
  lit?: boolean;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      className="shrink-0"
    >
      <path
        d="M12 2.5c.6 3.2-.7 5-2.2 6.7C8.4 10.8 7 12.4 7 15a5 5 0 0 0 10 0c0-1.8-.8-3.2-1.8-4.6-.5 1-1.2 1.7-2.2 2.1.3-3.4-.2-7-1-10z"
        fill={lit ? "var(--vermilion)" : "var(--border)"}
      />
      <path
        d="M12 21.5a3.2 3.2 0 0 1-3.2-3.2c0-1.5.9-2.6 1.8-3.7.6-.7 1.1-1.4 1.4-2.3.3.9.8 1.6 1.4 2.3.9 1.1 1.8 2.2 1.8 3.7A3.2 3.2 0 0 1 12 21.5z"
        fill={lit ? "var(--vermilion-soft)" : "var(--bg)"}
        opacity={lit ? 0.9 : 1}
      />
    </svg>
  );
}

// One badge seal. `rank` 0 is the locked gray seal; 1..9 colors the
// seal by tier, and 英杰 (9) carries a small ∞ mark. `size` is the
// outer diameter in px.
export function AchievementMedallion({
  def,
  rank,
  size = 56,
}: {
  def: AchievementDef;
  rank: number;
  size?: number;
}) {
  const unlocked = rank >= 1;
  return (
    <span
      aria-hidden
      className="relative shrink-0"
      style={{ width: size, height: size }}
    >
      <span
        className={`jp-serif flex h-full w-full items-center justify-center rounded-full ${
          unlocked
            ? ""
            : "border border-[var(--border)] text-[var(--dim)] opacity-60"
        }`}
        style={{
          fontSize: Math.round(size * 0.44),
          ...(unlocked
            ? {
                background: rankColor(rank),
                color: onRankColor(rank),
                boxShadow: `inset 0 0 0 2px ${rankColor(rank)}, inset 0 0 0 4px color-mix(in srgb, ${onRankColor(rank)} 55%, transparent)`,
              }
            : {}),
        }}
      >
        {def.glyph}
      </span>
      {rank >= 9 && (
        <span
          className="absolute flex items-center justify-center rounded-full border bg-[var(--bg)] font-semibold leading-none"
          style={{
            width: Math.max(18, Math.round(size * 0.38)),
            height: Math.max(18, Math.round(size * 0.38)),
            right: -Math.round(size * 0.06),
            bottom: -Math.round(size * 0.06),
            fontSize: Math.max(11, Math.round(size * 0.24)),
            borderColor: rankColor(rank),
            color: "var(--text)",
          }}
        >
          ∞
        </span>
      )}
    </span>
  );
}
