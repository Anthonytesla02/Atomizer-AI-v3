import { useEffect, useMemo, useState } from 'react';

interface GradingThinkingLoaderProps {
  /** Total display duration in ms (used to pace the rotating status labels & progress rail). */
  durationMs?: number;
  /** Compact inline layout for workbook exercises inside a card. */
  compact?: boolean;
  /** Optional custom heading text inside the pill. */
  title?: string;
}

const GRID_SIZE = 7;
const CENTER = (GRID_SIZE - 1) / 2; // 3

const STATUS_STEPS = [
  'Checking your answers…',
  'Evaluating accuracy…',
  'Preparing your grade…',
];

/**
 * Recreates the top pulsating 7x7 LED dot-matrix "Thinking" pill loader from the
 * user's reference video, recolored to match Atomize's cobalt blue & slate palette
 * inside a frosted dark-glass pill with a shimmering label.
 */
export function GradingThinkingLoader({
  durationMs = 3000,
  compact = false,
  title = 'Thinking',
}: GradingThinkingLoaderProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [phase, setPhase] = useState(0);

  // Precompute normalized distance from center for each of the 49 LED cells
  const cells = useMemo(() => {
    const out: Array<{ row: number; col: number; dist: number }> = [];
    for (let row = 0; row < GRID_SIZE; row++) {
      for (let col = 0; col < GRID_SIZE; col++) {
        const dist = Math.hypot(row - CENTER, col - CENTER);
        out.push({ row, col, dist });
      }
    }
    return out;
  }, []);

  useEffect(() => {
    setStepIndex(0);
    const intervalMs = Math.max(400, Math.floor(durationMs / STATUS_STEPS.length));
    const t1 = window.setTimeout(() => setStepIndex(1), intervalMs);
    const t2 = window.setTimeout(() => setStepIndex(2), intervalMs * 2);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [durationMs]);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      setPhase(2.2);
      return;
    }

    let rafId = 0;
    const start = performance.now();
    // Smooth continuous outward radial pulse matching the reference video (~1.65s cycle)
    const tick = (now: number) => {
      const elapsedSec = (now - start) / 1000;
      const cycle = (elapsedSec * 0.68) % 1; // 0..1
      setPhase(cycle * 5.2);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={`glass-card flex flex-col items-center justify-center text-center rounded-3xl ${
        compact ? 'px-5 py-7 gap-4' : 'px-6 py-11 gap-5'
      }`}
    >
      {/* Top-style pulsating 7x7 dot-matrix "Thinking" pill recolored in Atomize blues */}
      <div
        className={`glass-dark-pill inline-flex items-center rounded-full ${
          compact ? 'gap-4 pl-5 pr-7 py-3.5' : 'gap-5 pl-6 pr-9 py-4'
        }`}
      >
        <div
          className={`grid grid-cols-7 shrink-0 ${compact ? 'gap-[3px]' : 'gap-[4px]'}`}
          aria-hidden="true"
        >
          {cells.map((cell) => {
            // Sharp-yet-soft ring wave expanding outward from center (3, 3)
            const delta = Math.abs(cell.dist - phase);
            const primary = Math.exp(-(delta * delta) / 0.58);
            // Subtle trailing echo so the ring feels luminous like an LED matrix
            const trailDelta = Math.abs(cell.dist - (phase - 0.85));
            const trail = Math.exp(-(trailDelta * trailDelta) / 0.8) * 0.3;
            // Subtle second wrap wave right as outer ring completes
            const wrapDelta = Math.abs(cell.dist - (phase - 5.2));
            const wrap = Math.exp(-(wrapDelta * wrapDelta) / 0.58) * 0.85;
            const intensity = Math.min(1, Math.max(primary, trail, wrap));

            let bg = 'rgba(96, 165, 250, 0.14)';
            let shadow = 'none';
            if (intensity > 0.78) {
              bg = '#DBEAFE'; // crisp ice-blue peak pixel
              shadow = `0 0 ${compact ? 7 : 9}px rgba(96, 165, 250, 0.95), 0 0 2px rgba(255, 255, 255, 0.9)`;
            } else if (intensity > 0.5) {
              bg = '#60A5FA'; // vibrant sky blue
              shadow = `0 0 ${compact ? 5 : 7}px rgba(59, 130, 246, 0.78)`;
            } else if (intensity > 0.25) {
              bg = '#2563EB'; // strong cobalt
              shadow = `0 0 4px rgba(29, 78, 216, 0.55)`;
            } else if (intensity > 0.1) {
              bg = 'rgba(29, 78, 216, 0.42)';
            }

            return (
              <span
                key={`${cell.row}-${cell.col}`}
                className={`block rounded-[2px] ${compact ? 'w-[4.5px] h-[4.5px]' : 'w-[5.5px] h-[5.5px]'}`}
                style={{
                  backgroundColor: bg,
                  boxShadow: shadow,
                }}
              />
            );
          })}
        </div>

        <span
          className={`anim-thinking-shimmer font-semibold tracking-tight select-none ${
            compact ? 'text-[22px] leading-none' : 'text-[28px] leading-none'
          }`}
        >
          {title}
        </span>
      </div>

      {/* Subtle status subtitle & 3-second progress rail */}
      <div className="space-y-2.5 w-full max-w-[220px]">
        <p className="text-xs font-medium text-[#182230]/75 transition-opacity duration-300">
          {STATUS_STEPS[stepIndex]}
        </p>
        <div
          className="w-full h-1 rounded-full bg-[#182230]/12 overflow-hidden"
          aria-hidden="true"
        >
          <div
            className="anim-think-progress h-full origin-left rounded-full bg-gradient-to-r from-[#1D4ED8] via-[#3B82F6] to-[#60A5FA]"
            style={{ animationDuration: `${durationMs}ms` }}
          />
        </div>
      </div>
    </div>
  );
}
