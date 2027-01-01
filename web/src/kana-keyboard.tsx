// Candidate-kana input for listen_type exercises, so answering never
// depends on the device having a Japanese IME — and never presents a
// full gojūon chart either. Each question shows about ten candidate
// kana: every kana of the correct answer plus confusable distractors
// (same row, same column, look-alikes, voiced/unvoiced counterparts),
// shuffled deterministically per question, five across in two rows.
// Tap to append, tap an entered kana to delete it. The script toggle
// defaults to the answer's script; the system keyboard hides behind a
// small "用系统键盘输入" link and only takes space when opened.
// Judging is untouched — the parent compares the same string as
// before (normalizeJa folds katakana to hiragana, so either script
// is accepted).

import { useEffect, useMemo, useRef, useState } from "react";
import { shuffled } from "./content";

type Script = "hiragana" | "katakana";

const MAX_LENGTH = 32;
const CANDIDATE_TARGET = 10;

// Gojūon rows (hiragana; katakana is derived by codepoint shift).
// null is a missing sound （や行 i/e columns, わ行 i/u/e columns).
// Row/column neighbours of an answer kana make natural distractors.
const ROWS: Array<Array<string | null>> = [
  ["あ", "い", "う", "え", "お"],
  ["か", "き", "く", "け", "こ"],
  ["さ", "し", "す", "せ", "そ"],
  ["た", "ち", "つ", "て", "と"],
  ["な", "に", "ぬ", "ね", "の"],
  ["は", "ひ", "ふ", "へ", "ほ"],
  ["ま", "み", "む", "め", "も"],
  ["や", null, "ゆ", null, "よ"],
  ["ら", "り", "る", "れ", "ろ"],
  ["わ", null, null, null, "を"],
  ["が", "ぎ", "ぐ", "げ", "ご"],
  ["ざ", "じ", "ず", "ぜ", "ぞ"],
  ["だ", "ぢ", "づ", "で", "ど"],
  ["ば", "び", "ぶ", "べ", "ぼ"],
  ["ぱ", "ぴ", "ぷ", "ぺ", "ぽ"],
  ["ぁ", "ぃ", "ぅ", "ぇ", "ぉ"],
];

const POSITION = new Map<string, { row: number; col: number }>();
ROWS.forEach((row, r) =>
  row.forEach((ch, c) => {
    if (ch) POSITION.set(ch, { row: r, col: c });
  }),
);

// Voiced / semi-voiced counterparts, both directions （は has two).
const VOICING: Record<string, string[]> = {};
for (const [plain, voiced] of [
  ["か", "が"], ["き", "ぎ"], ["く", "ぐ"], ["け", "げ"], ["こ", "ご"],
  ["さ", "ざ"], ["し", "じ"], ["す", "ず"], ["せ", "ぜ"], ["そ", "ぞ"],
  ["た", "だ"], ["ち", "ぢ"], ["つ", "づ"], ["て", "で"], ["と", "ど"],
  ["は", "ば"], ["は", "ぱ"], ["ひ", "び"], ["ひ", "ぴ"], ["ふ", "ぶ"],
  ["ふ", "ぷ"], ["へ", "べ"], ["へ", "ぺ"], ["ほ", "ぼ"], ["ほ", "ぽ"],
] as Array<[string, string]>) {
  (VOICING[plain] ??= []).push(voiced);
  (VOICING[voiced] ??= []).push(plain);
}

// Look-alikes and size pairs （っ/つ, ゃ/や…) plus the special sounds
// that sit outside the chart （ん, ー).
const LOOKALIKES: Record<string, string[]> = {
  あ: ["お", "め"], い: ["り", "こ"], う: ["つ", "ら"], え: ["ん", "そ"],
  お: ["あ", "す"], か: ["さ"], き: ["さ", "ち"], く: ["へ", "し"],
  け: ["は", "に"], こ: ["に", "た"], さ: ["き", "ち", "か"],
  し: ["く"], す: ["お", "む"], そ: ["ん", "え"], た: ["な", "こ"],
  ち: ["さ", "き"], つ: ["う", "っ"], て: ["そ"], な: ["た"],
  に: ["こ", "け"], ぬ: ["め", "ね"], ね: ["れ", "わ", "ぬ"],
  の: ["ぬ", "め"], は: ["ほ", "ま", "け"], ひ: ["へ"],
  へ: ["く", "ひ"], ほ: ["は", "ま"], ま: ["は", "ほ", "も"],
  む: ["す"], め: ["ぬ", "の"], も: ["ま", "せ"], ら: ["う"],
  り: ["い"], る: ["ろ"], れ: ["ね", "わ"], ろ: ["る"],
  わ: ["れ", "ね"], を: ["き"], ん: ["そ", "え"],
  っ: ["つ", "ち"], ゃ: ["や", "ゅ", "ょ"], ゅ: ["ゆ", "ゃ", "ょ"],
  ょ: ["よ", "ゃ", "ゅ"], や: ["ゃ"], ゆ: ["ゅ"], よ: ["ょ"],
  ぁ: ["あ"], ぃ: ["い"], ぅ: ["う"], ぇ: ["え"], ぉ: ["お"],
  ー: ["う", "お", "い"],
};

// Fallback fill if an answer's neighbourhood is somehow too small
// (e.g. a lone special sound).
const COMMON = [..."あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほ"];

function toKatakana(ch: string): string {
  const code = ch.charCodeAt(0);
  // ぁ (U+3041) … ゖ (U+3096) map to katakana at +0x60; ー is shared.
  return code >= 0x3041 && code <= 0x3096
    ? String.fromCharCode(code + 0x60)
    : ch;
}

function toHiragana(ch: string): string {
  const code = ch.charCodeAt(0);
  // ァ (U+30A1) … ヶ (U+30F6) map back to hiragana at -0x60.
  return code >= 0x30a1 && code <= 0x30f6
    ? String.fromCharCode(code - 0x60)
    : ch;
}

// Distractors for one answer kana, closest confusions first: shape
// and voicing, then same-row, then same-column neighbours.
function distractorsFor(ch: string, seed: string): string[] {
  const close = [...(LOOKALIKES[ch] ?? []), ...(VOICING[ch] ?? [])];
  const pos = POSITION.get(ch);
  const rowMates: string[] = [];
  const colMates: string[] = [];
  if (pos) {
    ROWS[pos.row]?.forEach((mate, c) => {
      if (mate && c !== pos.col) rowMates.push(mate);
    });
    ROWS.forEach((row, r) => {
      const mate = row[pos.col];
      if (mate && r !== pos.row) colMates.push(mate);
    });
  }
  return [
    ...shuffled(close, `${seed}:${ch}:close`),
    ...shuffled(rowMates, `${seed}:${ch}:row`),
    ...shuffled(colMates, `${seed}:${ch}:col`),
  ];
}

// About ten candidates: every distinct kana of the answer, filled
// round-robin from each kana's distractors so every position of the
// word gets plausible wrong turns, then shuffled as one set.
function buildCandidates(answer: string, seed: string): string[] {
  const required = [...new Set([...answer].map(toHiragana))];
  const target = Math.max(CANDIDATE_TARGET, required.length + 2);
  const chosen = new Set(required);
  const pools = required.map((ch) => distractorsFor(ch, seed));
  let progressed = true;
  while (chosen.size < target && progressed) {
    progressed = false;
    for (const pool of pools) {
      if (chosen.size >= target) break;
      const next = pool.find((ch) => !chosen.has(ch));
      if (next) {
        chosen.add(next);
        progressed = true;
      }
    }
  }
  for (const ch of shuffled(COMMON, `${seed}:fill`)) {
    if (chosen.size >= target) break;
    chosen.add(ch);
  }
  return shuffled([...chosen], `${seed}:order`);
}

function answerScript(answer: string): Script {
  const chars = [...answer];
  const katakana = chars.filter((ch) => {
    const code = ch.charCodeAt(0);
    return code >= 0x30a1 && code <= 0x30f6;
  }).length;
  return katakana > chars.length / 2 ? "katakana" : "hiragana";
}

export function KanaInput({
  value,
  onChange,
  answer,
  seed,
  disabled = false,
  onSubmit,
}: {
  value: string;
  onChange: (value: string) => void;
  // The correct answer, used only to build the candidate set.
  answer: string;
  // Stable per-question seed so candidate order does not reshuffle
  // on re-render.
  seed: string;
  disabled?: boolean;
  onSubmit?: () => void;
}) {
  const [script, setScript] = useState<Script>(() => answerScript(answer));
  const [systemOpen, setSystemOpen] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const candidates = useMemo(
    () => buildCandidates(answer, seed),
    [answer, seed],
  );

  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), 300);
    return () => window.clearTimeout(t);
  }, [flash]);

  // Opening the system keyboard is a deliberate tap on the link;
  // focus the input so the keyboard comes up right away.
  useEffect(() => {
    if (systemOpen) inputRef.current?.focus();
  }, [systemOpen]);

  const display = (ch: string) =>
    script === "katakana" ? toKatakana(ch) : ch;

  const insert = (ch: string) => {
    if (disabled || [...value].length >= MAX_LENGTH) return;
    const shown = display(ch);
    onChange(value + shown);
    setFlash(shown);
  };

  const chars = [...value];

  // Keep focus (and an open system keyboard) where it is when tapping
  // keys: preventing pointerdown's default stops the focus change,
  // the click still fires.
  const keepFocus = (e: React.PointerEvent) => e.preventDefault();

  return (
    <div className="w-full">
      {/* Answer area: entered kana sit on one underline, each one a
          button that deletes itself. */}
      <div className="mx-auto w-full max-w-sm lg:max-w-md">
        <div
          className="flex min-h-[60px] flex-wrap items-center justify-center gap-x-0.5 border-b-2 border-[var(--accent)] px-1 py-1.5"
          aria-label="已输入的假名"
        >
          {chars.length === 0 ? (
            <span className="text-base text-[var(--dim)]">
              点下方假名拼出答案
            </span>
          ) : (
            <>
              {chars.map((ch, i) => (
                <button
                  key={`${i}-${ch}`}
                  type="button"
                  disabled={disabled}
                  aria-label={`删除「${ch}」`}
                  onPointerDown={keepFocus}
                  onClick={() =>
                    onChange(chars.filter((_, j) => j !== i).join(""))
                  }
                  className="jp-serif flex min-h-11 min-w-11 items-center justify-center px-0.5 text-[34px] leading-none text-[var(--text)] active:text-[var(--bad)] lg:text-4xl"
                >
                  {ch}
                </button>
              ))}
              {!disabled && (
                <span
                  aria-hidden
                  className="ml-1 h-8 w-[2px] bg-[var(--accent)] motion-safe:animate-pulse"
                />
              )}
            </>
          )}
        </div>
        <p className="mt-1 h-4 text-center text-xs text-[var(--dim)]">
          {!disabled && chars.length > 0 ? "点已输入的假名可删掉它" : ""}
        </p>
      </div>

      {!disabled && (
        <div className="mx-auto w-full max-w-md lg:max-w-lg">
          {/* One compact control line: script toggle left,
              delete/clear right. Nothing wraps. */}
          <div className="mt-3 flex flex-nowrap items-center justify-between gap-2">
            <div
              className="flex flex-nowrap items-center gap-4"
              role="group"
              aria-label="假名种类"
            >
              {(
                [
                  ["hiragana", "平假名"],
                  ["katakana", "片假名"],
                ] as Array<[Script, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={script === key}
                  onPointerDown={keepFocus}
                  onClick={() => setScript(key)}
                  className={`min-h-11 shrink-0 whitespace-nowrap border-b-2 px-0.5 text-sm ${
                    script === key
                      ? "border-[var(--accent)] font-semibold text-[var(--accent)]"
                      : "border-transparent text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex flex-nowrap items-center">
              <button
                type="button"
                disabled={chars.length === 0}
                aria-label="删除最后一个假名"
                onPointerDown={keepFocus}
                onClick={() => onChange(chars.slice(0, -1).join(""))}
                className="hvr-link min-h-11 shrink-0 whitespace-nowrap px-2 text-sm font-medium text-[var(--accent)] disabled:opacity-40"
              >
                ⌫ 删除
              </button>
              <button
                type="button"
                disabled={chars.length === 0}
                aria-label="清空已输入的假名"
                onPointerDown={keepFocus}
                onClick={() => onChange("")}
                className="hvr-link min-h-11 shrink-0 whitespace-nowrap px-2 text-sm font-medium text-[var(--accent)] disabled:opacity-40"
              >
                清空
              </button>
            </div>
          </div>

          {/* Candidates: five across, two rows, hairline grid. Keys
              stay live after use — a kana may repeat in the answer. */}
          <div
            role="group"
            aria-label="假名候选"
            className="mt-1 grid grid-cols-5 gap-px border border-[var(--border)] bg-[var(--border)]"
          >
            {candidates.map((ch) => {
              const shown = display(ch);
              return (
                <button
                  key={ch}
                  type="button"
                  aria-label={`输入假名 ${shown}`}
                  onPointerDown={keepFocus}
                  onClick={() => insert(ch)}
                  className={`hvr-row jp-serif flex min-h-14 items-center justify-center text-[26px] leading-none active:bg-[var(--accent-soft)] lg:min-h-[72px] lg:text-[32px] ${
                    flash === shown
                      ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "bg-[var(--bg)] text-[var(--text)]"
                  }`}
                >
                  {shown}
                </button>
              );
            })}
          </div>

          {/* System IME: a quiet link until asked for, so the
              candidate grid is the one obvious way in. */}
          {systemOpen ? (
            <div className="mx-auto mt-4 flex w-full max-w-sm items-center gap-3 lg:max-w-md">
              <input
                ref={inputRef}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                placeholder="用输入法打字"
                aria-label="用系统键盘输入假名"
                autoComplete="off"
                autoCapitalize="off"
                className="jp min-w-0 flex-1 border-b border-[var(--border)] bg-transparent py-2 text-lg text-[var(--text)] outline-none placeholder:text-[15px] placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && value.trim()) onSubmit?.();
                }}
              />
              <button
                type="button"
                onClick={() => setSystemOpen(false)}
                className="hvr-link min-h-11 shrink-0 whitespace-nowrap px-1 text-sm text-[var(--dim)]"
              >
                收起
              </button>
            </div>
          ) : (
            <p className="mt-3 text-center">
              <button
                type="button"
                onClick={() => setSystemOpen(true)}
                className="hvr-link min-h-11 whitespace-nowrap px-2 text-sm text-[var(--dim)] underline underline-offset-4"
              >
                用系统键盘输入
              </button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
