// Learner-progress logic: a faithful port of the original server
// actions to raw D1 queries, scoped per user. XP rules, streak rules,
// achievement ranks and the SRS ladder are unchanged:
//
//   lesson: 2 per first-try correct, 1 per retry correct, generated
//           kana drills 1 first-try / 0 retry, +1 combo bonus per
//           correct answer at a 3+ combo capped at +10 per round,
//           +10 first-completion bonus, +5 perfect bonus. Replaying
//           a completed lesson earns no XP.
//   review: 2 per mistake first-try correct that advances its
//           clear streak (1 for a drill), same bonuses, +5 when
//           every item advanced. A mistake leaves the book only
//           after two first-try corrects on different local dates;
//           a same-day repeat neither advances nor re-earns XP, and
//           any new wrong answer resets the streak to zero.
//           Daily/unit SRS review: 2 per first-try.
//   SRS:    correct climbs the 1/3/7/14/30/60-day ladder; wrong
//           drops two rungs and is due today. Skipped lessons never
//           enter the queue until completed.

import { z } from "zod";
import {
  all,
  allByIds,
  batch,
  first,
  IN_CHUNK,
  placeholders,
  run,
  runByIds,
  stmt,
} from "./db";

// ---- Level curve: level n starts at 25*(n-1)*(n+2) XP ----
export function levelForXp(xp: number): number {
  const value = Math.max(0, xp);
  return Math.max(1, Math.floor((-1 + Math.sqrt(9 + (4 * value) / 25)) / 2));
}
function levelStartXp(level: number): number {
  return 25 * (level - 1) * (level + 2);
}

// ---- Ranked achievements: nine tiers 青铜..英杰, never demote ----
export const ACHIEVEMENT_THRESHOLDS = {
  combo: [10, 20, 50, 100, 200, 350, 500, 750, 1000],
  streak: [3, 7, 14, 30, 60, 100, 180, 365, 730],
  xp: [100, 300, 700, 1500, 3000, 6000, 12000, 25000, 50000],
  lessons: [1, 3, 6, 12, 25, 40, 55, 70, 100],
  perfect: [1, 3, 5, 10, 20, 35, 50, 75, 100],
  units: [1, 2, 3, 5, 7, 10, 14, 20, 30],
  mistakes: [10, 25, 50, 100, 200, 400, 700, 1200, 2000],
  srs: [30, 75, 150, 300, 600, 1200, 2500, 5000, 10000],
  writing: [20, 50, 100, 200, 400, 700, 1200, 2000, 3500],
  "daily-goal": [1, 3, 7, 14, 30, 60, 120, 250, 500],
  listen: [20, 50, 100, 200, 400, 700, 1200, 2000, 3500],
  speak: [3, 10, 25, 50, 100, 200, 400, 700, 1200],
  kanji: [5, 10, 20, 35, 50, 80, 120, 200, 350],
  words: [10, 25, 50, 100, 200, 350, 500, 800, 1200],
  early: [1, 3, 7, 14, 30, 60, 120, 250, 500],
  late: [1, 3, 7, 14, 30, 60, 120, 250, 500],
} as const;
export type AchievementId = keyof typeof ACHIEVEMENT_THRESHOLDS;
export const ACHIEVEMENT_IDS = Object.keys(
  ACHIEVEMENT_THRESHOLDS,
) as AchievementId[];

export interface AchievementPromotion {
  id: string;
  rank: number;
  refreshCount: number;
}

// ---- Request schemas (identical limits to the original actions) ----
const mistakeInput = z.object({
  key: z.string().min(1).max(200),
  lessonId: z.string().min(1).max(100),
  exerciseJson: z.string().min(2).max(20000),
});
const localDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD");
const unitGroupSchema = z.object({
  unitId: z.string().min(1).max(100),
  lessonIds: z.array(z.string().min(1).max(100)).max(500),
});
const catalogItemSchema = z.object({
  kpId: z.string().min(1).max(200),
  lessonId: z.string().min(1).max(100),
  kind: z.enum(["kana", "word", "grammar"]),
  label: z.string().min(1).max(200),
  lessonIndex: z.number().int().min(0).max(1000),
});
const kpOutcomeSchema = z.object({
  kpId: z.string().min(1).max(200),
  correct: z.boolean(),
  isReview: z.boolean().default(false),
});
const roundCounters = {
  maxCombo: z.number().int().min(0).max(100000).default(0),
  finalCombo: z.number().int().min(0).max(100000).default(0),
  comboBonusCount: z.number().int().min(0).max(400).default(0),
  writingPracticeCount: z.number().int().min(0).max(200).default(0),
  listenCorrectCount: z.number().int().min(0).max(200).default(0),
  speakCount: z.number().int().min(0).max(200).default(0),
  localHour: z.number().int().min(0).max(23).optional(),
};

export const getStateRequest = z.object({
  localDate: localDateSchema.optional(),
  units: z.array(unitGroupSchema).max(50).optional(),
  catalog: z.array(catalogItemSchema).max(2000).optional(),
  catalogHash: z.string().max(64).optional(),
});
export const completeLessonRequest = z.object({
  lessonId: z.string().min(1).max(100),
  firstTryCorrect: z.number().int().min(0).max(200),
  retryCorrect: z.number().int().min(0).max(200),
  total: z.number().int().min(1).max(200),
  mistakes: z.array(mistakeInput).max(100),
  localDate: localDateSchema,
  drillFirstTryCorrect: z.number().int().min(0).max(200).default(0),
  drillRetryCorrect: z.number().int().min(0).max(200).default(0),
  unitId: z.string().min(1).max(100).optional(),
  units: z.array(unitGroupSchema).max(50).optional(),
  unitLessonIds: z.array(z.string().min(1).max(100)).max(500).optional(),
  lessonKps: z.array(catalogItemSchema).max(500).default([]),
  kpOutcomes: z.array(kpOutcomeSchema).max(500).default([]),
  ...roundCounters,
});
export const skipLessonRequest = z.object({
  lessonId: z.string().min(1).max(100),
});
export const skipToLessonRequest = z.object({
  targetLessonId: z.string().min(1).max(100),
  priorLessonIds: z.array(z.string().min(1).max(100)).max(500),
});
export const finishReviewRequest = z.object({
  correctKeys: z.array(z.string().min(1).max(200)).max(100),
  wrong: z.array(mistakeInput).max(100),
  localDate: localDateSchema,
  total: z.number().int().min(1).max(200).default(1),
  retryCorrect: z.number().int().min(0).max(200).default(0),
  drillFirstTryCorrect: z.number().int().min(0).max(200).default(0),
  kpOutcomes: z.array(kpOutcomeSchema).max(500).default([]),
  ...roundCounters,
});
export const finishSrsReviewRequest = z.object({
  kind: z.enum(["daily", "unit"]),
  unitId: z.string().min(1).max(100).optional(),
  unitLessonIds: z.array(z.string().min(1).max(100)).max(500).optional(),
  correctKeys: z.array(z.string().min(1).max(200)).max(100),
  wrong: z.array(mistakeInput).max(100),
  kpOutcomes: z.array(kpOutcomeSchema).max(500).default([]),
  localDate: localDateSchema,
  total: z.number().int().min(1).max(200),
  firstTryCorrect: z.number().int().min(0).max(200),
  retryCorrect: z.number().int().min(0).max(200).default(0),
  ...roundCounters,
});
export const recordWritingRequest = z.object({ localDate: localDateSchema });

// In-app question feedback ("题目有问题？"): category + optional note
// with enough question context to locate the item without asking the
// learner to describe it. All strings are length-bounded here and
// sanitized again before storage.
export const questionReportRequest = z.object({
  category: z.enum(["wrong_answer", "wrong_audio", "unclear", "other"]),
  note: z.string().max(200).optional(),
  exerciseKey: z.string().min(1).max(200),
  lessonId: z.string().min(1).max(100),
  exerciseType: z.string().min(1).max(50),
  prompt: z.string().max(300).optional(),
  expectedAnswer: z.string().max(300).optional(),
  audioText: z.string().max(200).optional(),
  mode: z.enum(["lesson", "review"]).optional(),
});
export const updateSettingsRequest = z.object({
  dailyGoalXp: z.number().int().min(20).max(200).optional(),
  soundEnabled: z.boolean().optional(),
  romajiPref: z.enum(["auto", "always", "never"]).optional(),
  interleaveReview: z.boolean().optional(),
  localDate: localDateSchema.optional(),
});

type CatalogItem = z.infer<typeof catalogItemSchema>;
type KpOutcome = z.infer<typeof kpOutcomeSchema>;
type MistakeInput = z.infer<typeof mistakeInput>;

export interface KnowledgeSummary {
  total: number;
  mastered: number;
  learning: number;
  due: number;
  nextDueDate: string | null;
}

export interface SettleResult {
  xpEarned: number;
  xpBreakdown: {
    answerXp: number;
    comboBonusXp: number;
    firstCompletionXp: number;
    perfectXp: number;
  };
  xp: number;
  level: number;
  leveledUp: boolean;
  streak: number;
  firstCompletion: boolean;
  repeatCompletion: boolean;
  perfect: boolean;
  maxCombo: number;
  dailyXp: number;
  dailyGoalXp: number;
  dailyGoalJustReached: boolean;
  newAchievements: AchievementPromotion[];
  unitId: string | null;
  unitCompleted: boolean;
  newlyCompletedUnit: boolean;
  remainingMistakes: number;
  knowledge: KnowledgeSummary;
  unitKnowledge: KnowledgeSummary | null;
}

// ---- Progress row ----
interface ProgressRow {
  user_id: string;
  xp: number;
  streak: number;
  last_study_date: string | null;
  daily_goal_xp: number;
  sound_enabled: number;
  romaji_pref: "auto" | "always" | "never";
  interleave_review: number;
  srs_review_total: number;
  best_streak: number;
  perfect_total: number;
  daily_goal_days_total: number;
  daily_goal_last_date: string | null;
  current_combo: number;
  reviewed_mistakes_total: number;
  writing_practice_total: number;
  best_combo: number;
  listen_correct_total: number;
  speak_total: number;
  early_days_total: number;
  early_last_date: string | null;
  late_days_total: number;
  late_last_date: string | null;
  updated_at: number;
}

async function ensureProgress(
  db: D1Database,
  userId: string,
): Promise<ProgressRow> {
  const existing = await first<ProgressRow>(
    db,
    "SELECT * FROM progress WHERE user_id = ?",
    userId,
  );
  if (existing) return existing;
  await run(
    db,
    "INSERT OR IGNORE INTO progress (user_id, updated_at) VALUES (?, ?)",
    userId,
    Date.now(),
  );
  const created = await first<ProgressRow>(
    db,
    "SELECT * FROM progress WHERE user_id = ?",
    userId,
  );
  if (!created) throw new Error("无法初始化学习进度");
  return created;
}

/** Partial progress update; keys are column names from this file only. */
function updateProgressStmt(
  db: D1Database,
  userId: string,
  fields: Record<string, string | number | null>,
): D1PreparedStatement | null {
  const keys = Object.keys(fields);
  if (keys.length === 0) return null;
  const sets = keys.map((k) => `${k} = ?`).join(", ");
  return stmt(
    db,
    `UPDATE progress SET ${sets}, updated_at = ? WHERE user_id = ?`,
    ...keys.map((k) => fields[k] ?? null),
    Date.now(),
    userId,
  );
}

async function updateProgress(
  db: D1Database,
  userId: string,
  fields: Record<string, string | number | null>,
): Promise<void> {
  const statement = updateProgressStmt(db, userId, fields);
  if (statement) await statement.run();
}

// ---- Dates / streak ----
function shiftDate(date: string, days: number): string {
  const [y = 1970, m = 1, d = 1] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}
function nextStreak(
  current: { streak: number; lastStudyDate: string | null },
  localDate: string,
): { streak: number; lastStudyDate: string } {
  if (current.lastStudyDate === localDate) {
    return { streak: Math.max(1, current.streak), lastStudyDate: localDate };
  }
  if (current.lastStudyDate === shiftDate(localDate, -1)) {
    return { streak: current.streak + 1, lastStudyDate: localDate };
  }
  return { streak: 1, lastStudyDate: localDate };
}

async function dailyXpFor(
  db: D1Database,
  userId: string,
  date: string,
): Promise<number> {
  const row = await first<{ xp: number }>(
    db,
    "SELECT xp FROM daily_xp WHERE user_id = ? AND date = ?",
    userId,
    date,
  );
  return row?.xp ?? 0;
}

function dailyXpStmt(
  db: D1Database,
  userId: string,
  date: string,
  after: number,
): D1PreparedStatement {
  return stmt(
    db,
    `INSERT INTO daily_xp (user_id, date, xp, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, date) DO UPDATE SET xp = excluded.xp, updated_at = excluded.updated_at`,
    userId,
    date,
    after,
    Date.now(),
  );
}

// ---- Achievements ----
interface AchievementMetrics {
  combo: number;
  streak: number;
  xp: number;
  lessons: number;
  perfect: number;
  units: number;
  mistakes: number;
  srs: number;
  writing: number;
  dailyGoalDays: number;
  listen: number;
  speak: number;
  kanji: number;
  words: number;
  early: number;
  late: number;
}
type BaseAchievementMetrics = Omit<
  AchievementMetrics,
  "listen" | "speak" | "kanji" | "words" | "early" | "late"
>;

function rankStateForValue(
  id: AchievementId,
  value: number,
): { rank: number; refreshCount: number } {
  const thresholds = ACHIEVEMENT_THRESHOLDS[id];
  let rank = 0;
  for (const threshold of thresholds) {
    if (value >= threshold) rank++;
    else break;
  }
  let refreshCount = 0;
  if (rank === thresholds.length) {
    const top = thresholds[thresholds.length - 1] ?? 0;
    const second = thresholds[thresholds.length - 2] ?? 0;
    const interval = Math.max(1, top - second);
    refreshCount = Math.floor((value - top) / interval);
  }
  return { rank, refreshCount };
}

function metricValue(m: AchievementMetrics, id: AchievementId): number {
  switch (id) {
    case "combo": return m.combo;
    case "streak": return m.streak;
    case "xp": return m.xp;
    case "lessons": return m.lessons;
    case "perfect": return m.perfect;
    case "units": return m.units;
    case "mistakes": return m.mistakes;
    case "srs": return m.srs;
    case "writing": return m.writing;
    case "daily-goal": return m.dailyGoalDays;
    case "listen": return m.listen;
    case "speak": return m.speak;
    case "kanji": return m.kanji;
    case "words": return m.words;
    case "early": return m.early;
    case "late": return m.late;
  }
}

async function syncAchievements(
  db: D1Database,
  userId: string,
  base: BaseAchievementMetrics,
): Promise<AchievementPromotion[]> {
  const [prog, mastered, existing] = await Promise.all([
    ensureProgress(db, userId),
    masteredCounts(db, userId),
    all<{
      achievement_id: string;
      rank: number;
      refresh_count: number;
    }>(
      db,
      "SELECT achievement_id, rank, refresh_count FROM achievements WHERE user_id = ?",
      userId,
    ),
  ]);
  const metrics: AchievementMetrics = {
    ...base,
    listen: prog.listen_correct_total,
    speak: prog.speak_total,
    kanji: mastered.kanji,
    words: mastered.words,
    early: prog.early_days_total,
    late: prog.late_days_total,
  };
  const stored = new Map(
    existing.map((r) => [
      r.achievement_id,
      { rank: r.rank, refreshCount: r.refresh_count },
    ]),
  );
  const promotions: AchievementPromotion[] = [];
  const writes: D1PreparedStatement[] = [];
  const now = Date.now();
  for (const id of ACHIEVEMENT_IDS) {
    const { rank, refreshCount } = rankStateForValue(
      id,
      metricValue(metrics, id),
    );
    const prev = stored.get(id) ?? { rank: 0, refreshCount: 0 };
    if (
      rank < prev.rank ||
      (rank === prev.rank && refreshCount <= prev.refreshCount)
    ) {
      continue;
    }
    writes.push(
      stmt(
        db,
        `INSERT INTO achievements (user_id, achievement_id, rank, refresh_count, unlocked_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, achievement_id) DO UPDATE
           SET rank = excluded.rank, refresh_count = excluded.refresh_count, updated_at = excluded.updated_at`,
        userId,
        id,
        rank,
        refreshCount,
        now,
        now,
      ),
    );
    promotions.push({ id, rank, refreshCount });
  }
  await batch(db, writes);
  return promotions;
}

function dailyGoalDayCounters(
  prog: ProgressRow,
  localDate: string,
  goalReached: boolean,
): { daily_goal_days_total: number; daily_goal_last_date: string | null } {
  if (!goalReached || prog.daily_goal_last_date === localDate) {
    return {
      daily_goal_days_total: prog.daily_goal_days_total,
      daily_goal_last_date: prog.daily_goal_last_date,
    };
  }
  return {
    daily_goal_days_total: prog.daily_goal_days_total + 1,
    daily_goal_last_date: localDate,
  };
}

// 早起き 04:00-08:00 / 夜更かし 22:00-04:00, at most once per date.
function habitDayCounters(
  prog: ProgressRow,
  localDate: string,
  localHour: number | undefined,
): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {
    early_days_total: prog.early_days_total,
    early_last_date: prog.early_last_date,
    late_days_total: prog.late_days_total,
    late_last_date: prog.late_last_date,
  };
  if (localHour === undefined) return out;
  if (localHour >= 4 && localHour < 8 && prog.early_last_date !== localDate) {
    out.early_days_total = prog.early_days_total + 1;
    out.early_last_date = localDate;
  }
  if ((localHour >= 22 || localHour < 4) && prog.late_last_date !== localDate) {
    out.late_days_total = prog.late_days_total + 1;
    out.late_last_date = localDate;
  }
  return out;
}

async function claimUnitCelebration(
  db: D1Database,
  userId: string,
  unitId: string,
): Promise<boolean> {
  const inserted = await first<{ unit_id: string }>(
    db,
    "INSERT OR IGNORE INTO unit_celebrations (user_id, unit_id, celebrated_at) VALUES (?, ?, ?) RETURNING unit_id",
    userId,
    unitId,
    Date.now(),
  );
  return inserted !== null;
}

async function completedLessonIds(
  db: D1Database,
  userId: string,
): Promise<Set<string>> {
  const rows = await all<{ lesson_id: string; status: string }>(
    db,
    "SELECT lesson_id, status FROM lesson_status WHERE user_id = ?",
    userId,
  );
  return new Set(
    rows.filter((r) => r.status === "completed").map((r) => r.lesson_id),
  );
}

function unitIsComplete(lessonIds: string[], completed: Set<string>): boolean {
  const unique = [...new Set(lessonIds)];
  return unique.length > 0 && unique.every((id) => completed.has(id));
}

// ---- Spaced repetition ----
const SRS_INTERVALS = [1, 3, 7, 14, 30, 60];
const SRS_MASTERED_STAGE = 4;

interface KpRow {
  kp_id: string;
  lesson_id: string;
  kind: "kana" | "word" | "grammar";
  label: string;
  stage: number;
  interval_days: number;
  due_date: string;
  correct_count: number;
  wrong_count: number;
}

function summarizeKnowledge(
  rows: Array<{ lesson_id: string; stage: number; due_date: string }>,
  localDate: string,
  lessonIds?: string[],
): KnowledgeSummary {
  const scoped = lessonIds
    ? rows.filter((r) => lessonIds.includes(r.lesson_id))
    : rows;
  let due = 0;
  let mastered = 0;
  let learning = 0;
  let nextDueDate: string | null = null;
  for (const row of scoped) {
    if (row.due_date <= localDate) due++;
    else if (row.stage >= SRS_MASTERED_STAGE) mastered++;
    else learning++;
    if (
      row.due_date > localDate &&
      (nextDueDate === null || row.due_date < nextDueDate)
    ) {
      nextDueDate = row.due_date;
    }
  }
  return { total: scoped.length, mastered, learning, due, nextDueDate };
}

async function masteredCounts(
  db: D1Database,
  userId: string,
): Promise<{ words: number; kanji: number }> {
  await ensureKpRetiredColumn(db);
  const rows = await all<{ kind: string; label: string; stage: number }>(
    db,
    "SELECT kind, label, stage FROM knowledge_points WHERE user_id = ? AND retired_at IS NULL",
    userId,
  );
  const kanji = new Set<string>();
  let words = 0;
  for (const row of rows) {
    if (row.kind !== "word" || row.stage < SRS_MASTERED_STAGE) continue;
    words++;
    for (const ch of row.label) {
      if (ch >= "一" && ch <= "鿿") kanji.add(ch);
    }
  }
  return { words, kanji: kanji.size };
}

/** Remaining-mistake count + knowledge summaries in parallel, with
 *  one KP-rows query serving both the global and unit summaries. */
async function settleTail(
  db: D1Database,
  userId: string,
  localDate: string,
  unitLessonIds?: string[],
): Promise<{
  remainingMistakes: number;
  knowledge: KnowledgeSummary;
  unitKnowledge: KnowledgeSummary | null;
}> {
  const [remaining, rows] = await Promise.all([
    remainingMistakes(db, userId),
    all<{ lesson_id: string; stage: number; due_date: string }>(
      db,
      "SELECT lesson_id, stage, due_date FROM knowledge_points WHERE user_id = ?",
      userId,
    ),
  ]);
  return {
    remainingMistakes: remaining,
    knowledge: summarizeKnowledge(rows, localDate),
    unitKnowledge: unitLessonIds
      ? summarizeKnowledge(rows, localDate, unitLessonIds)
      : null,
  };
}

function insertKpStmt(
  db: D1Database,
  userId: string,
  item: CatalogItem,
  dueDate: string,
): D1PreparedStatement {
  const now = Date.now();
  return stmt(
    db,
    `INSERT OR IGNORE INTO knowledge_points
       (user_id, kp_id, lesson_id, kind, label, stage, interval_days, due_date, introduced_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    userId,
    item.kpId,
    item.lessonId,
    item.kind,
    item.label,
    SRS_INTERVALS[0] ?? 1,
    dueDate,
    now,
    now,
  );
}

let kpRetiredReady: Promise<void> | null = null;
function ensureKpRetiredColumn(db: D1Database): Promise<void> {
  kpRetiredReady ??= (async () => {
    const cols = await db
      .prepare("PRAGMA table_info(knowledge_points)")
      .all<{ name: string }>();
    if (!cols.results.some((c) => c.name === "retired_at")) {
      try {
        await db
          .prepare("ALTER TABLE knowledge_points ADD COLUMN retired_at INTEGER")
          .run();
      } catch (e) {
        // Another isolate may have added it first; only that race is
        // benign, anything else must surface (and not be cached).
        const again = await db
          .prepare("PRAGMA table_info(knowledge_points)")
          .all<{ name: string }>();
        if (!again.results.some((c) => c.name === "retired_at")) throw e;
      }
    }
  })().catch((e) => {
    kpRetiredReady = null;
    throw e;
  });
  return kpRetiredReady;
}

// Seeds schedules for completed lessons that have none yet, staggered
// one lesson per day in course order. Catalog sync NEVER deletes
// SRS history (audit B3): points missing from the uploaded catalog
// (old cached bundle, renamed kpId, partial upload) are only marked
// retired — hidden from state, fully preserved — and un-retired if
// a later catalog contains them again.
async function syncKnowledgeCatalog(
  db: D1Database,
  userId: string,
  catalog: CatalogItem[],
  localDate: string,
  catalogIsCurrent: boolean,
): Promise<void> {
  if (catalog.length === 0) return;
  await ensureKpRetiredColumn(db);
  const [completed, existing] = await Promise.all([
    completedLessonIds(db, userId),
    all<{ kp_id: string; retired_at: number | null }>(
      db,
      "SELECT kp_id, retired_at FROM knowledge_points WHERE user_id = ?",
      userId,
    ),
  ]);
  const lessonIndex = new Map<string, number>();
  for (const item of catalog) {
    const prev = lessonIndex.get(item.lessonId);
    if (prev === undefined || item.lessonIndex < prev) {
      lessonIndex.set(item.lessonId, item.lessonIndex);
    }
  }
  const completedInOrder = [...completed]
    .filter((id) => lessonIndex.has(id))
    .sort((a, b) => (lessonIndex.get(a) ?? 0) - (lessonIndex.get(b) ?? 0));
  const batchOffset = new Map(completedInOrder.map((id, i) => [id, i]));

  const existingIds = new Set(existing.map((r) => r.kp_id));
  const catalogIds = new Set(catalog.map((c) => c.kpId));

  const seedWrites: D1PreparedStatement[] = [];
  for (const item of catalog) {
    if (existingIds.has(item.kpId)) continue;
    const offset = batchOffset.get(item.lessonId);
    if (offset === undefined) continue;
    seedWrites.push(insertKpStmt(db, userId, item, shiftDate(localDate, offset)));
  }
  await batch(db, seedWrites);
  // Retire/restore only from the current content catalog (hash
  // pinned in wrangler vars, updated with each content release).
  // An old cached bundle syncing a stale catalog inserts what it
  // knows but must not retire points it has never heard of, and
  // concurrent old/new tabs cannot fight over the retired set.
  if (!catalogIsCurrent) return;
  // Shrink guard: a catalog smaller than the active set (stale
  // bundle on a still-rolling-out Worker version) never retires.
  const activeCount = existing.filter((r) => r.retired_at === null).length;
  if (catalog.length < activeCount * 0.9) return;
  const now = Date.now();
  const toRetire = existing
    .filter((r) => !catalogIds.has(r.kp_id) && r.retired_at === null)
    .map((r) => r.kp_id);
  await runByIds(
    db,
    "UPDATE knowledge_points SET retired_at = ? WHERE user_id = ? AND kp_id IN ({IN})",
    [now, userId],
    toRetire,
  );
  const toRestore = existing
    .filter((r) => catalogIds.has(r.kp_id) && r.retired_at !== null)
    .map((r) => r.kp_id);
  await runByIds(
    db,
    "UPDATE knowledge_points SET retired_at = NULL WHERE user_id = ? AND kp_id IN ({IN})",
    [userId],
    toRestore,
  );
}

async function introduceLessonKps(
  db: D1Database,
  userId: string,
  lessonKps: CatalogItem[],
  localDate: string,
): Promise<Set<string>> {
  const fresh = new Set<string>();
  if (lessonKps.length === 0) return fresh;
  const existing = await allByIds<{ kp_id: string }>(
    db,
    "SELECT kp_id FROM knowledge_points WHERE user_id = ? AND kp_id IN ({IN})",
    [userId],
    lessonKps.map((k) => k.kpId),
  );
  const existingIds = new Set(existing.map((r) => r.kp_id));
  const writes: D1PreparedStatement[] = [];
  for (const item of lessonKps) {
    if (existingIds.has(item.kpId)) continue;
    writes.push(insertKpStmt(db, userId, item, shiftDate(localDate, 1)));
    fresh.add(item.kpId);
  }
  await batch(db, writes);
  return fresh;
}

async function applyKpOutcomes(
  db: D1Database,
  userId: string,
  outcomes: KpOutcome[],
  localDate: string,
  freshIds: Set<string> = new Set(),
): Promise<number> {
  if (outcomes.length === 0) return 0;
  const byKp = new Map<string, KpOutcome>();
  for (const outcome of outcomes) {
    const prev = byKp.get(outcome.kpId);
    if (!prev) byKp.set(outcome.kpId, outcome);
    else {
      byKp.set(outcome.kpId, {
        kpId: outcome.kpId,
        correct: prev.correct && outcome.correct,
        isReview: prev.isReview || outcome.isReview,
      });
    }
  }
  await ensureKpRetiredColumn(db);
  const rows = await allByIds<KpRow>(
    db,
    "SELECT * FROM knowledge_points WHERE user_id = ? AND retired_at IS NULL AND kp_id IN ({IN})",
    [userId],
    [...byKp.keys()],
  );
  const now = Date.now();
  let reviewCorrect = 0;
  const writes: D1PreparedStatement[] = [];
  for (const row of rows) {
    const outcome = byKp.get(row.kp_id);
    if (!outcome) continue;
    const fresh = freshIds.has(row.kp_id);
    let stage = row.stage;
    let dueDate = row.due_date;
    if (outcome.correct) {
      if (!fresh) {
        stage = Math.min(SRS_INTERVALS.length - 1, row.stage + 1);
        dueDate = shiftDate(localDate, SRS_INTERVALS[stage] ?? 1);
        if (outcome.isReview) reviewCorrect++;
      }
    } else {
      stage = fresh ? 0 : Math.max(0, row.stage - 2);
      dueDate = localDate;
    }
    writes.push(
      stmt(
        db,
        `UPDATE knowledge_points
           SET stage = ?, interval_days = ?, due_date = ?,
               correct_count = ?, wrong_count = ?,
               last_reviewed_at = ?, updated_at = ?
         WHERE user_id = ? AND kp_id = ?`,
        stage,
        SRS_INTERVALS[stage] ?? 1,
        dueDate,
        row.correct_count + (outcome.correct ? 1 : 0),
        row.wrong_count + (outcome.correct ? 0 : 1),
        now,
        now,
        userId,
        row.kp_id,
      ),
    );
  }
  await batch(db, writes);
  return reviewCorrect;
}

function upsertMistakeStmts(
  db: D1Database,
  userId: string,
  items: MistakeInput[],
): D1PreparedStatement[] {
  const now = Date.now();
  return items.map((item) =>
    stmt(
      db,
      `INSERT INTO mistakes (user_id, exercise_key, lesson_id, exercise_json, wrong_count, last_wrong_at, correct_streak, last_correct_date)
       VALUES (?, ?, ?, ?, 1, ?, 0, NULL)
       ON CONFLICT(user_id, exercise_key) DO UPDATE
         SET exercise_json = excluded.exercise_json,
             lesson_id = excluded.lesson_id,
             wrong_count = mistakes.wrong_count + 1,
             last_wrong_at = excluded.last_wrong_at,
             correct_streak = 0,
             last_correct_date = NULL`,
      userId,
      item.key,
      item.lessonId,
      item.exerciseJson,
      now,
    ),
  );
}

let mistakeStreakReady: Promise<void> | null = null;
/** Runtime migration: clear-streak columns on pre-existing DBs. */
export function ensureMistakeStreakColumns(db: D1Database): Promise<void> {
  mistakeStreakReady ??= (async () => {
    const cols = await db
      .prepare("PRAGMA table_info(mistakes)")
      .all<{ name: string }>();
    const have = new Set(cols.results.map((c) => c.name));
    const add: Array<[string, string]> = [
      ["correct_streak", "INTEGER NOT NULL DEFAULT 0"],
      ["last_correct_date", "TEXT"],
    ];
    for (const [name, type] of add) {
      if (have.has(name)) continue;
      try {
        await db
          .prepare(`ALTER TABLE mistakes ADD COLUMN ${name} ${type}`)
          .run();
      } catch (e) {
        const again = await db
          .prepare("PRAGMA table_info(mistakes)")
          .all<{ name: string }>();
        if (!again.results.some((c) => c.name === name)) throw e;
      }
    }
  })().catch((e) => {
    mistakeStreakReady = null;
    throw e;
  });
  return mistakeStreakReady;
}

/**
 * Credit first-try corrects against the mistake book. A row leaves
 * only on its second first-try correct on a later local date than
 * the first; the first correct just arms the streak (streak=1,
 * dated today). Same-day repeats match neither statement, so they
 * neither advance nor re-earn XP. Both statements are conditional
 * UPDATE/DELETE ... RETURNING, so concurrent settles cannot
 * double-credit the same transition.
 * Returns how many rows advanced (armed + cleared) and cleared.
 */
async function creditMistakeCorrects(
  db: D1Database,
  userId: string,
  keys: string[],
  localDate: string,
): Promise<{ advanced: number; cleared: number }> {
  if (keys.length === 0) return { advanced: 0, cleared: 0 };
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < keys.length; i += IN_CHUNK) {
    const chunk = keys.slice(i, i + IN_CHUNK);
    // Second correct on a later local date: remove from the book.
    stmts.push(
      stmt(
        db,
        `DELETE FROM mistakes
          WHERE user_id = ? AND exercise_key IN (${placeholders(chunk.length)})
            AND correct_streak >= 1
            AND last_correct_date IS NOT NULL
            AND last_correct_date < ?
          RETURNING exercise_key`,
        userId,
        ...chunk,
        localDate,
      ),
    );
    // First correct: arm the streak, dated by the learner's local day.
    stmts.push(
      stmt(
        db,
        `UPDATE mistakes
            SET correct_streak = 1, last_correct_date = ?
          WHERE user_id = ? AND exercise_key IN (${placeholders(chunk.length)})
            AND correct_streak = 0
          RETURNING exercise_key`,
        localDate,
        userId,
        ...chunk,
      ),
    );
  }
  const results = await batch(db, stmts);
  let cleared = 0;
  let armed = 0;
  results.forEach((r, i) => {
    if (i % 2 === 0) cleared += r.results.length;
    else armed += r.results.length;
  });
  return { advanced: armed + cleared, cleared };
}

async function remainingMistakes(
  db: D1Database,
  userId: string,
): Promise<number> {
  const row = await first<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM mistakes WHERE user_id = ?",
    userId,
  );
  return row?.n ?? 0;
}

// ---- Handlers (one per original action) ----

export async function getState(
  db: D1Database,
  userId: string,
  args: z.infer<typeof getStateRequest>,
  sessionEpoch?: string,
  currentCatalogHash?: string,
) {
  await ensureKpRetiredColumn(db);
  const prog = await ensureProgress(db, userId);
  const localDate = args.localDate ?? todayUtc();
  if (args.catalog) {
    await syncKnowledgeCatalog(
      db, userId, args.catalog, localDate,
      currentCatalogHash !== undefined && args.catalogHash === currentCatalogHash,
    );
  }
  // Independent reads in one parallel batch: this endpoint is the entry
  // screen, and D1 round trips used to stack up serially (~10 deep).
  const [lessons, todayXp, kpRows, unitTestRows, mastered, mistakeCount] =
    await Promise.all([
      all<{
        lesson_id: string;
        status: "completed" | "skipped";
        best_score: number;
        best_total: number;
        attempts: number;
      }>(db, "SELECT * FROM lesson_status WHERE user_id = ?", userId),
      args.localDate ? dailyXpFor(db, userId, args.localDate) : Promise.resolve(0),
      all<KpRow>(
        db,
        "SELECT * FROM knowledge_points WHERE user_id = ? AND retired_at IS NULL ORDER BY due_date, stage",
        userId,
      ),
      all<{
        unit_id: string;
        best_score: number;
        best_total: number;
        attempts: number;
        last_score: number;
        last_total: number;
      }>(db, "SELECT * FROM unit_tests WHERE user_id = ?", userId),
      masteredCounts(db, userId),
      remainingMistakes(db, userId),
    ]);

  const completed = new Set(
    lessons.filter((l) => l.status === "completed").map((l) => l.lesson_id),
  );
  const completedUnits = (args.units ?? []).filter((u) =>
    unitIsComplete(u.lessonIds, completed),
  );
  const claimResults = await Promise.all(
    completedUnits.map(async (unit) => ({
      unitId: unit.unitId,
      claimed: await claimUnitCelebration(db, userId, unit.unitId),
    })),
  );
  const newlyCompletedUnitIds = claimResults
    .filter((r) => r.claimed)
    .map((r) => r.unitId);
  const newlyPromotedAchievements = await syncAchievements(db, userId, {
    combo: prog.best_combo,
    streak: Math.max(prog.best_streak, prog.streak),
    xp: prog.xp,
    lessons: completed.size,
    perfect: prog.perfect_total,
    units: completedUnits.length,
    mistakes: prog.reviewed_mistakes_total,
    srs: prog.srs_review_total,
    writing: prog.writing_practice_total,
    dailyGoalDays: prog.daily_goal_days_total,
  });

  const achievementRows = await all<{
    achievement_id: string;
    rank: number;
    refresh_count: number;
    unlocked_at: number;
    updated_at: number;
  }>(db, "SELECT * FROM achievements WHERE user_id = ?", userId);
  const level = levelForXp(prog.xp);
  return {
    // Snapshot ownership (audit B4): the client only persists this
    // state under the same userId+sessionEpoch it requested with.
    owner: { userId, sessionEpoch: sessionEpoch ?? null },
    xp: prog.xp,
    level,
    levelStartXp: levelStartXp(level),
    nextLevelXp: levelStartXp(level + 1),
    streak: prog.streak,
    lastStudyDate: prog.last_study_date,
    lessons: lessons.map((l) => ({
      lessonId: l.lesson_id,
      status: l.status,
      bestScore: l.best_score,
      bestTotal: l.best_total,
      attempts: l.attempts,
    })),
    mistakeCount,
    dailyGoalXp: prog.daily_goal_xp,
    soundEnabled: prog.sound_enabled !== 0,
    romajiPref: prog.romaji_pref,
    interleaveReview: prog.interleave_review !== 0,
    srsReviewTotal: prog.srs_review_total,
    knowledge: {
      ...summarizeKnowledge(kpRows, localDate),
      items: kpRows.map((r) => ({
        kpId: r.kp_id,
        lessonId: r.lesson_id,
        kind: r.kind,
        stage: r.stage,
        intervalDays: r.interval_days,
        dueDate: r.due_date,
        correctCount: r.correct_count,
        wrongCount: r.wrong_count,
      })),
    },
    unitTests: unitTestRows.map((r) => ({
      unitId: r.unit_id,
      bestScore: r.best_score,
      bestTotal: r.best_total,
      attempts: r.attempts,
      lastScore: r.last_score,
      lastTotal: r.last_total,
    })),
    todayXp,
    achievements: achievementRows
      .filter((r) => ACHIEVEMENT_IDS.includes(r.achievement_id as AchievementId))
      .map((r) => ({
        id: r.achievement_id,
        rank: r.rank,
        refreshCount: r.refresh_count,
        unlockedAt: new Date(r.unlocked_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
      })),
    bestStreak: Math.max(prog.best_streak, prog.streak),
    perfectTotal: prog.perfect_total,
    dailyGoalDaysTotal: prog.daily_goal_days_total,
    currentCombo: prog.current_combo,
    reviewedMistakesTotal: prog.reviewed_mistakes_total,
    writingPracticeTotal: prog.writing_practice_total,
    bestCombo: prog.best_combo,
    listenCorrectTotal: prog.listen_correct_total,
    speakTotal: prog.speak_total,
    earlyDaysTotal: prog.early_days_total,
    lateDaysTotal: prog.late_days_total,
    masteredWords: mastered.words,
    masteredKanji: mastered.kanji,
    newlyPromotedAchievements,
    newlyCompletedUnitIds,
  };
}

interface RoundArgs {
  total: number;
  maxCombo: number;
  finalCombo: number;
  comboBonusCount: number;
  writingPracticeCount: number;
  listenCorrectCount: number;
  speakCount: number;
  localHour?: number;
  localDate: string;
}

/** Combo/counter arithmetic shared by the three settle handlers. */
function roundCountersFor(
  prog: ProgressRow,
  args: RoundArgs,
  correctTotal: number,
) {
  const comboCeiling = prog.current_combo + correctTotal;
  const maxCombo = Math.min(args.maxCombo, comboCeiling);
  const currentCombo = Math.min(args.finalCombo, comboCeiling);
  const streakInfo = nextStreak(
    { streak: prog.streak, lastStudyDate: prog.last_study_date },
    args.localDate,
  );
  return {
    maxCombo,
    currentCombo,
    streakInfo,
    bestCombo: Math.max(prog.best_combo, maxCombo, currentCombo),
    bestStreak: Math.max(prog.best_streak, streakInfo.streak),
    writingPracticeTotal:
      prog.writing_practice_total + Math.min(args.writingPracticeCount, args.total),
    listenCorrectTotal:
      prog.listen_correct_total + Math.min(args.listenCorrectCount, args.total),
    speakTotal: prog.speak_total + Math.min(args.speakCount, args.total),
    habitCounters: habitDayCounters(prog, args.localDate, args.localHour),
    comboBonusXp: Math.min(Math.min(args.comboBonusCount, correctTotal), 10),
  };
}

export async function completeLesson(
  db: D1Database,
  userId: string,
  args: z.infer<typeof completeLessonRequest>,
): Promise<SettleResult> {
  // Independent reads in parallel; writes below go out as D1 batches.
  // Settlement used to await ~50-80 serial queries (one per KP,
  // mistake, achievement...), which took seconds over D1 round trips.
  const [prog, , existing, completedBefore] = await Promise.all([
      ensureProgress(db, userId),
      ensureMistakeStreakColumns(db).then(() => null),
      first<{
        status: string;
        best_score: number;
        best_total: number;
        attempts: number;
      }>(
        db,
        "SELECT * FROM lesson_status WHERE user_id = ? AND lesson_id = ?",
        userId,
        args.lessonId,
      ),
      completedLessonIds(db, userId),
    ]);
  const prevLevel = levelForXp(prog.xp);
  const firstCompletion = existing?.status !== "completed";
  const repeatCompletion = !firstCompletion;
  const perfect = args.firstTryCorrect >= args.total;
  const correctTotal = args.firstTryCorrect + args.retryCorrect;
  const c = roundCountersFor(prog, args, correctTotal);
  const breakdown = repeatCompletion
    ? { answerXp: 0, comboBonusXp: 0, firstCompletionXp: 0, perfectXp: 0 }
    : {
        answerXp:
          (args.firstTryCorrect -
            Math.min(args.drillFirstTryCorrect, args.firstTryCorrect)) *
            2 +
          Math.min(args.drillFirstTryCorrect, args.firstTryCorrect) * 1 +
          (args.retryCorrect -
            Math.min(args.drillRetryCorrect, args.retryCorrect)) *
            1,
        comboBonusXp: c.comboBonusXp,
        firstCompletionXp: 10,
        perfectXp: perfect ? 5 : 0,
      };
  const xpEarned =
    breakdown.answerXp +
    breakdown.comboBonusXp +
    breakdown.firstCompletionXp +
    breakdown.perfectXp;
  const newXp = prog.xp + xpEarned;
  const perfectTotal = prog.perfect_total + (perfect && !repeatCompletion ? 1 : 0);

  const freshIds = await introduceLessonKps(
    db,
    userId,
    args.lessonKps.filter((k) => k.lessonId === args.lessonId),
    args.localDate,
  );
  const reviewCorrect = await applyKpOutcomes(
    db,
    userId,
    args.kpOutcomes,
    args.localDate,
    freshIds,
  );
  const srsReviewTotal = prog.srs_review_total + reviewCorrect;

  // Read daily XP immediately before the write batch (not in the
  // initial parallel reads) so a concurrent settle's increment is
  // not overwritten by a stale absolute total.
  const dailyBefore = await dailyXpFor(db, userId, args.localDate);
  const dailyAfter = dailyBefore + xpEarned;
  const dailyGoalJustReached =
    dailyBefore < prog.daily_goal_xp && dailyAfter >= prog.daily_goal_xp;
  const goalCounters = dailyGoalDayCounters(
    prog,
    args.localDate,
    dailyAfter >= prog.daily_goal_xp && dailyAfter > 0,
  );
  const completed = new Set(completedBefore);
  completed.add(args.lessonId);
  const unitCompleted =
    args.unitId !== undefined &&
    args.unitLessonIds !== undefined &&
    unitIsComplete(args.unitLessonIds, completed);

  const score = correctTotal;
  const bestScore = Math.max(existing?.best_score ?? 0, score);
  const bestTotal =
    bestScore === score ? args.total : (existing?.best_total ?? args.total);

  const writes: D1PreparedStatement[] = [];
  const progressStmt = updateProgressStmt(db, userId, {
    xp: newXp,
    streak: c.streakInfo.streak,
    last_study_date: c.streakInfo.lastStudyDate,
    best_combo: c.bestCombo,
    current_combo: c.currentCombo,
    best_streak: c.bestStreak,
    perfect_total: perfectTotal,
    writing_practice_total: c.writingPracticeTotal,
    srs_review_total: srsReviewTotal,
    listen_correct_total: c.listenCorrectTotal,
    speak_total: c.speakTotal,
    ...c.habitCounters,
    ...(goalCounters.daily_goal_days_total !== prog.daily_goal_days_total
      ? goalCounters
      : {}),
  });
  if (progressStmt) writes.push(progressStmt);
  writes.push(
    stmt(
      db,
      `INSERT INTO lesson_status (user_id, lesson_id, status, best_score, best_total, attempts, updated_at)
       VALUES (?, ?, 'completed', ?, ?, 1, ?)
       ON CONFLICT(user_id, lesson_id) DO UPDATE
         SET status = 'completed', best_score = excluded.best_score,
             best_total = excluded.best_total,
             attempts = lesson_status.attempts + 1,
             updated_at = excluded.updated_at`,
      userId,
      args.lessonId,
      bestScore,
      bestTotal,
      Date.now(),
    ),
    ...upsertMistakeStmts(db, userId, args.mistakes),
  );
  if (xpEarned !== 0) {
    writes.push(dailyXpStmt(db, userId, args.localDate, dailyAfter));
  }
  await batch(db, writes);
  // Claim after the lesson write, based on the actual insert, so two
  // concurrent completions cannot both report a fresh celebration.
  // (If a concurrent settle finished the unit's other last lesson,
  // getState's claim path still surfaces the celebration at home.)
  const newlyCompletedUnit =
    unitCompleted && args.unitId !== undefined
      ? await claimUnitCelebration(db, userId, args.unitId)
      : false;

  const completedUnits = args.units
    ? args.units.filter((u) => unitIsComplete(u.lessonIds, completed)).length
    : unitCompleted
      ? 1
      : 0;
  const [newAchievements, tail] = await Promise.all([
    syncAchievements(db, userId, {
      combo: c.bestCombo,
      streak: c.bestStreak,
      xp: newXp,
      lessons: completed.size,
      perfect: perfectTotal,
      units: completedUnits,
      mistakes: prog.reviewed_mistakes_total,
      srs: srsReviewTotal,
      writing: c.writingPracticeTotal,
      dailyGoalDays: goalCounters.daily_goal_days_total,
    }),
    settleTail(db, userId, args.localDate, args.unitLessonIds),
  ]);

  const level = levelForXp(newXp);
  return {
    xpEarned,
    xpBreakdown: breakdown,
    xp: newXp,
    level,
    leveledUp: level > prevLevel,
    streak: c.streakInfo.streak,
    firstCompletion,
    repeatCompletion,
    perfect,
    maxCombo: c.maxCombo,
    dailyXp: dailyAfter,
    dailyGoalXp: prog.daily_goal_xp,
    dailyGoalJustReached,
    newAchievements,
    unitId: args.unitId ?? null,
    unitCompleted,
    newlyCompletedUnit,
    ...tail,
  };
}

export async function skipLesson(
  db: D1Database,
  userId: string,
  args: z.infer<typeof skipLessonRequest>,
): Promise<{ ok: true }> {
  await ensureProgress(db, userId);
  await run(
    db,
    `INSERT INTO lesson_status (user_id, lesson_id, status, best_score, best_total, attempts, updated_at)
     VALUES (?, ?, 'skipped', 0, 0, 0, ?)
     ON CONFLICT(user_id, lesson_id) DO UPDATE
       SET status = 'skipped', updated_at = excluded.updated_at
       WHERE lesson_status.status != 'completed'`,
    userId,
    args.lessonId,
    Date.now(),
  );
  return { ok: true };
}

export async function skipToLesson(
  db: D1Database,
  userId: string,
  args: z.infer<typeof skipToLessonRequest>,
): Promise<{ ok: true; skippedCount: number }> {
  await ensureProgress(db, userId);
  const priorIds = [...new Set(args.priorLessonIds)].filter(
    (id) => id !== args.targetLessonId,
  );
  if (priorIds.length === 0) return { ok: true, skippedCount: 0 };
  const existing = await allByIds<{ lesson_id: string }>(
    db,
    "SELECT lesson_id FROM lesson_status WHERE user_id = ? AND lesson_id IN ({IN})",
    [userId],
    priorIds,
  );
  const existingIds = new Set(existing.map((r) => r.lesson_id));
  const toSkip = priorIds.filter((id) => !existingIds.has(id));
  for (const lessonId of toSkip) {
    await run(
      db,
      `INSERT OR IGNORE INTO lesson_status
         (user_id, lesson_id, status, best_score, best_total, attempts, updated_at)
       VALUES (?, ?, 'skipped', 0, 0, 0, ?)`,
      userId,
      lessonId,
      Date.now(),
    );
  }
  return { ok: true, skippedCount: toSkip.length };
}

export async function getMistakes(
  db: D1Database,
  userId: string,
  limit: number,
) {
  await ensureMistakeStreakColumns(db);
  const rows = await all<{
    exercise_key: string;
    lesson_id: string;
    exercise_json: string;
    wrong_count: number;
    correct_streak: number;
  }>(
    db,
    `SELECT exercise_key, lesson_id, exercise_json, wrong_count, correct_streak
       FROM mistakes WHERE user_id = ?
      ORDER BY last_wrong_at DESC, id DESC LIMIT ?`,
    userId,
    limit,
  );
  return {
    mistakes: rows.map((r) => ({
      key: r.exercise_key,
      lessonId: r.lesson_id,
      exerciseJson: r.exercise_json,
      wrongCount: r.wrong_count,
      correctStreak: r.correct_streak,
    })),
  };
}

export async function finishReview(
  db: D1Database,
  userId: string,
  args: z.infer<typeof finishReviewRequest>,
): Promise<SettleResult> {
  const uniqueCorrectKeys = [...new Set(args.correctKeys)];
  const [prog, completed] = await Promise.all([
    ensureProgress(db, userId),
    completedLessonIds(db, userId),
  ]);
  const prevLevel = levelForXp(prog.xp);
  await ensureMistakeStreakColumns(db);
  // XP follows rows this request actually advances (armed or
  // cleared, via RETURNING): a same-day repeat correct advances
  // nothing and earns nothing, so the book cannot be farmed.
  const { advanced, cleared } = await creditMistakeCorrects(
    db,
    userId,
    uniqueCorrectKeys,
    args.localDate,
  );

  const perfect = advanced >= args.total && args.wrong.length === 0;
  const correctTotal = advanced + args.retryCorrect;
  const c = roundCountersFor(prog, args, correctTotal);
  const breakdown = {
    answerXp: advanced * 2 - Math.min(args.drillFirstTryCorrect, advanced),
    comboBonusXp: c.comboBonusXp,
    firstCompletionXp: 0,
    perfectXp: perfect ? 5 : 0,
  };
  const xpEarned = breakdown.answerXp + breakdown.comboBonusXp + breakdown.perfectXp;
  const newXp = prog.xp + xpEarned;
  const perfectTotal = prog.perfect_total + (perfect ? 1 : 0);
  const reviewedMistakesTotal = prog.reviewed_mistakes_total + cleared;
  const reviewCorrect = await applyKpOutcomes(
    db,
    userId,
    args.kpOutcomes.map((o) => ({ ...o, isReview: true })),
    args.localDate,
  );
  const srsReviewTotal = prog.srs_review_total + reviewCorrect;

  const dailyBefore = await dailyXpFor(db, userId, args.localDate);
  const dailyAfter = dailyBefore + xpEarned;
  const dailyGoalJustReached =
    dailyBefore < prog.daily_goal_xp && dailyAfter >= prog.daily_goal_xp;
  const goalCounters = dailyGoalDayCounters(
    prog,
    args.localDate,
    dailyAfter >= prog.daily_goal_xp && dailyAfter > 0,
  );

  const writes: D1PreparedStatement[] = [
    ...upsertMistakeStmts(db, userId, args.wrong),
  ];
  const progressStmt = updateProgressStmt(db, userId, {
    xp: newXp,
    streak: c.streakInfo.streak,
    last_study_date: c.streakInfo.lastStudyDate,
    best_combo: c.bestCombo,
    current_combo: c.currentCombo,
    best_streak: c.bestStreak,
    perfect_total: perfectTotal,
    reviewed_mistakes_total: reviewedMistakesTotal,
    writing_practice_total: c.writingPracticeTotal,
    srs_review_total: srsReviewTotal,
    listen_correct_total: c.listenCorrectTotal,
    speak_total: c.speakTotal,
    ...c.habitCounters,
    ...(goalCounters.daily_goal_days_total !== prog.daily_goal_days_total
      ? goalCounters
      : {}),
  });
  if (progressStmt) writes.push(progressStmt);
  if (xpEarned !== 0) {
    writes.push(dailyXpStmt(db, userId, args.localDate, dailyAfter));
  }
  await batch(db, writes);

  const [newAchievements, tail] = await Promise.all([
    syncAchievements(db, userId, {
      combo: c.bestCombo,
      streak: c.bestStreak,
      xp: newXp,
      lessons: completed.size,
      perfect: perfectTotal,
      units: 0,
      mistakes: reviewedMistakesTotal,
      srs: srsReviewTotal,
      writing: c.writingPracticeTotal,
      dailyGoalDays: goalCounters.daily_goal_days_total,
    }),
    settleTail(db, userId, args.localDate),
  ]);

  const level = levelForXp(newXp);
  return {
    xpEarned,
    xpBreakdown: breakdown,
    xp: newXp,
    level,
    leveledUp: level > prevLevel,
    streak: c.streakInfo.streak,
    firstCompletion: false,
    repeatCompletion: false,
    perfect,
    maxCombo: c.maxCombo,
    dailyXp: dailyAfter,
    dailyGoalXp: prog.daily_goal_xp,
    dailyGoalJustReached,
    newAchievements,
    unitId: null,
    unitCompleted: false,
    newlyCompletedUnit: false,
    ...tail,
  };
}

export async function finishSrsReview(
  db: D1Database,
  userId: string,
  args: z.infer<typeof finishSrsReviewRequest>,
): Promise<SettleResult> {
  const [prog, completed] = await Promise.all([
    ensureProgress(db, userId),
    completedLessonIds(db, userId),
  ]);
  const prevLevel = levelForXp(prog.xp);
  const firstTryCorrect = Math.min(args.firstTryCorrect, args.total);
  const perfect = firstTryCorrect >= args.total && args.wrong.length === 0;
  const uniqueCorrectKeys = [...new Set(args.correctKeys)];

  const reviewCorrect = await applyKpOutcomes(
    db,
    userId,
    args.kpOutcomes.map((o) => ({ ...o, isReview: true })),
    args.localDate,
  );
  const srsReviewTotal = prog.srs_review_total + reviewCorrect;

  const correctTotal = firstTryCorrect + args.retryCorrect;
  const c = roundCountersFor(prog, args, correctTotal);
  const breakdown = {
    answerXp: firstTryCorrect * 2,
    comboBonusXp: c.comboBonusXp,
    firstCompletionXp: 0,
    perfectXp: perfect ? 5 : 0,
  };
  const xpEarned = breakdown.answerXp + breakdown.comboBonusXp + breakdown.perfectXp;
  const newXp = prog.xp + xpEarned;
  const perfectTotal = prog.perfect_total + (perfect ? 1 : 0);

  const dailyBefore = await dailyXpFor(db, userId, args.localDate);
  const dailyAfter = dailyBefore + xpEarned;
  const dailyGoalJustReached =
    dailyBefore < prog.daily_goal_xp && dailyAfter >= prog.daily_goal_xp;
  const goalCounters = dailyGoalDayCounters(
    prog,
    args.localDate,
    dailyAfter >= prog.daily_goal_xp && dailyAfter > 0,
  );

  await ensureMistakeStreakColumns(db);
  await creditMistakeCorrects(db, userId, uniqueCorrectKeys, args.localDate);
  const writes: D1PreparedStatement[] = [
    ...upsertMistakeStmts(db, userId, args.wrong),
  ];
  const progressStmt = updateProgressStmt(db, userId, {
    xp: newXp,
    streak: c.streakInfo.streak,
    last_study_date: c.streakInfo.lastStudyDate,
    best_combo: c.bestCombo,
    current_combo: c.currentCombo,
    best_streak: c.bestStreak,
    perfect_total: perfectTotal,
    writing_practice_total: c.writingPracticeTotal,
    srs_review_total: srsReviewTotal,
    listen_correct_total: c.listenCorrectTotal,
    speak_total: c.speakTotal,
    ...c.habitCounters,
    ...(goalCounters.daily_goal_days_total !== prog.daily_goal_days_total
      ? goalCounters
      : {}),
  });
  if (progressStmt) writes.push(progressStmt);
  if (args.kind === "unit" && args.unitId) {
    // Best-score comparison inside the upsert, so a concurrent better
    // attempt committed during this settle is never overwritten.
    writes.push(
      stmt(
        db,
        `INSERT INTO unit_tests (user_id, unit_id, best_score, best_total, attempts, last_score, last_total, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(user_id, unit_id) DO UPDATE
           SET best_score = CASE
                 WHEN excluded.best_score * 1.0 / excluded.best_total
                      > unit_tests.best_score * 1.0 / MAX(1, unit_tests.best_total)
                 THEN excluded.best_score ELSE unit_tests.best_score END,
               best_total = CASE
                 WHEN excluded.best_score * 1.0 / excluded.best_total
                      > unit_tests.best_score * 1.0 / MAX(1, unit_tests.best_total)
                 THEN excluded.best_total ELSE unit_tests.best_total END,
               attempts = unit_tests.attempts + 1,
               last_score = excluded.last_score, last_total = excluded.last_total,
               updated_at = excluded.updated_at`,
        userId,
        args.unitId,
        firstTryCorrect,
        args.total,
        firstTryCorrect,
        args.total,
        Date.now(),
      ),
    );
  }
  if (xpEarned !== 0) {
    writes.push(dailyXpStmt(db, userId, args.localDate, dailyAfter));
  }
  await batch(db, writes);

  const [newAchievements, tail] = await Promise.all([
    syncAchievements(db, userId, {
      combo: c.bestCombo,
      streak: c.bestStreak,
      xp: newXp,
      lessons: completed.size,
      perfect: perfectTotal,
      units: 0,
      mistakes: prog.reviewed_mistakes_total,
      srs: srsReviewTotal,
      writing: c.writingPracticeTotal,
      dailyGoalDays: goalCounters.daily_goal_days_total,
    }),
    settleTail(db, userId, args.localDate, args.unitLessonIds),
  ]);

  const level = levelForXp(newXp);
  return {
    xpEarned,
    xpBreakdown: breakdown,
    xp: newXp,
    level,
    leveledUp: level > prevLevel,
    streak: c.streakInfo.streak,
    firstCompletion: false,
    repeatCompletion: false,
    perfect,
    maxCombo: c.maxCombo,
    dailyXp: dailyAfter,
    dailyGoalXp: prog.daily_goal_xp,
    dailyGoalJustReached,
    newAchievements,
    unitId: args.unitId ?? null,
    unitCompleted: false,
    newlyCompletedUnit: false,
    ...tail,
  };
}

export async function recordWritingPractice(
  db: D1Database,
  userId: string,
  args: z.infer<typeof recordWritingRequest>,
) {
  const prog = await ensureProgress(db, userId);
  const streakInfo = nextStreak(
    { streak: prog.streak, lastStudyDate: prog.last_study_date },
    args.localDate,
  );
  const bestStreak = Math.max(prog.best_streak, streakInfo.streak);
  const writingPracticeTotal = prog.writing_practice_total + 1;
  await updateProgress(db, userId, {
    writing_practice_total: writingPracticeTotal,
    streak: streakInfo.streak,
    best_streak: bestStreak,
    last_study_date: streakInfo.lastStudyDate,
  });
  const completed = await completedLessonIds(db, userId);
  const newAchievements = await syncAchievements(db, userId, {
    combo: prog.best_combo,
    streak: bestStreak,
    xp: prog.xp,
    lessons: completed.size,
    perfect: prog.perfect_total,
    units: 0,
    mistakes: prog.reviewed_mistakes_total,
    srs: prog.srs_review_total,
    writing: writingPracticeTotal,
    dailyGoalDays: prog.daily_goal_days_total,
  });
  return { writingPracticeTotal, streak: streakInfo.streak, newAchievements };
}

export async function updateSettings(
  db: D1Database,
  userId: string,
  args: z.infer<typeof updateSettingsRequest>,
) {
  const prog = await ensureProgress(db, userId);
  const dailyGoalXp = args.dailyGoalXp ?? prog.daily_goal_xp;
  const soundEnabled = args.soundEnabled ?? prog.sound_enabled !== 0;
  const romajiPref = args.romajiPref ?? prog.romaji_pref;
  const interleaveReview =
    args.interleaveReview ?? prog.interleave_review !== 0;
  const todayXp = args.localDate ? await dailyXpFor(db, userId, args.localDate) : 0;
  const dailyGoalReached = todayXp > 0 && todayXp >= dailyGoalXp;
  const goalCounters = args.localDate
    ? dailyGoalDayCounters(prog, args.localDate, dailyGoalReached)
    : {
        daily_goal_days_total: prog.daily_goal_days_total,
        daily_goal_last_date: prog.daily_goal_last_date,
      };
  await updateProgress(db, userId, {
    daily_goal_xp: dailyGoalXp,
    sound_enabled: soundEnabled ? 1 : 0,
    romaji_pref: romajiPref,
    interleave_review: interleaveReview ? 1 : 0,
    ...goalCounters,
  });
  const completed = await completedLessonIds(db, userId);
  const newAchievements = await syncAchievements(db, userId, {
    combo: prog.best_combo,
    streak: Math.max(prog.best_streak, prog.streak),
    xp: prog.xp,
    lessons: completed.size,
    perfect: prog.perfect_total,
    units: 0,
    mistakes: prog.reviewed_mistakes_total,
    srs: prog.srs_review_total,
    writing: prog.writing_practice_total,
    dailyGoalDays: goalCounters.daily_goal_days_total,
  });
  return {
    dailyGoalXp,
    soundEnabled,
    romajiPref,
    interleaveReview,
    todayXp,
    dailyGoalReached,
    newAchievements,
  };
}

/** Clears all progress; settings (goal/sound/romaji/interleave) stay. */
export async function resetProgress(
  db: D1Database,
  userId: string,
): Promise<{ ok: true }> {
  await ensureProgress(db, userId);
  for (const table of [
    "mistakes",
    "lesson_status",
    "daily_xp",
    "achievements",
    "unit_celebrations",
    "knowledge_points",
    "unit_tests",
  ]) {
    await run(db, `DELETE FROM ${table} WHERE user_id = ?`, userId);
  }
  await updateProgress(db, userId, {
    xp: 0,
    streak: 0,
    last_study_date: null,
    reviewed_mistakes_total: 0,
    writing_practice_total: 0,
    srs_review_total: 0,
    best_combo: 0,
    current_combo: 0,
    best_streak: 0,
    perfect_total: 0,
    daily_goal_days_total: 0,
    daily_goal_last_date: null,
    listen_correct_total: 0,
    speak_total: 0,
    early_days_total: 0,
    early_last_date: null,
    late_days_total: 0,
    late_last_date: null,
  });
  return { ok: true };
}

// ---- Question feedback reports ----
// One row per learner report. status starts 'open'; the maintainer
// reviews via D1 queries (see DEPLOYMENT.md) and marks rows
// 'resolved'/'ignored'. Rate limits are per user: generous for a
// learner hitting several bad items, useless for flooding. The same
// user re-reporting the same question+category within a day is
// deduplicated silently (still answers ok).
const REPORT_PER_USER_HOUR = 10;
const REPORT_PER_USER_DAY = 30;
const REPORT_DEDUPE_MS = 24 * 60 * 60 * 1000;

let reportTableReady = false;
export async function ensureQuestionReportsTable(db: D1Database): Promise<void> {
  if (reportTableReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS question_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id),
        category TEXT NOT NULL CHECK (category IN ('wrong_answer','wrong_audio','unclear','other')),
        note TEXT NOT NULL DEFAULT '',
        exercise_key TEXT NOT NULL,
        lesson_id TEXT NOT NULL,
        exercise_type TEXT NOT NULL,
        prompt TEXT NOT NULL DEFAULT '',
        expected_answer TEXT NOT NULL DEFAULT '',
        audio_text TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','ignored')),
        created_at INTEGER NOT NULL
      )`,
    )
    .run();
  await db
    .prepare(
      "CREATE INDEX IF NOT EXISTS idx_question_reports_status_time ON question_reports(status, created_at DESC)",
    )
    .run();
  await db
    .prepare(
      "CREATE INDEX IF NOT EXISTS idx_question_reports_user_time ON question_reports(user_id, created_at DESC)",
    )
    .run();
  reportTableReady = true;
}

// Strip control characters and angle brackets so stored text is safe
// to render anywhere (React escaping is the second wall); collapse
// whitespace runs. Length is enforced by the request schema.
function sanitizeReportText(value: string | undefined): string {
  return (value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export class ReportValidationError extends Error {
  constructor() {
    super("请求参数不正确。");
  }
}

export class ReportRateLimitError extends Error {
  retryAfterSec: number;
  constructor(retryAfterSec: number) {
    super("反馈提交得有点频繁，请稍后再试。");
    this.retryAfterSec = retryAfterSec;
  }
}

export async function submitQuestionReport(
  db: D1Database,
  userId: string,
  input: z.infer<typeof questionReportRequest>,
): Promise<{ ok: true; deduped?: boolean }> {
  await ensureQuestionReportsTable(db);
  const now = Date.now();
  const exerciseKey = sanitizeReportText(input.exerciseKey);
  const lessonId = sanitizeReportText(input.lessonId);
  const exerciseType = sanitizeReportText(input.exerciseType);
  if (!exerciseKey || !lessonId || !exerciseType) {
    throw new ReportValidationError();
  }
  // Single atomic conditional insert: dedupe and both quotas are
  // checked inside the write, so concurrent submissions cannot race
  // past them (GPT Sol review). changes=0 means deduped or capped;
  // a follow-up read distinguishes the two for the response.
  const inserted = await run(
    db,
    `INSERT INTO question_reports
       (user_id, category, note, exercise_key, lesson_id, exercise_type,
        prompt, expected_answer, audio_text, mode, status, created_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?
     WHERE NOT EXISTS (
       SELECT 1 FROM question_reports
       WHERE user_id = ? AND exercise_key = ? AND category = ? AND created_at > ?
     )
     AND (SELECT COUNT(*) FROM question_reports
          WHERE user_id = ? AND created_at > ?) < ?
     AND (SELECT COUNT(*) FROM question_reports
          WHERE user_id = ? AND created_at > ?) < ?`,
    userId,
    input.category,
    sanitizeReportText(input.note),
    exerciseKey,
    lessonId,
    exerciseType,
    sanitizeReportText(input.prompt),
    sanitizeReportText(input.expectedAnswer),
    sanitizeReportText(input.audioText),
    input.mode ?? "",
    now,
    userId,
    exerciseKey,
    input.category,
    now - REPORT_DEDUPE_MS,
    userId,
    now - 60 * 60 * 1000,
    REPORT_PER_USER_HOUR,
    userId,
    now - 24 * 60 * 60 * 1000,
    REPORT_PER_USER_DAY,
  );
  if ((inserted.meta.changes ?? 0) > 0) return { ok: true };
  const dup = await first<{ id: number }>(
    db,
    `SELECT id FROM question_reports
     WHERE user_id = ? AND exercise_key = ? AND category = ? AND created_at > ?
     LIMIT 1`,
    userId,
    exerciseKey,
    input.category,
    now - REPORT_DEDUPE_MS,
  );
  if (dup) return { ok: true, deduped: true };
  throw new ReportRateLimitError(3600);
}
