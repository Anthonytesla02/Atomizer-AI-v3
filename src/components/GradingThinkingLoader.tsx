import { useEffect, useState } from 'react';

interface GradingThinkingLoaderProps {
  /** Total display duration in ms (used to pace the progress bar & rotating labels). */
  durationMs?: number;
  /** Compact inline layout for workbook exercises inside a card. */
  compact?: boolean;
  /** Optional custom heading text. */
  title?: string;
}

const STATUS_STEPS = [
  'Checking your answers…',
  'Evaluating accuracy…',
  'Preparing your grade…',
];

export function GradingThinkingLoader({
  durationMs = 3000,
  compact = false,
  title = 'Thinking',
}: GradingThinkingLoaderProps) {
  const [stepIndex, setStepIndex] = useState(0);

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

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={`relative flex flex-col items-center justify-center text-center overflow-hidden rounded-3xl border border-white/80 bg-white/70 backdrop-blur-xl shadow-[0_12px_40px_rgba(24,34,48,0.08)] ${
        compact ? 'px-5 py-7 gap-4' : 'px-6 py-12 gap-6'
      }`}
    >
      {/* Pulsating concentric orb */}
      <div
        className={`relative flex items-center justify-center ${
          compact ? 'w-20 h-20' : 'w-28 h-28'
        }`}
        aria-hidden="true"
      >
        <span
          className="anim-think-ring absolute inset-0 rounded-full bg-[#1D4ED8]/18 border border-[#1D4ED8]/25"
          style={{ animationDelay: '0s' }}
        />
        <span
          className="anim-think-ring absolute inset-0 rounded-full bg-[#1D4ED8]/14 border border-[#1D4ED8]/20"
          style={{ animationDelay: '0.6s' }}
        />
        <span
          className="anim-think-ring absolute inset-0 rounded-full bg-[#182230]/10 border border-[#182230]/15"
          style={{ animationDelay: '1.2s' }}
        />

        {/* Breathing glass core */}
        <span
          className={`anim-think-core relative z-10 flex items-center justify-center gap-1 rounded-full bg-gradient-to-br from-[#1D4ED8] via-[#2563EB] to-[#182230] shadow-[0_10px_28px_rgba(29,78,216,0.38)] border border-white/50 ${
            compact ? 'w-11 h-11' : 'w-14 h-14'
          }`}
        >
          <span
            className="anim-think-dot w-1.5 h-1.5 rounded-full bg-white"
            style={{ animationDelay: '0s' }}
          />
          <span
            className="anim-think-dot w-1.5 h-1.5 rounded-full bg-white"
            style={{ animationDelay: '0.18s' }}
          />
          <span
            className="anim-think-dot w-1.5 h-1.5 rounded-full bg-white"
            style={{ animationDelay: '0.36s' }}
          />
        </span>
      </div>

      {/* Status text */}
      <div className="space-y-1.5 max-w-xs">
        <p className="text-base font-bold tracking-tight text-[#182230]">{title}</p>
        <p className="text-xs font-medium text-[#182230]/70 transition-opacity duration-300">
          {STATUS_STEPS[stepIndex]}
        </p>
      </div>

      {/* Smooth 3-second progress rail */}
      <div
        className="w-full max-w-[200px] h-1 rounded-full bg-[#182230]/10 overflow-hidden"
        aria-hidden="true"
      >
        <div
          className="anim-think-progress h-full origin-left rounded-full bg-gradient-to-r from-[#1D4ED8] to-[#182230]"
          style={{ animationDuration: `${durationMs}ms` }}
        />
      </div>
    </div>
  );
}
