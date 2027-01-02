// 日语学习 — interactive Japanese lessons for Chinese-speaking beginners.
// Home (course map + XP/level/streak) -> lesson intro (explanation, new
// words, grammar, writing list) -> exercise session -> result. Mistake-book
// review replays previously missed exercises. All progress is persisted
// through the thin storage interface in storage.ts.

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiPost, apiGet} from "./api";
import { HomeIcon, LogoutIcon, SettingsIcon } from "./icons";
import {
  UNITS,
  ALL_LESSONS,
  findLesson,
  nextLessonId,
  CONTENT_ATTRIBUTION,
  type Lesson,
  type NewWord,
} from "./content";
import { Session, buildItems, SpeakButton, type SessionResult, type SessionItem } from "./session";
import { WritingPad } from "./writing";
import {
  speakJa,
  preloadJaAudio,
  unlockJaAudio,
  onJaSpeechError,
} from "./speech";
import {
  progressStore,
  localDateString,
  type ProgressState,
  type CompleteResult,
  type ReviewResult,
  type WritingResult,
} from "./storage";
import {
  ACHIEVEMENTS,
  RANK_NAMES,
  achievementDef,
  achievementDisplayName,
  AchievementMedallion,
  AchievementName,
  FlameIcon,
  promotionText,
  PromotionText,
  rankColor,
  rankInkColor,
  rankName,
  rankStateFor,
} from "./game";
import { setThemePref, themePref, type ThemePref } from "./theme";
import { playLevelUp, playPerfect, playUnlock, playCorrect } from "./sfx";
import {
  KP_CATALOG,
  KP_CATALOG_HASH,
  buildReviewRaws,
  dueEntries,
  interleaveEntries,
  interleaveItems,
  kanaCoverageRaws,
  reinforceLesson,
  lessonIndexOf,
  lessonQuestionCount,
  reviewCountFor,
  unitQuizEntries,
  type ReviewEntry,
} from "./srs";
import type { SrsResult } from "./storage";
import {
  authIdentity,
  catalogSyncedHash,
  forgetAuth,
  loadSnapshot,
  markCatalogSynced,
  rememberAuth,
  saveSnapshot,
} from "./snapshot";

// One title size for a lesson wherever it headlines — the home focal
// area and the lesson page itself. They used to differ by 2px on
// phones (36 vs 34), which was enough to wrap the same long title to
// three lines at home and two on the lesson page (user screenshot
// feedback, 2027-01-01). 34px keeps the longest titles within two
// lines at phone width.
const LESSON_TITLE_CLASS =
  "zh-serif text-[34px] font-semibold leading-snug md:text-[40px] lg:text-[44px]";

// Highest completed lesson index: the frontier for distractor and
// verb pools (skipped lessons are not learned material).
function learnedLessonIndex(data: ProgressState): number {
  let frontier = -1;
  for (const lesson of data.lessons) {
    if (lesson.status === "completed") {
      frontier = Math.max(frontier, lessonIndexOf(lesson.lessonId));
    }
  }
  return frontier;
}

// Review questions for a set of due/weak knowledge points. The salt
// is re-rolled every sitting, so question types, distractors, verbs
// and forms differ each time — nothing to memorize by position.
function reviewItems(
  entries: ReviewEntry[],
  data: ProgressState,
): SessionItem[] {
  const salt = Math.floor(Math.random() * 1_000_000_000);
  return buildReviewRaws(entries, salt, learnedLessonIndex(data)).flatMap(
    ({ lessonId, raw }) => buildItems(lessonId, [raw]),
  );
}

// A lesson session: the lesson's own questions, generated kana
// coverage drills for any new kana the authored questions miss
// (kana lessons only, sprinkled through), plus, when interleaved
// review is on, ~30% review questions drawn due-first from earlier
// lessons' knowledge points (skipped lessons have none in the queue).
// Review count is sized on the authored questions, drills excluded.
function lessonSessionItems(
  lesson: Lesson,
  data: ProgressState,
): { items: SessionItem[]; reviewCount: number } {
  const salt = Math.floor(Math.random() * 1_000_000_000);
  const { kept, generated } = reinforceLesson(lesson, salt);
  const authored = buildItems(lesson.id, kept);
  const drills = buildItems(lesson.id, [
    ...kanaCoverageRaws(lesson, salt),
    ...generated,
  ]);
  const newItems = interleaveItems(authored, drills);
  if (!data.interleaveReview) return { items: newItems, reviewCount: 0 };
  const entries = interleaveEntries(
    data.knowledge.items,
    lessonIndexOf(lesson.id),
    reviewCountFor(authored.length),
    localDateString(),
  );
  const review = reviewItems(entries, data);
  return {
    items: interleaveItems(newItems, review),
    reviewCount: review.length,
  };
}

type View =
  | { name: "home" }
  | { name: "achievements" }
  | { name: "settings" }
  | { name: "lesson"; lessonId: string }
  | { name: "writing"; lessonId: string; charIndex: number }
  | { name: "session"; lessonId: string; items: SessionItem[] }
  | { name: "result"; lessonId: string; result: SessionResult; saved: CompleteResult }
  | { name: "review"; items: SessionItem[] }
  | { name: "reviewResult"; result: SessionResult; saved: ReviewResult }
  | { name: "dailyReview"; items: SessionItem[] }
  | { name: "unitTest"; unitId: string; items: SessionItem[] }
  | {
      name: "srsResult";
      kind: "daily" | "unit";
      unitId?: string;
      result: SessionResult;
      saved: SrsResult;
    };

export function App() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>({ name: "home" });
  // Scroll ownership per view: every sub-page opens at its top (the
  // home path's mid-scroll must not carry into a lesson), and coming
  // back home restores where the path was left. `homeScrollReset`
  // forces the top instead (skip/reset land home with a notice to read).
  const prevViewName = useRef<View["name"] | null>(null);
  const viewNameRef = useRef<View["name"]>(view.name);
  const homeScrollY = useRef(0);
  const homeScrollReset = useRef(false);
  // Which element scrolls: walk up from the React root and take the
  // first ancestor that can actually scroll; in a plain browser that
  // walk ends at the document scroller. Re-picked per call so a view
  // swap cannot strand a stale element.
  const getScroller = (): HTMLElement => {
    let node: HTMLElement | null = document.getElementById("root");
    while (node) {
      const overflowY = getComputedStyle(node).overflowY;
      if (
        (overflowY === "auto" || overflowY === "scroll") &&
        node.scrollHeight > node.clientHeight + 1
      ) {
        return node;
      }
      node = node.parentElement;
    }
    return (
      (document.scrollingElement as HTMLElement | null) ??
      document.documentElement
    );
  };
  useEffect(() => {
    if ("scrollRestoration" in window.history) {
      window.history.scrollRestoration = "manual";
    }
    // Record the home position while still on home, never on exit:
    // by the time a shorter sub-page has rendered, the browser may
    // already have clamped the scroll position to that page's
    // maximum. Scroll events track it continuously; the
    // capture-phase click pins the exact position at the tap that
    // leaves home (before React's handler swaps the view), so
    // restore is right even where a scroll event was coalesced away.
    const record = () => {
      if (viewNameRef.current === "home") {
        homeScrollY.current = getScroller().scrollTop;
      }
    };
    // Capture phase: scroll events from the inner container do not
    // bubble, but they do pass window on the way down.
    window.addEventListener("scroll", record, {
      passive: true,
      capture: true,
    });
    window.addEventListener("click", record, true);
    return () => {
      window.removeEventListener("scroll", record, true);
      window.removeEventListener("click", record, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Layout effect, not passive: it runs before paint and before the
  // scroll events queued by the view swap dispatch, so viewNameRef
  // already names the new view when those events reach the recorder
  // above, and the restore lands in the same frame home mounts
  // (full height — data is already loaded).
  useLayoutEffect(() => {
    const prev = prevViewName.current;
    prevViewName.current = view.name;
    viewNameRef.current = view.name;
    if (prev === null || prev === view.name) return;
    if (view.name === "home") {
      const target = homeScrollReset.current ? 0 : homeScrollY.current;
      homeScrollReset.current = false;
      getScroller().scrollTo({ top: target, behavior: "auto" });
      return;
    }
    getScroller().scrollTo({ top: 0, behavior: "auto" });
  }, [view]);
  const [notice, setNotice] = useState("");
  const [speechError, setSpeechError] = useState("");
  const speechErrorTimer = useRef<number | null>(null);

  // Pre-generated read-aloud audio: fetch the sprite up front, unlock
  // playback on the first tap, and surface any playback failure as a
  // visible toast instead of silent no-sound.
  useEffect(() => {
    // The sprite is 19MB with no Range support on the asset host, so
    // preloading it on entry saturates the connection while progress
    // loads. Defer to idle time (and skip metered/slow links); the
    // first tap still unlocks/loads it, and immutable caching means
    // the download happens once per audio version.
    const conn = (
      navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string };
      }
    ).connection;
    let idleId: number | undefined;
    let timerId: number | undefined;
    if (!conn?.saveData && (!conn?.effectiveType || conn.effectiveType === "4g")) {
      const ric = (
        window as Window & {
          requestIdleCallback?: (
            cb: () => void,
            opts?: { timeout: number },
          ) => number;
        }
      ).requestIdleCallback;
      if (ric) {
        idleId = ric(() => preloadJaAudio(), { timeout: 5000 });
      } else {
        timerId = window.setTimeout(preloadJaAudio, 3000);
      }
    }
    const unlock = () => unlockJaAudio();
    window.addEventListener("pointerdown", unlock);
    onJaSpeechError((message) => {
      setSpeechError(message);
      if (speechErrorTimer.current !== null) {
        window.clearTimeout(speechErrorTimer.current);
      }
      speechErrorTimer.current = window.setTimeout(
        () => setSpeechError(""),
        4500,
      );
    });
    return () => {
      if (idleId !== undefined) window.cancelIdleCallback(idleId);
      if (timerId !== undefined) window.clearTimeout(timerId);
      window.removeEventListener("pointerdown", unlock);
      onJaSpeechError(null);
    };
  }, []);

  // Stale-while-revalidate: render the last snapshot instantly, refresh
  // from the server in the background, save the fresh state for next
  // entry. The KP catalog (~70KB upload) is only sent when its hash
  // differs from what this browser last synced for this account.
  const snapshot = useMemo(loadSnapshot, []);
  const state = useQuery({
    queryKey: ["progress"],
    initialData: snapshot?.data,
    initialDataUpdatedAt: snapshot?.at,
    staleTime: 30_000,
    queryFn: async () => {
      const requestedBy = authIdentity();
      const sendCatalog = catalogSyncedHash() !== KP_CATALOG_HASH;
      const data = await progressStore.getState({
        localDate: localDateString(),
        units: UNITS.map((u) => ({
          unitId: u.id,
          lessonIds: u.lessons.map((l) => l.id),
        })),
        catalog: sendCatalog ? KP_CATALOG : undefined,
        catalogHash: KP_CATALOG_HASH,
      });
      // Discard responses issued for a previous account/session:
      // another tab may have switched accounts mid-flight (B4).
      // A just-signed-in tab may not know its epoch yet; adopt the
      // server-issued one when the userId already matches.
      let identity = requestedBy;
      if (
        identity && !identity.sessionEpoch && data.owner &&
        data.owner.userId === identity.userId
      ) {
        rememberAuth(identity.email, identity.userId, data.owner.sessionEpoch);
        identity = authIdentity();
      }
      const saved = data.owner ? saveSnapshot(data, identity) : false;
      if (data.owner && !saved) {
        // One-shot reload guard: a persistently mismatched owner
        // must not loop the page.
        const guard = "tsumiki:owner-reload";
        if (!window.sessionStorage.getItem(guard)) {
          window.sessionStorage.setItem(guard, "1");
          window.location.reload();
        }
      } else if (saved) {
        window.sessionStorage.removeItem("tsumiki:owner-reload");
        if (sendCatalog) markCatalogSynced(KP_CATALOG_HASH, identity);
      }
      return data;
    },
  });
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["progress"] });

  const skip = useMutation({
    mutationFn: (lessonId: string) => progressStore.skipLesson(lessonId),
    onSuccess: () => {
      invalidate();
      homeScrollReset.current = true;
      setView({ name: "home" });
      setNotice("已跳过这一课，之后随时可以回来补学。");
    },
    onError: () => setNotice("跳过失败，请检查网络后重试。"),
  });

  const skipTo = useMutation({
    mutationFn: (args: { targetLessonId: string; priorLessonIds: string[] }) =>
      progressStore.skipToLesson(args.targetLessonId, args.priorLessonIds),
    onSuccess: () => invalidate(),
    // The confirm dialog shows its own inline error and stays open.
    onError: () => {},
  });

  const complete = useMutation({
    mutationFn: (args: { lessonId: string; result: SessionResult }) => {
      const unit = UNITS.find((u) => u.lessons.some((l) => l.id === args.lessonId));
      return progressStore.completeLesson({
        lessonId: args.lessonId,
        firstTryCorrect: args.result.firstTryCorrect,
        retryCorrect: args.result.retryCorrect,
        total: args.result.total,
        mistakes: args.result.wrongItems.map((item) => ({
          key: item.key,
          lessonId: item.lessonId,
          exerciseJson: JSON.stringify(item.raw),
        })),
        localDate: localDateString(),
        maxCombo: args.result.maxCombo,
        finalCombo: args.result.finalCombo,
        comboBonusCount: args.result.comboBonusCount,
        drillFirstTryCorrect: args.result.drillFirstTryCorrect,
        drillRetryCorrect: args.result.drillRetryCorrect,
        writingPracticeCount: args.result.writingPracticeCount,
        listenCorrectCount: args.result.listenCorrectCount,
        speakCount: args.result.speakCount,
        localHour: new Date().getHours(),
        unitId: unit?.id,
        unitLessonIds: unit?.lessons.map((l) => l.id),
        units: UNITS.map((u) => ({
          unitId: u.id,
          lessonIds: u.lessons.map((l) => l.id),
        })),
        lessonKps: KP_CATALOG.filter((k) => k.lessonId === args.lessonId),
        kpOutcomes: args.result.kpOutcomes,
      });
    },
    onSuccess: (saved, args) => {
      invalidate();
      setView({ name: "result", lessonId: args.lessonId, result: args.result, saved });
    },
    onError: () => setNotice("进度保存失败，请检查网络后重试。"),
  });

  const startReview = useMutation({
    mutationFn: () => progressStore.getMistakes(10),
    onSuccess: (mistakes) => {
      const items: SessionItem[] = [];
      for (const m of mistakes) {
        try {
          const raw = JSON.parse(m.exerciseJson) as Record<string, unknown>;
          items.push(...buildItems(m.lessonId, [raw]));
        } catch {
          /* skip unreadable entry */
        }
      }
      if (items.length === 0) {
        setNotice("错题本是空的，继续保持。");
      } else {
        setView({ name: "review", items });
      }
    },
    onError: () => setNotice("读取错题本失败，请检查网络后重试。"),
  });

  const finishReview = useMutation({
    mutationFn: (result: SessionResult) =>
      progressStore.finishReview({
        correctKeys: result.correctKeys,
        wrong: result.wrongItems.map((item) => ({
          key: item.key,
          lessonId: item.lessonId,
          exerciseJson: JSON.stringify(item.raw),
        })),
        localDate: localDateString(),
        total: result.total,
        retryCorrect: result.retryCorrect,
        maxCombo: result.maxCombo,
        finalCombo: result.finalCombo,
        comboBonusCount: result.comboBonusCount,
        drillFirstTryCorrect: result.drillFirstTryCorrect,
        writingPracticeCount: result.writingPracticeCount,
        listenCorrectCount: result.listenCorrectCount,
        speakCount: result.speakCount,
        localHour: new Date().getHours(),
        kpOutcomes: result.kpOutcomes,
      }),
    onSuccess: (saved, result) => {
      invalidate();
      setView({ name: "reviewResult", result, saved });
    },
    onError: () => setNotice("进度保存失败，请检查网络后重试。"),
  });

  const finishSrs = useMutation({
    mutationFn: (args: {
      kind: "daily" | "unit";
      unitId?: string;
      result: SessionResult;
    }) => {
      const unit = args.unitId
        ? UNITS.find((u) => u.id === args.unitId)
        : undefined;
      return progressStore.finishSrsReview({
        kind: args.kind,
        unitId: args.unitId,
        unitLessonIds: unit?.lessons.map((l) => l.id),
        correctKeys: args.result.correctKeys,
        wrong: args.result.wrongItems.map((item) => ({
          key: item.key,
          lessonId: item.lessonId,
          exerciseJson: JSON.stringify(item.raw),
        })),
        kpOutcomes: args.result.kpOutcomes,
        localDate: localDateString(),
        total: args.result.total,
        firstTryCorrect: args.result.firstTryCorrect,
        retryCorrect: args.result.retryCorrect,
        maxCombo: args.result.maxCombo,
        finalCombo: args.result.finalCombo,
        comboBonusCount: args.result.comboBonusCount,
        writingPracticeCount: args.result.writingPracticeCount,
        listenCorrectCount: args.result.listenCorrectCount,
        speakCount: args.result.speakCount,
        localHour: new Date().getHours(),
      });
    },
    onSuccess: (saved, args) => {
      invalidate();
      setView({
        name: "srsResult",
        kind: args.kind,
        unitId: args.unitId,
        result: args.result,
        saved,
      });
    },
    onError: () => setNotice("进度保存失败，请检查网络后重试。"),
  });

  const updateSettings = useMutation({
    mutationFn: (args: {
      dailyGoalXp?: number;
      soundEnabled?: boolean;
      romajiPref?: "auto" | "always" | "never";
      interleaveReview?: boolean;
    }) =>
      progressStore.updateSettings({ ...args, localDate: localDateString() }),
    onSuccess: (saved) => {
      invalidate();
      if (saved.newAchievements.length > 0) {
        if (saved.soundEnabled) playUnlock();
        const texts = saved.newAchievements
          .map((p) => {
            const def = achievementDef(p.id);
            return def ? promotionText(def, p) : null;
          })
          .filter((t) => t !== null);
        if (texts.length > 0) setNotice(`段位晋升：${texts.join("、")}`);
      }
    },
    onError: () => setNotice("设置保存失败，请检查网络后重试。"),
  });

  const recordWriting = useMutation({
    mutationFn: () => progressStore.recordWriting(localDateString()),
    onSuccess: () => invalidate(),
    onError: () => {},
  });

  const reset = useMutation({
    mutationFn: () => progressStore.resetProgress(),
    onSuccess: () => {
      invalidate();
      homeScrollReset.current = true;
      homeScrollY.current = 0;
      setView({ name: "home" });
      setNotice("进度已重置，从头开始。");
    },
    onError: () => setNotice("重置失败，请检查网络后重试。"),
  });

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <div
        aria-hidden
        className="pointer-events-none fixed inset-x-0 top-0 z-40 bg-[var(--bg)]"
        style={{ height: "env(safe-area-inset-top)" }}
      />
      {notice && view.name === "home" && (
        <div
          role="status"
          className="mx-auto mt-1 w-full max-w-xl px-6 md:max-w-3xl md:px-10 lg:max-w-6xl lg:px-12"
        >
          <p className="border-b border-[var(--accent)] py-1.5 text-sm text-[var(--accent)]">
            {notice}
          </p>
        </div>
      )}

      {speechError && (
        <div
          role="alert"
          className="pointer-events-none fixed inset-x-0 bottom-safe-offset-4 z-50 flex justify-center px-4"
        >
          <p className="bg-[var(--text)] px-5 py-3 text-center text-sm text-[var(--bg)]">
            {speechError}
          </p>
        </div>
      )}

      {state.isPending && (
        <p className="px-4 py-20 text-center text-[var(--dim)]">正在加载进度…</p>
      )}
      {state.error && !state.data && (
        <div className="px-4 py-20 text-center">
          <p className="text-[var(--dim)]">进度加载失败。</p>
          <button
            type="button"
            onClick={() => state.refetch()}
            className="btn-block hvr-primary rounded-[4px] mt-4 min-h-11 bg-[var(--accent)] px-6 py-2.5 text-[var(--on-accent)]"
          >
            重新加载
          </button>
        </div>
      )}

      {state.data && view.name === "home" && (
        <Home
          data={state.data}
          onOpenLesson={(lessonId) => {
            setNotice("");
            setView({ name: "lesson", lessonId });
          }}
          onSkipTo={(targetLessonId, priorLessonIds) =>
            skipTo.mutateAsync({ targetLessonId, priorLessonIds }).then(() => {})
          }
          onReview={() => startReview.mutate()}
          reviewPending={startReview.isPending}
          onDailyReview={() => {
            const entries = dueEntries(
              state.data.knowledge.items,
              localDateString(),
              15,
            );
            const items = reviewItems(entries, state.data);
            if (items.length === 0) {
              setNotice("今天没有到期复习，学新课去吧。");
            } else {
              setNotice("");
              setView({ name: "dailyReview", items });
            }
          }}
          onUnitTest={(unitId) => {
            const unit = UNITS.find((u) => u.id === unitId);
            if (!unit) return;
            const entries = unitQuizEntries(
              state.data.knowledge.items,
              unit.lessons.map((l) => l.id),
              20,
            );
            const items = reviewItems(entries, state.data);
            if (items.length === 0) {
              setNotice("这个单元还没有已学的知识点，先完成课程再来小测。");
            } else {
              setNotice("");
              setView({ name: "unitTest", unitId, items });
            }
          }}
          onOpenAchievements={() => setView({ name: "achievements" })}
          onOpenSettings={() => setView({ name: "settings" })}
        />
      )}

      {state.data && view.name === "settings" && (
        <SettingsView
          data={state.data}
          onBack={() => setView({ name: "home" })}
          onUpdateSettings={(args) => updateSettings.mutate(args)}
          settingsPending={updateSettings.isPending}
          onReset={() => reset.mutate()}
        />
      )}

      {state.data && view.name === "achievements" && (
        <AchievementsView
          data={state.data}
          onBack={() => setView({ name: "home" })}
        />
      )}

      {state.data && view.name === "lesson" && (
        <LessonIntro
          key={view.lessonId}
          romajiPref={state.data.romajiPref}
          lesson={findLesson(view.lessonId)}
          status={state.data.lessons.find((l) => l.lessonId === view.lessonId)?.status}
          reviewCount={
            findLesson(view.lessonId)
              ? lessonSessionItems(findLesson(view.lessonId) as Lesson, state.data)
                  .reviewCount
              : 0
          }
          onBack={() => setView({ name: "home" })}
          onStart={() => {
            const lesson = findLesson(view.lessonId);
            if (!lesson) return;
            setView({
              name: "session",
              lessonId: view.lessonId,
              items: lessonSessionItems(lesson, state.data).items,
            });
          }}
          onSkip={() => skip.mutate(view.lessonId)}
          skipPending={skip.isPending}
          onWriting={(charIndex) =>
            setView({ name: "writing", lessonId: view.lessonId, charIndex })
          }
        />
      )}

      {view.name === "writing" && (
        <WritingPractice
          lesson={findLesson(view.lessonId)}
          charIndex={view.charIndex}
          soundEnabled={state.data?.soundEnabled ?? true}
          writingTotal={state.data?.writingPracticeTotal ?? 0}
          onRecordWriting={() => recordWriting.mutateAsync()}
          onBack={() => setView({ name: "lesson", lessonId: view.lessonId })}
          onNavigate={(charIndex) =>
            setView({ name: "writing", lessonId: view.lessonId, charIndex })
          }
        />
      )}

      {view.name === "session" && (
        <LessonSession
          lesson={findLesson(view.lessonId)}
          items={view.items}
          saving={complete.isPending}
          soundEnabled={state.data?.soundEnabled ?? true}
          xpEnabled={
            state.data?.lessons.find((l) => l.lessonId === view.lessonId)
              ?.status !== "completed"
          }
          initialCombo={state.data?.currentCombo ?? 0}
          onExit={() => setView({ name: "lesson", lessonId: view.lessonId })}
          onFinish={(result) => complete.mutate({ lessonId: view.lessonId, result })}
        />
      )}

      {view.name === "result" && (
        <ResultView
          lesson={findLesson(view.lessonId)}
          result={view.result}
          saved={view.saved}
          soundEnabled={state.data?.soundEnabled ?? true}
          onHome={() => setView({ name: "home" })}
          onNext={() => {
            const nextId = nextLessonId(view.lessonId);
            if (nextId) setView({ name: "lesson", lessonId: nextId });
            else setView({ name: "home" });
          }}
          hasNext={nextLessonId(view.lessonId) !== null}
          onUnitTest={(unitId) => {
            const unit = UNITS.find((u) => u.id === unitId);
            if (!unit || !state.data) return;
            const entries = unitQuizEntries(
              state.data.knowledge.items,
              unit.lessons.map((l) => l.id),
              20,
            );
            const items = reviewItems(entries, state.data);
            if (items.length > 0) setView({ name: "unitTest", unitId, items });
          }}
        />
      )}

      {view.name === "review" && (
        <Session
          items={view.items}
          title="复习错题"
          mode="review"
          soundEnabled={state.data?.soundEnabled ?? true}
          initialCombo={state.data?.currentCombo ?? 0}
          onExit={() => setView({ name: "home" })}
          onFinish={(result) => finishReview.mutate(result)}
        />
      )}

      {view.name === "reviewResult" && (
        <ResultView
          lesson={null}
          kind="review"
          result={view.result}
          saved={view.saved}
          soundEnabled={state.data?.soundEnabled ?? true}
          remainingMistakes={view.saved.remainingMistakes}
          onHome={() => setView({ name: "home" })}
          onNext={() => setView({ name: "home" })}
          hasNext={false}
        />
      )}

      {view.name === "dailyReview" &&
        (finishSrs.isPending ? (
          <p className="px-4 py-20 text-center text-[var(--dim)]">正在保存进度…</p>
        ) : (
          <Session
            items={view.items}
            title="今日复习"
            mode="review"
            soundEnabled={state.data?.soundEnabled ?? true}
            initialCombo={state.data?.currentCombo ?? 0}
            onExit={() => setView({ name: "home" })}
            onFinish={(result) => finishSrs.mutate({ kind: "daily", result })}
          />
        ))}

      {view.name === "unitTest" &&
        (finishSrs.isPending ? (
          <p className="px-4 py-20 text-center text-[var(--dim)]">正在保存进度…</p>
        ) : (
          <Session
            items={view.items}
            title={`${UNITS.find((u) => u.id === view.unitId)?.title ?? "单元"} · 单元小测`}
            mode="review"
            soundEnabled={state.data?.soundEnabled ?? true}
            initialCombo={state.data?.currentCombo ?? 0}
            onExit={() => setView({ name: "home" })}
            onFinish={(result) =>
              finishSrs.mutate({ kind: "unit", unitId: view.unitId, result })
            }
          />
        ))}

      {view.name === "srsResult" && (
        <ResultView
          lesson={null}
          kind={view.kind}
          unitTitle={
            view.unitId
              ? UNITS.find((u) => u.id === view.unitId)?.title
              : undefined
          }
          result={view.result}
          saved={view.saved}
          soundEnabled={state.data?.soundEnabled ?? true}
          remainingMistakes={view.saved.remainingMistakes}
          onHome={() => setView({ name: "home" })}
          onNext={() => setView({ name: "home" })}
          hasNext={false}
        />
      )}
    </div>
  );
}

// Sub-page back row （‹ 首页 / ‹ 课程）: sticky at the viewport top so
// home is reachable from any scroll depth. The bar itself is the
// .sticky-back surface in theme.css — a backdrop blur under a
// bg-tinted gradient that fades out just below the button, so text
// sliding underneath softens instead of colliding with a hard edge.
// The surface only fades in once the page has scrolled a few px
// (.is-scrolled): at the top it stays transparent so it never
// washes over the page title sitting in its fade zone. Negative
// horizontal margins stretch the blur across the page padding; the
// fade zone overlaps the content below (negative bottom margin)
// and never intercepts taps meant for it.
function StickyBackBar({
  label,
  onBack,
  right,
}: {
  label: string;
  onBack: () => void;
  right?: ReactNode;
}) {
  const [scrolled, setScrolled] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Same scroller hunt as App's getScroller, from this bar up: in
    // the shell an ancestor container scrolls, in a plain browser
    // the document does. Capture phase, since the inner container's
    // scroll events do not bubble.
    const update = () => {
      let node = rootRef.current?.parentElement ?? null;
      let top: number | null = null;
      while (node) {
        const overflowY = getComputedStyle(node).overflowY;
        if (
          (overflowY === "auto" || overflowY === "scroll") &&
          node.scrollHeight > node.clientHeight + 1
        ) {
          top = node.scrollTop;
          break;
        }
        node = node.parentElement;
      }
      if (top === null) {
        top = document.scrollingElement?.scrollTop ?? window.scrollY;
      }
      setScrolled(top > 4);
    };
    update();
    window.addEventListener("scroll", update, {
      passive: true,
      capture: true,
    });
    return () => window.removeEventListener("scroll", update, true);
  }, []);
  return (
    <div
      ref={rootRef}
      className={`sticky-back -mx-6 px-6 md:-mx-10 md:px-10 lg:-mx-12 lg:px-12 ${
        scrolled ? "is-scrolled" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="hvr-link pointer-events-auto -ml-1 flex min-h-8 items-center gap-1 text-[13px] font-medium text-[var(--dim)]"
        >
          {label === "首页" ? (
            <HomeIcon />
          ) : (
            <span aria-hidden className="text-lg leading-none">‹</span>
          )}{" "}
          {label}
        </button>
        {right}
      </div>
    </div>
  );
}


// Home top row （设置 / 退出）: same sticky gradient-blur surface and
// height as the sub-page back bar, so the two bars read as one system.
function StickyTopBar({ children }: { children: ReactNode }) {
  const [scrolled, setScrolled] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const update = () => {
      let node = rootRef.current?.parentElement ?? null;
      let top: number | null = null;
      while (node) {
        const overflowY = getComputedStyle(node).overflowY;
        if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight + 1) { top = node.scrollTop; break; }
        node = node.parentElement;
      }
      if (top === null) top = document.scrollingElement?.scrollTop ?? window.scrollY;
      setScrolled(top > 4);
    };
    update();
    window.addEventListener("scroll", update, { passive: true, capture: true });
    return () => window.removeEventListener("scroll", update, true);
  }, []);
  return (
    <div ref={rootRef} className={`sticky-back -mx-6 px-6 md:-mx-10 md:px-10 lg:-mx-12 lg:px-12 ${scrolled ? "is-scrolled" : ""}`}>
      <div className="flex items-center justify-end gap-1">{children}</div>
    </div>
  );
}

// ---- Home ----

// Unit fold state on the course map: completed and future units fold
// to one row by default, the current unit stays open. A manual toggle
// is remembered per unit in localStorage and wins over the default.
const UNIT_EXPANDED_KEY = "ri-yu-unit-expanded-v1";

function loadUnitExpanded(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(UNIT_EXPANDED_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
  } catch {
    return {};
  }
}

function saveUnitExpanded(state: Record<string, boolean>) {
  try {
    window.localStorage.setItem(UNIT_EXPANDED_KEY, JSON.stringify(state));
  } catch {
    // Private mode etc.: folding still works for this session.
  }
}

function Home({
  data,
  onOpenLesson,
  onSkipTo,
  onReview,
  reviewPending,
  onDailyReview,
  onUnitTest,
  onOpenAchievements,
  onOpenSettings,
}: {
  data: ProgressState;
  onOpenLesson: (lessonId: string) => void;
  onSkipTo: (targetLessonId: string, priorLessonIds: string[]) => Promise<void>;
  onReview: () => void;
  reviewPending: boolean;
  onDailyReview: () => void;
  onUnitTest: (unitId: string) => void;
  onOpenAchievements: () => void;
  onOpenSettings: () => void;
}) {
  const [retroDismissed, setRetroDismissed] = useState(false);
  const [expandedOverride, setExpandedOverride] =
    useState<Record<string, boolean>>(loadUnitExpanded);
  const [currentFar, setCurrentFar] = useState(false);
  // Pending jump confirmation: target lesson + unfinished lessons before it.
  const [jump, setJump] = useState<{
    lesson: Lesson;
    index: number;
    pendingIds: string[];
  } | null>(null);
  const [jumpBusy, setJumpBusy] = useState(false);
  const [jumpError, setJumpError] = useState("");
  const statusById = useMemo(
    () => new Map(data.lessons.map((l) => [l.lessonId, l])),
    [data.lessons],
  );

  // Every lesson is tappable. Jumping ahead over unfinished lessons asks
  // first; otherwise (next lesson, completed/skipped, or going back to
  // an earlier lesson) open it directly.
  const handleLessonTap = (lesson: Lesson, index: number) => {
    const pendingIds = ALL_LESSONS.slice(0, index)
      .filter((l) => !statusById.has(l.id))
      .map((l) => l.id);
    if (pendingIds.length === 0) {
      onOpenLesson(lesson.id);
    } else {
      setJumpError("");
      setJump({ lesson, index, pendingIds });
    }
  };

  const confirmJump = async () => {
    if (!jump || jumpBusy) return;
    setJumpBusy(true);
    setJumpError("");
    try {
      await onSkipTo(jump.lesson.id, jump.pendingIds);
      const targetId = jump.lesson.id;
      setJump(null);
      onOpenLesson(targetId);
    } catch {
      setJumpError("跳过失败，请检查网络后重试。");
    } finally {
      setJumpBusy(false);
    }
  };
  const levelSpan = Math.max(1, data.nextLevelXp - data.levelStartXp);
  const levelProgress = Math.min(
    1,
    Math.max(0, (data.xp - data.levelStartXp) / levelSpan),
  );
  const completedCount = data.lessons.filter((l) => l.status === "completed").length;
  // The current lesson: first in order neither completed nor skipped.
  // Lessons after it with no status are "not yet learned" (gray badge);
  // completed and current get solid blue, skipped gets a hollow outline.
  const currentIndex = ALL_LESSONS.findIndex((l) => !statusById.has(l.id));
  const currentLesson =
    currentIndex >= 0 ? (ALL_LESSONS[currentIndex] ?? null) : null;
  const currentLessonId = currentLesson?.id ?? null;
  const currentUnit = currentLesson
    ? (UNITS.find((u) => u.lessons.some((l) => l.id === currentLesson.id)) ??
      null)
    : null;
  const skippedCount = data.lessons.filter((l) => l.status === "skipped").length;

  const setUnitExpanded = (unitId: string, expanded: boolean) => {
    setExpandedOverride((prev) => {
      const next = { ...prev, [unitId]: expanded };
      saveUnitExpanded(next);
      return next;
    });
  };
  const currentUnitExpanded = currentUnit
    ? (expandedOverride[currentUnit.id] ?? true)
    : false;

  // The scroll target for "current lesson": its node when the unit is
  // open, otherwise the folded unit row itself.
  const scrollToCurrent = (behavior: ScrollBehavior) => {
    const target =
      document.getElementById("current-lesson-node") ??
      (currentUnit
        ? document.getElementById(`unit-${currentUnit.id}`)
        : null);
    target?.scrollIntoView({ block: "center", behavior });
  };

  // No auto-scroll on first home open: land at the page top so the
  // review entry stays visible; "回到当前课" jumps to the node on tap.
  // "回到当前课" appears once the current node is well off screen.
  useEffect(() => {
    if (!currentLessonId) {
      setCurrentFar(false);
      return;
    }
    const target =
      document.getElementById("current-lesson-node") ??
      (currentUnit
        ? document.getElementById(`unit-${currentUnit.id}`)
        : null);
    if (!target) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setCurrentFar(!entry.isIntersecting);
      },
      { rootMargin: "480px 0px 480px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
    // Re-observe when the current unit folds/unfolds (node mounts).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentLessonId, currentUnitExpanded]);

  const jumpBackToCurrent = () => {
    if (currentUnit && !currentUnitExpanded) {
      setUnitExpanded(currentUnit.id, true);
    }
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    // Wait a frame so a just-unfolded unit has its node in the DOM.
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        scrollToCurrent(reduced ? "auto" : "smooth"),
      ),
    );
  };
  const dailyGoalReached = data.todayXp >= data.dailyGoalXp && data.todayXp > 0;
  const unlockedCount = data.achievements.filter((a) => a.rank >= 1).length;
  const highestRank = Math.max(0, ...data.achievements.map((a) => a.rank));
  // One-time notices from the server read: achievement promotions
  // earned retroactively (migrated badges landing on their tier, a
  // metric judged only here), and units finished before celebrations
  // existed.
  const retroPromotions = data.newlyPromotedAchievements
    .map((p) => {
      const def = achievementDef(p.id);
      return def ? { def, promotion: p } : null;
    })
    .filter((x) => x !== null);
  const retroUnits = data.newlyCompletedUnitIds
    .map((id) => UNITS.find((u) => u.id === id)?.title)
    .filter((t) => t !== undefined);
  const showRetro =
    !retroDismissed && (retroPromotions.length > 0 || retroUnits.length > 0);

  return (
    <main className="view-in mx-auto w-full max-w-xl px-6 pb-10 md:max-w-3xl md:px-10 lg:max-w-6xl lg:px-12 lg:pb-16">
      {/* Settings + logout on the sticky top bar, same surface as sub-pages. */}
      <StickyTopBar>
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="设置"
          className="hvr-link pointer-events-auto flex min-h-8 items-center gap-1 px-2 text-[13px] font-medium text-[var(--dim)]"
        >
          <SettingsIcon />
          设置
        </button>
        <button
          type="button"
          onClick={() => {
            forgetAuth();
            void apiPost("/api/auth/logout", {})
              .catch(() => {})
              .then(() => window.location.reload());
          }}
          aria-label="退出登录"
          className="hvr-link pointer-events-auto -mr-2 flex min-h-8 items-center gap-1 px-2 text-[13px] font-medium text-[var(--dim)]"
        >
          <LogoutIcon />
          退出
        </button>
      </StickyTopBar>
      {showRetro && (
        <section
          aria-label="成就段位晋升"
          className="unlock-in mt-2 border-y-2 border-[var(--vermilion)] py-4"
        >
          <div className="flex items-start justify-between gap-3">
            <p className="text-lg font-semibold text-[var(--good)]">
              {retroUnits.length > 0
                ? `单元完成：${retroUnits.join("、")}`
                : "段位晋升"}
            </p>
            <button
              type="button"
              aria-label="关闭成就提示"
              onClick={() => setRetroDismissed(true)}
              className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center text-xl text-[var(--dim)]"
            >
              ×
            </button>
          </div>
          {retroPromotions.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-3">
              {retroPromotions.map(({ def, promotion }, i) => (
                <li
                  key={def.id}
                  className="unlock-in flex items-center gap-3"
                  style={{ animationDelay: `${i * 0.12}s` }}
                >
                  <span className="stamp-in inline-flex">
                    <AchievementMedallion def={def} rank={promotion.rank} size={44} />
                  </span>
                  <span className="text-[15px] font-medium">
                    <PromotionText def={def} p={promotion} />
                  </span>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            onClick={onOpenAchievements}
            className="hvr-link mt-1 min-h-11 text-[15px] font-medium text-[var(--accent)] underline underline-offset-4"
          >
            查看成就墙
          </button>
        </section>
      )}

      {/* Home hierarchy: the next lesson as the one focal point (big),
          one compact status band (medium), then secondary entries as
          small text links. On desktop the focal lesson and the status
          column sit side by side across the wider measure, split by a
          single editorial rule; on phones they stack as before. */}
      <div className="lg:grid lg:grid-cols-[1.12fr_0.88fr] lg:gap-x-16">
      <section aria-label="继续学习" className="pt-2 lg:pt-4">
        {currentLesson ? (
          <>
            <p className="flex items-center gap-2 text-sm font-semibold text-[var(--vermilion)]">
              <span aria-hidden className="h-2 w-2 shrink-0 bg-[var(--vermilion)]" />
              {completedCount === 0 ? "从这里开始" : "接下来学"}
            </p>
            <h1 className={`mt-3 ${LESSON_TITLE_CLASS}`}>
              {currentLesson.title}
            </h1>
            <p className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[15px] text-[var(--dim)]">
              <span>第 {currentIndex + 1} 课</span>
              {currentUnit && <span>{currentUnit.title}</span>}
              <span>{lessonQuestionCount(currentLesson)} 道练习</span>
            </p>
            <button
              type="button"
              onClick={() => onOpenLesson(currentLesson.id)}
              className="btn-block hvr-primary rounded-[4px] mt-6 min-h-14 w-full bg-[var(--accent)] px-6 py-4 text-[17px] font-semibold text-[var(--on-accent)] lg:mt-8 lg:w-auto lg:min-w-[300px] lg:px-10 lg:text-lg"
            >
              {completedCount === 0 ? "开始学习" : "继续学习"}
            </button>
          </>
        ) : (
          <>
            <p className="flex items-center gap-2 text-sm font-semibold text-[var(--vermilion)]">
              <span aria-hidden className="h-2 w-2 shrink-0 bg-[var(--vermilion)]" />
              课程进度
            </p>
            <h1 className={`mt-3 ${LESSON_TITLE_CLASS}`}>
              全部课程已走完
            </h1>
            <p className="mt-2.5 text-[15px] leading-relaxed text-[var(--dim)]">
              已完成 {completedCount}/{ALL_LESSONS.length} 课
              {skippedCount > 0 &&
                `，跳过的 ${skippedCount} 课可以从下面的路径补学`}
              。
            </p>
            <button
              type="button"
              disabled={data.mistakeCount > 0 && reviewPending}
              onClick={data.mistakeCount > 0 ? onReview : onOpenAchievements}
              className="btn-block hvr-primary rounded-[4px] mt-6 min-h-14 w-full bg-[var(--accent)] px-6 py-4 text-[17px] font-semibold text-[var(--on-accent)] disabled:opacity-50 lg:mt-8 lg:w-auto lg:min-w-[300px] lg:px-10 lg:text-lg"
            >
              {data.mistakeCount > 0 ? "复习错题" : "查看成就墙"}
            </button>
          </>
        )}
        <DailyReviewRow data={data} onDailyReview={onDailyReview} />
      </section>

      <div className="lg:border-l lg:border-[var(--border)] lg:pl-12 lg:pt-4">
      {/* Status band: display only — level / XP / streak / course
          progress on one quiet line of type, the level bar under it,
          then today's goal ring. Adjusting the goal and other
          settings happens on the settings page. */}
      <section aria-label="学习状态" className="mt-11 lg:mt-0">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[15px]">
          <span>
            <span className="text-[var(--dim)]">等级 </span>
            <span className="zh-serif text-[22px] font-semibold leading-none lg:text-[28px]">
              {data.level}
            </span>
          </span>
          <span>
            <span className="text-[var(--dim)]">经验 </span>
            <span className="font-semibold tabular-nums">{data.xp}</span>
          </span>
          <span className="flex items-center gap-1.5">
            <FlameIcon size={17} lit={data.streak > 0} />
            <span className="text-[var(--dim)]">连续</span>
            <span className="font-semibold tabular-nums">{data.streak}</span>
            <span className="text-[var(--dim)]">天</span>
          </span>
          <span>
            <span className="text-[var(--dim)]">已完成 </span>
            <span className="font-semibold tabular-nums">
              {completedCount}/{ALL_LESSONS.length}
            </span>
            <span className="text-[var(--dim)]"> 课</span>
          </span>
          {data.bestCombo >= 3 && (
            <span>
              <span className="text-[var(--dim)]">最高连对 </span>
              <span className="font-semibold tabular-nums">{data.bestCombo}</span>
            </span>
          )}
        </div>
        <div
          className="mt-4 h-[3px] bg-[var(--border)]"
          role="progressbar"
          aria-valuenow={Math.round(levelProgress * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="等级进度"
        >
          <div
            className="h-full bg-[var(--yamabuki)] transition-all duration-500"
            style={{ width: `${Math.max(2, levelProgress * 100)}%` }}
          />
        </div>
        <p className="mt-2 text-right text-[13px] text-[var(--dim)]">
          距 Lv.{data.level + 1} 还差 {data.nextLevelXp - data.xp} 经验
        </p>

        <div className="mt-6 flex items-center gap-3.5">
          <DailyGoalRing
            size={44}
            todayXp={data.todayXp}
            goalXp={data.dailyGoalXp}
            reached={dailyGoalReached}
          />
          <div className="min-w-0 flex-1">
            <p className="whitespace-nowrap text-[15px]">
              <span className="text-[var(--dim)]">今日目标 </span>
              <span className="font-semibold tabular-nums">
                {data.todayXp}
                <span className="font-normal text-[var(--dim)]">
                  /{data.dailyGoalXp}
                </span>
              </span>
            </p>
            <p
              className={`mt-0.5 text-[13px] ${dailyGoalReached ? "font-medium text-[var(--good)]" : "text-[var(--dim)]"}`}
              role="status"
            >
              {dailyGoalReached
                ? "今日目标达成！"
                : `还差 ${data.dailyGoalXp - data.todayXp} 经验就达成`}
            </p>
          </div>
        </div>
        {data.knowledge.total > 0 && (
          <p
            className="mt-6 flex flex-wrap gap-x-5 gap-y-1 text-[15px]"
            aria-label={`知识点共 ${data.knowledge.total} 个，已掌握 ${data.knowledge.mastered} 个，学习中 ${data.knowledge.learning} 个，待复习 ${data.knowledge.due} 个`}
          >
            <span className="text-[var(--dim)]">知识点</span>
            <span>
              <span className="text-[var(--dim)]">已掌握 </span>
              <span className="font-semibold tabular-nums">{data.knowledge.mastered}</span>
            </span>
            <span>
              <span className="text-[var(--dim)]">学习中 </span>
              <span className="font-semibold tabular-nums">{data.knowledge.learning}</span>
            </span>
            <span>
              <span className="text-[var(--dim)]">待复习 </span>
              <span
                className={`font-semibold tabular-nums ${data.knowledge.due > 0 ? "text-[var(--vermilion)]" : ""}`}
              >
                {data.knowledge.due}
              </span>
            </span>
          </p>
        )}
      </section>

      {/* Secondary entries: function links only (review, badges).
          Settings have their own page and entry, never mixed in. */}
      <nav
        aria-label="更多入口"
        className="mt-4 flex flex-wrap items-center gap-x-6 lg:mt-8"
      >
        <button
          type="button"
          onClick={onReview}
          disabled={reviewPending || data.mistakeCount === 0}
          className="hvr-link flex min-h-11 items-center gap-1.5 text-sm font-medium text-[var(--accent)] underline decoration-[var(--border)] underline-offset-4 disabled:text-[var(--dim)] disabled:no-underline"
        >
          复习错题
          {data.mistakeCount > 0 ? (
            <span className="font-semibold tabular-nums text-[var(--vermilion)]">
              {data.mistakeCount} 题
            </span>
          ) : (
            <span className="font-normal text-[var(--dim)]">（空）</span>
          )}
        </button>
        <button
          type="button"
          onClick={onOpenAchievements}
          aria-label={`成就墙，已解锁 ${unlockedCount} 个成就，共 ${ACHIEVEMENTS.length} 个${highestRank > 0 ? `，最高段位${rankName(highestRank)}` : ""}`}
          className="hvr-link flex min-h-11 items-center gap-1.5 text-sm font-medium text-[var(--accent)] underline decoration-[var(--border)] underline-offset-4"
        >
          <span
            aria-hidden
            className="jp-serif flex h-5 w-5 items-center justify-center rounded-full bg-[var(--seal)] text-[11px] text-white"
          >
            賞
          </span>
          成就墙
          <span className="font-normal tabular-nums text-[var(--dim)]">
            {unlockedCount}/{ACHIEVEMENTS.length}
            {highestRank > 0 && ` · 最高${rankName(highestRank)}`}
          </span>
        </button>
      </nav>
      </div>
      </div>

      {/* Legend for the path blocks: four states, shape + color +
          words (never color alone). */}
      <p
        aria-label="图例：群青方块带对勾是已完成，群青方块带山吹边框是当前课，浅色方块是未学，虚线空心方块是已跳过"
        className="mb-6 mt-12 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-[var(--dim)] lg:mt-16 lg:text-sm"
      >
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="flex h-[18px] w-[18px] items-center justify-center rounded-[3px] bg-[var(--badge-blue)] text-[10px] font-bold text-[var(--badge-on-blue)]">✓</span>
          已完成
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="flex h-[18px] w-[18px] items-center justify-center rounded-[3px] bg-[var(--badge-blue)] text-[10px] font-bold text-[var(--badge-on-blue)]" style={{ boxShadow: "0 0 0 2px var(--bg), 0 0 0 4px var(--yamabuki)" }}>2</span>
          当前课
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="flex h-[18px] w-[18px] items-center justify-center rounded-[3px] bg-[var(--badge-future-bg)] text-[10px] font-bold text-[var(--badge-future-text)]">3</span>
          未学
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="flex h-[18px] w-[18px] items-center justify-center rounded-[3px] border-2 border-dashed border-[var(--badge-skipped)] bg-transparent text-[10px] font-bold text-[var(--badge-skipped)]">4</span>
          已跳过
        </span>
      </p>

      {/* Course map: units fold to one row (completed / future by
          default, the current unit open; manual toggles remembered).
          Inside an open unit, a winding path of circular nodes:
          centers swing left/right, the lesson name sits beside the
          node on the roomier side, a hairline threads the centers. */}
      {UNITS.map((unit, unitIdx) => {
        const unitDoneCount = unit.lessons.filter(
          (l) => statusById.get(l.id)?.status === "completed",
        ).length;
        const unitSkippedCount = unit.lessons.filter(
          (l) => statusById.get(l.id)?.status === "skipped",
        ).length;
        const unitDone =
          unit.lessons.length > 0 && unitDoneCount === unit.lessons.length;
        const allSettled =
          unit.lessons.length > 0 &&
          unitDoneCount + unitSkippedCount === unit.lessons.length;
        const containsCurrent =
          currentLessonId !== null &&
          unit.lessons.some((l) => l.id === currentLessonId);
        const expanded =
          expandedOverride[unit.id] ??
          (containsCurrent || (unitDoneCount > 0 && !allSettled));
        const lastLesson = unit.lessons[unit.lessons.length - 1];
        const unitKpCount = data.knowledge.items.filter((i) =>
          unit.lessons.some((l) => l.id === i.lessonId),
        ).length;
        const showUnitTest =
          unitKpCount > 0 &&
          lastLesson !== undefined &&
          statusById.get(lastLesson.id)?.status === "completed";
        const unitTestRecord = data.unitTests.find((t) => t.unitId === unit.id);
        const unitTestLabel = `${unit.title}单元小测，从本单元 ${unitKpCount} 个知识点中抽 ${Math.min(20, unitKpCount)} 题${unitTestRecord ? `，最好成绩 ${unitTestRecord.bestScore}/${unitTestRecord.bestTotal}` : ""}`;
        const unitStartIndex = Math.max(
          0,
          lessonIndexOf(unit.lessons[0]?.id ?? ""),
        );
        const centers = unit.lessons.map(
          (_, i) => [24, 42, 60, 42][(unitStartIndex + i) % 4] ?? 42,
        );
        // viewBox units only — the SVG stretches to the rows' real
        // height (104px phone / 112px tablet / 160px desktop). The
        // tall desktop row keeps each label block clear of the
        // connector curves above and below it.
        const rowH = 96;
        const points = centers.map((x, i) => ({ x, y: i * rowH + rowH / 2 }));
        const pathD = points
          .map((pt, i) => {
            if (i === 0) return `M ${pt.x} ${pt.y}`;
            const prev = points[i - 1] ?? pt;
            const midY = (prev.y + pt.y) / 2;
            return `C ${prev.x} ${midY}, ${pt.x} ${midY}, ${pt.x} ${pt.y}`;
          })
          .join(" ");
        const unitMeta =
          unitDone || unitDoneCount === 0
            ? `${unit.lessons.length} 课`
            : `已完成 ${unitDoneCount}/${unit.lessons.length} 课`;
        // Folded-row preview: where you are / what is inside / what
        // was skipped. A finished unit needs none (seal + count).
        const foldedPreview =
          containsCurrent && currentLesson
            ? `当前学习 · 第 ${currentIndex + 1} 课 ${currentLesson.title}`
            : !allSettled && unitDoneCount === 0
              ? unit.lessons.map((l) => l.title).join("、")
              : unitSkippedCount > 0
                ? `含 ${unitSkippedCount} 课跳过，点开可补学`
                : null;
        return (
        <section
          key={unit.id}
          id={`unit-${unit.id}`}
          aria-label={unit.title}
          className={expanded ? "mt-10 lg:mt-14" : ""}
        >
          <div
            className={`flex items-center gap-2 border-t border-[var(--border)] ${
              expanded ? "pt-6" : "py-3"
            } ${!expanded && unitIdx === UNITS.length - 1 ? "border-b" : ""}`}
          >
            <h2 className="min-w-0 flex-1">
              <button
                type="button"
                aria-expanded={expanded}
                aria-label={`${unit.title}，${unitDone ? "单元完成，" : ""}${unitMeta}，${expanded ? "收起" : "展开"}`}
                onClick={() => setUnitExpanded(unit.id, !expanded)}
                className="hvr-row -mx-2 block w-[calc(100%+1rem)] px-2 py-1 text-left"
              >
                <span className="flex items-center gap-2.5">
                  {unitDone && (
                    <span
                      aria-hidden
                      className="jp-serif flex h-7 w-7 shrink-0 -rotate-6 items-center justify-center rounded-full bg-[var(--seal)] text-[13px] font-semibold text-white"
                    >
                      完
                    </span>
                  )}
                  <span
                    className={`zh-serif min-w-0 truncate font-semibold leading-tight ${
                      expanded
                        ? "text-[26px] lg:text-[32px]"
                        : "text-xl lg:text-2xl"
                    }`}
                  >
                    {unit.title}
                  </span>
                  <span className="ml-auto flex shrink-0 items-center gap-1.5 text-sm font-normal text-[var(--dim)]">
                    {unitDone && expanded ? (
                      <span className="flex items-center gap-1 font-semibold text-[var(--vermilion)]">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
                          <path d="M4 12.5l5 5L20 6.5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        单元完成
                      </span>
                    ) : (
                      unitMeta
                    )}
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      aria-hidden
                      className={`shrink-0 transition-transform duration-200 motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`}
                    >
                      <path d="M5 9l7 7 7-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                </span>
                {!expanded && foldedPreview && (
                  <span className="mt-1 block truncate text-sm font-normal text-[var(--dim)]">
                    {foldedPreview}
                  </span>
                )}
              </button>
            </h2>
            {showUnitTest && !expanded && (
              <button
                type="button"
                onClick={() => onUnitTest(unit.id)}
                aria-label={unitTestLabel}
                className="hvr-link flex min-h-11 shrink-0 items-center text-[15px] font-semibold text-[var(--accent)] underline decoration-[var(--border)] underline-offset-4"
              >
                单元小测
              </button>
            )}
          </div>
          {expanded && (
          <>
          {showUnitTest && (
            <button
              type="button"
              onClick={() => onUnitTest(unit.id)}
              aria-label={unitTestLabel}
              className="hvr-link mt-3 flex min-h-11 flex-wrap items-baseline gap-x-3 text-left"
            >
              <span className="text-[17px] font-semibold text-[var(--accent)] underline decoration-[var(--border)] underline-offset-4">
                单元小测
              </span>
              <span className="text-sm text-[var(--dim)]">
                从本单元 {unitKpCount} 个知识点中抽 {Math.min(20, unitKpCount)} 题混合小测
                {unitTestRecord &&
                  ` · 最好成绩 ${unitTestRecord.bestScore}/${unitTestRecord.bestTotal}`}
              </span>
            </button>
          )}
          <div className="relative mt-2">
            <svg
              aria-hidden
              className="absolute inset-0 h-full w-full"
              viewBox={`0 0 100 ${unit.lessons.length * rowH}`}
              preserveAspectRatio="none"
            >
              <path
                d={pathD}
                fill="none"
                stroke="var(--border)"
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {unit.lessons.map((lesson, i) => {
              const index = unitStartIndex + i;
              const status = statusById.get(lesson.id);
              const isCurrent = lesson.id === currentLessonId;
              const center = centers[i] ?? 42;
              const labelOnRight = center <= 50;
              return (
                <button
                  key={lesson.id}
                  type="button"
                  id={isCurrent ? "current-lesson-node" : undefined}
                  aria-label={`第${index + 1}课 ${lesson.title}${status?.status === "completed" ? "，已完成" : status?.status === "skipped" ? "，已跳过" : isCurrent ? "，当前学习" : "，未学习"}`}
                  onClick={() => handleLessonTap(lesson, index)}
                  className="hvr-node relative block h-[104px] w-full text-left md:h-28 lg:h-40"
                >
                  <span
                    aria-hidden
                    className={`node-circle absolute top-1/2 z-10 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[6px] font-semibold ${
                      isCurrent
                        ? "h-16 w-16 text-xl lg:h-[72px] lg:w-[72px] lg:text-2xl"
                        : "h-14 w-14 text-lg lg:h-16 lg:w-16 lg:text-xl"
                    } ${
                      status?.status === "completed" || isCurrent
                        ? "bg-[var(--badge-blue)] text-[var(--badge-on-blue)]"
                        : status?.status === "skipped"
                          ? "border-2 border-dashed border-[var(--badge-skipped)] bg-[var(--bg)] text-[var(--badge-skipped)]"
                          : "bg-[var(--badge-future-bg)] text-[var(--badge-future-text)]"
                    }`}
                    style={{
                      left: `${center}%`,
                      boxShadow: isCurrent
                        ? "0 0 0 3px var(--bg), 0 0 0 6px var(--yamabuki), var(--block-shadow)"
                        : status?.status === "completed"
                          ? "var(--block-shadow-sm)"
                          : undefined,
                    }}
                  >
                    {status?.status === "completed" ? (
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                        <path d="M4 12.5l5 5L20 6.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    ) : (
                      index + 1
                    )}
                    {isCurrent && (
                      <span className="absolute -top-4 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[3px] bg-[var(--seal)] px-2 py-0.5 text-xs font-semibold text-white">
                        当前
                      </span>
                    )}
                  </span>
                  <span
                    className={`absolute top-1/2 -translate-y-1/2 ${
                      labelOnRight ? "text-left" : "text-right"
                    }`}
                    style={
                      labelOnRight
                        ? { left: `calc(${center}% + var(--node-gap))`, right: 0 }
                        : { right: `calc(${100 - center}% + var(--node-gap))`, left: 0 }
                    }
                  >
                    <span
                      className={`node-label zh-serif block text-base leading-snug md:text-[17px] lg:text-xl ${
                        isCurrent ? "font-semibold" : ""
                      }`}
                    >
                      {lesson.title}
                    </span>
                    {lesson.canDo && (
                      <span
                        className={`mt-1 hidden max-w-[36em] text-sm leading-relaxed text-[var(--dim)] lg:block ${
                          labelOnRight ? "" : "ml-auto"
                        }`}
                      >
                        {lesson.canDo}
                      </span>
                    )}
                    <span className="mt-1 block text-[13px] text-[var(--dim)] lg:text-sm">
                      {status?.status === "completed"
                        ? status.bestTotal > 0
                          ? `已完成 · 最好成绩 ${status.bestScore}/${status.bestTotal}`
                          : "已完成"
                        : status?.status === "skipped"
                          ? "已跳过 · 点开可以补学"
                          : isCurrent
                            ? `当前学习 · ${lessonQuestionCount(lesson)} 道练习`
                            : `未学习 · ${lessonQuestionCount(lesson)} 道练习`}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          </>
          )}
        </section>
        );
      })}

      {currentLesson && currentFar && (
        <button
          type="button"
          onClick={jumpBackToCurrent}
          aria-label={`回到当前课：第 ${currentIndex + 1} 课 ${currentLesson.title}`}
          className="feedback-in fixed bottom-safe-offset-6 right-5 z-40 flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)] lg:right-10"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
            <circle cx="12" cy="12" r="7" stroke="currentColor" strokeWidth="2" />
            <circle cx="12" cy="12" r="2.6" fill="currentColor" />
            <path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          回到当前课
        </button>
      )}

      {jump && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 px-4 py-4"
          onClick={() => {
            if (!jumpBusy) setJump(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="jump-dialog-title"
            aria-describedby="jump-dialog-desc"
            className="feedback-in w-full max-w-md border border-[var(--border)] bg-[var(--surface)] p-6 lg:max-w-lg lg:p-8"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !jumpBusy) setJump(null);
            }}
          >
            <h2 id="jump-dialog-title" className="text-xl font-semibold leading-snug">
              跳到《第{jump.index + 1}课 <span className="jp">{jump.lesson.title}</span>》？
            </h2>
            <p id="jump-dialog-desc" className="mt-2 text-base leading-relaxed text-[var(--dim)]">
              此前的 {jump.pendingIds.length} 节未完成课程将被标记为跳过，之后随时可以回来补学。
            </p>
            {jumpError && (
              <p role="alert" className="mt-3 border-l-2 border-[var(--bad)] bg-[var(--bad-soft)] px-3.5 py-2.5 text-sm text-[var(--bad)]">
                {jumpError}
              </p>
            )}
            <div className="mt-5 flex flex-col gap-2.5 lg:mt-7 lg:flex-row-reverse lg:items-center">
              <button
                type="button"
                autoFocus
                disabled={jumpBusy}
                onClick={() => void confirmJump()}
                className="btn-block hvr-primary rounded-[4px] min-h-14 w-full bg-[var(--accent)] py-4 text-base font-medium text-[var(--on-accent)] disabled:opacity-50 lg:flex-1"
              >
                {jumpBusy ? "正在跳过…" : "确认跳过并开始"}
              </button>
              <button
                type="button"
                disabled={jumpBusy}
                onClick={() => setJump(null)}
                className="hvr-link min-h-11 w-full py-3 text-base font-medium text-[var(--accent)] underline underline-offset-4 disabled:opacity-50 lg:w-auto lg:px-4"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      <footer className="mt-14 border-t border-[var(--border)] pt-5 text-sm leading-relaxed text-[var(--dim)]">
        <p>{CONTENT_ATTRIBUTION}</p>
        <p className="mt-1">朗读为预生成的日语音频；跟读优先用浏览器语音识别（Chrome 效果最佳），不支持时自动改为录音回放自评。</p>
      </footer>
    </main>
  );
}

// Today's spaced review, directly under the focal lesson: due points
// are one tap away; when none are due it says when the next batch
// lands instead of leaving a dead entry.
function DailyReviewRow({
  data,
  onDailyReview,
}: {
  data: ProgressState;
  onDailyReview: () => void;
}) {
  const { due, total, nextDueDate } = data.knowledge;
  if (total === 0) {
    return (
      <p className="mt-8 max-w-[34em] text-sm leading-relaxed text-[var(--dim)]">
        完成第一课后，学过的假名、单词和语法会按间隔安排复习：答对拉长间隔，答错回到近期队列。
      </p>
    );
  }
  if (due === 0) {
    const next = nextDueDate
      ? `${Number(nextDueDate.slice(5, 7))}月${Number(nextDueDate.slice(8, 10))}日`
      : null;
    return (
      <p className="mt-8 flex items-center gap-2 text-[15px] text-[var(--dim)]" role="status">
        <span aria-hidden className="h-2 w-2 shrink-0 bg-[var(--border)]" />
        今天没有到期复习{next && `，下次复习在 ${next}`}。
      </p>
    );
  }
  const round = Math.min(due, 15);
  return (
    <button
      type="button"
      onClick={onDailyReview}
      aria-label={`今日复习 ${round} 题，共 ${due} 个知识点到期`}
      className="hvr-row mt-8 flex min-h-14 w-full items-center gap-3 px-2 py-3 text-left lg:max-w-[440px]"
    >
      <span aria-hidden className="h-2.5 w-2.5 shrink-0 bg-[var(--vermilion)]" />
      <span className="min-w-0 flex-1">
        <span className="block text-[17px] font-semibold text-[var(--accent)]">
          今日复习 {round} 题
          {due > round && (
            <span className="ml-2 text-sm font-normal text-[var(--dim)]">
              共到期 {due} 个知识点
            </span>
          )}
        </span>
        <span className="mt-0.5 block text-sm text-[var(--dim)]">
          到期的旧知识回炉一遍，答对拉长间隔
        </span>
      </span>
      <span aria-hidden className="shrink-0 text-xl text-[var(--accent)]">
        →
      </span>
    </button>
  );
}

// ---- Daily goal ring + achievement wall ----

function DailyGoalRing({
  todayXp,
  goalXp,
  reached,
  size = 56,
}: {
  todayXp: number;
  goalXp: number;
  reached: boolean;
  size?: number;
}) {
  const stroke = size >= 56 ? 5 : 4;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const ratio = goalXp > 0 ? Math.min(1, todayXp / goalXp) : 0;
  return (
    <span
      className="relative shrink-0"
      style={{ width: size, height: size }}
      role="progressbar"
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={`今日经验 ${todayXp}，目标 ${goalXp}${reached ? "，已达成" : ""}`}
    >
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--border)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={reached ? "var(--good-graphic)" : "var(--yamabuki)"}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - ratio)}
          style={{ transition: "stroke-dashoffset 0.6s ease-out" }}
        />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center" aria-hidden>
        {reached ? (
          <svg width={size * 0.43} height={size * 0.43} viewBox="0 0 24 24" fill="none">
            <path
              d="M4 12.5l5 5L20 6.5"
              stroke="var(--good)"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : (
          <span className={size >= 56 ? "text-sm font-bold" : "text-xs font-bold"}>{Math.round(ratio * 100)}%</span>
        )}
      </span>
    </span>
  );
}

function AchievementsView({
  data,
  onBack,
}: {
  data: ProgressState;
  onBack: () => void;
}) {
  const stored = new Map(data.achievements.map((a) => [a.id, a]));
  const completedCount = data.lessons.filter((l) => l.status === "completed").length;
  const completedUnits = UNITS.filter(
    (u) =>
      u.lessons.length > 0 &&
      u.lessons.every(
        (l) => data.lessons.find((x) => x.lessonId === l.id)?.status === "completed",
      ),
  ).length;
  // Current metric value per achievement, for the wall's value line
  // and next-tier progress bar.
  const valueFor = (id: string): number => {
    switch (id) {
      case "combo":
        return data.bestCombo;
      case "streak":
        return data.bestStreak;
      case "xp":
        return data.xp;
      case "lessons":
        return completedCount;
      case "perfect":
        return data.perfectTotal;
      case "units":
        return completedUnits;
      case "mistakes":
        return data.reviewedMistakesTotal;
      case "srs":
        return data.srsReviewTotal;
      case "writing":
        return data.writingPracticeTotal;
      case "daily-goal":
        return data.dailyGoalDaysTotal;
      case "listen":
        return data.listenCorrectTotal;
      case "speak":
        return data.speakTotal;
      case "kanji":
        return data.masteredKanji;
      case "words":
        return data.masteredWords;
      case "early":
        return data.earlyDaysTotal;
      case "late":
        return data.lateDaysTotal;
      default:
        return 0;
    }
  };
  const unlockedCount = data.achievements.filter((a) => a.rank >= 1).length;
  const highestRank = Math.max(0, ...data.achievements.map((a) => a.rank));

  return (
    <main className="view-in mx-auto w-full max-w-xl px-6 pb-10 md:max-w-3xl md:px-10 lg:max-w-5xl lg:px-12">
      <StickyBackBar label="首页" onBack={onBack} />
      <div className="mt-1.5 flex items-baseline justify-between gap-3">
        <h1 className="text-[28px] font-semibold leading-tight lg:text-[34px]">成就墙</h1>
        <span className="text-sm text-[var(--dim)]">
          已解锁{" "}
          <span className="zh-serif text-xl font-semibold text-[var(--text)]">
            {unlockedCount}
          </span>
          /{ACHIEVEMENTS.length}
          {highestRank > 0 && ` · 最高${rankName(highestRank)}`}
        </span>
      </div>
      <p className="mt-3 max-w-lg text-base leading-relaxed text-[var(--dim)]">
        每个成就都有九个段位，印章颜色随段位而变。段位只升不降；登顶英杰之后印章带上
        ∞，每再进一步都会刷新庆祝。
      </p>
      {/* The nine tiers, as a legend of seals */}
      <ol
        aria-label={`段位阶梯：${RANK_NAMES.join("、")}，英杰之后无限刷新`}
        className="mt-5 flex flex-wrap items-center gap-x-3.5 gap-y-2"
      >
        {RANK_NAMES.map((name, i) => (
          <li key={name} className="flex items-center gap-1.5 text-[13px]">
            <span
              aria-hidden
              className="h-3.5 w-3.5 shrink-0 rounded-full"
              style={{
                background: rankColor(i + 1),
                // Hairline ring so bright seals （白金/黄金） keep an
                // edge against the pale ground in light mode.
                boxShadow:
                  "inset 0 0 0 1px color-mix(in srgb, var(--text) 22%, transparent)",
              }}
            />
            <span className={highestRank === i + 1 ? "font-semibold" : "text-[var(--dim)]"}>
              {name}
              {i === RANK_NAMES.length - 1 && " ∞"}
            </span>
          </li>
        ))}
      </ol>
      <ul className="mt-8 border-t border-[var(--border)] lg:grid lg:grid-cols-2 lg:gap-x-16">
        {ACHIEVEMENTS.map((def) => {
          const value = valueFor(def.id);
          const state = rankStateFor(def, value);
          const record = stored.get(def.id);
          // The stored rank is authoritative and never demotes; the
          // value-derived state only fills in before a sync lands.
          const rank = Math.max(record?.rank ?? 0, state.rank);
          const refreshCount = Math.max(
            record?.refreshCount ?? 0,
            state.refreshCount,
          );
          const unlocked = rank >= 1;
          const nextRank = Math.min(9, rank + 1);
          // Mastered kanji/words can dip below the tier threshold
          // when a word is missed and drops rungs; the rank holds,
          // and the line/bar point at the stored rank's next tier,
          // not the value's.
          const reachedAt = rank === 0 ? 0 : (def.thresholds[rank - 1] ?? 0);
          const nextTarget =
            rank >= 9 ? state.nextTarget : (def.thresholds[rank] ?? state.nextTarget);
          const dipped = unlocked && rank < 9 && value < reachedAt;
          const progress =
            rank >= 9
              ? state.progress
              : nextTarget > reachedAt
                ? Math.min(1, Math.max(0, (value - reachedAt) / (nextTarget - reachedAt)))
                : 0;
          const valueLine = !unlocked
            ? `当前 ${value} ${def.unit} · 距青铜（${nextTarget} ${def.unit}）还差 ${nextTarget - value}`
            : rank >= 9
              ? `英杰 ∞${refreshCount > 0 ? ` · 已刷新 ${refreshCount} 次` : ""} · 当前 ${value} ${def.unit} · 下次刷新 ${nextTarget} ${def.unit}，还差 ${nextTarget - value}`
              : dipped
                ? `当前 ${value} ${def.unit} · 数值回落后段位保持，距${rankName(nextRank)}（${nextTarget} ${def.unit}）还差 ${nextTarget - value}`
                : `当前 ${value} ${def.unit} · 距${rankName(nextRank)}（${nextTarget} ${def.unit}）还差 ${nextTarget - value}`;
          return (
            <li
              key={def.id}
              className="flex items-center gap-5 border-b border-[var(--border)] py-5"
              aria-label={`${achievementDisplayName(def)}，${unlocked ? `${rankName(rank)}段位` : "未解锁"}，${def.condition}。${valueLine}`}
            >
              <AchievementMedallion def={def} rank={rank} size={58} />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-x-2.5">
                  <span
                    className={`jp-serif text-xl font-semibold ${unlocked ? "" : "text-[var(--dim)]"}`}
                  >
                    <AchievementName def={def} />
                  </span>
                  {unlocked ? (
                    <span
                      className="text-sm font-semibold"
                      style={{ color: rankInkColor(rank) }}
                    >
                      {rankName(rank)}
                      {rank >= 9 && " ∞"}
                    </span>
                  ) : (
                    <span className="text-sm text-[var(--dim)]">未解锁</span>
                  )}
                  {/* Tier pips: nine dots, filled to the current tier */}
                  <span aria-hidden className="flex items-center gap-1">
                    {RANK_NAMES.map((name, i) => (
                      <span
                        key={name}
                        className="h-1.5 w-1.5 rounded-full"
                        style={{
                          background:
                            i < rank ? rankInkColor(i + 1) : "var(--border)",
                        }}
                      />
                    ))}
                  </span>
                </span>
                <span className="mt-0.5 block text-sm leading-relaxed text-[var(--dim)]">
                  {def.condition}
                  {def.id === "combo" && data.currentCombo >= 3
                    ? ` · 当前连对 ${data.currentCombo}`
                    : ""}
                </span>
                <span
                  className="mt-2.5 block h-[3px] bg-[var(--border)]"
                  role="progressbar"
                  aria-valuenow={Math.round(progress * 100)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`${achievementDisplayName(def)}距下一目标进度`}
                >
                  <span
                    className="block h-full transition-all duration-500"
                    style={{
                      width: `${Math.max(2, progress * 100)}%`,
                      // Current tier's ink color: the seal color of
                      // bright tiers （白金/黄金/钻石） would vanish
                      // on the track in light mode.
                      background: unlocked
                        ? rankInkColor(rank)
                        : "var(--accent)",
                    }}
                  />
                </span>
                <span className="mt-1.5 block text-sm tabular-nums text-[var(--dim)]">
                  {valueLine}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </main>
  );
}

// ---- Settings ----
// Everything adjustable lives here, not on home: sound effects, the
// daily XP goal, the romaji-display preference, and resetting
// progress. All of it persists server-side, shared across devices.

function SettingsView({
  data,
  onBack,
  onUpdateSettings,
  settingsPending,
  onReset,
}: {
  data: ProgressState;
  onBack: () => void;
  onUpdateSettings: (args: {
    dailyGoalXp?: number;
    soundEnabled?: boolean;
    romajiPref?: "auto" | "always" | "never";
    interleaveReview?: boolean;
  }) => void;
  settingsPending: boolean;
  onReset: () => void;
}) {
  const [confirmReset, setConfirmReset] = useState(false);
  const [theme, setTheme] = useState<ThemePref>(() => themePref());
  const [exporting, setExporting] = useState(false);
  const [accountMsg, setAccountMsg] = useState("");
  const [showDelete, setShowDelete] = useState(false);
  const [hasPassword, setHasPassword] = useState<boolean | null>(null);
  const [oauthProviders, setOauthProviders] = useState<string[]>([]);
  const [oauthConfigured, setOauthConfigured] = useState<{ google: boolean; github: boolean }>({ google: false, github: false });
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false);
  useEffect(() => {
    let cancelled = false;
    apiGet<{ hasPassword?: boolean; oauthProviders?: string[] }>("/api/auth/me")
      .then((me) => {
        if (cancelled) return;
        setHasPassword(Boolean(me.hasPassword));
        setOauthProviders(me.oauthProviders ?? []);
      })
      .catch(() => { if (!cancelled) setHasPassword(null); });
    apiGet<{ google?: boolean; github?: boolean }>("/api/auth/providers")
      .then((p) => { if (!cancelled) setOauthConfigured({ google: Boolean(p.google), github: Boolean(p.github) }); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [deleting, setDeleting] = useState(false);

  async function exportData() {
    setExporting(true);
    setAccountMsg("");
    try {
      const data = await apiPost<unknown>("/api/account/export", {});
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tsumiki-data-${localDateString()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setAccountMsg("数据已导出为 JSON 文件。");
    } catch (e) {
      setAccountMsg(e instanceof ApiError ? e.message : "导出失败，请稍后重试。");
    } finally {
      setExporting(false);
    }
  }

  async function changePassword() {
    if (newPassword.length < 8) {
      setAccountMsg("新密码至少 8 位。");
      return;
    }
    if (newPassword !== confirmPassword) {
      setAccountMsg("两次输入的新密码不一致。");
      return;
    }
    setChangingPassword(true);
    setAccountMsg("");
    try {
      const res = await apiPost<{ hadPassword: boolean }>("/api/account/password", {
        ...(hasPassword ? { currentPassword } : {}),
        newPassword,
      });
      setHasPassword(true);
      setShowPasswordForm(false);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setAccountMsg(
        res.hadPassword
          ? "密码已修改，其他设备上的登录已退出。"
          : "密码已设置，之后也可以用邮箱加密码登录。",
      );
    } catch (e) {
      setAccountMsg(e instanceof ApiError ? e.message : "修改失败，请稍后重试。");
    } finally {
      setChangingPassword(false);
    }
  }

  async function logoutAllDevices() {
    try {
      await apiPost("/api/auth/logout-all", {});
    } catch {
      // Even if the call fails, drop local state and go home.
    }
    forgetAuth();
    window.location.href = "/";
  }

  async function deleteAccount() {
    setDeleting(true);
    setAccountMsg("");
    try {
      await apiPost("/api/account/delete", {
        confirm: deleteConfirm,
        password: deletePassword || undefined,
      });
      forgetAuth();
      window.location.href = "/";
    } catch (e) {
      setAccountMsg(e instanceof ApiError ? e.message : "删除失败，请稍后重试。");
      setDeleting(false);
    }
  }
  const romajiOptions: Array<{
    value: "auto" | "always" | "never";
    label: string;
    desc: string;
  }> = [
    {
      value: "auto",
      label: "按课程节奏",
      desc: "课程讲解默认显示罗马音，想自测时点「隐藏罗马音」；练习和复习逐步脱离拐杖",
    },
    { value: "always", label: "始终显示", desc: "讲解区罗马音一直显示，不提供隐藏" },
    { value: "never", label: "始终隐藏", desc: "讲解区也不显示，只看假名和汉字，逼自己认读" },
  ];
  return (
    <main className="view-in mx-auto w-full max-w-xl px-6 pb-10 md:max-w-3xl md:px-10 lg:max-w-4xl lg:px-12">
      <StickyBackBar label="首页" onBack={onBack} />
      <h1 className="mt-1.5 text-[28px] font-semibold leading-tight lg:text-[34px]">
        设置
      </h1>
      <p className="mt-2 text-sm text-[var(--dim)]">
        学习设置保存在服务端，手机和电脑打开都是同一份；外观主题记在这台设备上。
      </p>

      <div className="mt-8 max-w-2xl border-t border-[var(--border)]">
        {/* Sound effects */}
        <section
          aria-label="音效"
          className="flex items-center justify-between gap-6 border-b border-[var(--border)] py-6"
        >
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">音效</h2>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              答对、答错、升级时的轻音效。朗读发音不受影响。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={data.soundEnabled}
            aria-label="音效开关"
            disabled={settingsPending}
            onClick={() => onUpdateSettings({ soundEnabled: !data.soundEnabled })}
            className={`relative h-9 w-16 shrink-0 rounded-full border-2 transition-colors disabled:opacity-50 ${
              data.soundEnabled
                ? "border-[var(--accent)] bg-[var(--accent)]"
                : "border-[var(--border)] bg-transparent"
            }`}
          >
            <span
              aria-hidden
              className={`absolute top-1/2 h-6 w-6 -translate-y-1/2 rounded-full transition-all ${
                data.soundEnabled
                  ? "left-[34px] bg-[var(--on-accent)]"
                  : "left-[3px] bg-[var(--dim)]"
              }`}
            />
            <span className="sr-only">{data.soundEnabled ? "已开启" : "已关闭"}</span>
          </button>
        </section>

        {/* Daily XP goal */}
        <section
          aria-label="每日目标"
          className="flex items-center justify-between gap-6 border-b border-[var(--border)] py-6"
        >
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">每日目标</h2>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              每天想拿到多少经验（20–200，每次调 10）。默认 50 约等于
              今日复习加一课新课。今日已得 {data.todayXp} 经验。
            </p>
          </div>
          <div className="flex shrink-0 items-center" aria-label="调整每日目标">
            <button
              type="button"
              aria-label="降低每日目标"
              disabled={settingsPending || data.dailyGoalXp <= 20}
              onClick={() =>
                onUpdateSettings({ dailyGoalXp: Math.max(20, data.dailyGoalXp - 10) })
              }
              className="hvr-glyph flex h-11 w-11 items-center justify-center text-2xl text-[var(--dim)] disabled:opacity-30"
            >
              −
            </button>
            <span
              className="zh-serif w-16 text-center text-[28px] font-semibold tabular-nums"
              aria-label={`每日目标 ${data.dailyGoalXp} 经验`}
            >
              {data.dailyGoalXp}
            </span>
            <button
              type="button"
              aria-label="提高每日目标"
              disabled={settingsPending || data.dailyGoalXp >= 200}
              onClick={() =>
                onUpdateSettings({ dailyGoalXp: Math.min(200, data.dailyGoalXp + 10) })
              }
              className="hvr-glyph flex h-11 w-11 items-center justify-center text-2xl text-[var(--dim)] disabled:opacity-30"
            >
              +
            </button>
          </div>
        </section>

        {/* Romaji display preference */}
        <section aria-label="罗马音显示" className="border-b border-[var(--border)] py-6">
          <h2 className="text-lg font-semibold">罗马音显示</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            课程页新词旁边的罗马音（a、ka、sa…）怎么显示。
          </p>
          <div role="radiogroup" aria-label="罗马音显示偏好" className="mt-4">
            {romajiOptions.map((option) => {
              const selected = data.romajiPref === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={settingsPending}
                  onClick={() => onUpdateSettings({ romajiPref: option.value })}
                  className={`hvr-row flex min-h-14 w-full items-center gap-3.5 px-2 py-3.5 text-left disabled:opacity-50 ${
                    selected ? "bg-[var(--accent-soft)]" : ""
                  }`}
                >
                  <span
                    aria-hidden
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                      selected ? "border-[var(--accent)]" : "border-[var(--border)]"
                    }`}
                  >
                    {selected && (
                      <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-base font-medium">{option.label}</span>
                    <span className="mt-0.5 block text-sm leading-relaxed text-[var(--dim)]">
                      {option.desc}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Appearance: system / light / dark, stored on this device */}
        <section aria-label="外观" className="border-b border-[var(--border)] py-6">
          <h2 className="text-lg font-semibold">外观</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            浅色是晴天的白纸，深色是夜里的提灯。跟随系统时随设备自动切换。
          </p>
          <div role="radiogroup" aria-label="外观主题" className="mt-4 flex flex-wrap gap-2.5">
            {([
              ["system", "跟随系统"],
              ["light", "浅色"],
              ["dark", "深色"],
            ] as Array<[ThemePref, string]>).map(([value, label]) => {
              const selected = theme === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    setTheme(value);
                    setThemePref(value);
                  }}
                  className={`min-h-11 rounded-[4px] border px-5 py-2.5 text-base ${
                    selected
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                      : "border-[var(--border)] text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Interleaved review in lessons */}
        <section
          aria-label="课程内穿插复习"
          className="flex items-center justify-between gap-6 border-b border-[var(--border)] py-6"
        >
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">课程内穿插复习</h2>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              每课练习约三成是之前学过的旧知识（到期优先），其余是本课新内容。关掉后每课只练新内容，每日复习不受影响。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={data.interleaveReview}
            aria-label="课程内穿插复习开关"
            disabled={settingsPending}
            onClick={() =>
              onUpdateSettings({ interleaveReview: !data.interleaveReview })
            }
            className={`relative h-9 w-16 shrink-0 rounded-full border-2 transition-colors disabled:opacity-50 ${
              data.interleaveReview
                ? "border-[var(--accent)] bg-[var(--accent)]"
                : "border-[var(--border)] bg-transparent"
            }`}
          >
            <span
              aria-hidden
              className={`absolute top-1/2 h-6 w-6 -translate-y-1/2 rounded-full transition-all ${
                data.interleaveReview
                  ? "left-[34px] bg-[var(--on-accent)]"
                  : "left-[3px] bg-[var(--dim)]"
              }`}
            />
            <span className="sr-only">{data.interleaveReview ? "已开启" : "已关闭"}</span>
          </button>
        </section>

        {/* Account */}
        <section aria-label="账号" className="border-b border-[var(--border)] py-6">
          <div className="flex items-center justify-between gap-6">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold">账号</h2>
              <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                退出后需要重新登录，学习进度不会受影响。
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                forgetAuth();
                void apiPost("/api/auth/logout", {})
                  .catch(() => {})
                  .then(() => window.location.reload());
              }}
              className="hvr-link min-h-11 shrink-0 text-base font-medium text-[var(--accent)] underline decoration-[var(--border)] underline-offset-4"
            >
              退出登录
            </button>
          </div>

          {/* Change / set password */}
          <div className="mt-5">
            <p className="text-sm leading-relaxed text-[var(--dim)]">
              {hasPassword === false
                ? "你目前用第三方账号登录，还没有设置密码。设置后也可以用邮箱加密码登录。"
                : "修改密码后，其他设备上的登录会被退出，这台设备保持登录。"}
            </p>
            {showPasswordForm ? (
              <div className="mt-4 max-w-md">
                {hasPassword && (
                  <>
                    <label htmlFor="current-password" className="text-base font-medium">
                      当前密码
                    </label>
                    <input
                      id="current-password"
                      type="password"
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      className="mt-2 min-h-12 w-full border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    />
                  </>
                )}
                <label htmlFor="new-password" className="mt-5 block text-base font-medium">
                  新密码
                </label>
                <input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="至少 8 位"
                  className="mt-2 min-h-12 w-full border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]"
                />
                <label htmlFor="confirm-password" className="mt-5 block text-base font-medium">
                  再输入一次新密码
                </label>
                <input
                  id="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="mt-2 min-h-12 w-full border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]"
                />
                <span className="mt-4 flex flex-wrap gap-x-6">
                  <button
                    type="button"
                    disabled={changingPassword}
                    onClick={() => void changePassword()}
                    className="hvr-link min-h-11 font-medium text-[var(--accent)] underline underline-offset-4 disabled:opacity-40"
                  >
                    {changingPassword ? "正在保存…" : hasPassword ? "确定修改密码" : "确定设置密码"}
                  </button>
                  <button
                    type="button"
                    disabled={changingPassword}
                    onClick={() => {
                      setShowPasswordForm(false);
                      setCurrentPassword("");
                      setNewPassword("");
                      setConfirmPassword("");
                    }}
                    className="hvr-link min-h-11 text-[var(--accent)] underline underline-offset-4"
                  >
                    取消
                  </button>
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowPasswordForm(true)}
                className="hvr-link mt-3 min-h-11 text-base font-medium text-[var(--accent)] underline decoration-[var(--border)] underline-offset-4"
              >
                {hasPassword === false ? "设置密码" : "修改密码"}
              </button>
            )}
          </div>

          {/* Explicit OAuth linking (audit B2): first OAuth sign-in
              never auto-merges by email; linking happens here while
              signed in. */}
          {(oauthConfigured.google || oauthConfigured.github) && (
            <div className="mt-5">
              <p className="text-sm leading-relaxed text-[var(--dim)]">
                绑定第三方账号后，也可以用它登录这个账号。
              </p>
              <span className="mt-3 flex flex-wrap gap-x-6">
                {oauthConfigured.google && (
                  oauthProviders.includes("google") ? (
                    <span className="min-h-11 py-2.5 text-base text-[var(--dim)]">Google 已绑定</span>
                  ) : (
                    <a href="/api/auth/oauth/google?bind=1" className="hvr-link min-h-11 py-2.5 text-base font-medium text-[var(--accent)] underline decoration-[var(--border)] underline-offset-4">绑定 Google</a>
                  )
                )}
                {oauthConfigured.github && (
                  oauthProviders.includes("github") ? (
                    <span className="min-h-11 py-2.5 text-base text-[var(--dim)]">GitHub 已绑定</span>
                  ) : (
                    <a href="/api/auth/oauth/github?bind=1" className="hvr-link min-h-11 py-2.5 text-base font-medium text-[var(--accent)] underline decoration-[var(--border)] underline-offset-4">绑定 GitHub</a>
                  )
                )}
              </span>
            </div>
          )}

          {/* Sign out everywhere */}
          <div className="mt-5">
            <p className="text-sm leading-relaxed text-[var(--dim)]">
              在所有设备上退出登录，包括这台设备。怀疑账号在别处被登录时用这个。
            </p>
            {confirmLogoutAll ? (
              <p className="mt-3 text-base leading-relaxed">
                确定要在所有设备上退出吗？退出后需要用密码重新登录；忘记密码可在登录页用邮箱找回。
                <span className="mt-2 flex flex-wrap gap-x-6">
                  <button
                    type="button"
                    onClick={() => void logoutAllDevices()}
                    className="hvr-link min-h-11 font-medium text-[var(--bad)] underline underline-offset-4"
                  >
                    确定全部退出
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmLogoutAll(false)}
                    className="hvr-link min-h-11 text-[var(--accent)] underline underline-offset-4"
                  >
                    取消
                  </button>
                </span>
              </p>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmLogoutAll(true)}
                className="hvr-link mt-3 min-h-11 text-base font-medium text-[var(--accent)] underline decoration-[var(--border)] underline-offset-4"
              >
                退出所有设备
              </button>
            )}
          </div>
        </section>

        {/* Reset progress */}
        <section aria-label="重置学习进度" className="py-6">
          <h2 className="text-lg font-semibold">重置学习进度</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            清空经验值、课程状态、错题本、复习计划和成就段位，从头开始。上面的设置会保留。
          </p>
          {confirmReset ? (
            <p className="mt-4 text-base leading-relaxed">
              确定要清空全部进度吗？这个操作不能撤销。
              <span className="mt-2 flex flex-wrap gap-x-6">
                <button
                  type="button"
                  onClick={onReset}
                  className="hvr-link min-h-11 font-medium text-[var(--bad)] underline underline-offset-4"
                >
                  确定重置
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="hvr-link min-h-11 text-[var(--accent)] underline underline-offset-4"
                >
                  取消
                </button>
              </span>
            </p>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="hvr-link mt-3 min-h-11 text-base font-medium text-[var(--bad)] underline decoration-[var(--border)] underline-offset-4"
            >
              重置学习进度
            </button>
          )}
        </section>

        {/* Data export */}
        <section aria-label="导出我的数据" className="border-t border-[var(--border)] py-6">
          <h2 className="text-lg font-semibold">导出我的数据</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            下载一份 JSON，包含账号邮箱、学习进度、错题、复习排期、成就与设置，不含密码等秘密。
          </p>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void exportData()}
            className="hvr-link mt-3 min-h-11 text-base font-medium text-[var(--accent)] underline decoration-[var(--border)] underline-offset-4 disabled:opacity-50"
          >
            {exporting ? "正在导出…" : "导出我的数据"}
          </button>
          <p className="mt-2 flex flex-wrap gap-x-6 text-sm">
            <a href="/privacy" className="hvr-link text-[var(--accent)]">隐私政策</a>
            <a href="/terms" className="hvr-link text-[var(--accent)]">用户协议</a>
          </p>
        </section>

        {/* Delete account */}
        <section aria-label="删除账号" className="border-t border-[var(--border)] py-6">
          <h2 className="text-lg font-semibold">删除账号</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            删除账号与全部学习数据，立即生效且不能恢复。建议先导出数据再删除。
          </p>
          {showDelete ? (
            <div className="mt-4 max-w-md">
              <label htmlFor="delete-confirm" className="text-base font-medium">
                输入「删除账号」确认
              </label>
              <input
                id="delete-confirm"
                type="text"
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
                placeholder="删除账号"
                className="mt-2 min-h-12 w-full border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base text-[var(--text)] outline-none focus:border-[var(--bad)]"
              />
              <label htmlFor="delete-password" className="mt-5 block text-base font-medium">
                账号密码
              </label>
              <input
                id="delete-password"
                type="password"
                autoComplete="current-password"
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="设过密码的账号必填，第三方登录账号留空"
                className="mt-2 min-h-12 w-full border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base text-[var(--text)] outline-none focus:border-[var(--bad)]"
              />
              <span className="mt-4 flex flex-wrap gap-x-6">
                <button
                  type="button"
                  disabled={deleting || deleteConfirm !== "删除账号"}
                  onClick={() => void deleteAccount()}
                  className="hvr-link min-h-11 font-medium text-[var(--bad)] underline underline-offset-4 disabled:opacity-40"
                >
                  {deleting ? "正在删除…" : "确定删除账号"}
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => { setShowDelete(false); setDeleteConfirm(""); setDeletePassword(""); }}
                  className="hvr-link min-h-11 text-[var(--accent)] underline underline-offset-4"
                >
                  取消
                </button>
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowDelete(true)}
              className="hvr-link mt-3 min-h-11 text-base font-medium text-[var(--bad)] underline decoration-[var(--border)] underline-offset-4"
            >
              删除账号
            </button>
          )}
          {accountMsg && (
            <p role="status" className="mt-4 text-base leading-relaxed text-[var(--accent)]">
              {accountMsg}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}

// Split a kana reading into morae (拍): small ゃゅょ (and small vowels)
// share a mora with the preceding kana; っ, ん and long-vowel kana each
// count as their own mora.
function splitMorae(reading: string): string[] {
  const small = new Set([..."ゃゅょャュョぁぃぅぇぉァィゥェォ"]);
  const morae: string[] = [];
  for (const ch of reading) {
    const last = morae[morae.length - 1];
    if (small.has(ch) && last !== undefined) {
      morae[morae.length - 1] = last + ch;
    } else {
      morae.push(ch);
    }
  }
  return morae;
}

// Reading with the pitch-accent line drawn above it, one segment per
// mora from the H/L pattern, with a vertical step where pitch falls
// (or rises). 尾高型 words (drop after the last mora) get a downward
// tick at the end so they read differently from 平板型 [0].
function PitchReading({ word }: { word: NewWord }) {
  const morae = splitMorae(word.reading);
  const pattern = word.pitchPattern;
  if (morae.length === 0 || pattern.length !== morae.length) {
    return (
      <span className="jp mt-1 block text-base text-[var(--dim)]">
        {word.reading}
      </span>
    );
  }
  const segW = morae.some((m) => m.length > 1) ? 34 : 22; // px per mora; yoon morae （しゃ) need room for two glyphs
  // Textbook annotation weight: a thin mark above the kana, one
  // small step (7px against 17px kana) — kana stay the subject.
  const highY = 3;
  const lowY = 10;
  const y = (i: number) => (pattern[i] === "H" ? highY : lowY);
  const dropAfterLast =
    word.pitchAccent !== null && word.pitchAccent === morae.length;
  const width = morae.length * segW + (dropAfterLast ? 7 : 0);
  let d = `M 1 ${y(0)}`;
  for (let i = 0; i < morae.length; i++) {
    d += ` H ${(i + 1) * segW - 1}`;
    if (i + 1 < morae.length && y(i + 1) !== y(i)) d += ` V ${y(i + 1)}`;
  }
  if (dropAfterLast) d += ` H ${width - 1} V ${lowY}`;
  // The fall itself is drawn in vermilion over the ink-blue line.
  const drops: string[] = [];
  for (let i = 0; i + 1 < morae.length; i++) {
    if (pattern[i] === "H" && pattern[i + 1] === "L") {
      drops.push(`M ${(i + 1) * segW - 1} ${highY} V ${lowY}`);
    }
  }
  if (dropAfterLast) drops.push(`M ${width - 1} ${highY} V ${lowY}`);
  return (
    <span
      className="mt-1.5 block"
      role="img"
      aria-label={`读音 ${word.reading}，音调${word.pitchType} [${word.pitchAccent ?? ""}]，高低模式 ${pattern.split("").map((c) => (c === "H" ? "高" : "低")).join("")}`}
    >
      <svg
        width={width}
        height={13}
        viewBox={`0 0 ${width} 13`}
        className="block text-[var(--accent)]"
        aria-hidden
      >
        <path
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {drops.map((drop, i) => (
          <path
            key={i}
            d={drop}
            fill="none"
            stroke="var(--vermilion)"
            strokeWidth={2}
            strokeLinecap="round"
          />
        ))}
      </svg>
      <span className="jp flex text-[17px] leading-snug text-[var(--text)]" aria-hidden>
        {morae.map((mora, i) => (
          <span
            key={i}
            className="shrink-0 whitespace-nowrap text-center"
            style={{ width: segW }}
          >
            {mora}
          </span>
        ))}
      </span>
    </span>
  );
}

// ---- Kana grid: 五十音图 row/column layout ----
//
// Kana lessons lay out as a gojūon chart, not a free-flowing list: every
// row is exactly five cells, one per vowel column (a·i·u·e·o), so the
// learner sees the pattern — あ行 a i u e o, か行 ka ki ku ke ko, and so
// on. A kana's column comes from the last letter of its romaji
// (を wo sits in the o column). Sounds modern Japanese does not have
// (や行 has no yi/ye, わ行 only わ and を) leave a blank placeholder so
// the columns stay aligned. 拗音 (きゃきゅきょ…) exist only in the
// a/u/o columns, so their rows show blanks at i/e; a run of single
// a-column examples (にゃ・ひゃ・みゃ・りゃ) packs into one row instead
// of four near-empty ones. Sounds with no vowel column （ん, っ, ー)
// collect in a separate 特殊音 row after the chart. On desktop two
// chart rows sit side by side (each still five aligned columns) so the
// wide measure is used without stretching one row across the page.

const VOWEL_COLUMNS = ["a", "i", "u", "e", "o"] as const;
const SMALL_Y = /[ゃゅょャュョ]$/;

// Anything with a kana spelling and its romaji can be laid out on the
// chart: the lesson's new words, and the writing-practice list below
// them (char + reading-as-romaji), so both grids line up column for
// column, blanks included.
interface KanaLayoutItem {
  word: string;
  romaji: string;
}

function vowelColumn(word: KanaLayoutItem): number | null {
  const idx = (VOWEL_COLUMNS as readonly string[]).indexOf(
    word.romaji.slice(-1),
  );
  return idx >= 0 ? idx : null;
}

function kanaLayout<T extends KanaLayoutItem>(words: T[]): {
  // packed rows are example lists, so their empty cells stay truly
  // empty instead of showing the missing-sound placeholder dot.
  rows: { cells: (T | null)[]; packed: boolean }[];
  specials: T[];
  note: string;
} {
  const rawRows: (T | null)[][] = [];
  const specials: T[] = [];
  let current: (T | null)[] = [null, null, null, null, null];
  let lastCol = -1;
  let started = false;
  for (const w of words) {
    const col = vowelColumn(w);
    if (col === null) {
      specials.push(w);
      continue;
    }
    // A column that does not advance past the previous kana starts the
    // next gojūon row （お → か, よ → ら, …).
    if (started && col <= lastCol) {
      rawRows.push(current);
      current = [null, null, null, null, null];
      lastCol = -1;
    }
    current[col] = w;
    lastCol = col;
    started = true;
  }
  if (started) rawRows.push(current);

  const isYoon = words.some((w) => SMALL_Y.test(w.word));
  const hasBlanks = rawRows.some(
    (row) => row.some((c) => c === null) && row.some((c) => c !== null),
  );

  // Pack consecutive single-example 拗音 rows (only the a form is
  // listed, e.g. にゃ・ひゃ・みゃ・りゃ) into one row of examples;
  // blanks there would wrongly imply にゅ・にょ do not exist.
  const rows: { cells: (T | null)[]; packed: boolean }[] = [];
  let packedExamples = false;
  for (let i = 0; i < rawRows.length; ) {
    const row = rawRows[i] ?? [];
    const filled = row.filter((c): c is T => c !== null);
    const single = filled.length === 1 ? filled[0] : undefined;
    if (single && SMALL_Y.test(single.word)) {
      const examples: T[] = [single];
      let j = i + 1;
      while (j < rawRows.length) {
        const nextFilled = (rawRows[j] ?? []).filter(
          (c): c is T => c !== null,
        );
        const next = nextFilled.length === 1 ? nextFilled[0] : undefined;
        if (!next || !SMALL_Y.test(next.word)) break;
        examples.push(next);
        j += 1;
      }
      if (examples.length > 1) {
        packedExamples = true;
        for (let k = 0; k < examples.length; k += 5) {
          const chunk: (T | null)[] = [null, null, null, null, null];
          examples.slice(k, k + 5).forEach((w, n) => {
            chunk[n] = w;
          });
          rows.push({ cells: chunk, packed: true });
        }
        i = j;
        continue;
      }
    }
    rows.push({ cells: row, packed: false });
    i += 1;
  }

  const note = isYoon
    ? `拗音只有ゃ（a）・ゅ（u）・ょ（o）三列，i、e 列没有拗音，所以留空。${
        packedExamples
          ? "最后一行只列 a 列作例子，ゅ・ょ列按同一规律拼。"
          : ""
      }`
    : hasBlanks
      ? "每行按 a·i·u·e·o 五个元音列对齐；空格处是现代日语里没有的音，留空是为了看出行列规律。"
      : "每行按 a·i·u·e·o 五个元音列对齐：同一行辅音相同、元音变化；同一列元音相同、辅音变化。";
  return { rows, specials, note: rows.length > 0 ? note : "" };
}

// Vowel-column header shared by the kana chart and the writing list.
// On desktop two chart rows sit side by side, so the second block
// repeats the header; on phone only the first shows.
function VowelColumnHeader({ rowIndex }: { rowIndex: number }) {
  return (
    <div
      aria-hidden
      className={`${
        rowIndex === 0
          ? "grid"
          : rowIndex === 1
            ? "hidden lg:grid"
            : "hidden"
      } grid-cols-5 border-b border-[var(--border)] pb-1.5`}
    >
      {VOWEL_COLUMNS.map((v) => (
        <span
          key={v}
          className="text-center text-xs font-medium tracking-wide text-[var(--dim)]"
        >
          {v}
        </span>
      ))}
    </div>
  );
}

// Kana whose particle reading differs from the chart reading: the
// chart (and its audio) teaches は ha / へ he / を wo, so each cell
// notes the particle reading in small type underneath.
const PARTICLE_READINGS: Record<string, string> = {
  は: "wa",
  へ: "e",
  を: "o",
};

function KanaGrid({
  words,
  romajiVisible,
  speakingWord,
  onSpeak,
}: {
  words: NewWord[];
  romajiVisible: boolean;
  speakingWord: string | null;
  onSpeak: (word: NewWord) => void;
}) {
  const { rows, specials, note } = kanaLayout(words);

  const cellButton = (w: NewWord) => (
    <button
      key={w.word}
      type="button"
      aria-label={
        PARTICLE_READINGS[w.word]
          ? `朗读 ${w.word}（读 ${w.romaji}，作助词读 ${PARTICLE_READINGS[w.word]}）`
          : `朗读 ${w.word}`
      }
      aria-pressed={speakingWord === w.word}
      onClick={() => onSpeak(w)}
      className={`hvr-row min-h-[84px] px-0.5 py-3 text-center lg:min-h-[96px] ${
        speakingWord === w.word ? "bg-[var(--accent-soft)]" : ""
      }`}
    >
      <span
        className={`jp-serif block whitespace-nowrap leading-tight ${
          w.word.length > 1
            ? "text-[27px] sm:text-[30px] lg:text-[34px]"
            : "text-[38px] lg:text-[44px]"
        } ${speakingWord === w.word ? "text-[var(--vermilion)]" : ""}`}
      >
        {w.word}
      </span>
      <span className="mt-1 block min-h-[1.25rem] text-[13px] leading-5 text-[var(--dim)] sm:text-sm">
        {[
          w.reading && w.reading !== w.word && w.reading !== w.romaji
            ? w.reading
            : "",
          romajiVisible ? w.romaji : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
      {PARTICLE_READINGS[w.word] && (
        <span className="mt-0.5 block whitespace-nowrap text-[11px] leading-4 text-[var(--vermilion)]">
          作助词读{PARTICLE_READINGS[w.word]}
        </span>
      )}
    </button>
  );

  const blankCell = (key: string) => (
    <span
      key={key}
      aria-hidden
      className="flex min-h-[84px] flex-col items-center lg:min-h-[96px]"
    >
      <span className="pt-3 text-[38px] leading-tight text-[var(--border)] lg:text-[44px]">
        ・
      </span>
    </span>
  );

  return (
    <div className="mt-4">
      {note && (
        <p className="max-w-[36em] text-sm leading-relaxed text-[var(--dim)]">
          {note}
        </p>
      )}
      <div className="mt-3 md:max-w-[560px] lg:grid lg:max-w-none lg:grid-cols-2 lg:gap-x-16 lg:gap-y-2">
        {rows.map((row, rowIndex) => (
          <div key={rowIndex}>
            <VowelColumnHeader rowIndex={rowIndex} />
            <div className="grid grid-cols-5">
              {row.cells.map((cell, colIndex) =>
                cell ? (
                  cellButton(cell)
                ) : row.packed ? (
                  <span key={`empty-${rowIndex}-${colIndex}`} aria-hidden />
                ) : (
                  blankCell(`blank-${rowIndex}-${colIndex}`)
                ),
              )}
            </div>
          </div>
        ))}
        {specials.length > 0 && (
          <div className={rows.length > 0 ? "mt-5 lg:mt-0" : ""}>
            {rows.length > 0 && (
              <p className="border-b border-[var(--border)] pb-1.5 text-xs font-medium tracking-wide text-[var(--dim)]">
                特殊音（不占元音列）
              </p>
            )}
            <div className="grid grid-cols-5">
              {specials.map((w) => cellButton(w))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---- Writing list: same five columns as the kana chart ----
//
// The tracing list under a lesson uses the chart's layout, not a
// free-flowing wrap: on kana lessons the characters sit in their
// gojūon rows and vowel columns (missing sounds keep the same blank
// placeholder, ん/っ/ー collect in the 特殊音 row), so the writing
// grid lines up with the kana table above it. Lists with no vowel
// columns — kanji, the 拗音 lesson's component kana （き・ゃ・ゅ・ょ…),
// the all-special 促音・长音 lesson — simply run five to a row in
// list order. Either way a row is exactly five cells on the phone,
// and on desktop two rows sit side by side, each still five aligned
// columns. Tapping a character opens its tracing pad as before.

function WritingGrid({
  lesson,
  onWriting,
}: {
  lesson: Lesson;
  onWriting: (charIndex: number) => void;
}) {
  const entries = lesson.writingChars.map((c, index) => ({
    char: c.char,
    word: c.char,
    romaji: c.reading,
    index,
  }));
  type Entry = (typeof entries)[number];
  const chart =
    lesson.type === "kana" && entries.some((e) => vowelColumn(e) !== null)
      ? kanaLayout(entries)
      : null;
  const rows: { cells: (Entry | null)[]; packed: boolean }[] =
    chart?.rows ??
    Array.from({ length: Math.ceil(entries.length / 5) }, (_, r) => ({
      cells: entries.slice(r * 5, r * 5 + 5),
      packed: true,
    }));
  const specials = chart?.specials ?? [];

  const cellButton = (entry: Entry) => (
    <button
      key={entry.char}
      type="button"
      aria-label={`练习写 ${entry.char}`}
      onClick={() => onWriting(entry.index)}
      className="hvr-row hvr-glyph jp-serif flex min-h-16 items-center justify-center px-0.5 lg:min-h-20"
    >
      <span
        className={`whitespace-nowrap leading-tight ${
          entry.char.length > 1
            ? "text-[27px] sm:text-[30px] lg:text-[34px]"
            : "text-[38px] lg:text-[44px]"
        }`}
      >
        {entry.char}
      </span>
    </button>
  );

  const blankCell = (key: string) => (
    <span
      key={key}
      aria-hidden
      className="flex min-h-16 items-center justify-center lg:min-h-20"
    >
      <span className="text-[38px] leading-tight text-[var(--border)] lg:text-[44px]">
        ・
      </span>
    </span>
  );

  return (
    <div className="mt-3 md:max-w-[560px] lg:grid lg:max-w-none lg:grid-cols-2 lg:gap-x-16 lg:gap-y-2">
      {rows.map((row, rowIndex) => (
        <div key={rowIndex}>
          {chart && <VowelColumnHeader rowIndex={rowIndex} />}
          <div className="grid grid-cols-5">
            {row.cells.map((cell, colIndex) =>
              cell ? (
                cellButton(cell)
              ) : row.packed ? (
                <span key={`empty-${rowIndex}-${colIndex}`} aria-hidden />
              ) : (
                blankCell(`blank-${rowIndex}-${colIndex}`)
              ),
            )}
          </div>
        </div>
      ))}
      {specials.length > 0 && (
        <div className={rows.length > 0 ? "mt-5 lg:mt-0" : ""}>
          {rows.length > 0 && (
            <p className="border-b border-[var(--border)] pb-1.5 text-xs font-medium tracking-wide text-[var(--dim)]">
              特殊音（不占元音列）
            </p>
          )}
          <div className="grid grid-cols-5">
            {specials.map((entry) => cellButton(entry))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---- Lesson intro ----

// The lesson explanation is authored as one paragraph; it renders as
// a point list instead — one bullet per sentence, so the key points
// scan instead of arriving as a wall of text. Over-long sentences
// split once at a ；or a mid-sentence ，(outside parentheses) without
// changing the wording. A sentence starting with 预警： stays whole
// and is highlighted in vermilion.
function introPoints(
  intro: string,
): { text: string; warning: boolean }[] {
  const sentences = intro
    .split("。")
    .map((s) => s.trim())
    .filter(Boolean);
  const points: string[] = [];
  for (const sentence of sentences) {
    if (sentence.length <= 52 || sentence.startsWith("预警")) {
      points.push(sentence);
      continue;
    }
    const clauses = sentence
      .split("；")
      .map((s) => s.trim())
      .filter(Boolean);
    if (clauses.length > 1 && clauses.every((c) => c.length <= 52)) {
      points.push(...clauses);
      continue;
    }
    let depth = 0;
    let splitAt = -1;
    for (let i = 0; i < sentence.length; i++) {
      const ch = sentence[i];
      if (ch === "（") depth += 1;
      else if (ch === "）") depth -= 1;
      else if (
        ch === "，" &&
        depth === 0 &&
        i >= 12 &&
        sentence.length - i >= 12 &&
        (splitAt < 0 ||
          Math.abs(i - sentence.length / 2) <
            Math.abs(splitAt - sentence.length / 2))
      ) {
        splitAt = i;
      }
    }
    if (splitAt > 0) {
      points.push(sentence.slice(0, splitAt), sentence.slice(splitAt + 1));
    } else {
      points.push(sentence);
    }
  }
  return points.map((text) => ({
    text,
    warning: text.startsWith("预警"),
  }));
}

function LessonIntro({
  lesson,
  romajiPref,
  status,
  reviewCount,
  onBack,
  onStart,
  onSkip,
  skipPending,
  onWriting,
}: {
  lesson: Lesson | null;
  romajiPref: "auto" | "always" | "never";
  status: "completed" | "skipped" | undefined;
  reviewCount: number;
  onBack: () => void;
  onStart: () => void;
  onSkip: () => void;
  skipPending: boolean;
  onWriting: (charIndex: number) => void;
}) {
  const [speakingWord, setSpeakingWord] = useState<string | null>(null);
  // Romaji on the lesson page defaults to shown: this is where new
  // kana/words are learned, so hiding the reading by default forces
  // guessing before teaching. The toggle is for self-testing; the
  // lesson's romaji_level (fade/none) scaffolding applies to
  // exercises/review, not to this teaching page.
  const [showRomaji, setShowRomaji] = useState(true);
  if (!lesson) {
    return (
      <main className="px-4 py-16 text-center text-[var(--dim)]">
        找不到这一课。
        <div className="mt-4">
          <button type="button" onClick={onBack} className="btn-block hvr-primary rounded-[4px] min-h-11 bg-[var(--accent)] px-6 py-2.5 text-[var(--on-accent)]">
            回首页
          </button>
        </div>
      </main>
    );
  }
  const isKana = lesson.type === "kana";
  // Settings preference: "never" hides romaji here too (the learner
  // explicitly asked for no crutch anywhere); "always" pins it shown;
  // "auto" defaults to shown with a hide toggle for self-testing.
  const romajiVisible =
    romajiPref === "always"
      ? true
      : romajiPref === "never"
        ? false
        : showRomaji;
  const speakWord = (w: NewWord) => {
    setSpeakingWord(w.word);
    void speakJa(w.word).finally(() =>
      setSpeakingWord((current) => (current === w.word ? null : current)),
    );
  };
  return (
    <main className="view-in relative mx-auto w-full max-w-xl px-6 pb-6 md:max-w-3xl md:px-10 lg:max-w-6xl lg:px-12">
      <StickyBackBar label="首页" onBack={onBack} />

      {/* Magazine-spread header: Mincho title */}
      <header className="mt-1.5">
        <h1 className={LESSON_TITLE_CLASS}>
          {lesson.title}
        </h1>
        {status && (
          <p
            className={`mt-2 text-[15px] font-medium ${
              status === "completed"
                ? "text-[var(--good)]"
                : "text-[var(--dim)]"
            }`}
          >
            {status === "completed" ? "✓ 已完成，可以再练一遍" : "已跳过，补学这一课"}
          </p>
        )}
      </header>

      {lesson.canDo && (
        <p className="mt-7 flex max-w-[38em] items-start gap-2.5 border-t-2 border-[var(--text)] pt-5 text-[17px] leading-relaxed lg:mt-9 lg:text-lg">
          <span aria-hidden className="mt-[9px] h-2 w-2 shrink-0 bg-[var(--vermilion)]" />
          <span>
            <span className="font-semibold">本课目标</span>
            <span className="mt-0.5 block">{lesson.canDo}</span>
          </span>
        </p>
      )}

      {lesson.intro && (
        <section aria-label="本课讲解" className="mt-10">
          <h2 className="text-lg font-semibold">本课讲解</h2>
          <ul className="mt-4 max-w-[36em] space-y-3 lg:max-w-[38em]">
            {introPoints(lesson.intro).map((point, i) => (
              <li
                key={i}
                className="flex items-start gap-3 text-base leading-[1.85] lg:text-[17px]"
              >
                <span
                  aria-hidden
                  className={
                    point.warning
                      ? "mt-[10px] h-2 w-2 shrink-0 bg-[var(--vermilion)] lg:mt-[11px]"
                      : "mt-[13px] h-[2px] w-3 shrink-0 bg-[var(--vermilion)] lg:mt-[14px]"
                  }
                />
                <span>
                  {point.warning ? (
                    <>
                      <span className="font-semibold text-[var(--vermilion)]">
                        预警：
                      </span>
                      {point.text.replace(/^预警：/, "")}
                    </>
                  ) : (
                    point.text
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {lesson.dialogue.length > 0 && (
        <section aria-label="场景对话" className="mt-12 border-t border-[var(--border)] pt-7">
          <h2 className="flex items-baseline justify-between gap-3 text-lg font-semibold">
            场景对话
            <span className="text-sm font-normal text-[var(--dim)]">逐句点朗读听</span>
          </h2>
          <div className="mt-6 space-y-7">
            {lesson.dialogue.map((line, i) => (
              <div
                key={i}
                className={`flex max-w-[40em] items-start gap-4 ${line.speaker === "B" ? "ml-9 lg:ml-16" : ""}`}
              >
                <span
                  aria-hidden
                  className={`w-5 shrink-0 pt-1.5 text-sm font-bold ${
                    line.speaker === "B"
                      ? "text-[var(--dim)]"
                      : "text-[var(--accent)]"
                  }`}
                >
                  {line.speaker || "A"}
                </span>
                <div className="min-w-0">
                  <p className="jp-serif text-[21px] leading-relaxed lg:text-2xl">{line.ja}</p>
                  {line.reading && line.reading !== line.ja && (
                    <p className="jp mt-0.5 text-sm text-[var(--dim)]">{line.reading}</p>
                  )}
                  {line.zh && (
                    <p className="mt-0.5 text-sm text-[var(--dim)]">{line.zh}</p>
                  )}
                  <SpeakButton text={line.ja} />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {lesson.newWords.length > 0 && (
        <section
          aria-label={isKana ? "本课假名" : "新词"}
          className="mt-12 border-t border-[var(--border)] pt-7"
        >
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-lg font-semibold">
              {isKana ? "本课假名" : "新词"}
              <span className="ml-3 text-sm font-normal text-[var(--dim)]">
                点一下听发音
              </span>
            </h2>
            {romajiPref === "auto" && (
              <button
                type="button"
                aria-pressed={showRomaji}
                onClick={() => setShowRomaji((v) => !v)}
                className="hvr-link min-h-11 shrink-0 text-[15px] font-medium text-[var(--accent)] underline underline-offset-4"
              >
                {showRomaji ? "隐藏罗马音" : "显示罗马音"}
              </button>
            )}
          </div>
          {lesson.newWords.some((w) => w.pitchPattern) && (
            <p className="mt-2 max-w-[34em] text-sm leading-relaxed text-[var(--dim)]">
              读音上方的高低线表示音调：线在上读高、线在下读低，下降的位置不同，词义可能不同（如箸「はし」高→低，橋「はし」低→高）。方括号里的数字是下降位置，[0]
              表示不下降。
            </p>
          )}
          {isKana ? (
            <KanaGrid
              words={lesson.newWords}
              romajiVisible={romajiVisible}
              speakingWord={speakingWord}
              onSpeak={speakWord}
            />
          ) : (
            <div className="mt-2 lg:grid lg:grid-cols-2 lg:gap-x-16">
              {lesson.newWords.map((w) => (
                <button
                  key={w.word}
                  type="button"
                  aria-label={`朗读 ${w.word}`}
                  aria-pressed={speakingWord === w.word}
                  onClick={() => speakWord(w)}
                  className={`hvr-row flex w-full items-start gap-5 border-b border-[var(--border)] px-1 py-5 text-left ${
                    speakingWord === w.word ? "bg-[var(--accent-soft)]" : ""
                  }`}
                >
                  <span
                    className={`jp-serif max-w-[46%] shrink-0 text-[32px] leading-tight ${
                      speakingWord === w.word ? "text-[var(--vermilion)]" : ""
                    }`}
                  >
                    {w.word}
                  </span>
                  <span className="min-w-0 flex-1">
                    {w.pitchPattern && w.reading ? (
                      <>
                        <PitchReading word={w} />
                        <span className="mt-1 block text-sm text-[var(--dim)]">
                          {romajiVisible && w.romaji}
                          {w.pitchType && w.pitchAccent !== null && (
                            <span
                              className={`${romajiVisible && w.romaji ? "ml-2" : ""} font-medium text-[var(--accent)]`}
                            >
                              {w.pitchType} [{w.pitchAccent}]
                            </span>
                          )}
                          {w.readingType && (
                            <span className="ml-2 text-xs">{w.readingType}</span>
                          )}
                        </span>
                      </>
                    ) : (
                      <span className="mt-1 block text-sm text-[var(--dim)]">
                        {[
                          w.reading && w.reading !== w.word && w.reading !== w.romaji
                            ? w.reading
                            : "",
                          romajiVisible ? w.romaji : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        {w.readingType && (
                          <span className="ml-2 text-xs">{w.readingType}</span>
                        )}
                      </span>
                    )}
                    {w.meaningZh && (
                      <span className="mt-1 block text-base">{w.meaningZh}</span>
                    )}
                    {w.warningZh && (
                      <span className="mt-1.5 block text-sm leading-relaxed text-[var(--vermilion)]">
                        ※ 注意：{w.warningZh}
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {lesson.practiceWords.length > 0 && (
        <section aria-label="拼读练习词" className="mt-12 border-t border-[var(--border)] pt-7">
          <h2 className="text-lg font-semibold">
            拼读练习词
            <span className="ml-3 text-sm font-normal text-[var(--dim)]">
              本课会练到，先拼读熟悉
            </span>
          </h2>
          <div className="mt-5 flex flex-wrap gap-x-8 gap-y-5">
            {lesson.practiceWords.map((w) => (
              <button
                key={w.word}
                type="button"
                aria-label={`朗读 ${w.word}`}
                onClick={() => void speakJa(w.word)}
                className="hvr-row min-h-11 px-2 py-1 text-left"
              >
                <span className="jp-serif block text-[22px] leading-tight">{w.word}</span>
                <span className="mt-0.5 block text-[13px] text-[var(--dim)]">
                  {[romajiVisible ? w.reading : "", w.zh].filter(Boolean).join(" · ")}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {lesson.grammar && (
        <section aria-label="语法" className="mt-12 border-t border-[var(--border)] pt-7">
          <h2 className="text-lg font-semibold">语法</h2>
          <p className="jp-serif mt-4 text-[28px] font-medium leading-snug lg:text-[34px]">
            {lesson.grammar.pattern}
          </p>
          <p className="mt-3 max-w-[36em] text-base leading-[1.9] lg:text-[17px]">
            {lesson.grammar.explanationZh}
          </p>
          {lesson.grammar.examples.length > 0 && (
            <ul className="mt-5 lg:grid lg:grid-cols-2 lg:gap-x-16">
              {lesson.grammar.examples.map((ex) => (
                <li
                  key={ex.ja}
                  className="flex items-start justify-between gap-3 border-t border-[var(--border)] py-4"
                >
                  <span className="min-w-0">
                    <span className="jp-serif block text-[19px] leading-relaxed">
                      {ex.ja}
                    </span>
                    {ex.reading && ex.reading !== ex.ja && (
                      <span className="jp block text-sm text-[var(--dim)]">
                        {ex.reading}
                      </span>
                    )}
                    <span className="mt-0.5 block text-sm text-[var(--dim)]">
                      {ex.zh}
                    </span>
                  </span>
                  <SpeakButton text={ex.ja} />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {lesson.writingChars.length > 0 && (
        <section aria-label="写字练习" className="mt-12 border-t border-[var(--border)] pt-7">
          <h2 className="text-lg font-semibold">
            写字练习
            <span className="ml-3 text-sm font-normal text-[var(--dim)]">
              点一个字看笔顺、描红
            </span>
          </h2>
          <WritingGrid lesson={lesson} onWriting={onWriting} />
        </section>
      )}

      <div className="sticky bottom-0 -mx-6 mt-12 border-t border-[var(--border)] bg-[var(--bg)] px-6 pb-safe pt-3 md:-mx-10 md:px-10 lg:-mx-12 lg:px-12">
        <div className="lg:flex lg:items-center lg:justify-center lg:gap-8">
        <button
          type="button"
          onClick={onStart}
          className="btn-block hvr-primary rounded-[4px] min-h-14 w-full bg-[var(--accent)] py-4 text-lg font-medium text-[var(--on-accent)] lg:w-[440px]"
        >
          开始练习（{lessonQuestionCount(lesson) + reviewCount} 题
          {reviewCount > 0 && `，含复习 ${reviewCount} 题`}）
        </button>
        {status !== "completed" ? (
          <button
            type="button"
            onClick={onSkip}
            disabled={skipPending}
            className="hvr-link mt-1 min-h-11 w-full py-2.5 text-[15px] font-medium text-[var(--accent)] underline underline-offset-4 disabled:opacity-50 lg:mt-0 lg:w-auto"
          >
            我已经会了，跳过这一课
          </button>
        ) : (
          <p className="mt-2 text-center text-sm text-[var(--dim)] lg:mt-0 lg:text-left">
            已完成 · 重刷不计经验，只更新复习进度
          </p>
        )}
        </div>
      </div>
    </main>
  );
}

// ---- Writing practice (free practice from the lesson's writing list) ----

function WritingPractice({
  lesson,
  charIndex,
  soundEnabled,
  writingTotal,
  onRecordWriting,
  onBack,
  onNavigate,
}: {
  lesson: Lesson | null;
  charIndex: number;
  soundEnabled: boolean;
  writingTotal: number;
  onRecordWriting: () => Promise<WritingResult>;
  onBack: () => void;
  onNavigate: (charIndex: number) => void;
}) {
  const [result, setResult] = useState<string>("");
  const [unlockNote, setUnlockNote] = useState<string>("");
  const [localTotal, setLocalTotal] = useState<number | null>(null);
  // One count per finished pad; clearing the pad re-arms it so writing
  // the same character again counts as another practice.
  const recordedRef = useRef(false);
  if (!lesson || lesson.writingChars.length === 0) {
    return (
      <main className="px-4 py-16 text-center text-[var(--dim)]">
        这一课没有写字清单。
        <div className="mt-4">
          <button type="button" onClick={onBack} className="btn-block hvr-primary rounded-[4px] min-h-11 bg-[var(--accent)] px-6 py-2.5 text-[var(--on-accent)]">
            返回课程
          </button>
        </div>
      </main>
    );
  }
  const index = Math.min(Math.max(0, charIndex), lesson.writingChars.length - 1);
  const current = lesson.writingChars[index];
  if (!current) return null;

  return (
    <main className="view-in mx-auto w-full max-w-xl px-6 pb-10 md:max-w-3xl md:px-10 lg:max-w-5xl lg:px-12">
      <StickyBackBar
        label="课程"
        onBack={onBack}
        right={
          <span className="text-sm tabular-nums text-[var(--dim)]">
            写字练习 {index + 1}/{lesson.writingChars.length}
          </span>
        }
      />

      <div className="lg:mt-4 lg:grid lg:grid-cols-2 lg:items-center lg:gap-x-16">
      <div className="mt-3 text-center lg:mt-0">
        <span className="jp-serif block text-[88px] leading-none lg:text-[160px]">{current.char}</span>
        <span className="mt-3 flex items-center justify-center gap-3">
          {current.reading && (
            <span className="jp text-xl text-[var(--dim)]">{current.reading}</span>
          )}
          {current.meaningZh && (
            <span className="text-base text-[var(--dim)]">{current.meaningZh}</span>
          )}
          <SpeakButton text={current.char} />
        </span>
      </div>

      <div>
      <div className="mt-7 lg:mt-0" key={current.char}>
        <WritingPad
          char={current.char}
          onClear={() => {
            recordedRef.current = false;
            setResult("");
          }}
          onDone={(coverage) => {
            setResult(
              coverage === null
                ? "写完了。和字形比一比，笔顺对不对？"
                : `笔画覆盖率 ${Math.round(coverage * 100)}%${coverage >= 0.5 ? "，写得不错。" : "，对着字形再描一遍会更好。"}`,
            );
            if (soundEnabled && coverage !== null && coverage >= 0.5) {
              playCorrect(0);
            }
            if (!recordedRef.current) {
              recordedRef.current = true;
              void onRecordWriting()
                .then((saved) => {
                  setLocalTotal(saved.writingPracticeTotal);
                  const texts = saved.newAchievements
                    .map((p) => {
                      const def = achievementDef(p.id);
                      return def ? promotionText(def, p) : null;
                    })
                    .filter((t) => t !== null);
                  if (texts.length > 0) {
                    setUnlockNote(`段位晋升：${texts.join("、")}`);
                    if (soundEnabled) playUnlock();
                  }
                })
                .catch(() => {
                  recordedRef.current = false;
                });
            }
          }}
        />
      </div>
      {result && (
        <p role="status" className="mt-4 text-center text-base text-[var(--accent)]">
          {result}
        </p>
      )}
      <p className="mt-2 text-center text-sm text-[var(--dim)]">
        累计写字练习 {localTotal ?? writingTotal} 个
        {(localTotal ?? writingTotal) < 20 &&
          `，练满 20 个解锁成就「書道・しょどう」· 青铜`}
      </p>
      {unlockNote && (
        <p
          role="status"
          className="unlock-in mx-auto mt-4 max-w-sm border-y-2 border-[var(--vermilion)] py-2.5 text-center text-base font-semibold text-[var(--good)]"
        >
          {unlockNote}
        </p>
      )}

      </div>
      </div>
      <div className="mt-8 flex items-center justify-between gap-3 border-t border-[var(--border)] pt-4 pb-safe lg:mt-12">
        <button
          type="button"
          disabled={index === 0}
          onClick={() => {
            setResult("");
            recordedRef.current = false;
            onNavigate(index - 1);
          }}
          className="hvr-link min-h-11 px-2 py-3 text-base font-medium text-[var(--accent)] underline underline-offset-4 disabled:opacity-40 disabled:no-underline"
        >
          上一个字
        </button>
        <button
          type="button"
          disabled={index + 1 >= lesson.writingChars.length}
          onClick={() => {
            setResult("");
            recordedRef.current = false;
            onNavigate(index + 1);
          }}
          className="btn-block hvr-primary rounded-[4px] min-h-12 bg-[var(--accent)] px-8 py-3.5 text-base font-medium text-[var(--on-accent)] disabled:opacity-40"
        >
          下一个字
        </button>
      </div>
    </main>
  );
}

// ---- Lesson session host ----

function LessonSession({
  lesson,
  items,
  saving,
  soundEnabled,
  xpEnabled,
  initialCombo,
  onExit,
  onFinish,
}: {
  lesson: Lesson | null;
  items: SessionItem[];
  saving: boolean;
  soundEnabled: boolean;
  xpEnabled: boolean;
  initialCombo: number;
  onExit: () => void;
  onFinish: (result: SessionResult) => void;
}) {
  if (!lesson) return null;
  if (saving) {
    return <p className="px-4 py-20 text-center text-[var(--dim)]">正在保存进度…</p>;
  }
  return (
    <Session
      items={items}
      title={lesson.title}
      mode="lesson"
      soundEnabled={soundEnabled}
      xpEnabled={xpEnabled}
      initialCombo={initialCombo}
      onExit={onExit}
      onFinish={onFinish}
    />
  );
}

// ---- Result ----

function ResultView({
  lesson,
  kind = lesson ? "lesson" : "review",
  unitTitle: unitTitleProp,
  result,
  saved,
  soundEnabled,
  remainingMistakes,
  onHome,
  onNext,
  hasNext,
  onUnitTest,
}: {
  lesson: Lesson | null;
  kind?: "lesson" | "review" | "daily" | "unit";
  unitTitle?: string;
  result: SessionResult;
  saved: CompleteResult | ReviewResult | SrsResult;
  soundEnabled: boolean;
  remainingMistakes?: number;
  onHome: () => void;
  onNext: () => void;
  hasNext: boolean;
  onUnitTest?: (unitId: string) => void;
}) {
  const score = result.firstTryCorrect + result.retryCorrect;
  const ratio = result.total > 0 ? result.firstTryCorrect / result.total : 0;
  const perfect = saved.perfect;
  const encouragement = perfect
    ? kind === "lesson"
      ? "全对！这一课拿捏得死死的，すごい！"
      : kind === "unit"
        ? "单元小测全对，这个单元拿捏得死死的，すごい！"
        : kind === "daily"
          ? "今日复习全对，旧知识都还牢牢记着，すごい！"
          : "错题全部一次答对，清得干干净净！"
    : ratio >= 0.9
      ? "几乎全对，掌握得很扎实。"
      : ratio >= 0.7
        ? "学得不错，答错的已经提前安排复习，近期会再见。"
        : ratio >= 0.4
          ? "开头总是难一点的，答错的回炉过一遍就熟了。"
          : "没关系，答错的都记下了，复习一轮就会好很多。";
  const unitTitle =
    unitTitleProp ??
    (saved.unitId
      ? UNITS.find((u) => u.id === saved.unitId)?.title
      : undefined);
  const resultTitle =
    kind === "lesson"
      ? "本课完成"
      : kind === "unit"
        ? "单元小测完成"
        : kind === "daily"
          ? "今日复习完成"
          : "复习完成";
  // After a unit's last lesson, offer its mixed quiz right away.
  const lessonUnit = lesson
    ? UNITS.find((u) => u.lessons.some((l) => l.id === lesson.id))
    : undefined;
  const isLastOfUnit =
    lesson !== null &&
    lessonUnit !== undefined &&
    lessonUnit.lessons[lessonUnit.lessons.length - 1]?.id === lesson.id;
  const mastery = kind === "unit" ? saved.unitKnowledge : saved.knowledge;
  const promotions = saved.newAchievements
    .map((p) => {
      const def = achievementDef(p.id);
      return def ? { def, promotion: p } : null;
    })
    .filter((x) => x !== null);
  const breakdownRows: Array<{ label: string; xp: number }> = [
    { label: lesson ? "答题经验" : "复习经验", xp: saved.xpBreakdown.answerXp },
    { label: `连对加成（最高 ${saved.maxCombo} 连对）`, xp: saved.xpBreakdown.comboBonusXp },
    { label: "首次完成奖励", xp: saved.xpBreakdown.firstCompletionXp },
    { label: lesson ? "全对奖励" : "全清奖励", xp: saved.xpBreakdown.perfectXp },
  ].filter((row) => row.xp > 0);
  // Replaying a completed lesson earns no XP (server-enforced);
  // say so plainly instead of showing an empty ledger.
  const repeatCompletion = kind === "lesson" && saved.repeatCompletion;

  // One celebratory sound, highest priority wins — never a pile-up.
  const celebratedRef = useRef(false);
  useEffect(() => {
    if (!soundEnabled || celebratedRef.current) return;
    celebratedRef.current = true;
    const t = window.setTimeout(() => {
      if (saved.leveledUp || saved.newlyCompletedUnit) playLevelUp();
      else if (perfect) playPerfect();
      else if (promotions.length > 0 || saved.dailyGoalJustReached) playUnlock();
    }, 250);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [soundEnabled]);

  return (
    <main className="view-in mx-auto w-full max-w-xl px-6 pb-10 md:max-w-3xl md:px-10 lg:max-w-4xl lg:px-12">
      <section className="pt-8 text-center lg:pt-12" aria-label="本课结果">
        {perfect ? (
          <div
            className="stamp-in jp-serif mx-auto flex h-[124px] w-[124px] items-center justify-center rounded-full bg-[var(--seal)] text-[42px] font-bold tracking-[0.18em] text-white lg:h-[152px] lg:w-[152px] lg:text-[52px]"
            style={{
              boxShadow:
                "inset 0 0 0 3px var(--seal), inset 0 0 0 7px color-mix(in srgb, white 65%, transparent)",
            }}
            role="img"
            aria-label="全对印章"
          >
            全对
          </div>
        ) : (
          <div
            className="stamp-in mx-auto flex h-[88px] w-[88px] items-center justify-center rounded-full bg-[var(--seal)] text-white lg:h-[112px] lg:w-[112px]"
            style={{
              boxShadow:
                "inset 0 0 0 3px var(--seal), inset 0 0 0 6px color-mix(in srgb, white 65%, transparent)",
            }}
            role="img"
            aria-label="完成印章"
          >
            <svg width="44" height="44" viewBox="0 0 24 24" fill="none" aria-hidden>
              <path d="M4 12.5l5 5L20 6.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
        )}
        <h1 className="mt-7 text-[28px] font-semibold leading-tight lg:text-[36px]">
          {resultTitle}
        </h1>
        {lesson && (
          <p className="zh-serif mt-1.5 text-lg text-[var(--dim)]">{lesson.title}</p>
        )}
        {!lesson && unitTitle && kind === "unit" && (
          <p className="zh-serif mt-1.5 text-lg text-[var(--dim)]">{unitTitle}</p>
        )}
        {lesson?.canDo && (
          <p className="mx-auto mt-3 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
            本课目标：{lesson.canDo}
          </p>
        )}
        <p className="mx-auto mt-4 max-w-sm text-base leading-relaxed">
          {encouragement}
        </p>

        {/* Three numbers, divided by hairlines, no boxes */}
        <div className="mx-auto mt-10 grid max-w-md grid-cols-3 lg:max-w-xl">
          <div className="px-2">
            <p className="zh-serif text-[34px] font-semibold leading-none text-[var(--good)] lg:text-[44px]">
              {score}
              <span className="text-xl text-[var(--dim)]">/{result.total}</span>
            </p>
            <span aria-hidden className="mx-auto mt-2.5 block h-1 w-10 bg-[var(--block-green)]" /><p className="mt-2 text-sm text-[var(--dim)]">答对</p>
          </div>
          <div className="border-x border-[var(--border)] px-2">
            <p className="zh-serif text-[34px] font-semibold leading-none text-[var(--accent)] lg:text-[44px]">
              +{saved.xpEarned}
            </p>
            <span aria-hidden className="mx-auto mt-2.5 block h-1 w-10 bg-[var(--block-yellow)]" /><p className="mt-2 text-sm text-[var(--dim)]">经验值</p>
          </div>
          <div className="px-2">
            <p className="zh-serif flex items-center justify-center gap-1.5 text-[34px] font-semibold leading-none lg:text-[44px]">
              <FlameIcon size={22} lit={saved.streak > 0} />
              {saved.streak}
              <span className="text-xl font-normal text-[var(--dim)]">天</span>
            </p>
            <span aria-hidden className="mx-auto mt-2.5 block h-1 w-10 bg-[var(--block-blue)]" /><p className="mt-2 text-sm text-[var(--dim)]">连续学习</p>
          </div>
        </div>

        {/* XP breakdown as ledger rows */}
        <div className="mx-auto mt-10 max-w-md text-left lg:max-w-xl">
          <h2 className="text-base font-semibold">经验构成</h2>
          {repeatCompletion && (
            <p className="mt-2 text-base leading-relaxed">
              重刷不计经验
              <span className="block text-sm text-[var(--dim)]">
                这一课已经完成过，重刷只练手感、更新复习进度；经验只在首次完成时给。想赚经验，去学新课或做今日复习。
              </span>
            </p>
          )}
          <dl className="mt-3 border-t border-[var(--border)]">
            {breakdownRows.map((row) => (
              <div
                key={row.label}
                className="flex items-baseline justify-between gap-3 border-b border-[var(--border)] py-2.5"
              >
                <dt className="text-base">{row.label}</dt>
                <dd className="zh-serif text-lg font-medium">+{row.xp}</dd>
              </div>
            ))}
            <div className="flex items-baseline justify-between gap-3 border-b-2 border-[var(--text)] py-3">
              <dt className="text-base font-semibold">本轮合计</dt>
              <dd className="zh-serif text-xl font-bold text-[var(--accent)]">
                +{saved.xpEarned} 经验
              </dd>
            </div>
          </dl>
          <p className="mt-3 text-sm text-[var(--dim)]">
            今日已得 {saved.dailyXp}/{saved.dailyGoalXp} 经验
            {saved.dailyXp >= saved.dailyGoalXp
              ? "，每日目标达成。"
              : `，还差 ${saved.dailyGoalXp - saved.dailyXp} 达成今日目标。`}
          </p>
        </div>

        {mastery && mastery.total > 0 && (kind !== "lesson" || mastery.due > 0) && (
          <p className="mx-auto mt-8 max-w-md text-base leading-relaxed lg:max-w-xl">
            {kind === "unit"
              ? `本单元 ${mastery.total} 个知识点：已掌握 ${mastery.mastered} · 学习中 ${mastery.learning} · 待复习 ${mastery.due}`
              : kind === "daily"
                ? `全部 ${mastery.total} 个知识点：已掌握 ${mastery.mastered} · 学习中 ${mastery.learning} · 待复习 ${mastery.due}`
                : `今日还有 ${mastery.due} 个知识点到期复习，首页「今日复习」里等你。`}
          </p>
        )}

        {saved.leveledUp && (
          <div className="feedback-in mx-auto mt-10 max-w-md lg:max-w-xl">
            <p className="level-pop zh-serif text-[56px] font-semibold leading-none text-[var(--accent)]">
              Lv.{saved.level}
            </p>
            <p className="mt-2 text-lg font-semibold">
              升级了！
              <span className="mt-0.5 block text-sm font-normal text-[var(--dim)]">
                继续保持这个节奏。
              </span>
            </p>
          </div>
        )}

        {saved.newlyCompletedUnit && unitTitle && (
          <p className="unlock-in mx-auto mt-10 max-w-md text-xl font-semibold text-[var(--vermilion)] lg:max-w-xl">
            单元完成：{unitTitle}
            <span className="mt-1 block text-sm font-normal text-[var(--dim)]">
              整个单元都学完了，地图上已经盖好完成章。
            </span>
          </p>
        )}

        {saved.dailyGoalJustReached && (
          <p className="unlock-in mx-auto mt-8 max-w-md text-base font-semibold text-[var(--good)] lg:max-w-xl">
            今日目标达成（{saved.dailyXp}/{saved.dailyGoalXp} 经验），その調子！
          </p>
        )}

        {promotions.length > 0 && (
          <div className="mx-auto mt-10 max-w-md text-left lg:max-w-xl">
            <h2 className="text-base font-semibold text-[var(--good)]">段位晋升</h2>
            <ul className="mt-2 border-t border-[var(--border)]">
              {promotions.map(({ def, promotion }, i) => (
                <li
                  key={def.id}
                  className="unlock-in flex items-center gap-4 border-b border-[var(--border)] py-4"
                  style={{ animationDelay: `${i * 0.12}s` }}
                >
                  <span className="stamp-in inline-flex">
                    <AchievementMedallion def={def} rank={promotion.rank} size={52} />
                  </span>
                  <span>
                    <span className="block text-base font-semibold">
                      <PromotionText def={def} p={promotion} />
                    </span>
                    <span className="block text-sm text-[var(--dim)]">{def.condition}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {remainingMistakes !== undefined && (
          <p className="mt-8 text-base text-[var(--dim)]">
            错题本还剩 {remainingMistakes} 题
          </p>
        )}
      </section>

      {result.wrongItems.length > 0 && (
        <section aria-label="本轮错题" className="mx-auto mt-12 max-w-md lg:max-w-xl">
          <h2 className="text-base font-semibold">
            本轮错题
            <span className="ml-3 text-sm font-normal text-[var(--dim)]">
              已收进错题本
            </span>
          </h2>
          <ul className="mt-3 border-t border-[var(--border)]">
            {result.wrongItems.map((item) => (
              <li key={item.key} className="border-b border-[var(--border)] py-4">
                <p className="text-sm text-[var(--dim)]">
                  {typeof item.raw.prompt_zh === "string"
                    ? item.raw.prompt_zh
                    : "错题"}
                </p>
                {item.exercise.explanation && (
                  <p className="mt-1 text-base leading-relaxed">
                    {item.exercise.explanation}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="mx-auto mt-12 max-w-md pb-safe">
        {isLastOfUnit && lessonUnit && onUnitTest && (
          <button
            type="button"
            onClick={() => onUnitTest(lessonUnit.id)}
            className="btn-block hvr-primary rounded-[4px] mb-3 min-h-14 w-full bg-[var(--accent)] py-4 text-lg font-medium text-[var(--on-accent)]"
          >
            单元小测：抽查{lessonUnit.title}
          </button>
        )}
        {hasNext && (
          <button
            type="button"
            onClick={onNext}
            className={
              isLastOfUnit && onUnitTest
                ? "hvr-link min-h-11 w-full py-3 text-base font-medium text-[var(--accent)] underline underline-offset-4"
                : "btn-block hvr-primary rounded-[4px] min-h-14 w-full bg-[var(--accent)] py-4 text-lg font-medium text-[var(--on-accent)]"
            }
          >
            下一课
          </button>
        )}
        <button
          type="button"
          onClick={onHome}
          className={
            hasNext || (isLastOfUnit && onUnitTest)
              ? "hvr-link mt-1 min-h-11 w-full py-3 text-base font-medium text-[var(--accent)] underline underline-offset-4"
              : "btn-block hvr-primary rounded-[4px] min-h-14 w-full bg-[var(--accent)] py-4 text-lg font-medium text-[var(--on-accent)]"
          }
        >
          回首页
        </button>
      </div>
    </main>
  );
}
