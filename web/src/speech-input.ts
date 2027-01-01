// Microphone input for read-aloud （跟读） exercises.
//
// Two paths, chosen by what the environment actually supports:
//   1. Web Speech Recognition (Chrome desktop/Android) — transcribes and
//      the UI scores it against the target text.
//   2. MediaRecorder capture + playback self-assessment — for Android
//      WebView and other environments where recognition is missing or
//      its service is unavailable. This path never pretends to
//      recognize; the UI labels it 录音回放自评.
//
// Every failure is a SpeechInputError with a specific, user-readable
// Chinese message (permission denied / no microphone / service
// unavailable / nothing heard), never a silent no-op. Errors that mean
// "recognition cannot work here" carry fallbackToRecording so the UI
// can switch modes automatically and say why.

export type SpeechInputPhase =
  | "requesting-permission"
  | "starting-recognition"
  | "listening"
  | "recognizing";

export class SpeechInputError extends Error {
  readonly code: string;
  readonly fallbackToRecording: boolean;
  // True when the error means recognition cannot work in this
  // environment at all (embedded WebView service missing/aborted,
  // network service unreachable, ...). The UI then remembers the
  // recording preference locally so later 跟读 questions go straight
  // to 录音自评 instead of failing recognition first every time.
  readonly environmentUnsupported: boolean;

  constructor(
    message: string,
    code: string,
    fallbackToRecording = false,
    environmentUnsupported = false,
  ) {
    super(message);
    this.name = "SpeechInputError";
    this.code = code;
    this.fallbackToRecording = fallbackToRecording;
    this.environmentUnsupported = environmentUnsupported;
  }
}

// Per-device memory of "recognition does not work here": once an
// environment-class recognition error fires (or the learner manually
// picks recording), 跟读 defaults to 录音回放自评 on this device/browser.
// Stored locally on purpose — desktop Chrome keeps recognition while
// the Muse app's embedded browser uses recording. The learner can
// still switch back manually （改用语音识别）, which clears it.
const RECORDING_PREF_KEY = "ja-speak-recording-pref";

export function recordingPreferred(): boolean {
  try {
    return window.localStorage.getItem(RECORDING_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberRecordingPreferred(): void {
  try {
    window.localStorage.setItem(RECORDING_PREF_KEY, "1");
  } catch {
    /* storage unavailable (sandboxed iframe): preference just won't stick */
  }
}

export function clearRecordingPreferred(): void {
  try {
    window.localStorage.removeItem(RECORDING_PREF_KEY);
  } catch {
    /* ignore */
  }
}

function micError(err: unknown): SpeechInputError {
  const name =
    err instanceof DOMException
      ? err.name
      : err instanceof Error
        ? err.name
        : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return new SpeechInputError(
        "麦克风权限被拒绝，没有弹窗的话多半是应用层没放行。请去系统设置开启 Muse 的麦克风权限（安卓：设置 → 应用 → Muse → 权限 → 麦克风；苹果：设置 → Muse → 麦克风；桌面浏览器则在站点设置里允许麦克风），开好后再试；也可以直接自评通过。",
        "permission-denied",
        true,
      );
    case "NotFoundError":
    case "DevicesNotFoundError":
      return new SpeechInputError(
        "没有找到可用的麦克风，请确认设备有麦克风后重试；也可以直接自评通过。",
        "no-microphone",
      );
    case "NotReadableError":
    case "TrackStartError":
      return new SpeechInputError(
        "麦克风被其他应用占用或暂时无法读取，关掉占用麦克风的应用后再试；也可以直接自评通过。",
        "microphone-busy",
      );
    case "AbortError":
      return new SpeechInputError(
        "麦克风启动被中断，请再试一次；也可以直接自评通过。",
        "microphone-aborted",
      );
    default:
      return new SpeechInputError(
        `麦克风启动失败${name ? `（${name}）` : ""}，请再试一次；也可以直接自评通过。`,
        "microphone-error",
      );
  }
}

function hasGetUserMedia(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

async function requestMicrophoneStream(): Promise<MediaStream> {
  if (typeof window !== "undefined" && !window.isSecureContext) {
    throw new SpeechInputError(
      "当前页面不是安全连接（HTTPS），浏览器不允许使用麦克风；可以先自评通过。",
      "insecure-context",
    );
  }
  if (!hasGetUserMedia()) {
    throw new SpeechInputError(
      "当前环境不支持使用麦克风录音；可以先自评通过。",
      "microphone-unsupported",
    );
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    throw micError(err);
  }
}

function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop());
}

// ---- Recording (fallback path) ----

export function recordingAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    hasGetUserMedia() &&
    typeof MediaRecorder !== "undefined"
  );
}

export interface RecordedAudio {
  blob: Blob;
  url: string;
  durationMs: number;
}

export interface RecordingSession {
  stop: () => Promise<RecordedAudio>;
  cancel: () => void;
}

const RECORDER_MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
  "audio/ogg",
];

// Requests the microphone and starts capturing. Resolves once recording
// is actually running, so the UI can show 请求权限 → 录音中 distinctly.
export async function startRecording(): Promise<RecordingSession> {
  const stream = await requestMicrophoneStream();
  const mimeType = RECORDER_MIME_CANDIDATES.find((candidate) => {
    try {
      return MediaRecorder.isTypeSupported(candidate);
    } catch {
      return false;
    }
  });

  let recorder: MediaRecorder;
  try {
    recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);
  } catch {
    try {
      recorder = new MediaRecorder(stream);
    } catch (err) {
      stopStream(stream);
      throw new SpeechInputError(
        `当前环境无法启动录音${err instanceof Error && err.name ? `（${err.name}）` : ""}；可以先自评通过。`,
        "recorder-unsupported",
      );
    }
  }

  const chunks: Blob[] = [];
  const startedAt = Date.now();
  let cancelled = false;
  let stopPromise: Promise<RecordedAudio> | null = null;
  let rejectStop: ((err: Error) => void) | null = null;

  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  recorder.onerror = () => {
    stopStream(stream);
    rejectStop?.(
      new SpeechInputError(
        "录音过程中出错，没有录到声音，请再试一次；也可以直接自评通过。",
        "recording-error",
      ),
    );
  };

  try {
    recorder.start(250);
  } catch (err) {
    stopStream(stream);
    throw new SpeechInputError(
      `录音启动失败${err instanceof Error && err.name ? `（${err.name}）` : ""}，请再试一次；也可以直接自评通过。`,
      "recording-start-failed",
    );
  }

  return {
    stop: () => {
      if (stopPromise) return stopPromise;
      stopPromise = new Promise<RecordedAudio>((resolve, reject) => {
        rejectStop = reject;
        recorder.onstop = () => {
          stopStream(stream);
          if (cancelled) {
            reject(new SpeechInputError("录音已取消", "cancelled"));
            return;
          }
          const blob = new Blob(chunks, {
            type: recorder.mimeType || mimeType || "audio/webm",
          });
          if (blob.size === 0) {
            reject(
              new SpeechInputError(
                "没有录到声音，请靠近麦克风再录一次；也可以直接自评通过。",
                "empty-recording",
              ),
            );
            return;
          }
          resolve({
            blob,
            url: URL.createObjectURL(blob),
            durationMs: Date.now() - startedAt,
          });
        };
        if (recorder.state === "inactive") {
          recorder.onstop?.(new Event("stop"));
        } else {
          recorder.stop();
        }
      });
      return stopPromise;
    },
    cancel: () => {
      cancelled = true;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          stopStream(stream);
        }
      } else {
        stopStream(stream);
      }
      rejectStop?.(new SpeechInputError("录音已取消", "cancelled"));
    },
  };
}

// ---- Speech recognition (primary path) ----

interface RecognitionAlternative {
  transcript: string;
}

interface RecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: RecognitionAlternative;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  onresult:
    | ((event: {
        resultIndex: number;
        results: ArrayLike<RecognitionResultLike>;
      }) => void)
    | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}

function recognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return typeof ctor === "function"
    ? (ctor as new () => SpeechRecognitionLike)
    : null;
}

export function recognitionAvailable(): boolean {
  return recognitionCtor() !== null;
}

export interface RecognitionOutcome {
  transcript: string;
  alternatives: string[];
}

export interface RecognitionSession {
  promise: Promise<RecognitionOutcome>;
  stop: () => void;
  cancel: () => void;
}

function recognitionError(code: string): SpeechInputError {
  switch (code) {
    case "not-allowed":
      // The getUserMedia preflight already passed or was skipped, so a
      // service-level not-allowed is the environment refusing
      // recognition rather than the learner denying the microphone.
      return new SpeechInputError(
        "麦克风权限被拒绝（not-allowed）。请去系统设置开启 Muse 的麦克风权限（安卓：设置 → 应用 → Muse → 权限 → 麦克风；苹果：设置 → Muse → 麦克风），也可以直接自评通过。",
        code,
        true,
      );
    case "service-not-allowed":
      return new SpeechInputError(
        "这个环境里的语音识别服务不可用（service-not-allowed），常见于应用内嵌浏览器。",
        code,
        true,
        true,
      );
    case "network":
      return new SpeechInputError(
        "语音识别服务连接失败（network），可能是网络问题或当前环境不支持在线识别。",
        code,
        true,
        true,
      );
    case "language-not-supported":
      return new SpeechInputError(
        "当前环境的语音识别不支持日语（language-not-supported）。",
        code,
        true,
        true,
      );
    case "audio-capture":
      return new SpeechInputError(
        "没有找到可用的麦克风，或麦克风被其他应用占用（audio-capture）；也可以直接自评通过。",
        code,
      );
    case "no-speech":
      return new SpeechInputError(
        "没有听到声音（no-speech）。请靠近麦克风，大声读出来再试一次。",
        code,
      );
    case "aborted":
      // In the Muse app's embedded browser recognition aborts
      // instantly with no permission prompt — retrying never helps,
      // so this is an environment failure, not a transient one.
      return new SpeechInputError(
        "语音识别被中断（aborted），当前环境不支持语音识别。",
        code,
        true,
        true,
      );
    default:
      return new SpeechInputError(`语音识别出错（${code}）。`, code, true, true);
  }
}

// Starts one recognition attempt. Phases are reported as they happen:
// requesting-permission (explicit getUserMedia preflight, so a denied
// permission is diagnosed before recognition starts) → listening →
// recognizing. Interim transcripts stream through onInterim.
export function startRecognitionJa(callbacks: {
  onPhase?: (phase: SpeechInputPhase) => void;
  onInterim?: (transcript: string) => void;
} = {}): RecognitionSession {
  let rec: SpeechRecognitionLike | null = null;
  let settled = false;
  let cancelled = false;
  let stopRequested = false;
  let started = false;
  let interimTranscript = "";
  let startWatchdog: number | null = null;
  let listenTimer: number | null = null;
  let settleTimer: number | null = null;

  let resolvePromise: (outcome: RecognitionOutcome) => void = () => {};
  let rejectPromise: (err: Error) => void = () => {};
  const promise = new Promise<RecognitionOutcome>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });

  const clearTimers = () => {
    if (startWatchdog !== null) window.clearTimeout(startWatchdog);
    if (listenTimer !== null) window.clearTimeout(listenTimer);
    if (settleTimer !== null) window.clearTimeout(settleTimer);
    startWatchdog = listenTimer = settleTimer = null;
  };

  const settleResolve = (outcome: RecognitionOutcome) => {
    if (settled) return;
    settled = true;
    clearTimers();
    resolvePromise(outcome);
  };

  const settleReject = (err: Error) => {
    if (settled) return;
    settled = true;
    clearTimers();
    rejectPromise(err);
  };

  const phase = (next: SpeechInputPhase) => {
    if (!settled && !cancelled) callbacks.onPhase?.(next);
  };

  // After stop()/speech-end, give the service a few seconds to deliver
  // a final result before declaring 没听清.
  const armSettleTimer = () => {
    if (settleTimer !== null) return;
    settleTimer = window.setTimeout(() => {
      if (interimTranscript.trim()) {
        settleResolve({
          transcript: interimTranscript.trim(),
          alternatives: [interimTranscript.trim()],
        });
      } else {
        settleReject(
          new SpeechInputError(
            "没有听清（识别超时）。请靠近麦克风，大声读出来再试一次。",
            "recognition-timeout",
          ),
        );
      }
    }, 5000);
  };

  const requestStop = () => {
    if (settled || cancelled) return;
    stopRequested = true;
    phase("recognizing");
    armSettleTimer();
    try {
      rec?.stop();
    } catch {
      /* already stopped; settle timer / onend will finish */
    }
  };

  const markStarted = () => {
    if (started || settled) return;
    started = true;
    if (startWatchdog !== null) {
      window.clearTimeout(startWatchdog);
      startWatchdog = null;
    }
    phase("listening");
    // Hard cap so the UI never sits in 正在听 forever.
    listenTimer = window.setTimeout(requestStop, 20000);
  };

  void (async () => {
    try {
      phase("requesting-permission");
      // Explicit permission preflight where getUserMedia exists: a
      // denied/blocked microphone is reported precisely instead of
      // surfacing as an instant, unexplained recognition failure.
      // The stream is released immediately; recognition opens its own.
      if (hasGetUserMedia()) {
        const stream = await requestMicrophoneStream();
        stopStream(stream);
      }
      if (cancelled) {
        settleReject(new SpeechInputError("已取消", "cancelled"));
        return;
      }
      const Ctor = recognitionCtor();
      if (!Ctor) {
        throw new SpeechInputError(
          "当前环境不支持语音识别（没有 SpeechRecognition）。",
          "recognition-unsupported",
          true,
          true,
        );
      }
      rec = new Ctor();
      rec.lang = "ja-JP";
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 3;

      rec.onstart = markStarted;
      rec.onaudiostart = markStarted;
      rec.onspeechstart = markStarted;
      rec.onspeechend = () => {
        phase("recognizing");
        armSettleTimer();
      };
      rec.onresult = (event) => {
        markStarted();
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (!result) continue;
          if (result.isFinal) {
            const alternatives: string[] = [];
            for (let j = 0; j < result.length; j++) {
              const text = result[j]?.transcript?.trim();
              if (text) alternatives.push(text);
            }
            phase("recognizing");
            if (alternatives.length > 0) {
              settleResolve({
                transcript: alternatives[0] ?? "",
                alternatives,
              });
            } else {
              settleReject(recognitionError("no-speech"));
            }
            try {
              rec?.stop();
            } catch {
              /* done */
            }
            return;
          }
          interim += result[0]?.transcript ?? "";
        }
        if (interim) {
          interimTranscript = interim;
          callbacks.onInterim?.(interim);
        }
      };
      rec.onerror = (event) => {
        if (cancelled || settled) return;
        // A user-requested stop often surfaces as "aborted"; the final
        // result or onend is still coming, so don't fail yet.
        if (event.error === "aborted" && stopRequested) {
          armSettleTimer();
          return;
        }
        settleReject(recognitionError(event.error));
      };
      rec.onend = () => {
        if (cancelled || settled) return;
        if (interimTranscript.trim()) {
          settleResolve({
            transcript: interimTranscript.trim(),
            alternatives: [interimTranscript.trim()],
          });
        } else {
          settleReject(recognitionError("no-speech"));
        }
      };

      // Some embedded browsers expose the constructor but never start
      // the service and never error — that was the original "tap does
      // nothing" bug. Watchdog turns it into a diagnosed fallback.
      startWatchdog = window.setTimeout(() => {
        if (!started && !settled && !cancelled) {
          try {
            rec?.abort();
          } catch {
            /* ignore */
          }
          settleReject(
            new SpeechInputError(
              "语音识别服务没有响应（启动超时），这个环境可能不支持在线识别。",
              "recognition-start-timeout",
              true,
              true,
            ),
          );
        }
      }, 8000);

      phase("starting-recognition");
      try {
        rec.start();
      } catch (err) {
        throw new SpeechInputError(
          `语音识别启动失败${err instanceof Error && err.name ? `（${err.name}）` : ""}。`,
          "recognition-start-failed",
          true,
          true,
        );
      }
    } catch (err) {
      settleReject(
        err instanceof Error
          ? err
          : new SpeechInputError("语音识别启动失败，请再试一次。", "unknown"),
      );
    }
  })();

  return {
    promise,
    stop: requestStop,
    cancel: () => {
      cancelled = true;
      try {
        rec?.abort();
      } catch {
        try {
          rec?.stop();
        } catch {
          /* ignore */
        }
      }
      settleReject(new SpeechInputError("已取消", "cancelled"));
    },
  };
}
