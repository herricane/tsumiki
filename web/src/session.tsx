// Exercise session runner: one question at a time, immediate feedback with
// explanation, and wrong answers re-queued once at the end of the round
// （错题回炉）. Used for both lessons and mistake-book review.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  normalizeExercise,
  exerciseKey,
  shuffled,
  type Exercise,
  type RawExercise,
} from "./content";
import { speakJa, stopJaAudio, normalizeJa, jaSimilarity } from "./speech";
import {
  clearRecordingPreferred,
  recognitionAvailable,
  recordingAvailable,
  recordingPreferred,
  rememberRecordingPreferred,
  startRecognitionJa,
  startRecording,
  SpeechInputError,
  type RecognitionSession,
  type RecordingSession,
} from "./speech-input";
import { WritingPad } from "./writing";
import { KanaInput } from "./kana-keyboard";
import { exerciseKpIds } from "./srs";
import { FlameIcon } from "./game";
import { playCorrect, playWrong } from "./sfx";
import { apiPost, ApiError } from "./api";

export interface SessionItem {
  raw: RawExercise;
  exercise: Exercise;
  key: string;
  lessonId: string;
  // Knowledge points this question tests (SRS schedule updates), and
  // whether it is a review question rather than new material.
  kpIds: string[];
  isReview: boolean;
  // Generated kana coverage drill (quick recognition): 1 XP
  // first-try, no combo bonus, retry earns nothing.
  isDrill: boolean;
}

export interface KpOutcome {
  kpId: string;
  correct: boolean;
  isReview: boolean;
}

export interface SessionResult {
  total: number;
  firstTryCorrect: number;
  retryCorrect: number;
  wrongItems: SessionItem[]; // first-try wrongs, deduped
  correctKeys: string[]; // answered correctly on first try (review mode)
  maxCombo: number; // longest consecutive-correct run reached, including the run carried in
  finalCombo: number; // run at round end; carried into the next round (0 after a wrong answer)
  comboBonusCount: number; // correct answers given at a 3+ combo (+1 XP each, capped at +10 per round)
  drillFirstTryCorrect: number; // subset of firstTryCorrect from kana drills (1 XP each)
  drillRetryCorrect: number; // subset of retryCorrect from kana drills (0 XP)
  writingPracticeCount: number; // writing exercises answered this round
  listenCorrectCount: number; // listening questions correct first-try （聴解）
  speakCount: number; // shadowing passes, recognition or self-assessed （発音）
  kpOutcomes: KpOutcome[]; // first-try outcome per knowledge point
}

// Listening questions: hear-and-choose, hear-and-type, and the
// audio variant of kana_write （听一听，选出假名）. Judged on the raw
// type because normalization folds listen_choice into "choice".
function isListeningExercise(raw: RawExercise): boolean {
  const type = typeof raw.type === "string" ? raw.type : "";
  if (type === "listen_choice" || type === "listen_type") return true;
  return (
    type === "kana_write" &&
    typeof raw.audio_text === "string" &&
    raw.audio_text !== ""
  );
}

// Encouragement copy rotates so feedback stays fresh; short Chinese with
// the occasional Japanese cheer. Wrong answers get a gentle nudge, never
// a scolding — the combo resets, nothing is deducted.
const CORRECT_PHRASES = [
  "答对了",
  "很好，就是这样",
  "记住了，继续",
  "不错，稳扎稳打",
  "对的，その調子！",
  "答对了，手感来了",
  "很好，すごい！",
  "对了，继续保持",
];
const WRONG_PHRASES = [
  "就差一点",
  "没关系，记住这一个",
  "差一点点，看一眼正确答案",
  "这题先记下，待会儿回炉",
  "没事，错一次记得更牢",
];

function correctPhrase(combo: number, correctCount: number): string {
  if (combo === 3) return "三连对，状态来了";
  if (combo === 5) return "五连对，すごい！";
  if (combo === 10) return "十连对，その調子！";
  if (combo > 10 && combo % 5 === 0) return `${combo} 连对，势不可挡`;
  return CORRECT_PHRASES[correctCount % CORRECT_PHRASES.length] ?? "答对了";
}

export function buildItems(
  lessonId: string,
  raws: RawExercise[],
): SessionItem[] {
  const items: SessionItem[] = [];
  for (const raw of raws) {
    const exercise = normalizeExercise(raw);
    if (exercise) {
      items.push({
        raw,
        exercise,
        key: exerciseKey(lessonId, raw),
        lessonId,
        kpIds: exerciseKpIds(lessonId, raw),
        isReview: raw.__review === true,
        isDrill: raw.__drill === true,
      });
    }
  }
  return items;
}

interface QueueEntry {
  item: SessionItem;
  isRetry: boolean;
}

export function Session({
  items,
  title,
  mode = "lesson",
  soundEnabled = true,
  xpEnabled = true,
  initialCombo = 0,
  onFinish,
  onExit,
}: {
  items: SessionItem[];
  title: string;
  mode?: "lesson" | "review";
  soundEnabled?: boolean;
  // False when replaying an already completed lesson: no XP floats
  // or combo-bonus text, but combo flame/phrases/sound stay.
  xpEnabled?: boolean;
  // Consecutive-correct run carried in from earlier rounds （連勝
  // achievement): the flame starts lit when a run is alive, a wrong
  // answer resets it, and the surviving run is reported back in
  // finalCombo for the server to store.
  initialCombo?: number;
  onFinish: (result: SessionResult) => void;
  onExit: () => void;
}) {
  const [queue, setQueue] = useState<QueueEntry[]>(() =>
    items.map((item) => ({ item, isRetry: false })),
  );
  // Option order is re-rolled every sitting (seeded per question
  // within it), so answers cannot be memorized by position.
  const [sessionSalt] = useState(() =>
    Math.floor(Math.random() * 1_000_000_000).toString(36),
  );
  const [index, setIndex] = useState(0);
  const [combo, setCombo] = useState(initialCombo);
  const [feedback, setFeedback] = useState<{
    correct: boolean;
    correctText: string;
    note?: string;
    phrase: string;
    xp: number;
    combo: number;
    comboBonusXp: number;
    seq: number;
  } | null>(null);
  const stats = useRef({
    firstTryCorrect: 0,
    retryCorrect: 0,
    wrongItems: [] as SessionItem[],
    correctKeys: [] as string[],
    maxCombo: initialCombo,
    comboBonusCount: 0,
    drillFirstTryCorrect: 0,
    drillRetryCorrect: 0,
    writingPracticeCount: 0,
    listenCorrectCount: 0,
    speakCount: 0,
    kpOutcomes: [] as KpOutcome[],
    correctCount: 0,
    wrongCount: 0,
  });
  const comboRef = useRef(initialCombo);
  // The feedback bar is fixed to the viewport bottom; its measured
  // height reserves equal space at the end of the question column so
  // the last options can always scroll clear of it.
  const feedbackBarRef = useRef<HTMLDivElement | null>(null);
  const [feedbackHeight, setFeedbackHeight] = useState(0);
  useEffect(() => {
    const el = feedbackBarRef.current;
    if (!feedback || !el) {
      setFeedbackHeight(0);
      return;
    }
    const update = () => setFeedbackHeight(el.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [feedback]);

  const current = queue[index];
  const total = items.length;
  const progress = queue.length === 0 ? 1 : index / queue.length;

  if (!current) {
    return (
      <div className="px-4 py-16 text-center text-[var(--dim)]">
        这一轮没有题目。
        <div className="mt-4">
          <button
            type="button"
            onClick={onExit}
            className="btn-block hvr-primary rounded-[4px] min-h-11 bg-[var(--accent)] px-6 py-2.5 text-[var(--on-accent)]"
          >
            返回
          </button>
        </div>
      </div>
    );
  }

  const handleAnswer = (correct: boolean, correctText: string, note?: string) => {
    if (feedback) return;
    if (current.item.exercise.kind === "writing") {
      stats.current.writingPracticeCount++;
    }
    // 聴解 counts first-try listening corrects; 発音 counts every
    // shadowing pass (a retry only exists after a failed attempt,
    // so one item can pass at most once per round).
    if (correct && !current.isRetry && isListeningExercise(current.item.raw)) {
      stats.current.listenCorrectCount++;
    }
    if (correct && current.item.exercise.kind === "speak") {
      stats.current.speakCount++;
    }
    // Combo: consecutive correct answers. A wrong answer resets it to
    // zero — that is the only consequence, no XP is ever deducted.
    const newCombo = correct ? comboRef.current + 1 : 0;
    comboRef.current = newCombo;
    setCombo(newCombo);
    if (correct) {
      stats.current.correctCount++;
      stats.current.maxCombo = Math.max(stats.current.maxCombo, newCombo);
      // Review retries and kana drills earn no combo bonus.
      if (
        newCombo >= 3 &&
        !current.item.isDrill &&
        !(mode === "review" && current.isRetry)
      ) {
        stats.current.comboBonusCount++;
      }
    } else {
      stats.current.wrongCount++;
    }
    if (!current.isRetry) {
      // First-try outcome per knowledge point drives the SRS
      // schedule; the in-session retry doesn't move it.
      for (const kpId of current.item.kpIds) {
        stats.current.kpOutcomes.push({
          kpId,
          correct,
          isReview: current.item.isReview,
        });
      }
    }
    if (current.isRetry) {
      if (correct) {
        stats.current.retryCorrect++;
        if (current.item.isDrill) stats.current.drillRetryCorrect++;
      }
    } else if (correct) {
      stats.current.firstTryCorrect++;
      if (current.item.isDrill) stats.current.drillFirstTryCorrect++;
      stats.current.correctKeys.push(current.item.key);
    } else {
      stats.current.wrongItems.push(current.item);
      // 错题回炉： re-queue once at the end.
      setQueue((q) => [...q, { item: current.item, isRetry: true }]);
    }
    // XP preview mirrors the server rules: 2 per first-try correct
    // (lesson and review alike), 1 per lesson retry correct (review
    // retries earn no XP — the mistake stays in the book until a
    // later round), +1 combo bonus at a 3+ combo, capped at +10
    // for the whole round. Kana coverage drills are quick
    // recognition: 1 XP first-try, no retry XP, no combo bonus —
    // a kana lesson stays in the same XP band as other lessons
    // despite testing every new kana. Replaying a completed lesson
    // (xpEnabled false) earns nothing, so no XP float is shown.
    const baseXp = !correct || !xpEnabled
      ? 0
      : current.item.isDrill
        ? current.isRetry
          ? 0
          : 1
        : mode === "review"
          ? current.isRetry
            ? 0
            : 2
          : current.isRetry
            ? 1
            : 2;
    const comboBonusXp =
      correct &&
      newCombo >= 3 &&
      baseXp > 0 &&
      !current.item.isDrill &&
      stats.current.comboBonusCount <= 10
        ? 1
        : 0;
    const xp = baseXp + comboBonusXp;
    if (soundEnabled) {
      if (correct) playCorrect(newCombo);
      else playWrong();
    }
    setFeedback({
      correct,
      correctText,
      note,
      phrase: correct
        ? correctPhrase(newCombo, stats.current.correctCount)
        : (WRONG_PHRASES[(stats.current.wrongCount - 1) % WRONG_PHRASES.length] ??
          "就差一点"),
      xp,
      combo: newCombo,
      comboBonusXp,
      seq: index,
    });
  };

  useEffect(() => {
    if (!feedback) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.repeat || e.metaKey || e.ctrlKey || e.altKey)
        return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "BUTTON" ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA")
      )
        return;
      e.preventDefault();
      next();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedback, index, queue.length]);

  const next = () => {
    setFeedback(null);
    if (index + 1 >= queue.length) {
      onFinish({
        total,
        firstTryCorrect: stats.current.firstTryCorrect,
        retryCorrect: stats.current.retryCorrect,
        wrongItems: stats.current.wrongItems,
        correctKeys: stats.current.correctKeys,
        maxCombo: stats.current.maxCombo,
        finalCombo: comboRef.current,
        comboBonusCount: stats.current.comboBonusCount,
        drillFirstTryCorrect: stats.current.drillFirstTryCorrect,
        drillRetryCorrect: stats.current.drillRetryCorrect,
        writingPracticeCount: stats.current.writingPracticeCount,
        listenCorrectCount: stats.current.listenCorrectCount,
        speakCount: stats.current.speakCount,
        kpOutcomes: stats.current.kpOutcomes,
      });
    } else {
      setIndex(index + 1);
    }
  };

  return (
    <div className="view-in mx-auto flex min-h-dvh w-full max-w-xl flex-col px-6 pb-safe md:max-w-2xl md:px-10 lg:max-w-3xl">
      <div className="flex items-center gap-3 pt-1">
        <button
          type="button"
          aria-label="退出练习"
          onClick={() => {
            stopJaAudio();
            onExit();
          }}
          className="-ml-2 flex h-9 w-9 shrink-0 items-center justify-center text-2xl text-[var(--dim)]"
        >
          ×
        </button>
        <div
          className="h-[3px] flex-1 bg-[var(--border)]"
          role="progressbar"
          aria-valuenow={Math.round(progress * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="练习进度"
        >
          <div
            className="h-full bg-[var(--yamabuki)] transition-all duration-300"
            style={{ width: `${Math.max(3, progress * 100)}%` }}
          />
        </div>
        <span className="shrink-0 text-sm tabular-nums text-[var(--dim)]">
          {Math.min(index + 1, queue.length)}/{queue.length}
        </span>
        {/* Combo flame, shown from 3 in a row; space is reserved so the
            progress line does not jump when it appears. */}
        <span className="flex w-[76px] shrink-0 items-center justify-end" aria-live="polite">
          {combo >= 3 && (
            <span
              key={combo}
              className="combo-pop flex items-center gap-1 whitespace-nowrap text-sm font-semibold text-[var(--good)]"
              aria-label={`已连对 ${combo} 题`}
            >
              <FlameIcon size={15} />
              {combo} 连对
            </span>
          )}
        </span>
      </div>
      <p className="jp mt-1 text-sm text-[var(--dim)] lg:text-base">
        {title}
        {current.isRetry ? (
          <span className="ml-3 font-medium text-[var(--vermilion)]">错题回炉</span>
        ) : current.item.isDrill ? (
          <span className="ml-3 font-medium text-[var(--vermilion)]">
            假名速练
          </span>
        ) : (
          current.item.isReview &&
          mode === "lesson" && (
            <span className="ml-3 font-medium text-[var(--vermilion)]">
              复习旧知识
            </span>
          )
        )}
      </p>

      <div
        className="flex flex-1 flex-col py-6 lg:py-10"
        key={`${index}-${current.item.key}`}
      >
        <ExerciseView
          exercise={current.item.exercise}
          seed={`${current.item.key}:${sessionSalt}${current.isRetry ? "-retry" : ""}`}
          answered={feedback !== null}
          onAnswer={handleAnswer}
        />
      </div>

      {feedback && (
        <>
          {/* Equal-height spacer: the fixed bar below never covers the
              end of the question, wherever the page is scrolled to. */}
          <div
            aria-hidden
            className="shrink-0"
            style={{ height: feedbackHeight || 260 }}
          />
          <div
            ref={feedbackBarRef}
            className={`feedback-bar-in fixed inset-x-0 bottom-0 z-40 border-t-2 pb-safe ${
              feedback.correct
                ? "border-[var(--good-graphic)] bg-[var(--good-soft)]"
                : "border-[var(--bad-graphic)] bg-[var(--bad-soft)]"
            }`}
            role="status"
          >
            <div className="relative mx-auto flex max-h-[55dvh] min-h-[27dvh] w-full max-w-xl flex-col px-6 pb-5 pt-4 md:max-w-2xl md:px-10 lg:min-h-0 lg:max-w-3xl">
              {feedback.correct && feedback.xp > 0 && (
                <span
                  key={feedback.seq}
                  aria-hidden
                  className="xp-float pointer-events-none absolute right-6 top-3 text-base font-bold text-[var(--good)] md:right-10"
                >
                  +{feedback.xp}
                </span>
              )}
              {/* Long explanations scroll inside the bar; the button
                  stays pinned at its bottom, always tappable. */}
              <div className="min-h-0 flex-1 overflow-y-auto">
                <p
                  className={`text-lg font-semibold lg:text-xl ${
                    feedback.correct ? "text-[var(--good)]" : "text-[var(--bad)]"
                  }`}
                >
                  {feedback.phrase} {feedback.correct ? "✓" : "✕"}
                  {!feedback.correct && feedback.correctText && (
                    <span className="jp ml-2 font-normal text-[var(--text)]">
                      正确答案：
                      <span className="font-semibold text-[var(--good)]">
                        {feedback.correctText}
                      </span>
                    </span>
                  )}
                </p>
                {feedback.correct && feedback.combo >= 3 && (
                  <p className="mt-0.5 flex items-center gap-1 text-sm font-medium text-[var(--good)]">
                    <FlameIcon size={14} />
                    {feedback.combo} 连对
                    {feedback.comboBonusXp > 0
                      ? `，连对加成 +${feedback.comboBonusXp} 经验`
                      : feedback.xp > 0
                        ? "，连对加成已达本轮上限（+10）"
                        : ""}
                  </p>
                )}
                {feedback.note && (
                  <p className="mt-1 text-sm text-[var(--text)]">{feedback.note}</p>
                )}
                {current.item.exercise.explanation && (
                  <p className="mt-1 text-sm leading-relaxed text-[var(--text)]">
                    {current.item.exercise.explanation}
                  </p>
                )}
                <QuestionReportControl
                  key={`${index}-${current.item.key}-${current.isRetry ? "retry" : "first"}`}
                  item={current.item}
                  mode={mode}
                  expectedAnswer={feedback.correctText}
                />
              </div>
              <button
                type="button"
                onClick={next}
                className="btn-block hvr-primary rounded-[4px] mt-4 min-h-14 w-full shrink-0 bg-[var(--accent)] py-4 text-lg font-medium text-[var(--on-accent)] lg:mx-auto lg:block lg:w-[440px]"
              >
                {index + 1 >= queue.length ? "查看结果" : "继续"}
                <span className="ml-2 hidden text-sm font-normal opacity-75 lg:inline">
                  Enter
                </span>
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ---- Shared bits ----

export function SpeakButton({
  text,
  label = "朗读",
  big = false,
  disabled = false,
}: {
  text: string;
  label?: string;
  big?: boolean;
  disabled?: boolean;
}) {
  const [playing, setPlaying] = useState(false);
  const icon = (size: number) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" />
      <path
        d="M16 9c1.2 1.6 1.2 4.4 0 6M18.5 6.5c2.4 3.2 2.4 7.8 0 11"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
  const play = () => {
    setPlaying(true);
    void speakJa(text).finally(() => setPlaying(false));
  };
  if (big) {
    // Listening questions: one large ring, nothing else competing.
    return (
      <button
        type="button"
        aria-label={`${label}：${text}`}
        aria-pressed={playing}
        disabled={disabled}
        onClick={play}
        className="inline-flex flex-col items-center gap-2.5 text-[var(--accent)] disabled:opacity-40"
      >
        <span
          className={`flex h-20 w-20 items-center justify-center rounded-full border-2 lg:h-24 lg:w-24 ${
            playing
              ? "border-[var(--vermilion)] bg-[var(--vermilion-soft)] text-[var(--vermilion)]"
              : "border-[var(--accent)]"
          }`}
        >
          {icon(30)}
        </span>
        <span className="text-base font-medium">{label}</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-label={`${label}：${text}`}
      aria-pressed={playing}
      disabled={disabled}
      onClick={play}
      className={`hvr-link inline-flex min-h-11 items-center gap-1.5 px-1 text-[15px] font-medium disabled:opacity-40 ${
        playing ? "text-[var(--vermilion)]" : "text-[var(--accent)]"
      }`}
    >
      {icon(17)}
      {label}
    </button>
  );
}

function CheckButton({
  disabled,
  onClick,
  label = "检查",
}: {
  disabled: boolean;
  onClick: () => void;
  label?: string;
}) {
  // Pinned to the bottom of the question column, in thumb reach.
  // Sticky so it stays reachable when a question runs taller than
  // the screen (the kana keyboard), instead of sitting below the fold.
  return (
    <div className="sticky bottom-0 -mx-6 mt-auto bg-[var(--bg)] px-6 pb-safe pt-4 md:-mx-10 md:px-10">
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        className="btn-block hvr-primary rounded-[4px] min-h-14 w-full bg-[var(--accent)] py-4 text-lg font-medium text-[var(--on-accent)] disabled:opacity-40 lg:mx-auto lg:block lg:w-[440px]"
      >
        {label}
      </button>
    </div>
  );
}

function OptionList({
  options,
  optionsAreJp,
  selected,
  onSelect,
  answered,
  answer,
}: {
  options: string[];
  optionsAreJp: boolean;
  selected: string | null;
  onSelect: (o: string) => void;
  answered: boolean;
  answer: string;
}) {
  // Frameless rows split by hairlines; color appears only on
  // selection and on the correct/wrong verdict.
  return (
    <div className="mt-8 border-y border-[var(--border)] lg:mt-10">
      {options.map((option, i) => {
        const isSelected = selected === option;
        const showCorrect = answered && option === answer;
        const showWrong = answered && isSelected && option !== answer;
        return (
          <button
            key={option}
            type="button"
            disabled={answered}
            onClick={() => onSelect(option)}
            aria-pressed={isSelected}
            className={`${optionsAreJp ? "jp-serif text-2xl lg:text-[28px]" : "text-lg lg:text-xl"} hvr-row flex min-h-16 w-full items-center gap-3.5 px-2 py-4 text-left transition-colors lg:min-h-[72px] lg:px-4 ${
              i > 0 ? "border-t border-[var(--border)]" : ""
            } ${
              showCorrect
                ? "bg-[var(--good-soft)]"
                : showWrong
                  ? "bg-[var(--bad-soft)]"
                  : isSelected
                    ? "bg-[var(--accent-soft)]"
                    : ""
            } text-[var(--text)]`}
          >
            <span
              aria-hidden
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                showCorrect
                  ? "border-[var(--good)]"
                  : showWrong
                    ? "border-[var(--bad)]"
                    : isSelected
                      ? "border-[var(--accent)]"
                      : "border-[var(--border)]"
              }`}
            >
              {(isSelected || showCorrect) && (
                <span
                  className={`h-2.5 w-2.5 rounded-full ${
                    showCorrect
                      ? "bg-[var(--good)]"
                      : showWrong
                        ? "bg-[var(--bad)]"
                        : "bg-[var(--accent)]"
                  }`}
                />
              )}
            </span>
            <span className="min-w-0 flex-1">{option}</span>
            <span
              aria-hidden
              className="hidden shrink-0 text-sm tabular-nums text-[var(--dim)] lg:inline"
            >
              {i + 1}
            </span>
            {showCorrect && (
              <span aria-hidden className="shrink-0 text-xl font-bold text-[var(--good)]">✓</span>
            )}
            {showWrong && (
              <span aria-hidden className="shrink-0 text-xl font-bold text-[var(--bad)]">✕</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// Keyboard answering for option questions: 1-9 picks an option,
// arrow keys move the selection, Enter checks. Desktop convenience;
// touch flow is unchanged. Enter after feedback is handled by the
// session shell (continue), so the two never fight.
function useOptionKeys({
  options,
  selected,
  onSelect,
  answered,
  onCheck,
}: {
  options: string[];
  selected: string | null;
  onSelect: (option: string) => void;
  answered: boolean;
  onCheck: () => void;
}) {
  useEffect(() => {
    if (answered) return;
    const handler = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA")
      )
        return;
      if (/^[1-9]$/.test(e.key)) {
        const option = options[Number(e.key) - 1];
        if (option) onSelect(option);
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const current = selected ? options.indexOf(selected) : -1;
        const nextIndex =
          e.key === "ArrowDown"
            ? (current + 1) % options.length
            : (current - 1 + options.length) % options.length;
        const option = options[nextIndex];
        if (option) onSelect(option);
      } else if (e.key === "Enter" && selected) {
        // A focused button already activates on Enter natively.
        if (target && target.tagName === "BUTTON") return;
        e.preventDefault();
        onCheck();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [options, selected, answered, onSelect, onCheck]);
}

function KeyboardHint({ count }: { count: number }) {
  return (
    <p className="mt-4 hidden text-center text-sm text-[var(--dim)] lg:block">
      数字键 1–{count} 选择 · ↑↓ 移动 · Enter 检查
    </p>
  );
}

// ---- Per-kind views ----

function ExerciseView({
  exercise,
  seed,
  answered,
  onAnswer,
}: {
  exercise: Exercise;
  seed: string;
  answered: boolean;
  onAnswer: (correct: boolean, correctText: string, note?: string) => void;
}) {
  switch (exercise.kind) {
    case "choice":
      return (
        <ChoiceView exercise={exercise} seed={seed} answered={answered} onAnswer={onAnswer} />
      );
    case "fill_blank":
      return (
        <FillBlankView exercise={exercise} seed={seed} answered={answered} onAnswer={onAnswer} />
      );
    case "listen_type":
      return (
        <ListenTypeView exercise={exercise} seed={seed} answered={answered} onAnswer={onAnswer} />
      );
    case "build_sentence":
      return (
        <BuildSentenceView exercise={exercise} seed={seed} answered={answered} onAnswer={onAnswer} />
      );
    case "speak":
      return <SpeakView exercise={exercise} answered={answered} onAnswer={onAnswer} />;
    case "writing":
      return <WritingView exercise={exercise} answered={answered} onAnswer={onAnswer} />;
  }
}

type ChoiceExercise = Extract<Exercise, { kind: "choice" }>;

function ChoiceView({
  exercise,
  seed,
  answered,
  onAnswer,
}: {
  exercise: ChoiceExercise;
  seed: string;
  answered: boolean;
  onAnswer: (correct: boolean, correctText: string) => void;
}) {
  const options = useMemo(
    () => shuffled(exercise.options, seed),
    [exercise.options, seed],
  );
  const [selected, setSelected] = useState<string | null>(null);
  useOptionKeys({
    options,
    selected,
    onSelect: setSelected,
    answered,
    onCheck: () =>
      selected && onAnswer(selected === exercise.answer, exercise.answer),
  });

  // Listening questions: play once on arrival (the tap that started the
  // session counts as user activation in most browsers).
  useEffect(() => {
    if (!exercise.prompt && exercise.audioText) {
      const t = window.setTimeout(
        () => void speakJa(exercise.audioText ?? "", { auto: true }),
        350,
      );
      return () => window.clearTimeout(t);
    }
  }, [exercise]);

  return (
    <div className="flex flex-1 flex-col">
      <p className="flex flex-wrap items-center gap-2 text-base text-[var(--dim)] lg:text-lg">
        {exercise.label}
        {exercise.contrast && (
          <span className="text-sm font-semibold text-[var(--vermilion)]">
            {{ long_vowel: "长音听辨", sokuon: "促音听辨", hatsuon: "拨音听辨", voicing: "清浊听辨", pitch: "音调听辨" }[exercise.contrast] ?? "听辨"}
          </span>
        )}
      </p>
      {exercise.prompt ? (
        <div className="mt-6 flex items-center gap-4">
          <p
            className={
              exercise.promptIsJp
                ? "jp-serif min-w-0 text-[44px] leading-snug text-[var(--text)] lg:text-[56px]"
                : "min-w-0 text-[32px] leading-snug text-[var(--text)] lg:text-[40px]"
            }
          >
            {exercise.prompt}
          </p>
          {exercise.audioText && <SpeakButton text={exercise.audioText} />}
        </div>
      ) : (
        exercise.audioText && (
          <div className="mt-10 text-center">
            <SpeakButton text={exercise.audioText} label="播放" big />
          </div>
        )
      )}
      <OptionList
        options={options}
        optionsAreJp={exercise.optionsAreJp}
        selected={selected}
        onSelect={setSelected}
        answered={answered}
        answer={exercise.answer}
      />
      {!answered && <KeyboardHint count={options.length} />}
      {!answered && (
        <CheckButton
          disabled={!selected}
          onClick={() => selected && onAnswer(selected === exercise.answer, exercise.answer)}
        />
      )}
    </div>
  );
}

type FillBlankExercise = Extract<Exercise, { kind: "fill_blank" }>;

function FillBlankView({
  exercise,
  seed,
  answered,
  onAnswer,
}: {
  exercise: FillBlankExercise;
  seed: string;
  answered: boolean;
  onAnswer: (correct: boolean, correctText: string) => void;
}) {
  const options = useMemo(
    () => shuffled(exercise.options, seed),
    [exercise.options, seed],
  );
  const [selected, setSelected] = useState<string | null>(null);
  useOptionKeys({
    options,
    selected,
    onSelect: setSelected,
    answered,
    onCheck: () =>
      selected && onAnswer(selected === exercise.answer, exercise.answer),
  });
  const parts = exercise.sentence.split(/___|＿+|\(\s*\)/);
  const filled = parts
    .map((p, i) => (i === 0 ? p : `${selected ?? "＿＿"}${p}`))
    .join("");

  return (
    <div className="flex flex-1 flex-col">
      <p className="text-base text-[var(--dim)] lg:text-lg">选词填空</p>
      <p className="jp-serif mt-6 text-[32px] leading-relaxed text-[var(--text)] lg:text-[40px]">{filled}</p>
      {exercise.zh && <p className="mt-2 text-base text-[var(--dim)]">{exercise.zh}</p>}
      <div className="mt-4">
        <SpeakButton
          text={exercise.sentence.replace(/___|＿+/g, exercise.answer)}
          label="朗读整句"
        />
      </div>
      <OptionList
        options={options}
        optionsAreJp
        selected={selected}
        onSelect={setSelected}
        answered={answered}
        answer={exercise.answer}
      />
      {!answered && <KeyboardHint count={options.length} />}
      {!answered && (
        <CheckButton
          disabled={!selected}
          onClick={() => selected && onAnswer(selected === exercise.answer, exercise.answer)}
        />
      )}
    </div>
  );
}

type ListenTypeExercise = Extract<Exercise, { kind: "listen_type" }>;

function ListenTypeView({
  exercise,
  seed,
  answered,
  onAnswer,
}: {
  exercise: ListenTypeExercise;
  seed: string;
  answered: boolean;
  onAnswer: (correct: boolean, correctText: string) => void;
}) {
  const [value, setValue] = useState("");
  useEffect(() => {
    const t = window.setTimeout(
      () => void speakJa(exercise.audioText, { auto: true }),
      350,
    );
    return () => window.clearTimeout(t);
  }, [exercise.audioText]);

  const check = () => {
    const correct =
      normalizeJa(value) === normalizeJa(exercise.answer) && value.trim() !== "";
    onAnswer(correct, exercise.answer);
  };

  return (
    <div className="flex flex-1 flex-col">
      <p className="text-base text-[var(--dim)] lg:text-lg">听音打字：把听到的日语用假名拼出来</p>
      <div className="mt-6 text-center">
        <SpeakButton text={exercise.audioText} label="播放" big />
      </div>
      {exercise.hint && (
        <p className="mt-3 text-center text-base text-[var(--dim)]">
          提示：{exercise.hint}
        </p>
      )}
      {/* Candidate kana by default (no Japanese IME needed); the
          system keyboard hides behind a small link in KanaInput. */}
      <div className="mt-8">
        <KanaInput
          value={value}
          onChange={setValue}
          answer={exercise.answer}
          seed={seed}
          disabled={answered}
          onSubmit={check}
        />
      </div>
      {!answered && <CheckButton disabled={!value.trim()} onClick={check} />}
    </div>
  );
}

type BuildExercise = Extract<Exercise, { kind: "build_sentence" }>;

function BuildSentenceView({
  exercise,
  seed,
  answered,
  onAnswer,
}: {
  exercise: BuildExercise;
  seed: string;
  answered: boolean;
  onAnswer: (correct: boolean, correctText: string) => void;
}) {
  const pool = useMemo(
    () =>
      shuffled(
        exercise.tokens.map((token, i) => ({ token, id: i })),
        seed,
      ),
    [exercise.tokens, seed],
  );
  const [picked, setPicked] = useState<Array<{ token: string; id: number }>>([]);
  const pickedIds = new Set(picked.map((p) => p.id));

  return (
    <div className="flex flex-1 flex-col">
      <p className="text-base text-[var(--dim)] lg:text-lg">点选词块，拼成一句话</p>
      {exercise.zh && (
        <p className="mt-3 text-xl text-[var(--text)] lg:text-2xl">{exercise.zh}</p>
      )}
      <div
        className="mt-6 flex min-h-[72px] flex-wrap items-center gap-x-2 gap-y-1 border-b-2 border-[var(--accent)] px-1 py-3"
        aria-label="已拼的句子"
      >
        {picked.length === 0 && (
          <span className="text-sm text-[var(--dim)]">点下面的词块开始拼句</span>
        )}
        {picked.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={answered}
            onClick={() => setPicked(picked.filter((x) => x.id !== p.id))}
            aria-label={`移除词块 ${p.token}`}
            className="jp-serif min-h-11 bg-[var(--accent-soft)] px-3 py-2 text-[22px] text-[var(--text)] lg:px-4 lg:text-[26px]"
          >
            {p.token}
          </button>
        ))}
      </div>
      <div className="mt-6 flex flex-wrap gap-2.5">
        {pool
          .filter((p) => !pickedIds.has(p.id))
          .map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={answered}
              onClick={() => setPicked([...picked, p])}
              aria-label={`选择词块 ${p.token}`}
              className="hvr-row jp-serif min-h-11 border border-[var(--border)] px-3.5 py-2 text-[22px] text-[var(--text)] lg:px-4 lg:text-[26px]"
            >
              {p.token}
            </button>
          ))}
      </div>
      {!answered && (
        <CheckButton
          disabled={picked.length === 0}
          onClick={() => {
            const built = picked.map((p) => p.token).join("");
            const target = exercise.answer.join("");
            onAnswer(
              normalizeJa(built) === normalizeJa(target),
              target,
            );
          }}
        />
      )}
    </div>
  );
}

type SpeakExercise = Extract<Exercise, { kind: "speak" }>;

type SpeakMode = "recognition" | "recording" | "self";
type SpeakPhase =
  | "idle"
  | "requesting-permission"
  | "starting-recognition"
  | "listening"
  | "recognizing"
  | "recording"
  | "saving-recording"
  | "recorded"
  | "error"
  | "result";

function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function MicIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
      <path
        d="M5 11a7 7 0 0 0 14 0M12 18v3"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function RecordingBars() {
  return (
    <span className="recording-bars" aria-hidden>
      <span />
      <span />
      <span />
      <span />
      <span />
    </span>
  );
}

// 跟读 with an explicit state machine. Recognition environments go
// 请求权限 → 正在听（计时） → 识别中 → 结果（识别文本 + 判定）; environments
// without working recognition (Android WebView etc.) degrade to
// 录音回放自评： record, play back against the demo, self-assess. Every
// failure names its cause; nothing fails silently. The self-assessment
// entry is always available while unanswered and not mid-capture.
function SpeakView({
  exercise,
  answered,
  onAnswer,
}: {
  exercise: SpeakExercise;
  answered: boolean;
  onAnswer: (correct: boolean, correctText: string, note?: string) => void;
}) {
  const recognitionSupported = recognitionAvailable();
  const recordingSupported = recordingAvailable();
  // If recognition already failed with an environment error on this
  // device (e.g. the Muse app's embedded browser), go straight to
  // recording self-assessment instead of failing recognition first.
  const preferRecording = recordingSupported && recordingPreferred();
  const [mode, setMode] = useState<SpeakMode>(() =>
    preferRecording
      ? "recording"
      : recognitionSupported
        ? "recognition"
        : recordingSupported
          ? "recording"
          : "self",
  );
  const [notice, setNotice] = useState(() =>
    preferRecording
      ? "当前环境不支持语音识别，已切换为录音自评：录下你的朗读，和示范音对比后自评，这里不会自动判对错。"
      : recognitionSupported
        ? ""
        : recordingSupported
          ? "当前环境不支持语音识别，已切换为录音自评：录下你的朗读，和示范音对比后自评，这里不会自动判对错。"
          : "当前环境不支持语音识别，也不能录音；先听示范，大声读出来后自评即可。",
  );
  const [phase, setPhase] = useState<SpeakPhase>("idle");
  const [error, setError] = useState("");
  const [interim, setInterim] = useState("");
  const [result, setResult] = useState<{
    transcript: string;
    correct: boolean;
  } | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [recorded, setRecorded] = useState<{
    url: string;
    durationMs: number;
  } | null>(null);
  const [playingOwn, setPlayingOwn] = useState(false);

  const mountedRef = useRef(true);
  const recognitionRef = useRef<RecognitionSession | null>(null);
  const recordingRef = useRef<RecordingSession | null>(null);
  const ownAudioRef = useRef<HTMLAudioElement | null>(null);
  const recordedUrlRef = useRef<string | null>(null);
  const autoStopTimerRef = useRef<number | null>(null);

  const busy =
    phase === "requesting-permission" ||
    phase === "starting-recognition" ||
    phase === "listening" ||
    phase === "recognizing" ||
    phase === "recording" ||
    phase === "saving-recording";

  // Elapsed timer while actually capturing.
  useEffect(() => {
    if (phase !== "listening" && phase !== "recording") return;
    const startedAt = Date.now() - elapsedMs;
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, 200);
    return () => window.clearInterval(timer);
    // elapsedMs is the carry-in value when capture starts, not a dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recognitionRef.current?.cancel();
      recordingRef.current?.cancel();
      if (autoStopTimerRef.current !== null) {
        window.clearTimeout(autoStopTimerRef.current);
      }
      ownAudioRef.current?.pause();
      if (recordedUrlRef.current) {
        URL.revokeObjectURL(recordedUrlRef.current);
        recordedUrlRef.current = null;
      }
    };
  }, []);

  const clearRecording = () => {
    ownAudioRef.current?.pause();
    setPlayingOwn(false);
    if (recordedUrlRef.current) {
      URL.revokeObjectURL(recordedUrlRef.current);
      recordedUrlRef.current = null;
    }
    setRecorded(null);
  };

  const switchMode = (next: SpeakMode, nextNotice: string) => {
    clearRecording();
    setMode(next);
    setNotice(nextNotice);
    setError("");
    setInterim("");
    setElapsedMs(0);
    setPhase("idle");
  };

  const startRecognition = async () => {
    if (busy || answered) return;
    stopJaAudio();
    ownAudioRef.current?.pause();
    setPlayingOwn(false);
    setError("");
    setResult(null);
    setInterim("");
    setElapsedMs(0);
    setPhase("requesting-permission");
    const session = startRecognitionJa({
      onPhase: (next) => {
        if (mountedRef.current) setPhase(next);
      },
      onInterim: (transcript) => {
        if (mountedRef.current) setInterim(transcript);
      },
    });
    recognitionRef.current = session;
    try {
      const outcome = await session.promise;
      if (!mountedRef.current) return;
      setPhase("recognizing");
      // Score the closest alternative the recognizer offered.
      let bestTranscript = outcome.transcript;
      let bestScore = -1;
      for (const candidate of outcome.alternatives) {
        const score = Math.max(
          jaSimilarity(candidate, exercise.text),
          exercise.reading ? jaSimilarity(candidate, exercise.reading) : 0,
        );
        if (score > bestScore) {
          bestScore = score;
          bestTranscript = candidate;
        }
      }
      clearRecordingPreferred();
      const correct = bestScore >= 0.6;
      setResult({ transcript: bestTranscript, correct });
      setPhase("result");
      onAnswer(
        correct,
        exercise.text,
        `识别到：「${bestTranscript || "（无）"}」${correct ? "，读对了" : "，和目标不完全一致"}`,
      );
    } catch (e) {
      if (!mountedRef.current) return;
      if (e instanceof SpeechInputError && e.code === "cancelled") return;
      const message =
        e instanceof Error ? e.message : "语音识别失败，请再试一次。";
      if (
        e instanceof SpeechInputError &&
        e.fallbackToRecording &&
        recordingSupported
      ) {
        // Recognition cannot work in this environment: degrade to
        // record-and-compare self-assessment immediately instead of
        // asking for a retry that will fail the same way, and
        // remember it so later 跟读 questions start here directly.
        if (e.environmentUnsupported) rememberRecordingPreferred();
        switchMode(
          "recording",
          e.environmentUnsupported
            ? "当前环境不支持语音识别，已切换为录音自评：录下你的朗读，和示范音对比后自评，这里不会自动判对错。之后跟读题会默认用录音自评。"
            : `${message}已切换为录音自评：可以点「开始录音跟读」再试，也可以直接自评通过。`,
        );
      } else if (e instanceof SpeechInputError && e.fallbackToRecording) {
        setMode("self");
        setNotice(
          `${message}当前环境也不能录音；先听示范，大声读出来后自评即可。`,
        );
        setPhase("error");
        setError(message);
      } else {
        setPhase("error");
        setError(message);
      }
    } finally {
      if (recognitionRef.current === session) recognitionRef.current = null;
    }
  };

  const stopRecognition = () => {
    setPhase("recognizing");
    recognitionRef.current?.stop();
  };

  const stopRecording = async () => {
    const session = recordingRef.current;
    if (!session) return;
    if (autoStopTimerRef.current !== null) {
      window.clearTimeout(autoStopTimerRef.current);
      autoStopTimerRef.current = null;
    }
    setPhase("saving-recording");
    try {
      const audio = await session.stop();
      if (!mountedRef.current) {
        URL.revokeObjectURL(audio.url);
        return;
      }
      recordedUrlRef.current = audio.url;
      setRecorded({ url: audio.url, durationMs: audio.durationMs });
      setElapsedMs(audio.durationMs);
      setPhase("recorded");
    } catch (e) {
      if (!mountedRef.current) return;
      if (e instanceof SpeechInputError && e.code === "cancelled") return;
      setPhase("error");
      setError(
        e instanceof Error ? e.message : "录音失败，请再试一次。",
      );
    } finally {
      if (recordingRef.current === session) recordingRef.current = null;
    }
  };

  const startRecordingFlow = async () => {
    if (busy || answered) return;
    stopJaAudio();
    clearRecording();
    setError("");
    setResult(null);
    setElapsedMs(0);
    setPhase("requesting-permission");
    try {
      const session = await startRecording();
      if (!mountedRef.current) {
        session.cancel();
        return;
      }
      recordingRef.current = session;
      setPhase("recording");
      // Sentences here are short; cap capture so a forgotten stop
      // still lands in playback instead of recording forever.
      autoStopTimerRef.current = window.setTimeout(() => {
        void stopRecording();
      }, 30000);
    } catch (e) {
      if (!mountedRef.current) return;
      setPhase("error");
      setError(
        e instanceof Error ? e.message : "录音启动失败，请再试一次。",
      );
    }
  };

  const toggleOwnPlayback = () => {
    if (!recorded) return;
    if (playingOwn) {
      ownAudioRef.current?.pause();
      setPlayingOwn(false);
      return;
    }
    stopJaAudio();
    if (!ownAudioRef.current || ownAudioRef.current.src !== recorded.url) {
      ownAudioRef.current = new Audio(recorded.url);
      ownAudioRef.current.onended = () => setPlayingOwn(false);
      ownAudioRef.current.onerror = () => {
        setPlayingOwn(false);
        setError("录音回放失败，请再录一次。");
      };
    }
    ownAudioRef.current.currentTime = 0;
    void ownAudioRef.current
      .play()
      .then(() => setPlayingOwn(true))
      .catch(() => {
        setPlayingOwn(false);
        setError("录音回放失败，请再录一次。");
      });
  };

  const playDemo = () => {
    ownAudioRef.current?.pause();
    setPlayingOwn(false);
    void speakJa(exercise.text);
  };

  const primaryButtonClass =
    "btn-block hvr-primary rounded-[4px] inline-flex min-h-14 min-w-[220px] items-center justify-center gap-2 bg-[var(--accent)] px-8 py-3.5 text-lg font-medium text-[var(--on-accent)] disabled:opacity-60";
  const stopButtonClass =
    "inline-flex min-h-14 min-w-[220px] items-center justify-center gap-2 bg-[var(--vermilion)] px-8 py-3.5 text-lg font-medium text-[var(--on-vermilion)]";

  return (
    <div className="no-callout flex flex-1 flex-col">
      <p className="text-base text-[var(--dim)] lg:text-lg">
        跟读：先听示范，再大声读出来
      </p>
      <p className="jp-serif mt-10 text-center text-[40px] leading-relaxed text-[var(--text)] lg:text-[52px]">
        {exercise.text}
      </p>
      {exercise.reading && exercise.reading !== exercise.text && (
        <p className="jp mt-2 text-center text-xl text-[var(--dim)]">
          {exercise.reading}
        </p>
      )}
      {exercise.zh && (
        <p className="mt-2 text-center text-base text-[var(--dim)]">
          {exercise.zh}
        </p>
      )}
      <div className="mt-6 flex flex-col items-center gap-3">
        <SpeakButton text={exercise.text} label="听示范" big disabled={busy} />

        {notice && !answered && (
          <p className="max-w-md text-center text-sm leading-relaxed text-[var(--dim)]">
            {notice}
          </p>
        )}

        {/* Live status: every capture state is visible, never silent. */}
        <div aria-live="polite" className="flex min-h-7 items-center">
          {phase === "requesting-permission" && (
            <p className="flex items-center gap-2 text-base font-medium text-[var(--accent)]">
              <span className="mic-spinner" aria-hidden />
              正在请求麦克风权限…如有弹窗请点允许
            </p>
          )}
          {phase === "starting-recognition" && (
            <p className="flex items-center gap-2 text-base font-medium text-[var(--accent)]">
              <span className="mic-spinner" aria-hidden />
              正在启动语音识别…
            </p>
          )}
          {phase === "listening" && (
            <p className="flex items-center gap-2.5 text-base font-medium text-[var(--vermilion)]">
              <span
                className="record-dot inline-block h-3 w-3 rounded-full bg-[var(--vermilion)]"
                aria-hidden
              />
              正在听，请朗读
              <RecordingBars />
              <span className="tabular-nums">{formatElapsed(elapsedMs)}</span>
            </p>
          )}
          {phase === "recognizing" && (
            <p className="flex items-center gap-2 text-base font-medium text-[var(--accent)]">
              <span className="mic-spinner" aria-hidden />
              识别中…
            </p>
          )}
          {phase === "recording" && (
            <p className="flex items-center gap-2.5 text-base font-medium text-[var(--vermilion)]">
              <span
                className="record-dot inline-block h-3 w-3 rounded-full bg-[var(--vermilion)]"
                aria-hidden
              />
              录音中，请朗读
              <RecordingBars />
              <span className="tabular-nums">{formatElapsed(elapsedMs)}</span>
            </p>
          )}
          {phase === "saving-recording" && (
            <p className="flex items-center gap-2 text-base font-medium text-[var(--accent)]">
              <span className="mic-spinner" aria-hidden />
              正在保存录音…
            </p>
          )}
          {phase === "recorded" && recorded && (
            <p className="text-base font-medium text-[var(--good)]">
              录音完成（{(recorded.durationMs / 1000).toFixed(1)}{" "}
              秒），回放和示范音对比一下
            </p>
          )}
          {phase === "result" && result && (
            <p
              className={`text-base font-medium ${
                result.correct ? "text-[var(--good)]" : "text-[var(--bad)]"
              }`}
            >
              识别到：「<span className="jp">{result.transcript}</span>」
              {result.correct ? "· 读对了 ✓" : "· 和目标不完全一致 ✕"}
            </p>
          )}
        </div>

        {(phase === "listening" || phase === "recognizing") && interim && (
          <p className="jp -mt-1 text-center text-lg text-[var(--dim)]">
            「{interim}」
          </p>
        )}

        {!answered && mode === "recognition" && (
          <>
            {(phase === "idle" || phase === "error") && (
              <button
                type="button"
                onClick={() => void startRecognition()}
                className={primaryButtonClass}
              >
                <MicIcon />
                {phase === "error" ? "重新跟读" : "开始跟读"}
              </button>
            )}
            {phase === "requesting-permission" && (
              <button type="button" disabled className={primaryButtonClass}>
                <span className="mic-spinner" aria-hidden />
                正在请求麦克风权限…
              </button>
            )}
            {phase === "starting-recognition" && (
              <button type="button" disabled className={primaryButtonClass}>
                <span className="mic-spinner" aria-hidden />
                正在启动语音识别…
              </button>
            )}
            {phase === "listening" && (
              <button
                type="button"
                onClick={stopRecognition}
                className={stopButtonClass}
              >
                <span
                  className="inline-block h-3.5 w-3.5 bg-current"
                  aria-hidden
                />
                停止并识别
              </button>
            )}
            {phase === "recognizing" && (
              <button type="button" disabled className={primaryButtonClass}>
                <span className="mic-spinner" aria-hidden />
                识别中…
              </button>
            )}
            {phase === "idle" && (
              <p className="-mt-1 text-sm text-[var(--dim)]">
                点「开始跟读」后允许麦克风，再大声读出来
              </p>
            )}
          </>
        )}

        {!answered && mode === "recording" && (
          <>
            {(phase === "idle" || phase === "error") && (
              <button
                type="button"
                onClick={() => void startRecordingFlow()}
                className={primaryButtonClass}
              >
                <MicIcon />
                {phase === "error" ? "重新录音跟读" : "开始录音跟读"}
              </button>
            )}
            {phase === "requesting-permission" && (
              <button type="button" disabled className={primaryButtonClass}>
                <span className="mic-spinner" aria-hidden />
                正在请求麦克风权限…
              </button>
            )}
            {phase === "recording" && (
              <button
                type="button"
                onClick={() => void stopRecording()}
                className={stopButtonClass}
              >
                <span
                  className="inline-block h-3.5 w-3.5 bg-current"
                  aria-hidden
                />
                停止录音
              </button>
            )}
            {phase === "saving-recording" && (
              <button type="button" disabled className={primaryButtonClass}>
                <span className="mic-spinner" aria-hidden />
                正在保存录音…
              </button>
            )}
            {phase === "recorded" && recorded && (
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={toggleOwnPlayback}
                  aria-pressed={playingOwn}
                  className="btn-block hvr-primary rounded-[4px] inline-flex min-h-12 items-center gap-2 bg-[var(--accent)] px-6 py-3 text-base font-medium text-[var(--on-accent)]"
                >
                  {playingOwn ? "暂停回放" : "回放我的录音"}
                </button>
                <button
                  type="button"
                  onClick={playDemo}
                  className="hvr-row inline-flex min-h-12 items-center gap-2 border border-[var(--border)] px-6 py-3 text-base font-medium text-[var(--accent)]"
                >
                  听示范对比
                </button>
                <button
                  type="button"
                  onClick={() => void startRecordingFlow()}
                  className="hvr-link min-h-12 px-3 py-3 text-base font-medium text-[var(--accent)] underline underline-offset-4"
                >
                  再录一次
                </button>
              </div>
            )}
            {phase === "idle" && (
              <p className="-mt-1 text-sm text-[var(--dim)]">
                点「开始录音跟读」，读完再点停止，然后回放对比
              </p>
            )}
          </>
        )}

        {error && phase === "error" && (
          <p
            role="alert"
            className="max-w-md text-center text-sm leading-relaxed text-[var(--bad)]"
          >
            {error}
          </p>
        )}

        {!answered && !busy && (
          <button
            type="button"
            onClick={() => onAnswer(true, exercise.text, "自评通过")}
            className="hvr-link min-h-11 px-3 py-2.5 text-base font-medium text-[var(--accent)] underline underline-offset-4"
          >
            自己读完了（自评通过）
          </button>
        )}

        {!answered && !busy && phase !== "recorded" && (
          <>
            {mode === "recognition" && recordingSupported && (
              <button
                type="button"
                onClick={() => {
                  rememberRecordingPreferred();
                  switchMode(
                    "recording",
                    "录音回放自评模式：录下你的朗读，和示范音对比后自评，这里不会自动判对错。",
                  );
                }}
                className="hvr-link -mt-1 min-h-11 px-3 py-2 text-sm text-[var(--dim)] underline underline-offset-4"
              >
                识别不好用？改用录音回放自评
              </button>
            )}
            {mode === "recording" && recognitionSupported && (
              <button
                type="button"
                onClick={() => {
                  clearRecordingPreferred();
                  switchMode("recognition", "");
                }}
                className="hvr-link -mt-1 min-h-11 px-3 py-2 text-sm text-[var(--dim)] underline underline-offset-4"
              >
                改用语音识别
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

type WritingExercise = Extract<Exercise, { kind: "writing" }>;

function WritingView({
  exercise,
  answered,
  onAnswer,
}: {
  exercise: WritingExercise;
  answered: boolean;
  onAnswer: (correct: boolean, correctText: string, note?: string) => void;
}) {
  const [selfEvalReady, setSelfEvalReady] = useState(false);

  return (
    <div className="flex flex-1 flex-col">
      <p className="text-base text-[var(--dim)] lg:text-lg">写字练习</p>
      <div className="mt-3 flex items-baseline justify-center gap-3">
        <span className="jp-serif text-6xl text-[var(--text)] lg:text-7xl">{exercise.char}</span>
        {exercise.reading && (
          <span className="text-xl text-[var(--dim)]">{exercise.reading}</span>
        )}
        {exercise.meaningZh && (
          <span className="text-base text-[var(--dim)]">{exercise.meaningZh}</span>
        )}
        <SpeakButton text={exercise.char} />
      </div>
      <div className="mt-5">
        <WritingPad
          char={exercise.char}
          onDone={(coverage) => {
            if (answered) return;
            if (coverage === null) {
              setSelfEvalReady(true);
              return;
            }
            const pct = Math.round(coverage * 100);
            onAnswer(
              coverage >= 0.5,
              exercise.char,
              coverage >= 0.5
                ? `笔画覆盖率 ${pct}%，写得不错`
                : `笔画覆盖率 ${pct}%，再对着字形描一遍会更好`,
            );
          }}
        />
      </div>
      {selfEvalReady && !answered && (
        <div className="feedback-in mt-4 text-center">
          <p className="text-sm text-[var(--dim)]">和上面的字形比一比，写得像吗？</p>
          <div className="mt-2 flex justify-center gap-2">
            <button
              type="button"
              onClick={() => onAnswer(true, exercise.char, "自评通过")}
              className="btn-block hvr-primary rounded-[4px] min-h-11 bg-[var(--accent)] px-6 py-2.5 text-base font-medium text-[var(--on-accent)]"
            >
              写得不错
            </button>
            <button
              type="button"
              onClick={() => setSelfEvalReady(false)}
              className="hvr-link min-h-11 px-3 py-2.5 text-base font-medium text-[var(--accent)] underline underline-offset-4"
            >
              再描一遍
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---- Question feedback ("题目有问题？") ----
// Quiet entry inside the answer feedback bar: a learner who spots a
// wrong answer/audio should not have to describe the question from
// memory — the report carries the exercise key, lesson, type, prompt,
// expected answer and audio text automatically. Category + optional
// one-liner is all they pick. Server dedupes/rate-limits per user.
const REPORT_CATEGORIES = [
  { id: "wrong_answer", label: "答案不对" },
  { id: "wrong_audio", label: "音频不对" },
  { id: "unclear", label: "题目看不懂" },
  { id: "other", label: "其他" },
] as const;
type ReportCategory = (typeof REPORT_CATEGORIES)[number]["id"];

function reportContext(item: SessionItem): {
  exerciseType: string;
  prompt: string;
  audioText: string;
} {
  const ex = item.exercise;
  const rawType =
    typeof item.raw.type === "string" && item.raw.type ? item.raw.type : ex.kind;
  switch (ex.kind) {
    case "choice":
      return { exerciseType: rawType, prompt: ex.prompt, audioText: ex.audioText ?? "" };
    case "listen_type":
      return { exerciseType: rawType, prompt: "", audioText: ex.audioText };
    case "build_sentence":
      return { exerciseType: rawType, prompt: ex.zh, audioText: "" };
    case "fill_blank":
      return { exerciseType: rawType, prompt: `${ex.sentence}（${ex.zh}）`, audioText: "" };
    case "speak":
      return { exerciseType: rawType, prompt: ex.text, audioText: ex.reading };
    case "writing":
      return { exerciseType: rawType, prompt: ex.char, audioText: ex.reading };
  }
}

function QuestionReportControl({
  item,
  mode,
  expectedAnswer,
}: {
  item: SessionItem;
  mode: "lesson" | "review";
  expectedAnswer: string;
}) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<ReportCategory | null>(null);
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "done" | "error">("idle");
  const [errorText, setErrorText] = useState("");

  if (state === "done") {
    return (
      <p className="mt-2 text-sm text-[var(--dim)]" role="status">
        已收到，谢谢反馈，我们会检查这道题。
      </p>
    );
  }
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="hvr-link mt-1 inline-flex min-h-11 items-center text-sm text-[var(--dim)] underline decoration-dotted underline-offset-4"
      >
        题目有问题？
      </button>
    );
  }
  const submit = async () => {
    if (!category || state === "sending") return;
    setState("sending");
    setErrorText("");
    const ctx = reportContext(item);
    try {
      await apiPost("/api/reports/question", {
        category,
        note: note.trim() || undefined,
        exerciseKey: item.key,
        lessonId: item.lessonId,
        exerciseType: ctx.exerciseType,
        prompt: ctx.prompt || undefined,
        expectedAnswer: expectedAnswer || undefined,
        audioText: ctx.audioText || undefined,
        mode,
      });
      setState("done");
    } catch (e) {
      setState("error");
      setErrorText(
        e instanceof ApiError ? e.message : "提交失败，请稍后重试。",
      );
    }
  };
  return (
    <div className="mt-2 border-t border-[var(--border)] pt-3">
      <p className="text-sm font-medium text-[var(--text)]">这道题哪里有问题？</p>
      <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="问题类型">
        {REPORT_CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={category === c.id}
            onClick={() => setCategory(c.id)}
            className={`min-h-11 rounded-[4px] border px-3.5 text-sm font-medium transition-colors ${
              category === c.id
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
      <input
        type="text"
        value={note}
        onChange={(e) => setNote(e.target.value.slice(0, 200))}
        maxLength={200}
        placeholder="补充一句（可选），如：听到的是 a"
        aria-label="补充说明（可选）"
        className="mt-2.5 min-h-11 w-full rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-3 text-[15px] text-[var(--text)] placeholder:text-[var(--dim)]"
      />
      {state === "error" && (
        <p className="mt-1.5 text-sm text-[var(--bad)]" role="alert">
          {errorText}
        </p>
      )}
      <div className="mt-2.5 flex items-center gap-4">
        <button
          type="button"
          disabled={!category || state === "sending"}
          onClick={() => void submit()}
          className="btn-block hvr-primary min-h-11 rounded-[4px] bg-[var(--accent)] px-5 text-[15px] font-medium text-[var(--on-accent)] disabled:opacity-40"
        >
          {state === "sending" ? "提交中…" : "提交反馈"}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="hvr-link inline-flex min-h-11 items-center text-sm text-[var(--dim)]"
        >
          取消
        </button>
      </div>
    </div>
  );
}
