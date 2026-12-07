import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { CheckCircle2, Loader2, X } from 'lucide-react';
import { FluidProgress, IntelligenceOrb } from './DesignSystem';

export interface ValidationProgressPanelProps {
  ideaPrompt: string;
  stages: string[];
  stageIdx: number;
  badgeText?: string;
  subtitle?: string;
  isComplete?: boolean;
  onCancel?: () => void;
}

export const ValidationProgressPanel: React.FC<ValidationProgressPanelProps> = ({
  ideaPrompt,
  stages,
  stageIdx,
  badgeText = 'Live AI Validation Telemetry',
  subtitle = 'Benchmarking market sizing, competitor white space, unit economics, and risk flags…',
  isComplete = false,
  onCancel,
}) => {
  const reduced = useReducedMotion();
  const safeIdx = Math.min(Math.max(0, stageIdx), Math.max(0, stages.length - 1));
  const progressValue = isComplete
    ? 100
    : Math.min(96, Math.round(((safeIdx + 1) / Math.max(1, stages.length)) * 100));

  return (
    <motion.div
      role="status"
      aria-live="polite"
      data-testid="validation-progress-panel"
      initial={reduced ? false : { opacity: 0, y: 10, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={reduced ? undefined : { opacity: 0, y: -8, scale: 0.99 }}
      transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
      className="relative max-w-2xl mx-auto py-4 sm:py-6 space-y-6 text-center"
    >
      <div className="flex items-center justify-center gap-2 flex-wrap">
        <span
          className={`inline-flex items-center gap-2 px-3.5 py-1 rounded-full border text-xs font-semibold transition-colors ${
            isComplete
              ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#1E6543]'
              : 'bg-[#FFF0E5] border-[#FFD6BA] text-[#C44D00]'
          }`}
        >
          {isComplete ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-[#1E6543]" />
          ) : (
            <IntelligenceOrb size="sm" state="thinking" />
          )}
          <span>{isComplete ? 'Report Ready · Revealing Results' : badgeText}</span>
        </span>
      </div>

      <div className="space-y-1.5">
        <h3 className="font-heading text-xl sm:text-2xl font-bold text-[#171717] break-words">
          {isComplete ? 'Validation Ready for ' : 'Validating '}
          &ldquo;{ideaPrompt}&rdquo;
        </h3>
        <p className="text-xs sm:text-sm text-[#686864]">
          {isComplete
            ? 'All validation stages complete. Opening your interactive results…'
            : stages[safeIdx]
              ? `${stages[safeIdx]} — ${subtitle}`
              : subtitle}
        </p>
      </div>

      <div className="max-w-lg mx-auto space-y-3 text-left">
        <div className="flex items-center justify-between text-[11px] font-mono-num text-[#686864]">
          <span>
            Stage {safeIdx + 1} of {stages.length}
          </span>
          <span className="font-semibold text-[#C44D00]">{progressValue}%</span>
        </div>

        <FluidProgress value={progressValue} activeShimmer={!isComplete} />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
          {stages.map((stageLabel, idx) => {
            const isDone = isComplete || idx < safeIdx;
            const isCurrent = !isComplete && idx === safeIdx;
            return (
              <motion.div
                key={stageLabel}
                animate={
                  isCurrent && !reduced
                    ? { borderColor: ['#FF7417', '#FFB07A', '#FF7417'] }
                    : undefined
                }
                transition={{ duration: 1.4, repeat: Infinity }}
                className={`flex items-center gap-2 px-3 py-2 rounded-[10px] border text-xs transition-all ${
                  isCurrent
                    ? 'border-[#FF7417] bg-white text-[#171717] font-semibold shadow-2xs ring-2 ring-[#FF7417]/12'
                    : isDone
                      ? 'border-[#D1FAE5] bg-[#ECFDF5]/65 text-[#1E6543]'
                      : 'border-[#EAEAE7] bg-white/60 text-[#858585]'
                }`}
              >
                {isDone ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[#1E6543]" />
                ) : isCurrent ? (
                  <Loader2 className="w-3.5 h-3.5 shrink-0 text-[#FF7417] animate-spin" />
                ) : (
                  <span className="w-3.5 h-3.5 rounded-full border border-[#D4D4CE] shrink-0" />
                )}
                <span className="truncate flex-1">{stageLabel}</span>
              </motion.div>
            );
          })}
        </div>

        {onCancel && !isComplete && (
          <div className="pt-2 flex justify-center">
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium text-[#686864] hover:text-[#171717] hover:bg-[#EFEFEB] transition-colors cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>Cancel &amp; edit idea</span>
            </button>
          </div>
        )}
      </div>
    </motion.div>
  );
};
