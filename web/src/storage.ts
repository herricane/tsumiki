// Progress storage — thin interface over wherever progress lives.
//
// The UI only ever talks to `progressStore` below. In this standalone
// build it is backed by the same-origin Worker API (/api/*, D1), so
// phone and computer share one progress record per signed-in user.
// To port the app elsewhere, reimplement these methods against the
// new backend and nothing else in the UI changes:
//
//   getState()        -> XP / level / streak / lesson status / mistake count
//                        + daily goal & today's XP, sound setting, badges,
//                        SRS schedules (due knowledge points, mastery)
//   finishSrsReview() -> settle a daily-review / unit-quiz round
//   completeLesson()  -> record a finished lesson, returns XP breakdown,
//                        level-up / daily-goal / unit / badge celebrations
//   skipLesson()      -> mark a lesson skipped (unlocks the next one)
//   skipToLesson()    -> batch-mark all prior unfinished lessons skipped
//   getMistakes()     -> mistake-book exercises for a review round
//   finishReview()    -> settle a review round (same celebration shape)
//   recordWriting()   -> count one free writing-practice character
//   updateSettings()  -> daily XP goal / sound toggle / romaji pref
//   resetProgress()   -> wipe everything back to a fresh start
//
// Course content is separate data (content.json / strokes.json), imported
// as plain JSON — no code changes needed to swap or extend lessons.

import { apiGet, apiPost } from "./api";
import type {
  MistakeEntry,
  ProgressState,
  SettleResult,
  SettingsResult,
  WritingResult,
} from "./types";

export type { MistakeEntry, ProgressState, SettingsResult, WritingResult };
export type LessonStatus = ProgressState["lessons"][number];
export type CompleteResult = SettleResult;
export type ReviewResult = SettleResult;
export type SrsResult = SettleResult;

export interface MistakeInput {
  key: string;
  lessonId: string;
  exerciseJson: string;
}

export interface CatalogItem {
  kpId: string;
  lessonId: string;
  kind: "kana" | "word" | "grammar";
  label: string;
  lessonIndex: number;
}

export interface KpOutcomeInput {
  kpId: string;
  correct: boolean;
  isReview: boolean;
}

export interface UnitGroup {
  unitId: string;
  lessonIds: string[];
}

export interface ProgressStore {
  getState(args: {
    localDate: string;
    units: UnitGroup[];
    catalog?: CatalogItem[];
    catalogHash?: string;
  }): Promise<ProgressState>;
  completeLesson(args: {
    lessonId: string;
    firstTryCorrect: number;
    retryCorrect: number;
    total: number;
    mistakes: MistakeInput[];
    localDate: string;
    maxCombo: number;
    finalCombo: number;
    comboBonusCount: number;
    drillFirstTryCorrect: number;
    drillRetryCorrect: number;
    writingPracticeCount: number;
    listenCorrectCount: number;
    speakCount: number;
    localHour: number;
    unitId?: string;
    unitLessonIds?: string[];
    units: UnitGroup[];
    lessonKps: CatalogItem[];
    kpOutcomes: KpOutcomeInput[];
  }): Promise<CompleteResult>;
  skipLesson(lessonId: string): Promise<void>;
  skipToLesson(targetLessonId: string, priorLessonIds: string[]): Promise<void>;
  getMistakes(limit: number): Promise<MistakeEntry[]>;
  finishReview(args: {
    correctKeys: string[];
    wrong: MistakeInput[];
    localDate: string;
    total: number;
    retryCorrect: number;
    maxCombo: number;
    finalCombo: number;
    comboBonusCount: number;
    drillFirstTryCorrect: number;
    writingPracticeCount: number;
    listenCorrectCount: number;
    speakCount: number;
    localHour: number;
    kpOutcomes: KpOutcomeInput[];
  }): Promise<ReviewResult>;
  finishSrsReview(args: {
    kind: "daily" | "unit";
    unitId?: string;
    unitLessonIds?: string[];
    correctKeys: string[];
    wrong: MistakeInput[];
    kpOutcomes: KpOutcomeInput[];
    localDate: string;
    total: number;
    firstTryCorrect: number;
    retryCorrect: number;
    maxCombo: number;
    finalCombo: number;
    comboBonusCount: number;
    writingPracticeCount: number;
    listenCorrectCount: number;
    speakCount: number;
    localHour: number;
  }): Promise<SrsResult>;
  recordWriting(localDate: string): Promise<WritingResult>;
  updateSettings(args: {
    dailyGoalXp?: number;
    soundEnabled?: boolean;
    romajiPref?: "auto" | "always" | "never";
    interleaveReview?: boolean;
    localDate: string;
  }): Promise<SettingsResult>;
  resetProgress(): Promise<void>;
}

export const progressStore: ProgressStore = {
  getState: (args) => apiPost<ProgressState>("/api/state", args),
  completeLesson: (args) => apiPost<CompleteResult>("/api/lessons/complete", args),
  skipLesson: async (lessonId) => {
    await apiPost("/api/lessons/skip", { lessonId });
  },
  skipToLesson: async (targetLessonId, priorLessonIds) => {
    await apiPost("/api/lessons/skip-to", { targetLessonId, priorLessonIds });
  },
  getMistakes: async (limit) =>
    (await apiGet<{ mistakes: MistakeEntry[] }>(`/api/mistakes?limit=${limit}`))
      .mistakes,
  finishReview: (args) => apiPost<ReviewResult>("/api/review/finish", args),
  finishSrsReview: (args) => apiPost<SrsResult>("/api/srs/finish", args),
  recordWriting: (localDate) =>
    apiPost<WritingResult>("/api/writing/record", { localDate }),
  updateSettings: (args) => apiPost<SettingsResult>("/api/settings", args),
  resetProgress: async () => {
    await apiPost("/api/progress/reset", {});
  },
};

// Learner's local calendar date (YYYY-MM-DD), used for streak judgement.
export function localDateString(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
