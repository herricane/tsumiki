// Writing practice: stroke-order animation from KanjiVG paths, then a
// tracing canvas over a faint guide glyph. Scoring samples points along
// the guide strokes and measures how much of them the learner's ink
// covers; without stroke data it falls back to self-assessment.

import { useCallback, useEffect, useRef, useState } from "react";
import { loadStrokes, type StrokeData } from "./strokes";

const SIZE = 300; // CSS px, square

export function StrokeAnimation({
  data,
  playKey,
  perStroke = 0.7,
}: {
  data: StrokeData;
  playKey: number;
  perStroke?: number;
}) {
  const refs = useRef<Array<SVGPathElement | null>>([]);
  const [lengths, setLengths] = useState<number[]>([]);

  useEffect(() => {
    setLengths(refs.current.map((p) => (p ? p.getTotalLength() : 0)));
  }, [data, playKey]);

  return (
    <svg
      key={playKey}
      viewBox={data.viewBox}
      className="stroke-anim h-full w-full"
      role="img"
      aria-label="笔顺动画"
    >
      {/* faint full glyph underneath */}
      {data.paths.map((d, i) => (
        <path
          key={`guide-${i}`}
          d={d}
          style={{ stroke: "var(--border)", strokeWidth: 4.5 }}
        />
      ))}
      {data.paths.map((d, i) => {
        const len = lengths[i] ?? 0;
        return (
          <path
            key={`stroke-${i}`}
            ref={(el) => {
              refs.current[i] = el;
            }}
            d={d}
            style={
              len > 0
                ? {
                    strokeDasharray: len,
                    strokeDashoffset: len,
                    animation: `stroke-draw ${perStroke}s linear ${i * perStroke}s forwards`,
                  }
                : { opacity: 0 }
            }
          />
        );
      })}
      {/* stroke order numbers */}
      {data.paths.map((d, i) => (
        <StrokeNumber key={`num-${i}`} d={d} index={i} />
      ))}
    </svg>
  );
}

function StrokeNumber({ d, index }: { d: string; index: number }) {
  const ref = useRef<SVGPathElement | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (ref.current) {
      const p = ref.current.getPointAtLength(0);
      setPos({ x: p.x, y: p.y });
    }
  }, [d]);
  return (
    <>
      <path ref={ref} d={d} style={{ stroke: "none", fill: "none" }} />
      {pos && (
        <text
          x={pos.x + 2}
          y={pos.y - 2}
          fontSize="7"
          fill="var(--dim)"
          style={{ stroke: "none" }}
        >
          {index + 1}
        </text>
      )}
    </>
  );
}

interface Point {
  x: number;
  y: number;
}

export function WritingPad({
  char,
  onDone,
  onClear,
}: {
  char: string;
  // coverage in [0,1], or null when no stroke data to score against
  onDone: (coverage: number | null, drewSomething: boolean) => void;
  // Fired when the learner wipes the pad to write again.
  onClear?: () => void;
}) {
  const [data, setData] = useState<StrokeData | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadStrokes()
      .then((all) => {
        if (!cancelled) setData(all[char] ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [char]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const lastPoint = useRef<Point | null>(null);
  const inkPoints = useRef<Point[]>([]);
  const [hasInk, setHasInk] = useState(false);
  const [showAnim, setShowAnim] = useState(false);
  const [playKey, setPlayKey] = useState(0);

  // Guide sample points in viewBox coordinates, for coverage scoring.
  const guidePoints = useRef<Point[]>([]);
  const guideRef = useRef<SVGSVGElement | null>(null);
  useEffect(() => {
    guidePoints.current = [];
    if (!data || !guideRef.current) return;
    const paths = guideRef.current.querySelectorAll("path");
    paths.forEach((p) => {
      const len = p.getTotalLength();
      const steps = Math.max(4, Math.floor(len / 4));
      for (let i = 0; i <= steps; i++) {
        const pt = p.getPointAtLength((len * i) / steps);
        guidePoints.current.push({ x: pt.x, y: pt.y });
      }
    });
  }, [data]);

  const viewBoxSize = (() => {
    if (!data) return 109;
    const parts = data.viewBox.split(/\s+/).map(Number);
    return parts[2] ?? 109;
  })();

  const toLocal = useCallback(
    (e: React.PointerEvent): Point => {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      return {
        x: ((e.clientX - rect.left) / rect.width) * SIZE,
        y: ((e.clientY - rect.top) / rect.height) * SIZE,
      };
    },
    [],
  );

  const drawSegment = useCallback((from: Point, to: Point) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const scale = canvas.width / SIZE;
    ctx.strokeStyle = getComputedStyle(document.documentElement)
      .getPropertyValue("--text")
      .trim() || "#1a2332";
    ctx.lineWidth = 7 * scale;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(from.x * scale, from.y * scale);
    ctx.lineTo(to.x * scale, to.y * scale);
    ctx.stroke();
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drawing.current = true;
    const p = toLocal(e);
    lastPoint.current = p;
    inkPoints.current.push(p);
    setHasInk(true);
    drawSegment(p, p);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drawing.current || !lastPoint.current) return;
    const p = toLocal(e);
    drawSegment(lastPoint.current, p);
    inkPoints.current.push(p);
    lastPoint.current = p;
  };
  const onPointerUp = () => {
    drawing.current = false;
    lastPoint.current = null;
  };

  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    inkPoints.current = [];
    setHasInk(false);
    onClear?.();
  };

  const finish = () => {
    if (!data || guidePoints.current.length === 0) {
      onDone(null, hasInk);
      return;
    }
    // Map ink (CSS px in SIZE box) into viewBox coordinates.
    const ink = inkPoints.current.map((p) => ({
      x: (p.x / SIZE) * viewBoxSize,
      y: (p.y / SIZE) * viewBoxSize,
    }));
    const radius = viewBoxSize * 0.09;
    let covered = 0;
    for (const g of guidePoints.current) {
      const hit = ink.some(
        (p) => Math.abs(p.x - g.x) <= radius && Math.abs(p.y - g.y) <= radius &&
          Math.hypot(p.x - g.x, p.y - g.y) <= radius,
      );
      if (hit) covered++;
    }
    onDone(covered / guidePoints.current.length, hasInk);
  };

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="writing-pad relative overflow-hidden border border-[var(--border)] bg-[var(--surface)]">
        {/* 米字格 guide lines */}
        <svg className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" aria-hidden>
          <line x1="50" y1="0" x2="50" y2="100" stroke="var(--border)" strokeDasharray="3 3" />
          <line x1="0" y1="50" x2="100" y2="50" stroke="var(--border)" strokeDasharray="3 3" />
          <line x1="0" y1="0" x2="100" y2="100" stroke="var(--border)" strokeDasharray="3 3" opacity="0.5" />
          <line x1="100" y1="0" x2="0" y2="100" stroke="var(--border)" strokeDasharray="3 3" opacity="0.5" />
        </svg>
        {data ? (
          <svg
            ref={guideRef}
            viewBox={data.viewBox}
            className="absolute inset-0 h-full w-full"
            aria-hidden
          >
            {data.paths.map((d, i) => (
              <path
                key={i}
                d={d}
                fill="none"
                stroke="var(--accent)"
                strokeOpacity="0.18"
                strokeWidth="5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
          </svg>
        ) : (
          <div
            className="jp-serif absolute inset-0 flex select-none items-center justify-center text-[180px] leading-none text-[var(--accent)] opacity-15 md:text-[230px] lg:text-[270px]"
            aria-hidden
          >
            {char}
          </div>
        )}
        {showAnim && data && (
          <div className="absolute inset-0 bg-[var(--surface)]/85">
            <StrokeAnimation data={data} playKey={playKey} />
          </div>
        )}
        <canvas
          ref={canvasRef}
          width={SIZE * 2}
          height={SIZE * 2}
          className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
          aria-label={`描红画布：写「${char}」`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        />
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2">
        {data && (
          <button
            type="button"
            className="hvr-link min-h-11 px-3 py-2.5 text-[15px] font-medium text-[var(--accent)] underline underline-offset-4"
            onClick={() => {
              setShowAnim(true);
              setPlayKey((k) => k + 1);
              const totalMs = data.paths.length * 700 + 600;
              window.setTimeout(() => setShowAnim(false), totalMs);
            }}
          >
            看笔顺动画
          </button>
        )}
        <button
          type="button"
          className="hvr-link min-h-11 px-3 py-2.5 text-[15px] font-medium text-[var(--accent)] underline underline-offset-4 disabled:opacity-40 disabled:no-underline"
          onClick={clear}
          disabled={!hasInk}
        >
          清除重写
        </button>
        <button
          type="button"
          className="hvr-primary min-h-11 bg-[var(--accent)] px-6 py-2.5 text-[15px] font-medium text-[var(--on-accent)] disabled:opacity-40"
          onClick={finish}
          disabled={!hasInk}
        >
          写好了
        </button>
      </div>
      {!hasInk && (
        <p className="text-sm text-[var(--dim)]">沿着淡色字形，用手指或鼠标描一遍</p>
      )}
    </div>
  );
}

// Real tracing demo, same 米字格 + KanjiVG animation as the writing
// exercises — not a multiple-choice stand-in. 語 (14 strokes) shows
// the animation has something to teach.
export function HeroWritingDemo() {
  const [data, setData] = useState<StrokeData | null>(null);
  const [playKey, setPlayKey] = useState(0);
  useEffect(() => {
    let cancelled = false;
    loadStrokes()
      .then((all) => {
        if (!cancelled) setData(all["語"] ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <div>
      <div className="relative mx-auto aspect-square w-full max-w-[248px] overflow-hidden border border-[var(--border)] bg-[var(--surface)]">
        <svg className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" aria-hidden>
          <line x1="50" y1="0" x2="50" y2="100" stroke="var(--border)" strokeDasharray="3 3" />
          <line x1="0" y1="50" x2="100" y2="50" stroke="var(--border)" strokeDasharray="3 3" />
          <line x1="0" y1="0" x2="100" y2="100" stroke="var(--border)" strokeDasharray="3 3" opacity="0.5" />
          <line x1="100" y1="0" x2="0" y2="100" stroke="var(--border)" strokeDasharray="3 3" opacity="0.5" />
        </svg>
        {data ? (
          <div className="absolute inset-0">
            <StrokeAnimation data={data} playKey={playKey} perStroke={0.38} />
          </div>
        ) : (
          <div className="jp-serif absolute inset-0 flex select-none items-center justify-center text-[150px] leading-none text-[var(--accent)] opacity-15" aria-hidden>
            語
          </div>
        )}
      </div>
      <p className="mt-3 flex items-center justify-between text-sm text-[var(--dim)]">
        <span>「<span className="jp-serif">語</span>」14 画，课里在米字格里描一遍</span>
        <button type="button" disabled={!data} onClick={() => setPlayKey((k) => k + 1)}
          className="hvr-link min-h-11 shrink-0 px-2 font-medium text-[var(--accent)] underline underline-offset-4 disabled:opacity-40 disabled:no-underline">
          重播笔顺
        </button>
      </p>
    </div>
  );
}

