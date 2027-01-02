// KanjiVG stroke paths, lazy-loaded: 432KB of JSON that only the
// writing pad needs, so it ships as its own chunk fetched on first
// use instead of inflating the entry bundle every visit parses.

export interface StrokeData {
  viewBox: string;
  paths: string[];
}

let cache: Promise<Record<string, StrokeData>> | null = null;

export function loadStrokes(): Promise<Record<string, StrokeData>> {
  if (!cache) {
    cache = import("./strokes-pack").then((m) => m.loadStrokesJson()).then((mod) => {
      const root = (mod.default ?? {}) as Record<
        string,
        { viewBox?: string; paths?: string[] }
      >;
      const out: Record<string, StrokeData> = {};
      for (const [char, v] of Object.entries(root)) {
        if (Array.isArray(v.paths) && v.paths.length > 0) {
          out[char] = { viewBox: v.viewBox || "0 0 109 109", paths: v.paths };
        }
      }
      return out;
    });
  }
  return cache;
}
