// API response shapes, mirrored by the Worker in worker/src/logic.ts.
// Keep these in sync with the zod response schemas there.

export interface AchievementPromotion {
  id: string;
  rank: number;
  refreshCount: number;
}

export interface KnowledgeSummary {
  total: number;
  mastered: number;
  learning: number;
  due: number;
  nextDueDate: string | null;
}

export interface KnowledgeItem {
  kpId: string;
  lessonId: string;
  kind: "kana" | "word" | "grammar";
  stage: number;
  intervalDays: number;
  dueDate: string;
  correctCount: number;
  wrongCount: number;
}

export interface ProgressState {
  owner?: { userId: string; sessionEpoch: string | null };
  xp: number;
  level: number;
  levelStartXp: number;
  nextLevelXp: number;
  streak: number;
  lastStudyDate: string | null;
  lessons: Array<{
    lessonId: string;
    status: "completed" | "skipped";
    bestScore: number;
    bestTotal: number;
    attempts: number;
  }>;
  mistakeCount: number;
  dailyGoalXp: number;
  soundEnabled: boolean;
  romajiPref: "auto" | "always" | "never";
  interleaveReview: boolean;
  srsReviewTotal: number;
  knowledge: KnowledgeSummary & { items: KnowledgeItem[] };
  unitTests: Array<{
    unitId: string;
    bestScore: number;
    bestTotal: number;
    attempts: number;
    lastScore: number;
    lastTotal: number;
  }>;
  todayXp: number;
  achievements: Array<{
    id: string;
    rank: number;
    refreshCount: number;
    unlockedAt: string;
    updatedAt: string;
  }>;
  bestStreak: number;
  perfectTotal: number;
  dailyGoalDaysTotal: number;
  currentCombo: number;
  reviewedMistakesTotal: number;
  writingPracticeTotal: number;
  bestCombo: number;
  listenCorrectTotal: number;
  speakTotal: number;
  earlyDaysTotal: number;
  lateDaysTotal: number;
  masteredWords: number;
  masteredKanji: number;
  newlyPromotedAchievements: AchievementPromotion[];
  newlyCompletedUnitIds: string[];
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

export interface MistakeEntry {
  key: string;
  lessonId: string;
  exerciseJson: string;
  wrongCount: number;
  /** 1 once answered right first-try; one more on a later day clears it. */
  correctStreak: number;
}

export interface WritingResult {
  writingPracticeTotal: number;
  streak: number;
  newAchievements: AchievementPromotion[];
}

export interface SettingsResult {
  dailyGoalXp: number;
  soundEnabled: boolean;
  romajiPref: "auto" | "always" | "never";
  interleaveReview: boolean;
  todayXp: number;
  dailyGoalReached: boolean;
  newAchievements: AchievementPromotion[];
}
