// Spaced repetition (SRS) — client side.
//
// Knowledge points are derived from the course content: every kana,
// every new word and every grammar pattern of a lesson is one point.
// The server stores only the schedule (stage / due date / counts);
// this module owns the catalog, maps authored exercises to the points
// they test, generates review questions for a point from its own data
// (reusing the existing exercise types), and picks which points are
// due for today's review, lesson interleaving and unit quizzes.
//
// Scheduling rules live server-side (server/src/actions.ts): correct
// climbs the 1/3/7/14/30/60-day ladder, wrong drops two rungs and is
// due today. Points enter the queue only when their lesson is
// completed — skipped lessons contribute nothing until made up.
//
// Randomization (2027-01-01, anti-memorization): review question
// types and distractors are re-rolled every round (per-session salt
// from the caller, hashed per point so a round mixes types), word
// distractors come from the whole learned pool, kana distractors
// prefer look-alikes and same-row/column kana, verb conjugation
// questions are generated procedurally from the learned verb pool
// (only forms already taught), and kana lessons add generated
// coverage drills so every new kana is tested at least once.
// Sentence-level questions stay authored.

import {
  UNITS,
  ALL_LESSONS,
  shuffled,
  type Lesson,
  type RawExercise,
} from "./content";
import { FEATURES, SITE } from "./site-config";

export type KpKind = "kana" | "word" | "grammar";

export interface KnowledgePoint {
  id: string;
  lessonId: string;
  unitId: string;
  lessonIndex: number;
  kind: KpKind;
  label: string; // kana / word / grammar pattern
  reading: string;
  romaji: string;
  meaningZh: string;
  // Course warning text; verb points carry their class here
  // （五段动词/一段动词/不规则动词）, which conjugation generation reads.
  warningZh: string;
}

// Schedule row as returned by getState.
export interface KpSchedule {
  kpId: string;
  lessonId: string;
  kind: KpKind;
  stage: number;
  intervalDays: number;
  dueDate: string;
  correctCount: number;
  wrongCount: number;
}

function buildCatalog(): KnowledgePoint[] {
  const points: KnowledgePoint[] = [];
  const seen = new Set<string>();
  let lessonIndex = -1;
  for (const unit of UNITS) {
    for (const lesson of unit.lessons) {
      lessonIndex++;
      const kind: KpKind = lesson.type === "kana" ? "kana" : "word";
      for (const word of lesson.newWords) {
        const id = `${kind}:${word.word}`;
        // A point belongs to the first lesson that teaches it
        // （ん and ー recur in later kana lessons).
        if (seen.has(id)) continue;
        seen.add(id);
        points.push({
          id,
          lessonId: lesson.id,
          unitId: unit.id,
          lessonIndex,
          kind,
          label: word.word,
          reading: word.reading,
          romaji: word.romaji,
          meaningZh: word.meaningZh,
          warningZh: word.warningZh,
        });
      }
      if (lesson.grammar?.pattern) {
        const id = `grammar:${lesson.id}`;
        if (!seen.has(id)) {
          seen.add(id);
          points.push({
            id,
            lessonId: lesson.id,
            unitId: unit.id,
            lessonIndex,
            kind: "grammar",
            label: lesson.grammar.pattern,
            reading: "",
            romaji: "",
            meaningZh: lesson.grammar.explanationZh,
            warningZh: "",
          });
        }
      }
    }
  }
  return points;
}

export const KNOWLEDGE_POINTS: KnowledgePoint[] = buildCatalog();
export const KP_BY_ID = new Map(KNOWLEDGE_POINTS.map((kp) => [kp.id, kp]));
const KP_BY_LABEL = new Map<string, KnowledgePoint>();
for (const kp of KNOWLEDGE_POINTS) {
  if (kp.kind !== "grammar" && !KP_BY_LABEL.has(kp.label)) {
    KP_BY_LABEL.set(kp.label, kp);
  }
}
export const KPS_BY_LESSON = new Map<string, KnowledgePoint[]>();
for (const kp of KNOWLEDGE_POINTS) {
  const list = KPS_BY_LESSON.get(kp.lessonId) ?? [];
  list.push(kp);
  KPS_BY_LESSON.set(kp.lessonId, list);
}

// Catalog in the shape the server expects for seeding schedules.
export const KP_CATALOG = KNOWLEDGE_POINTS.map((kp) => ({
  kpId: kp.id,
  lessonId: kp.lessonId,
  kind: kp.kind,
  label: kp.label,
  lessonIndex: kp.lessonIndex,
}));

// Content hash of the catalog: /api/state only needs the full catalog
// when it changed since this browser last synced it (it is ~70KB of
// upload on every entry otherwise).
export const KP_CATALOG_HASH = (() => {
  const s = JSON.stringify(KP_CATALOG);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return `${KP_CATALOG.length}:${h.toString(36)}`;
})();

export function lessonIndexOf(lessonId: string): number {
  return ALL_LESSONS.findIndex((l) => l.id === lessonId);
}

// ---- Mapping authored exercises to knowledge points ----

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

// Which knowledge points an exercise tests, by matching its word /
// kana / answer fields against the catalog. Generated review items
// carry their point explicitly. Practice words made only of learned
// kana （かさ in the kana lessons) count for each kana in them;
// sentence-level questions in grammar lessons count for the grammar
// point. Anything unmatched simply doesn't move a schedule.
export function exerciseKpIds(lessonId: string, raw: RawExercise): string[] {
  const explicit = str(raw.__kpId);
  if (explicit && KP_BY_ID.has(explicit)) return [explicit];

  const type = str(raw.type);
  const direct = (label: string): string[] => {
    const kp = label ? KP_BY_LABEL.get(label) : undefined;
    return kp ? [kp.id] : [];
  };
  const grammarKp = (): string[] => {
    const id = `grammar:${lessonId}`;
    return KP_BY_ID.has(id) ? [id] : [];
  };

  // Minimal-pair listening tests a sound concept, not a word.
  const contrast = str(raw.contrast);
  if (contrast) {
    const concept =
      contrast === "sokuon"
        ? ["kana:っ", "kana:ッ"]
        : contrast === "long_vowel"
          ? ["kana:ー"]
          : contrast === "hatsuon"
            ? ["kana:ん", "kana:ン"]
            : [];
    const hit = concept.find((id) => KP_BY_ID.has(id));
    if (hit) return [hit];
    // voicing / pitch pairs fall through to word matching below.
  }

  for (const field of ["character", "word", "answer", "audio_text", "text"]) {
    const hit = direct(str(raw[field]));
    if (hit.length > 0) return hit;
  }

  if (type === "build_sentence") return grammarKp();
  if (type === "fill_blank") {
    // Particle blanks （は/です…) test the lesson's grammar.
    return grammarKp();
  }
  const sentence = str(raw.audio_text) || str(raw.text);
  if ((type === "listen_choice" || type === "speak") && sentence.includes("。")) {
    return grammarKp();
  }

  // Practice word composed of kana points: かさ -> か + さ.
  const target =
    str(raw.word) || str(raw.audio_text) || str(raw.text) || str(raw.answer);
  const chars = [...target];
  if (
    (type === "choice_zh" || type === "listen_type" || type === "speak") &&
    chars.length >= 2 &&
    chars.length <= 3 &&
    chars.every((ch) => KP_BY_LABEL.get(ch)?.kind === "kana")
  ) {
    return [...new Set(chars.map((ch) => KP_BY_LABEL.get(ch)?.id ?? ""))].filter(
      Boolean,
    );
  }
  return [];
}

// ---- Review question generation ----

// Distractor pool: everything the learner has actually learned
// (completed lessons), never material past that point — a review
// must not hinge on distinguishing things not yet taught. The point
// itself may sit ahead of the learned frontier (interleaved review
// during a lesson), so the frontier is at least its own lesson.
function poolFor(
  kp: KnowledgePoint,
  learnedLessonIndex: number,
): KnowledgePoint[] {
  const frontier = Math.max(kp.lessonIndex, learnedLessonIndex);
  const sameKind = KNOWLEDGE_POINTS.filter(
    (p) => p.kind === kp.kind && p.id !== kp.id,
  );
  const learned = sameKind.filter((p) => p.lessonIndex <= frontier);
  return learned.length >= 3 ? learned : sameKind;
}

// Kana look-alikes learners actually confuse （れ/わ/ね, る/ろ, ぬ/め,
// は/ほ, シ/ツ, ソ/ン …). Distractors prefer these, then same
// gojuuon row/column, then any learned kana of the same script.
const KANA_SIMILAR: Record<string, string[]> = {
  れ: ["わ", "ね"], わ: ["れ", "ね"], ね: ["れ", "わ"],
  る: ["ろ"], ろ: ["る"], ぬ: ["め"], め: ["ぬ"],
  は: ["ほ", "ま"], ほ: ["は", "ま"], ま: ["は", "ほ"],
  あ: ["お"], お: ["あ"], き: ["さ"], さ: ["き", "ち"],
  ち: ["さ"], い: ["り"], り: ["い"], う: ["ら"], ら: ["う"],
  シ: ["ツ"], ツ: ["シ"], ソ: ["ン"], ン: ["ソ"],
  ク: ["タ"], タ: ["ク"], ワ: ["ウ"], ウ: ["ワ"],
  ナ: ["メ"], メ: ["ナ"], ヨ: ["コ"], コ: ["ヨ", "ユ"],
  ユ: ["コ"], ス: ["ヌ"], ヌ: ["ス"], チ: ["テ"], テ: ["チ"],
};

function kanaScript(label: string): "hira" | "kata" | "" {
  const code = label.codePointAt(0) ?? 0;
  if (code >= 0x3040 && code <= 0x309f) return "hira";
  if (code >= 0x30a0 && code <= 0x30ff) return "kata";
  return "";
}

// Gojuuon row/column from romaji: "shi" -> row "sh", column "i";
// yoon "kya" -> row "ky", column "a".
function kanaRowCol(romaji: string): { row: string; col: string } {
  const col = romaji.slice(-1);
  return { row: romaji.slice(0, -1), col: "aiueo".includes(col) ? col : "" };
}

function kanaDistractorPoints(
  kp: KnowledgePoint,
  seed: string,
  learnedLessonIndex: number,
): KnowledgePoint[] {
  const pool = poolFor(kp, learnedLessonIndex).filter(
    (p) => kanaScript(p.label) === kanaScript(kp.label),
  );
  const similar = new Set(KANA_SIMILAR[kp.label] ?? []);
  const mine = kanaRowCol(kp.romaji);
  const tier = (p: KnowledgePoint): number => {
    if (similar.has(p.label)) return 0;
    const rc = kanaRowCol(p.romaji);
    if (rc.row && rc.row === mine.row) return 1;
    if (rc.col && rc.col === mine.col) return 2;
    return 3;
  };
  // Shuffle first, then stable-sort by tier: random within a tier,
  // look-alikes always ahead of unrelated kana.
  return shuffled(pool, seed).sort((a, b) => tier(a) - tier(b));
}

function distractors(
  kp: KnowledgePoint,
  value: (p: KnowledgePoint) => string,
  seed: string,
  learnedLessonIndex: number,
  count = 3,
): string[] {
  const mine = value(kp);
  const seen = new Set([mine]);
  const out: string[] = [];
  const candidates =
    kp.kind === "kana"
      ? kanaDistractorPoints(kp, seed, learnedLessonIndex)
      : shuffled(poolFor(kp, learnedLessonIndex), seed);
  for (const p of candidates) {
    const v = value(p);
    if (!v || seen.has(v)) continue;
    // A distractor that also answers correctly (same reading for a
    // listening question, same meaning for a meaning question) would
    // make the question unfair.
    if (p.romaji && kp.romaji && p.romaji === kp.romaji) continue;
    if (p.meaningZh && kp.meaningZh && p.meaningZh === kp.meaningZh) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= count) break;
  }
  return out;
}

// Small deterministic hash so each point rolls its own variant /
// verb / form from the per-round salt (a plain modulo of the salt
// would give every point in a round the same question type).
function hashOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // Murmur3 finalizer: without the avalanche, FNV low bits stay
  // correlated across suffixes (":variant" vs ":verb" rolled the
  // same verb every time a conjugation variant came up).
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

// ---- Verb conjugation generation ----
// Forms in teaching order; a form is only generated once its lesson
// is learned. Sentence patterns around the forms stay authored —
// this generates the bare transformation drill.
export type VerbForm = "masu" | "te" | "nai" | "ta";
const FORM_LESSON: Record<VerbForm, string> = {
  masu: "n5-09",
  te: "n5-16",
  nai: "n5-19",
  ta: "n5-21",
};
const FORM_NAME: Record<VerbForm, string> = {
  masu: "ます形",
  te: "て形",
  nai: "ない形",
  ta: "た形",
};

function taughtForms(learnedLessonIndex: number): VerbForm[] {
  return (Object.keys(FORM_LESSON) as VerbForm[]).filter(
    (form) => lessonIndexOf(FORM_LESSON[form]) <= learnedLessonIndex,
  );
}

type VerbClass = "ichidan" | "godan" | "suru" | "kuru";

// Structured classification (major 14): the irregular class is split
// by identity, never by the bare 「不规则动词」 warning — that label
// covers both する-compounds (コピーする etc.) and 来る, and mapping
// it wholesale to kuru generated 来る-forms as the "correct" answer
// for する verbs. Unknown irregulars return null = no question.
export function verbClass(kp: KnowledgePoint): VerbClass | null {
  if (kp.kind !== "word") return null;
  const reading = kp.reading || kp.label;
  if (kp.label === "来る" || reading === "くる") return "kuru";
  if (reading.endsWith("くる") && kp.warningZh.includes("不规则动词")) return "kuru";
  if (reading === "する" || reading.endsWith("する")) return "suru";
  if (kp.warningZh.includes("一段动词")) return "ichidan";
  if (kp.warningZh.includes("五段动词")) return "godan";
  // サ変 nouns are labelled 不规则动词 with the bare noun as the
  // entry （勉強/電話/散歩…): they inflect as noun+する. ゆっくりと
  // is an adverb mislabelled in content — never a conjugation drill.
  if (kp.warningZh.includes("不规则动词") && !reading.endsWith("と")) {
    return "suru";
  }
  return null;
}

const GODAN: Record<
  string,
  { i: string; a: string; te: string; ta: string; rule: string }
> = {
  う: { i: "い", a: "わ", te: "って", ta: "った", rule: "う→って（ない形う→わ）" },
  く: { i: "き", a: "か", te: "いて", ta: "いた", rule: "く→いて" },
  ぐ: { i: "ぎ", a: "が", te: "いで", ta: "いだ", rule: "ぐ→いで" },
  す: { i: "し", a: "さ", te: "して", ta: "した", rule: "す→して" },
  つ: { i: "ち", a: "た", te: "って", ta: "った", rule: "つ→って" },
  ぬ: { i: "に", a: "な", te: "んで", ta: "んだ", rule: "ぬ→んで" },
  ぶ: { i: "び", a: "ば", te: "んで", ta: "んだ", rule: "ぶ→んで" },
  む: { i: "み", a: "ま", te: "んで", ta: "んだ", rule: "む→んで" },
  る: { i: "り", a: "ら", te: "って", ta: "った", rule: "る→って" },
};

export function conjugate(
  reading: string,
  cls: VerbClass,
  form: VerbForm,
): { text: string; rule: string } {
  if (cls === "suru") {
    // する and する-compounds （コピーする→コピーします): only the
    // trailing する inflects, the noun stem is untouched.
    const stem = reading.endsWith("する") ? reading.slice(0, -2) : reading;
    const map = {
      masu: `${stem}します`,
      te: `${stem}して`,
      nai: `${stem}しない`,
      ta: `${stem}した`,
    };
    return { text: map[form], rule: "する是不规则动词，整块记" };
  }
  if (cls === "kuru") {
    const stem = reading.endsWith("くる") ? reading.slice(0, -2) : "";
    const map = {
      masu: `${stem}きます`,
      te: `${stem}きて`,
      nai: `${stem}こない`,
      ta: `${stem}きた`,
    };
    return { text: map[form], rule: "来る是不规则动词，读音整体变化" };
  }
  if (cls === "ichidan") {
    const stem = reading.slice(0, -1);
    const map = {
      masu: `${stem}ます`,
      te: `${stem}て`,
      nai: `${stem}ない`,
      ta: `${stem}た`,
    };
    return { text: map[form], rule: "一段动词去る加词尾" };
  }
  const ending = reading.slice(-1);
  const stem = reading.slice(0, -1);
  const g = GODAN[ending];
  if (!g) return { text: reading, rule: "" };
  // 行く is the classic exception: いって/いった, not いいて.
  if (reading === "いく" && (form === "te" || form === "ta")) {
    return {
      text: form === "te" ? "いって" : "いった",
      rule: "行く是例外：行って/行った",
    };
  }
  const map = {
    masu: `${stem}${g.i}ます`,
    te: `${stem}${g.te}`,
    // ある is the godan exception: ない形 is 「ない」, not 「あらない」.
    nai: reading === "ある" ? "ない" : `${stem}${g.a}ない`,
    ta: `${stem}${g.ta}`,
  };
  return {
    text: map[form],
    rule:
      reading === "ある" && form === "nai"
        ? "ある是例外：ない形直接是「ない」"
        : form === "masu"
          ? "五段动词词尾变い段加ます"
          : form === "nai"
            ? "五段动词词尾变あ段加ない"
            : `五段动词音便：${g.rule}`,
  };
}

// Plausible wrong forms: the other class's rule, naive suffixing,
// voicing swaps （て↔で), and the verb's other taught forms.
function conjugationDistractors(
  verb: KnowledgePoint,
  cls: VerbClass,
  form: VerbForm,
  answer: string,
  seed: string,
): string[] {
  const reading = verb.reading || verb.label;
  const candidates = new Set<string>();
  const other: VerbClass = cls === "ichidan" ? "godan" : "ichidan";
  candidates.add(conjugate(reading, other, form).text);
  const suffix = { masu: "ます", te: "て", nai: "ない", ta: "た" }[form];
  candidates.add(`${reading}${suffix}`);
  candidates.add(`${reading.slice(0, -1)}${suffix}`);
  if (answer.includes("て")) candidates.add(answer.replace("て", "で"));
  if (answer.includes("で")) candidates.add(answer.replace("で", "て"));
  if (answer.includes("た")) candidates.add(answer.replace("た", "だ"));
  if (answer.includes("だ")) candidates.add(answer.replace("だ", "た"));
  candidates.add(answer.replace("っ", ""));
  for (const f of ["masu", "te", "nai", "ta"] as VerbForm[]) {
    if (f !== form) candidates.add(conjugate(reading, cls, f).text);
  }
  const pool = [...candidates].filter((c) => c && c !== answer);
  return shuffled(pool, seed).slice(0, 3);
}

function conjugationRaw(
  base: RawExercise,
  verb: KnowledgePoint,
  form: VerbForm,
  seed: string,
): RawExercise | null {
  const cls = verbClass(verb);
  if (!cls) return null;
  const { text: answer, rule } = conjugate(verb.reading || verb.label, cls, form);
  const wrong = conjugationDistractors(verb, cls, form, answer, seed);
  if (wrong.length < 3) return null;
  return {
    ...base,
    type: "choice_ja",
    prompt_zh: `「${verb.label}（${verb.reading}）」的${FORM_NAME[form]}是？`,
    options: shuffled([answer, ...wrong], `${seed}:opts`),
    answer,
    explanation_zh: `「${verb.label}」的${FORM_NAME[form]}是「${answer}」。${rule}。`,
  };
}

function learnedVerbs(learnedLessonIndex: number): KnowledgePoint[] {
  return KNOWLEDGE_POINTS.filter(
    (p) => p.lessonIndex <= learnedLessonIndex && verbClass(p) !== null,
  );
}

function baseRaw(kp: KnowledgePoint): RawExercise {
  return {
    // Stable per point, so a wrong review answer lands in the mistake
    // book under one key and a later correct answer clears it.
    id: `srs:${kp.id}`,
    __kpId: kp.id,
    __review: true,
  };
}

// Example/dialogue sentences containing a word, for fill-blank review.
function sentenceWith(kp: KnowledgePoint): string | null {
  for (const lesson of ALL_LESSONS) {
    const sentences = [
      ...(lesson.grammar?.examples.map((e) => e.ja) ?? []),
      ...lesson.dialogue.map((d) => d.ja),
    ];
    for (const sentence of sentences) {
      const bare = sentence.replace(/[。！？\s]/g, "");
      if (bare !== kp.label && sentence.includes(kp.label)) return sentence;
    }
  }
  return null;
}

function grammarLesson(kp: KnowledgePoint): Lesson | null {
  return ALL_LESSONS.find((l) => l.id === kp.lessonId) ?? null;
}

// One review question for a knowledge point, reusing the existing
// exercise types. `variantSeed` is re-rolled every round by the
// caller; hashing it with the point id gives each point its own
// question type / distractors / verb, so neither the type nor the
// option set can be memorized. `learnedLessonIndex` is the highest
// completed lesson — distractor and verb pools stay within it.
export function generateReviewRaw(
  kp: KnowledgePoint,
  variantSeed: number,
  learnedLessonIndex: number = kp.lessonIndex,
): RawExercise {
  const seed = `${kp.id}:${variantSeed}`;
  const pick = <T,>(variants: T[]): T =>
    variants[hashOf(`${seed}:variant`) % variants.length] as T;

  if (kp.kind === "kana") {
    // っ/ー/ッ have no romaji reading; ask what they do instead.
    if (!kp.romaji || kp.romaji.startsWith("(")) {
      const meaning = kp.meaningZh.replace(/^假名\s*/, "");
      const options = shuffled(
        [meaning, "促音（停顿一拍）", "长音（把音拉长一拍）", "拨音（占一拍的 n）"].filter(
          (v, i, a) => a.indexOf(v) === i,
        ),
        seed,
      );
      return {
        ...baseRaw(kp),
        type: "choice_zh",
        prompt_zh: `「${kp.label}」是什么？`,
        word: kp.label,
        reading: kp.reading,
        options,
        answer: meaning,
        explanation_zh: `「${kp.label}」是${meaning}。`,
      };
    }
    const variant = pick(["kana_read", "kana_write", "listen_type"] as const);
    if (variant === "kana_write") {
      return {
        ...baseRaw(kp),
        type: "kana_write",
        prompt_zh: "听读音，选出正确的假名",
        audio_text: kp.label,
        reading: kp.romaji,
        options: shuffled(
          [kp.label, ...distractors(kp, (p) => p.label, seed, learnedLessonIndex)],
          `${seed}:opts`,
        ),
        answer: kp.label,
        explanation_zh: `读音 ${kp.romaji} 对应「${kp.label}」。`,
      };
    }
    if (variant === "listen_type") {
      return {
        ...baseRaw(kp),
        type: "listen_type",
        prompt_zh: "听读音，用假名打出来",
        audio_text: kp.label,
        reading: kp.romaji,
        answer: kp.label,
        explanation_zh: `听到的是「${kp.label}」（${kp.romaji}）。`,
      };
    }
    return {
      ...baseRaw(kp),
      type: "kana_read",
      prompt_zh: "这个假名读什么？",
      character: kp.label,
      options: shuffled(
        [kp.romaji, ...distractors(kp, (p) => p.romaji, seed, learnedLessonIndex)],
        `${seed}:opts`,
      ),
      answer: kp.romaji,
      explanation_zh: `「${kp.label}」读作 ${kp.romaji}。`,
    };
  }

  if (kp.kind === "grammar") {
    const lesson = grammarLesson(kp);
    const examples = lesson?.grammar?.examples ?? [];
    const authored = (lesson?.exercises ?? []).filter(
      (e) => e.type === "build_sentence" || e.type === "fill_blank",
    );
    const variants: string[] = ["choice", "listen"];
    if (authored.length > 0) variants.push("authored");
    // Verb-form lessons （ます/て/ない/た） also drill the bare
    // transformation on a random learned verb.
    const formLesson = (Object.keys(FORM_LESSON) as VerbForm[]).find(
      (form) => FORM_LESSON[form] === kp.lessonId,
    );
    const verbs = formLesson ? learnedVerbs(kp.lessonIndex) : [];
    if (formLesson && verbs.length > 0) variants.push("conjugation");
    const variant = pick(variants);
    if (variant === "conjugation" && formLesson && verbs.length > 0) {
      const verb = verbs[hashOf(`${seed}:verb`) % verbs.length] as KnowledgePoint;
      const raw = conjugationRaw(baseRaw(kp), verb, formLesson, seed);
      if (raw) return raw;
    }
    if (variant === "authored" && authored.length > 0) {
      const raw =
        authored[hashOf(`${seed}:authored`) % authored.length] as RawExercise;
      return { ...raw, ...baseRaw(kp) };
    }
    const example =
      examples[hashOf(`${seed}:example`) % Math.max(1, examples.length)] ?? null;
    if (example) {
      const otherZh = shuffled(
        KNOWLEDGE_POINTS.filter((p) => p.kind === "grammar" && p.id !== kp.id)
          .flatMap(
            (p) => grammarLesson(p)?.grammar?.examples.map((e) => e.zh) ?? [],
          )
          .filter((zh) => zh && zh !== example.zh),
        seed,
      ).slice(0, 3);
      const options = shuffled([example.zh, ...otherZh], `${seed}:opts`);
      if (variant === "listen") {
        return {
          ...baseRaw(kp),
          type: "listen_choice",
          prompt_zh: "听句子，选出中文意思",
          audio_text: example.ja,
          reading: example.reading,
          options,
          answer: example.zh,
          explanation_zh: `「${example.ja}」是“${example.zh}”，句型 ${kp.label}。`,
        };
      }
      return {
        ...baseRaw(kp),
        type: "choice_zh",
        prompt_zh: "这句话是什么意思？",
        word: example.ja,
        reading: example.reading,
        options,
        answer: example.zh,
        explanation_zh: `「${example.ja}」是“${example.zh}”，句型 ${kp.label}。`,
      };
    }
    // No examples in content: fall through to a pattern-meaning choice.
    return {
      ...baseRaw(kp),
      type: "choice_zh",
      prompt_zh: "这个句型的用法是？",
      word: kp.label,
      options: shuffled(
        [kp.meaningZh, ...distractors(kp, (p) => p.meaningZh, seed, learnedLessonIndex)],
        `${seed}:opts`,
      ),
      answer: kp.meaningZh,
      explanation_zh: kp.meaningZh,
    };
  }

  // Word points.
  const sentence = sentenceWith(kp);
  const variants = ["choice_zh", "choice_ja", "listen_choice", "listen_type"];
  if (sentence) variants.push("fill_blank");
  // A learned verb can also be asked as a bare conjugation, in any
  // form whose lesson is already learned.
  const forms = verbClass(kp) ? taughtForms(learnedLessonIndex) : [];
  if (forms.length > 0) variants.push("conjugation");
  const variant = pick(variants);
  if (variant === "conjugation" && forms.length > 0) {
    const form = forms[hashOf(`${seed}:form`) % forms.length] as VerbForm;
    const raw = conjugationRaw(baseRaw(kp), kp, form, seed);
    if (raw) return raw;
  }
  const explanation = `「${kp.label}」${kp.reading && kp.reading !== kp.label ? `（${kp.reading}）` : ""}是“${kp.meaningZh}”。`;
  switch (variant) {
    case "choice_ja":
      return {
        ...baseRaw(kp),
        type: "choice_ja",
        prompt_zh: `“${kp.meaningZh}”用${SITE.targetLanguageName}怎么说？`,
        options: shuffled(
          [kp.label, ...distractors(kp, (p) => p.label, seed, learnedLessonIndex)],
          `${seed}:opts`,
        ),
        answer: kp.label,
        explanation_zh: explanation,
      };
    case "listen_choice":
      return {
        ...baseRaw(kp),
        type: "listen_choice",
        prompt_zh: "听一听，选出中文意思",
        audio_text: kp.label,
        reading: kp.reading,
        options: shuffled(
          [kp.meaningZh, ...distractors(kp, (p) => p.meaningZh, seed, learnedLessonIndex)],
          `${seed}:opts`,
        ),
        answer: kp.meaningZh,
        explanation_zh: explanation,
      };
    case "listen_type":
      return {
        ...baseRaw(kp),
        type: "listen_type",
        prompt_zh: "听读音，用假名打出来",
        audio_text: kp.label,
        reading: kp.romaji,
        hint: kp.meaningZh,
        answer: kp.reading || kp.label,
        explanation_zh: explanation,
      };
    case "fill_blank": {
      const at = (sentence as string).indexOf(kp.label);
      const blanked =
        (sentence as string).slice(0, at) +
        "___" +
        (sentence as string).slice(at + kp.label.length);
      return {
        ...baseRaw(kp),
        type: "fill_blank",
        prompt_zh: "选词填空",
        sentence: blanked,
        options: shuffled(
          [kp.label, ...distractors(kp, (p) => p.label, seed, learnedLessonIndex)],
          `${seed}:opts`,
        ),
        answer: kp.label,
        explanation_zh: `完整句子是「${sentence}」。${explanation}`,
      };
    }
    default:
      return {
        ...baseRaw(kp),
        type: "choice_zh",
        prompt_zh: `「${kp.label}」是什么意思？`,
        word: kp.label,
        reading: kp.reading,
        options: shuffled(
          [kp.meaningZh, ...distractors(kp, (p) => p.meaningZh, seed, learnedLessonIndex)],
          `${seed}:opts`,
        ),
        answer: kp.meaningZh,
        explanation_zh: explanation,
      };
  }
}

// Kana coverage drills: authored kana-lesson exercises test only a
// subset of the new kana (practice words cover a few more), so the
// rest get a generated quick drill — recognition or hear-and-pick,
// look-alike/same-row/same-column distractors — guaranteeing every
// new kana is tested at least once in its lesson. Drills are marked
// __drill (1 XP, no combo bonus; see session.tsx / actions.ts) and
// carry their point id, so outcomes feed the SRS schedule and the
// mistake book like any other question. `salt` re-rolls drill type
// and distractors per session; the count is salt-independent.
export function kanaCoverageRaws(lesson: Lesson, salt: number): RawExercise[] {
  if (!FEATURES.kana || lesson.type !== "kana") return [];
  const newKana = (KPS_BY_LESSON.get(lesson.id) ?? []).filter(
    (kp) => kp.kind === "kana",
  );
  if (newKana.length === 0) return [];
  const tested = new Set<string>();
  for (const raw of lesson.exercises) {
    for (const id of exerciseKpIds(lesson.id, raw)) tested.add(id);
  }
  const raws: RawExercise[] = [];
  for (const kp of newKana) {
    if (tested.has(kp.id)) continue;
    const seed = `drill:${lesson.id}:${kp.id}:${salt}`;
    const base: RawExercise = {
      id: `drill:${lesson.id}:${kp.label}`,
      __kpId: kp.id,
      __drill: true,
    };
    if (!kp.romaji || kp.romaji.startsWith("(")) {
      const meaning = kp.meaningZh.replace(/^假名\s*/, "");
      raws.push({
        ...base,
        type: "choice_zh",
        prompt_zh: `「${kp.label}」是什么？`,
        word: kp.label,
        reading: kp.reading,
        options: shuffled(
          [meaning, "促音（停顿一拍）", "长音（把音拉长一拍）", "拨音（占一拍的 n）"].filter(
            (v, i, a) => a.indexOf(v) === i,
          ),
          seed,
        ),
        answer: meaning,
        explanation_zh: `「${kp.label}」是${meaning}。`,
      });
      continue;
    }
    if (hashOf(seed) % 2 === 0) {
      raws.push({
        ...base,
        type: "kana_read",
        prompt_zh: "这个假名读什么？",
        character: kp.label,
        options: shuffled(
          [
            kp.romaji,
            ...distractors(kp, (p) => p.romaji, seed, kp.lessonIndex),
          ],
          `${seed}:opts`,
        ),
        answer: kp.romaji,
        explanation_zh: `「${kp.label}」读作 ${kp.romaji}。`,
      });
    } else {
      raws.push({
        ...base,
        type: "kana_write",
        prompt_zh: "听读音，选出正确的假名",
        audio_text: kp.label,
        reading: kp.romaji,
        options: shuffled(
          [
            kp.label,
            ...distractors(kp, (p) => p.label, seed, kp.lessonIndex),
          ],
          `${seed}:opts`,
        ),
        answer: kp.label,
        explanation_zh: `读音 ${kp.romaji} 对应「${kp.label}」。`,
      });
    }
  }
  return raws;
}

// ---- Within-lesson new-word reinforcement ----
// A new word seen once in its lesson is mostly forgotten by the next
// day, so core new words are brought back 2-3 times inside the same
// lesson with rotating question stages （认读 choice_zh -> 听辨
// listen_choice -> 产出 choice_ja/listen_type), generated like review
// questions. The lesson total stays ~15: generated repeats first fill
// the gap to 15, then replace low-value authored duplicates (repeated
// plain choice questions, preferring ones testing non-core words or
// words already covered twice). Later lessons introduce 9-21 words;
// only core words (scored by dialogue/grammar/exercise presence, top
// 4) get the full rotation, the rest rely on SRS review. Generated
// repeats are __drill (1 XP, no combo bonus) so repetition cannot
// inflate XP. Count is salt-independent; salt re-rolls distractors
// and the production variant.
const LESSON_TARGET = 15;
const REINFORCE_CAP = 6;
type Stage = "recognize" | "listen" | "produce";
const STAGE_ORDER: Stage[] = ["recognize", "listen", "produce"];
function stageOf(type: string): Stage | null {
  if (type === "choice_zh" || type === "kana_read") return "recognize";
  if (type === "listen_choice" || type === "kana_write") return "listen";
  if (
    type === "choice_ja" ||
    type === "listen_type" ||
    type === "speak" ||
    type === "fill_blank" ||
    type === "build_sentence"
  )
    return "produce";
  return null;
}

function reinforceRaw(
  lesson: Lesson,
  kp: KnowledgePoint,
  stage: Stage,
  salt: number,
): RawExercise {
  const seed = `reinforce:${lesson.id}:${kp.id}:${stage}:${salt}`;
  const base: RawExercise = {
    id: `reinforce:${lesson.id}:${kp.label}:${stage}`,
    __kpId: kp.id,
    __drill: true,
  };
  const explanation = `「${kp.label}」${kp.reading && kp.reading !== kp.label ? `（${kp.reading}）` : ""}是“${kp.meaningZh}”。`;
  if (stage === "listen") {
    return {
      ...base,
      type: "listen_choice",
      prompt_zh: "听一听，选出中文意思",
      audio_text: kp.label,
      reading: kp.reading,
      options: shuffled(
        [kp.meaningZh, ...distractors(kp, (p) => p.meaningZh, seed, kp.lessonIndex)],
        `${seed}:opts`,
      ),
      answer: kp.meaningZh,
      explanation_zh: explanation,
    };
  }
  if (stage === "produce") {
    // Alternate recall direction: meaning -> word, or hear -> type kana.
    if (kp.reading && hashOf(seed) % 2 === 0) {
      return {
        ...base,
        type: "listen_type",
        prompt_zh: "听读音，用假名打出来",
        audio_text: kp.label,
        reading: kp.romaji,
        hint: kp.meaningZh,
        answer: kp.reading,
        explanation_zh: explanation,
      };
    }
    return {
      ...base,
      type: "choice_ja",
      prompt_zh: `“${kp.meaningZh}”用${SITE.targetLanguageName}怎么说？`,
      options: shuffled(
        [kp.label, ...distractors(kp, (p) => p.label, seed, kp.lessonIndex)],
        `${seed}:opts`,
      ),
      answer: kp.label,
      explanation_zh: explanation,
    };
  }
  return {
    ...base,
    type: "choice_zh",
    prompt_zh: `「${kp.label}」是什么意思？`,
    word: kp.label,
    reading: kp.reading,
    options: shuffled(
      [kp.meaningZh, ...distractors(kp, (p) => p.meaningZh, seed, kp.lessonIndex)],
      `${seed}:opts`,
    ),
    answer: kp.meaningZh,
    explanation_zh: explanation,
  };
}

export function reinforceLesson(
  lesson: Lesson,
  salt: number,
): { kept: RawExercise[]; generated: RawExercise[] } {
  const authored = lesson.exercises;
  if (lesson.type === "kana") return { kept: authored, generated: [] };
  const words = (KPS_BY_LESSON.get(lesson.id) ?? []).filter(
    (kp) => kp.kind === "word" && kp.meaningZh,
  );
  if (words.length === 0) return { kept: authored, generated: [] };

  const appearancesOf = (raws: RawExercise[]) => {
    const map = new Map<string, { count: number; stages: Set<Stage> }>();
    const bump = (id: string, stage: Stage | null) => {
      const entry = map.get(id) ?? { count: 0, stages: new Set<Stage>() };
      entry.count++;
      if (stage) entry.stages.add(stage);
      map.set(id, entry);
    };
    for (const raw of raws) {
      const stage = stageOf(str(raw.type));
      const ids = exerciseKpIds(lesson.id, raw);
      for (const id of ids) bump(id, stage);
      // A core word inside a sentence question is real exposure even
      // though the point mapping credits the grammar point.
      const haystack = [
        str(raw.audio_text),
        str(raw.text),
        str(raw.sentence),
        Array.isArray(raw.tokens) ? raw.tokens.join("") : "",
      ].join("");
      if (haystack) {
        for (const kp of words) {
          if (!ids.includes(kp.id) && haystack.includes(kp.label)) {
            bump(kp.id, stage);
          }
        }
      }
    }
    return map;
  };
  const authoredAppearances = appearancesOf(authored);

  // Core words: all of them in early lessons; in later lessons the
  // ones the lesson itself leans on (dialogue / grammar examples /
  // directly tested), top 6.
  let core: KnowledgePoint[];
  if (words.length <= 8) {
    core = words;
  } else {
    const dialogue = lesson.dialogue.map((d) => d.ja).join("");
    const examples = (lesson.grammar?.examples ?? []).map((e) => e.ja).join("");
    core = words
      .map((kp, i) => ({
        kp,
        i,
        score:
          (dialogue.includes(kp.label) ? 2 : 0) +
          (examples.includes(kp.label) ? 2 : 0) +
          ((authoredAppearances.get(kp.id)?.count ?? 0) > 0 ? 2 : 0),
      }))
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .slice(0, 4)
      .map((x) => x.kp);
  }
  const coreIds = new Set(core.map((kp) => kp.id));

  // Low-value authored duplicates that may be replaced: plain choice
  // questions, non-core words first, then core words already covered
  // at least twice, then a core word's single appearance (the
  // generated repeat replaces it with a rotated stage, and the queue
  // below is computed after dropping, so coverage is restored).
  // Sentence/writing/speaking/grammar questions are never dropped.
  const droppable = authored
    .map((raw, i) => ({ raw, i }))
    .filter(({ raw }) => {
      const t = str(raw.type);
      return t === "choice_zh" || t === "choice_ja" || t === "listen_choice";
    })
    .sort((a, b) => {
      const score = (raw: RawExercise) => {
        const ids = exerciseKpIds(lesson.id, raw);
        if (ids.length === 0 || ids.every((id) => !coreIds.has(id))) return 0;
        if (ids.every((id) => (authoredAppearances.get(id)?.count ?? 0) >= 2))
          return 1;
        return 2;
      };
      return score(a.raw) - score(b.raw) || b.i - a.i;
    });

  const target = LESSON_TARGET + 1; // ~15: 16 keeps core coverage intact
  const deficitToTwo = core.reduce(
    (sum, kp) =>
      sum + Math.max(0, 2 - (authoredAppearances.get(kp.id)?.count ?? 0)),
    0,
  );
  const genCount = Math.min(
    REINFORCE_CAP,
    Math.max(
      deficitToTwo,
      target - authored.length + Math.min(droppable.length, 6),
    ),
    // Never let the total balloon: repeats beyond what dropping can
    // offset (plus one) are trimmed.
    target - authored.length + droppable.length + 1,
  );
  if (genCount <= 0) return { kept: authored, generated: [] };
  const needDrop = Math.min(
    droppable.length,
    Math.max(0, authored.length + genCount - target),
  );
  const dropIdx = new Set(droppable.slice(0, needDrop).map((x) => x.i));
  const kept = authored.filter((_, i) => !dropIdx.has(i));

  // Desired repeats from what actually remains: first bring every
  // core word to 2 appearances, then to 3, always filling the
  // earliest missing stage so types rotate instead of repeating.
  const appearances = appearancesOf(kept);
  const planned = new Map(
    core.map((kp) => [kp.id, appearances.get(kp.id)?.count ?? 0]),
  );
  const plannedStages = new Map(
    core.map((kp) => [kp.id, new Set(appearances.get(kp.id)?.stages ?? [])]),
  );
  // Water-filling: always reinforce the currently least-seen core
  // word next, so a word the authored questions never tested gets
  // its second appearance before others get a third.
  const queue: Array<{ kp: KnowledgePoint; stage: Stage }> = [];
  while (queue.length < REINFORCE_CAP) {
    const next = core
      .filter((kp) => (planned.get(kp.id) ?? 0) < 3)
      .sort(
        (a, b) =>
          (planned.get(a.id) ?? 0) - (planned.get(b.id) ?? 0) ||
          core.indexOf(a) - core.indexOf(b),
      )[0];
    if (!next) break;
    const stages = plannedStages.get(next.id) as Set<Stage>;
    const stage =
      STAGE_ORDER.find((s) => !stages.has(s)) ?? "produce";
    queue.push({ kp: next, stage });
    planned.set(next.id, (planned.get(next.id) ?? 0) + 1);
    stages.add(stage);
  }
  const generated = queue
    .slice(0, genCount)
    .map(({ kp, stage }) => reinforceRaw(lesson, kp, stage, salt));
  return { kept, generated };
}

// Authored questions (after reinforcement replacement) + generated
// repeats + kana coverage drills: the count the lesson page and home
// focal area advertise (interleaved review excluded).
export function lessonQuestionCount(lesson: Lesson): number {
  const { kept, generated } = reinforceLesson(lesson, 0);
  return kept.length + generated.length + kanaCoverageRaws(lesson, 0).length;
}

export interface ReviewEntry {
  kp: KnowledgePoint;
  schedule: KpSchedule;
}

// Raw review questions for a set of points. The salt is re-rolled
// per round by the caller, so question types, distractors, verbs
// and forms change every sitting; the point's own answer history
// is mixed in so two points never roll in lockstep.
export function buildReviewRaws(
  entries: ReviewEntry[],
  salt: number,
  learnedLessonIndex: number = -1,
): Array<{ lessonId: string; raw: RawExercise }> {
  return entries.map(({ kp, schedule }) => ({
    lessonId: kp.lessonId,
    raw: generateReviewRaw(
      kp,
      schedule.correctCount * 31 + schedule.wrongCount * 17 + salt,
      Math.max(learnedLessonIndex, kp.lessonIndex),
    ),
  }));
}

// ---- Picking points for each review surface ----

function byDueThenWeak(a: KpSchedule, b: KpSchedule): number {
  if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
  if (a.stage !== b.stage) return a.stage - b.stage;
  return b.wrongCount - a.wrongCount;
}

function toEntries(schedules: KpSchedule[]): ReviewEntry[] {
  const out: ReviewEntry[] = [];
  for (const schedule of schedules) {
    const kp = KP_BY_ID.get(schedule.kpId);
    if (kp) out.push({ kp, schedule });
  }
  return out;
}

// Today's due points, most overdue / weakest first.
export function dueEntries(
  items: KpSchedule[],
  today: string,
  limit: number,
): ReviewEntry[] {
  return toEntries(
    items.filter((i) => i.dueDate <= today).sort(byDueThenWeak).slice(0, limit),
  );
}

// Points to interleave into a lesson: only DUE points from earlier
// lessons (skipped lessons have no schedule, so they never appear).
// Not-yet-due points never backfill — the ~30% interleave is review
// of what is due today, and a short queue simply means fewer review
// questions (major 12; PROJECT.md §5).
export function interleaveEntries(
  items: KpSchedule[],
  lessonIndex: number,
  count: number,
  today: string,
): ReviewEntry[] {
  if (count <= 0) return [];
  const prior = items.filter((i) => {
    if (i.dueDate > today) return false;
    const kp = KP_BY_ID.get(i.kpId);
    return kp !== undefined && kp.lessonIndex < lessonIndex;
  });
  return toEntries(prior.sort(byDueThenWeak).slice(0, count));
}

// Unit quiz pool: every introduced point of the unit, weakest and
// most overdue first, capped to a sitting-sized round.
export function unitQuizEntries(
  items: KpSchedule[],
  unitLessonIds: string[],
  limit = 20,
): ReviewEntry[] {
  const inUnit = new Set(unitLessonIds);
  return toEntries(
    items
      .filter((i) => inUnit.has(i.lessonId))
      .sort(byDueThenWeak)
      .slice(0, limit),
  );
}

// ~30% review against the lesson's new questions: 15 new -> 6 review
// (15/21 ≈ 71% new), 14 new -> 6 review.
export function reviewCountFor(newCount: number): number {
  return Math.round((newCount * 3) / 7);
}

// Sprinkle review questions through the new ones instead of stacking
// them at the end; the lesson still opens with new material.
export function interleaveItems<T>(newItems: T[], reviewItems: T[]): T[] {
  if (reviewItems.length === 0) return [...newItems];
  const out: T[] = [];
  const step = newItems.length / (reviewItems.length + 1);
  let reviewAt = 0;
  for (let i = 0; i < newItems.length; i++) {
    out.push(newItems[i] as T);
    while (
      reviewAt < reviewItems.length &&
      i + 1 >= Math.round((reviewAt + 1) * step)
    ) {
      out.push(reviewItems[reviewAt] as T);
      reviewAt++;
    }
  }
  while (reviewAt < reviewItems.length) {
    out.push(reviewItems[reviewAt] as T);
    reviewAt++;
  }
  return out;
}
