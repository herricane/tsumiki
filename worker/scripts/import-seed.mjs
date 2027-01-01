#!/usr/bin/env node
// Convert a seed-progress.json export into SQL that loads it into D1
// under one account. Existing rows for that user are replaced
// (progress, lessons, mistakes, daily XP, achievements, celebrations,
// knowledge points, unit tests) — run it once, before first study on
// the new deployment, or accept that it overwrites current progress.
//
// Usage:
//   node scripts/import-seed.mjs \
//     --seed ../seed-progress.json \
//     --email xu6648@gmail.com \
//     [--out seed.sql]
//   npx wrangler d1 execute tsumiki --remote --file=seed.sql

import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const seedPath = arg("seed", "../seed-progress.json");
const email = (arg("email") ?? "").trim().toLowerCase();
const out = arg("out", "seed.sql");
if (!email) {
  console.error(
    "Usage: node scripts/import-seed.mjs --seed <seed-progress.json> --email <email> [--out seed.sql]",
  );
  process.exit(1);
}

const seed = JSON.parse(readFileSync(seedPath, "utf8"));
const esc = (v) =>
  v === null || v === undefined
    ? "NULL"
    : typeof v === "number"
      ? String(v)
      : `'${String(v).replace(/'/g, "''")}'`;
const uid = `(SELECT id FROM users WHERE email = ${esc(email)})`;
const lines = [
  `-- Seed progress import for ${email} (exported ${seed.exportedAt ?? "unknown"}).`,
  `INSERT OR IGNORE INTO users (id, email, created_at) VALUES ('${randomUUID()}', ${esc(email)}, ${Date.now()});`,
];

function replaceAll(table, columns, rows, valuesOf) {
  lines.push(`DELETE FROM ${table} WHERE user_id = ${uid};`);
  for (const row of rows ?? []) {
    const values = valuesOf(row).map(esc).join(", ");
    lines.push(
      `INSERT INTO ${table} (user_id, ${columns.join(", ")}) VALUES (${uid}, ${values});`,
    );
  }
}

const p = seed.progress ?? {};
lines.push(`DELETE FROM progress WHERE user_id = ${uid};`);
const progressCols = [
  "xp", "streak", "last_study_date", "daily_goal_xp", "sound_enabled",
  "romaji_pref", "interleave_review", "srs_review_total", "best_streak",
  "perfect_total", "daily_goal_days_total", "daily_goal_last_date",
  "current_combo", "reviewed_mistakes_total", "writing_practice_total",
  "best_combo", "listen_correct_total", "speak_total", "early_days_total",
  "early_last_date", "late_days_total", "late_last_date", "updated_at",
];
lines.push(
  `INSERT INTO progress (user_id, ${progressCols.join(", ")}) VALUES (${uid}, ${progressCols
    .map((c) => esc(p[c] ?? null))
    .join(", ")});`,
);

replaceAll(
  "lesson_status",
  ["lesson_id", "status", "best_score", "best_total", "attempts", "updated_at"],
  seed.lessonStatus,
  (r) => [r.lesson_id, r.status, r.best_score, r.best_total, r.attempts, r.updated_at],
);
replaceAll(
  "mistakes",
  ["exercise_key", "lesson_id", "exercise_json", "wrong_count", "last_wrong_at"],
  seed.mistakes,
  (r) => [r.exercise_key, r.lesson_id, r.exercise_json, r.wrong_count, r.last_wrong_at],
);
replaceAll(
  "daily_xp",
  ["date", "xp", "updated_at"],
  seed.dailyXp,
  (r) => [r.date, r.xp, r.updated_at],
);
replaceAll(
  "achievements",
  ["achievement_id", "rank", "refresh_count", "unlocked_at", "updated_at"],
  seed.achievements,
  (r) => [r.achievement_id, r.rank, r.refresh_count, r.unlocked_at, r.updated_at],
);
replaceAll(
  "unit_celebrations",
  ["unit_id", "celebrated_at"],
  seed.unitCelebrations,
  (r) => [r.unit_id, r.celebrated_at],
);
replaceAll(
  "knowledge_points",
  ["kp_id", "lesson_id", "kind", "label", "stage", "interval_days", "due_date",
   "correct_count", "wrong_count", "introduced_at", "last_reviewed_at", "updated_at"],
  seed.knowledgePoints,
  (r) => [r.kp_id, r.lesson_id, r.kind, r.label, r.stage, r.interval_days,
          r.due_date, r.correct_count, r.wrong_count, r.introduced_at,
          r.last_reviewed_at, r.updated_at],
);
replaceAll(
  "unit_tests",
  ["unit_id", "best_score", "best_total", "attempts", "last_score", "last_total", "updated_at"],
  seed.unitTests,
  (r) => [r.unit_id, r.best_score, r.best_total, r.attempts, r.last_score, r.last_total, r.updated_at],
);

writeFileSync(out, lines.join("\n") + "\n");
console.log(
  `Wrote ${out}: progress xp=${p.xp ?? 0}, ${(seed.lessonStatus ?? []).length} lessons, ` +
    `${(seed.knowledgePoints ?? []).length} knowledge points, ` +
    `${(seed.achievements ?? []).length} achievements for ${email}.`,
);
