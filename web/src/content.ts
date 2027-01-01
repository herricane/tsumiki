// Course content: embedded at build time from the generation pipeline
// (phase1.json / strokes.json, schema documented in DATA-PLAN.md).
//
// The raw exercise JSON uses a `type` field per question kind. This module
// normalizes the raw shapes (tolerating field-name aliases) into a small
// discriminated union the UI renders, so regenerated content with the same
// schema drops in without UI changes.

import contentJson from "./content.json";
import strokesJson from "./strokes.json";

export interface NewWord {
  word: string;
  reading: string;
  romaji: string;
  meaningZh: string;
  // Pitch accent (Kanjium): accent = mora after which pitch drops
  // (0 = 平板型, no drop), type = 平板型/頭高型/中高型/尾高型,
  // pattern = per-mora H/L (e.g. "LHH"). Null when unannotated
  // (single kana have no word pitch).
  pitchAccent: number | null;
  pitchType: string;
  pitchPattern: string;
  // v0.2.0: false-friend / usage warning, and kanji reading type
  // （音读/训读/熟字訓）. Empty when unannotated.
  warningZh: string;
  readingType: string;
}

export interface DialogueLine {
  speaker: string;
  ja: string;
  reading: string;
  zh: string;
}

export interface PracticeWord {
  word: string;
  reading: string;
  zh: string;
  note: string;
}

export type RomajiLevel = "full" | "fade" | "none";

export interface GrammarExample {
  ja: string;
  reading: string;
  zh: string;
}

export interface Grammar {
  pattern: string;
  explanationZh: string;
  examples: GrammarExample[];
}

export type RawExercise = Record<string, unknown>;

export interface WritingChar {
  char: string;
  reading: string;
  meaningZh: string;
}

export interface Lesson {
  id: string;
  title: string;
  type: string;
  intro: string;
  // v0.2.0: Can-do goal shown atop the lesson, a short scene dialogue,
  // romaji scaffolding level for exercises/review (full = shown,
  // fade = hidden until tapped open, none = not shown; the lesson
  // teaching page itself always defaults to shown), and kana
  // spelling-practice words.
  canDo: string;
  dialogue: DialogueLine[];
  romajiLevel: RomajiLevel;
  practiceWords: PracticeWord[];
  newWords: NewWord[];
  grammar: Grammar | null;
  exercises: RawExercise[];
  writingChars: WritingChar[];
}

export interface Unit {
  id: string;
  title: string;
  lessons: Lesson[];
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}
function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function normalizeLesson(raw: Record<string, unknown>): Lesson {
  const words: NewWord[] = [];
  const rawWords = Array.isArray(raw.new_words) ? raw.new_words : [];
  for (const w of rawWords) {
    const r = rec(w);
    const word = str(r.word) || str(r.text) || str(r.kana) || str(r.char);
    if (!word) continue;
    words.push({
      word,
      reading: str(r.reading),
      romaji: str(r.romaji),
      meaningZh: str(r.meaning_zh) || str(r.meaning) || str(r.zh),
      pitchAccent:
        typeof r.pitch_accent === "number" ? r.pitch_accent : null,
      pitchType: str(r.pitch_type),
      pitchPattern: str(r.pitch_pattern),
      warningZh: str(r.warning_zh),
      readingType: str(r.reading_type),
    });
  }
  // Kana lessons may carry a `kana` list instead of new_words.
  const rawKana = Array.isArray(raw.kana) ? raw.kana : [];
  for (const k of rawKana) {
    const r = rec(k);
    const kana = str(r.kana) || str(r.char) || str(r.word);
    if (!kana) continue;
    words.push({
      word: kana,
      reading: str(r.reading),
      romaji: str(r.romaji),
      meaningZh: str(r.meaning_zh) || str(r.zh),
      pitchAccent: null,
      pitchType: "",
      pitchPattern: "",
      warningZh: "",
      readingType: "",
    });
  }

  let grammar: Grammar | null = null;
  const g = rec(raw.grammar);
  if (str(g.pattern) || str(g.explanation_zh)) {
    const examples: GrammarExample[] = [];
    const rawExamples = Array.isArray(g.examples) ? g.examples : [];
    for (const e of rawExamples) {
      const r = rec(e);
      if (str(r.ja)) {
        examples.push({ ja: str(r.ja), reading: str(r.reading), zh: str(r.zh) });
      }
    }
    grammar = {
      pattern: str(g.pattern),
      explanationZh: str(g.explanation_zh) || str(g.explanation),
      examples,
    };
  }

  const exercises = (Array.isArray(raw.exercises) ? raw.exercises : []).map(rec);

  // Per-lesson writing list (every kana/kanji introduced), practiced from
  // the lesson page with stroke animation + tracing.
  const writingChars: WritingChar[] = [];
  const rawWriting = Array.isArray(raw.writing) ? raw.writing : [];
  for (const w of rawWriting) {
    const r = rec(w);
    const char = str(r.character) || str(r.char) || str(r.kana);
    if (!char) continue;
    if (writingChars.some((c) => c.char === char)) continue;
    writingChars.push({
      char,
      reading: str(r.reading),
      meaningZh: str(r.meaning_zh) || str(r.zh),
    });
  }

  const dialogue: DialogueLine[] = [];
  for (const line of Array.isArray(raw.dialogue) ? raw.dialogue : []) {
    const r = rec(line);
    if (str(r.ja)) {
      dialogue.push({
        speaker: str(r.speaker),
        ja: str(r.ja),
        reading: str(r.reading),
        zh: str(r.zh),
      });
    }
  }
  const practiceWords: PracticeWord[] = [];
  for (const w of Array.isArray(raw.practice_words) ? raw.practice_words : []) {
    const r = rec(w);
    if (str(r.word)) {
      practiceWords.push({
        word: str(r.word),
        reading: str(r.reading),
        zh: str(r.zh),
        note: str(r.note),
      });
    }
  }
  const romajiRaw = str(raw.romaji_level);
  return {
    id: str(raw.id),
    title: str(raw.title),
    type: str(raw.type) || "lesson",
    intro: str(raw.intro),
    canDo: str(raw.can_do),
    dialogue,
    romajiLevel:
      romajiRaw === "fade" || romajiRaw === "none" ? romajiRaw : "full",
    practiceWords,
    newWords: words,
    grammar,
    exercises,
    writingChars,
  };
}

function normalizeContent(): Unit[] {
  const root = rec(contentJson as unknown);
  const rawUnits = Array.isArray(root.units) ? root.units : [];
  return rawUnits.map((u) => {
    const r = rec(u);
    const lessons = (Array.isArray(r.lessons) ? r.lessons : []).map((l) =>
      normalizeLesson(rec(l)),
    );
    return { id: str(r.id), title: str(r.title), lessons };
  });
}

export const CONTENT_ATTRIBUTION: string = (() => {
  const meta = rec(rec(contentJson as unknown).meta);
  return (
    str(meta.source_attribution) ||
    "词汇与语法分级来自 OpenJLPT（CC BY-SA）；笔顺数据来自 KanjiVG（CC BY-SA）；音调数据来自 Kanjium（CC BY-SA 4.0）。"
  );
})();

export const UNITS: Unit[] = normalizeContent();
export const ALL_LESSONS: Lesson[] = UNITS.flatMap((u) => u.lessons);

export function findLesson(lessonId: string): Lesson | null {
  return ALL_LESSONS.find((l) => l.id === lessonId) ?? null;
}

export function nextLessonId(lessonId: string): string | null {
  const idx = ALL_LESSONS.findIndex((l) => l.id === lessonId);
  if (idx < 0 || idx + 1 >= ALL_LESSONS.length) return null;
  return ALL_LESSONS[idx + 1]?.id ?? null;
}

// ---- Stroke data (KanjiVG) ----

export interface StrokeData {
  viewBox: string;
  paths: string[];
}

const STROKES: Record<string, StrokeData> = (() => {
  const out: Record<string, StrokeData> = {};
  const root = rec(strokesJson as unknown);
  for (const [char, v] of Object.entries(root)) {
    const r = rec(v);
    const paths = strArray(r.paths);
    if (paths.length > 0) {
      out[char] = { viewBox: str(r.viewBox) || "0 0 109 109", paths };
    }
  }
  return out;
})();

export function strokesFor(char: string): StrokeData | null {
  return STROKES[char] ?? null;
}

// ---- Exercise normalization ----

export type Exercise =
  | {
      kind: "choice";
      label: string;
      prompt: string;
      promptIsJp: boolean;
      options: string[];
      optionsAreJp: boolean;
      answer: string;
      audioText: string | null;
      explanation: string;
      // Minimal-pair listening tag (long_vowel/sokuon/hatsuon/voicing/
      // pitch) on listen_choice contrast items; "" otherwise.
      contrast: string;
    }
  | {
      kind: "listen_type";
      audioText: string;
      answer: string;
      hint: string;
      explanation: string;
    }
  | {
      kind: "build_sentence";
      tokens: string[];
      answer: string[];
      zh: string;
      explanation: string;
    }
  | {
      kind: "fill_blank";
      sentence: string;
      options: string[];
      answer: string;
      zh: string;
      explanation: string;
    }
  | {
      kind: "speak";
      text: string;
      reading: string;
      zh: string;
      explanation: string;
    }
  | {
      kind: "writing";
      char: string;
      reading: string;
      meaningZh: string;
      explanation: string;
    };

function answerString(raw: Record<string, unknown>, options: string[]): string {
  const a = raw.answer;
  if (typeof a === "number") return options[a] ?? "";
  if (typeof a === "string") return a;
  return "";
}

export function normalizeExercise(raw: RawExercise): Exercise | null {
  const type = str(raw.type);
  const explanation = str(raw.explanation_zh) || str(raw.explanation);
  const promptZh = str(raw.prompt_zh);
  const options = strArray(raw.options);
  const prompt =
    str(raw.prompt) || str(raw.question) || str(raw.word) || str(raw.text) ||
    str(raw.kana) || str(raw.char) || str(raw.character) || str(raw.sentence);

  switch (type) {
    case "choice_zh":
      return {
        kind: "choice", label: promptZh || "选出中文意思", prompt, promptIsJp: true,
        options, optionsAreJp: false, answer: answerString(raw, options),
        audioText: str(raw.audio_text) || prompt || null, explanation, contrast: "",
      };
    case "choice_ja":
      return {
        kind: "choice", label: "选出日语",
        prompt: promptZh || prompt, promptIsJp: false,
        options, optionsAreJp: true, answer: answerString(raw, options),
        audioText: null, explanation, contrast: "",
      };
    case "listen_choice":
      return {
        kind: "choice", label: promptZh || "听一听，选出中文意思", prompt: "",
        promptIsJp: true, options,
        // Contrast options are 「假名（中文义）」 — render in the JP face.
        optionsAreJp: Boolean(str(raw.contrast)),
        answer: answerString(raw, options),
        audioText: str(raw.audio_text) || str(raw.text) || null, explanation,
        contrast: str(raw.contrast),
      };
    case "kana_read": {
      const kana = str(raw.character) || str(raw.kana) || str(raw.char) || prompt;
      return {
        kind: "choice", label: promptZh || "这个假名读什么？",
        prompt: kana, promptIsJp: true,
        options, optionsAreJp: false, answer: answerString(raw, options),
        audioText: kana || null, explanation, contrast: "",
      };
    }
    case "kana_write": {
      const reading = str(raw.reading) || str(raw.romaji);
      return {
        kind: "choice",
        label: promptZh || (str(raw.audio_text) ? "听一听，选出假名" : `读音「${reading}」是哪个假名？`),
        prompt: str(raw.audio_text) ? "" : reading, promptIsJp: false,
        options, optionsAreJp: true, answer: answerString(raw, options),
        audioText: str(raw.audio_text) || null, explanation, contrast: "",
      };
    }
    case "listen_type":
      return {
        kind: "listen_type",
        audioText: str(raw.audio_text) || str(raw.text),
        answer: str(raw.answer),
        hint: str(raw.hint) || str(raw.zh),
        explanation,
      };
    case "build_sentence": {
      const tokens = strArray(raw.tokens);
      let answer = strArray(raw.answer);
      if (answer.length === 0 && typeof raw.answer === "string") {
        answer = raw.answer.includes(" ")
          ? raw.answer.split(/\s+/).filter(Boolean)
          : [raw.answer];
      }
      return {
        kind: "build_sentence", tokens, answer,
        zh: str(raw.zh) || str(raw.prompt), explanation,
      };
    }
    case "fill_blank":
      return {
        kind: "fill_blank",
        sentence: str(raw.sentence) || prompt,
        options, answer: answerString(raw, options),
        zh: str(raw.zh) || promptZh, explanation,
      };
    case "speak":
      return {
        kind: "speak",
        text: str(raw.text) || prompt,
        reading: str(raw.reading),
        zh: str(raw.zh),
        explanation,
      };
    case "writing":
      return {
        kind: "writing",
        char: str(raw.character) || str(raw.char) || str(raw.kana) || str(raw.text) || prompt,
        reading: str(raw.reading) || str(raw.romaji),
        meaningZh: str(raw.meaning_zh) || str(raw.zh),
        explanation,
      };
    default:
      // Unknown type with options: treat as a plain choice so content
      // additions never hard-break a lesson.
      if (options.length >= 2) {
        return {
          kind: "choice", label: "选出正确答案", prompt, promptIsJp: true,
          options, optionsAreJp: true, answer: answerString(raw, options),
          audioText: str(raw.audio_text) || null, explanation, contrast: "",
        };
      }
      return null;
  }
}

// Stable dedupe key for the mistake book: authored exercise id when the
// content provides one, else lesson + content hash.
export function exerciseKey(lessonId: string, raw: RawExercise): string {
  if (typeof raw.id === "string" && raw.id) return raw.id;
  const s = JSON.stringify(raw);
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  }
  return `${lessonId}:${h.toString(36)}`;
}

// Deterministic shuffle seeded by a string, so option order is stable
// across re-renders but not always in authored order.
export function shuffled<T>(items: T[], seed: string): T[] {
  const out = [...items];
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const rand = () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return ((h >>> 0) % 10000) / 10000;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const a = out[i];
    const b = out[j];
    if (a !== undefined && b !== undefined) {
      out[i] = b;
      out[j] = a;
    }
  }
  return out;
}
