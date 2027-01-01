// Lightweight feedback sounds synthesized with Web Audio — no audio
// files. Short, quiet sine tones: a rising pair for a correct answer, a
// soft low step for a wrong one (never a buzzer), a small arpeggio for
// level-ups and badge unlocks. The on/off choice is a server-persisted
// setting; callers check it before playing.

let audioCtx: AudioContext | null = null;

function ensureContext(): AudioContext | null {
  try {
    if (!audioCtx) {
      const AC =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
    }
    if (audioCtx.state === "suspended") {
      void audioCtx.resume();
    }
    return audioCtx;
  } catch {
    return null;
  }
}

function tone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  peakGain: number,
) {
  const start = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, start);
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(peakGain, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start);
  osc.stop(start + duration + 0.02);
}

function play(notes: Array<[number, number, number, number]>) {
  if (typeof window === "undefined" || document.hidden) return;
  const ctx = ensureContext();
  if (!ctx) return;
  for (const [freq, offset, duration, gain] of notes) {
    tone(ctx, freq, offset, duration, gain);
  }
}

// Correct: two gentle rising notes (E6 -> A6), brighter at high combos.
export function playCorrect(combo = 0) {
  const lift = combo >= 5 ? 1.122 : 1; // +2 semitones once the combo is hot
  play([
    [1318.5 * lift, 0, 0.16, 0.045],
    [1760 * lift, 0.07, 0.22, 0.04],
  ]);
}

// Wrong: one soft low step down. Informative, not punishing.
export function playWrong() {
  play([
    [329.6, 0, 0.16, 0.03],
    [261.6, 0.09, 0.22, 0.028],
  ]);
}

// Level up / unit complete: a short four-note rise.
export function playLevelUp() {
  play([
    [880, 0, 0.18, 0.04],
    [1108.7, 0.09, 0.18, 0.04],
    [1318.5, 0.18, 0.2, 0.045],
    [1760, 0.27, 0.34, 0.05],
  ]);
}

// Badge unlock / daily goal: a stamp-like low thump plus a bright ping.
export function playUnlock() {
  play([
    [196, 0, 0.14, 0.05],
    [1568, 0.05, 0.26, 0.04],
    [2093, 0.13, 0.3, 0.032],
  ]);
}

// Perfect lesson: the level-up rise with a final held note.
export function playPerfect() {
  play([
    [1046.5, 0, 0.18, 0.04],
    [1318.5, 0.1, 0.18, 0.04],
    [1568, 0.2, 0.2, 0.045],
    [2093, 0.3, 0.45, 0.05],
  ]);
}
