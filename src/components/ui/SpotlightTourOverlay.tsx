import React, { useCallback, useEffect, useId, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowLeft, ArrowRight, Compass, Sparkles, X } from 'lucide-react';
import type { TourStep } from '../../utils/tourGuides';

interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface SpotlightTourOverlayProps {
  open: boolean;
  tourLabel: string;
  steps: TourStep[];
  onClose: (completed: boolean) => void;
}

const PAD = 10;

export const SpotlightTourOverlay: React.FC<SpotlightTourOverlayProps> = ({
  open,
  tourLabel,
  steps,
  onClose,
}) => {
  const maskId = useId();
  const reduced = useReducedMotion();
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<SpotlightRect | null>(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  useEffect(() => {
    if (open) {
      setStepIndex(0);
    }
  }, [open, steps]);

  const currentStep = steps[stepIndex];

  const findVisibleTarget = useCallback((targetId: string): HTMLElement | null => {
    if (typeof document === 'undefined') return null;
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-tour="${targetId}"]`)
    );
    return (
      candidates.find((el) => {
        const r = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          r.width > 0 &&
          r.height > 0 &&
          style.display !== 'none' &&
          style.visibility !== 'hidden'
        );
      }) || null
    );
  }, []);

  const measureTarget = useCallback(() => {
    if (!open || !currentStep) {
      setTargetRect(null);
      return;
    }
    const el = findVisibleTarget(currentStep.targetId);
    if (!el) {
      setTargetRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    setViewport({ width: window.innerWidth, height: window.innerHeight });
    setTargetRect({
      top: Math.max(8, r.top - PAD),
      left: Math.max(8, r.left - PAD),
      width: Math.min(window.innerWidth - 16, r.width + PAD * 2),
      height: r.height + PAD * 2,
    });
  }, [open, currentStep, findVisibleTarget]);

  // Scroll highlighted element smoothly into view whenever active step changes
  useLayoutEffect(() => {
    if (!open || !currentStep) return;
    const el = findVisibleTarget(currentStep.targetId);
    if (el) {
      el.scrollIntoView({
        behavior: reduced ? 'auto' : 'smooth',
        block: 'center',
        inline: 'nearest',
      });
    }
    measureTarget();
    const t1 = window.setTimeout(measureTarget, 180);
    const t2 = window.setTimeout(measureTarget, 420);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [open, currentStep, reduced, measureTarget, findVisibleTarget]);

  useEffect(() => {
    if (!open) return;
    const onResizeOrScroll = () => measureTarget();
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    return () => {
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
    };
  }, [open, measureTarget]);

  const handleNext = useCallback(() => {
    if (stepIndex + 1 >= steps.length) {
      onClose(true);
    } else {
      setStepIndex((i) => i + 1);
    }
  }, [stepIndex, steps.length, onClose]);

  const handleBack = useCallback(() => {
    setStepIndex((i) => Math.max(0, i - 1));
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose(false);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleNext();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, handleNext, handleBack]);

  // Allow clicking the highlighted target itself when advanceOnTargetClick is enabled
  useEffect(() => {
    if (!open || !currentStep?.advanceOnTargetClick || typeof document === 'undefined') return;
    const el = document.querySelector<HTMLElement>(`[data-tour="${currentStep.targetId}"]`);
    if (!el) return;
    const onClickTarget = () => {
      window.setTimeout(() => handleNext(), 120);
    };
    el.addEventListener('click', onClickTarget);
    return () => el.removeEventListener('click', onClickTarget);
  }, [open, currentStep, handleNext]);

  if (!open || !currentStep || typeof document === 'undefined') {
    return null;
  }

  // Compute safe floating coachmark card position beside/below/above the cutout
  const cardWidth = Math.min(368, viewport.width - 32);
  const estimatedCardHeight = 235;
  let cardTop = Math.round(viewport.height / 2 - estimatedCardHeight / 2);
  let cardLeft = Math.round(viewport.width / 2 - cardWidth / 2);

  if (targetRect) {
    const spaceBelow = viewport.height - (targetRect.top + targetRect.height);
    const spaceAbove = targetRect.top;
    const spaceRight = viewport.width - (targetRect.left + targetRect.width);

    if (currentStep.placement === 'right' && spaceRight >= cardWidth + 24) {
      cardLeft = targetRect.left + targetRect.width + 16;
      cardTop = Math.min(
        Math.max(16, targetRect.top),
        viewport.height - estimatedCardHeight - 16
      );
    } else if (
      (currentStep.placement !== 'top' && spaceBelow >= estimatedCardHeight + 24) ||
      spaceBelow >= spaceAbove
    ) {
      cardTop = Math.min(
        targetRect.top + targetRect.height + 14,
        viewport.height - estimatedCardHeight - 16
      );
      cardLeft = Math.min(
        Math.max(16, targetRect.left + targetRect.width / 2 - cardWidth / 2),
        viewport.width - cardWidth - 16
      );
    } else {
      cardTop = Math.max(16, targetRect.top - estimatedCardHeight - 14);
      cardLeft = Math.min(
        Math.max(16, targetRect.left + targetRect.width / 2 - cardWidth / 2),
        viewport.width - cardWidth - 16
      );
    }
  }

  return createPortal(
    <AnimatePresence>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${tourLabel} interactive guide`}
        data-testid="spotlight-tour-overlay"
        className="fixed inset-0 z-[90]"
      >
        {/* Full-screen dull scrim with glowing SVG cutout around highlighted target */}
        <svg
          className="fixed inset-0 w-full h-full pointer-events-none"
          width={viewport.width}
          height={viewport.height}
          aria-hidden="true"
        >
          <defs>
            <mask id={maskId}>
              <rect x="0" y="0" width={viewport.width} height={viewport.height} fill="white" />
              {targetRect && (
                <rect
                  x={targetRect.left}
                  y={targetRect.top}
                  width={Math.max(0, targetRect.width)}
                  height={Math.max(0, targetRect.height)}
                  rx="16"
                  fill="black"
                />
              )}
            </mask>
          </defs>
          <rect
            x="0"
            y="0"
            width={viewport.width}
            height={viewport.height}
            fill="rgba(23, 23, 23, 0.64)"
            mask={`url(#${maskId})`}
          />
        </svg>

        {/* Click blocker outside cutout (clicking dimmed backdrop does not accidentally trigger page buttons) */}
        <div
          className="fixed inset-0"
          onClick={() => onClose(false)}
          aria-hidden="true"
        />

        {/* Animated highlight frame around target */}
        {targetRect && (
          <motion.div
            key={`ring-${currentStep.id}`}
            initial={reduced ? false : { opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.22 }}
            style={{
              top: targetRect.top,
              left: targetRect.left,
              width: targetRect.width,
              height: targetRect.height,
            }}
            className="fixed rounded-[16px] border-2 border-[#FF7417] shadow-[0_0_0_4px_rgba(255,116,23,0.22),0_16px_40px_-8px_rgba(0,0,0,0.35)] pointer-events-none"
          >
            <span className="absolute -top-2 -right-2 flex h-4 w-4">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#FF7417] opacity-75" />
              <span className="relative inline-flex rounded-full h-4 w-4 bg-[#FF7417] border-2 border-white" />
            </span>
          </motion.div>
        )}

        {/* Coachmark Instruction Card */}
        <motion.div
          key={`card-${currentStep.id}`}
          initial={reduced ? false : { opacity: 0, y: 8, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.22 }}
          style={{
            top: cardTop,
            left: cardLeft,
            width: cardWidth,
          }}
          onClick={(e) => e.stopPropagation()}
          className="fixed rounded-[18px] border border-[#FED7AA] bg-[#FFFFFF] p-5 shadow-[0_24px_64px_-12px_rgba(0,0,0,0.36)] space-y-3.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#FFF0E5] border border-[#FED7AA] text-[#C44D00] text-[10px] font-mono-num font-bold uppercase tracking-wider">
              <Compass className="w-3 h-3" />
              Step {stepIndex + 1} of {steps.length} · First-Visit Guide
            </span>
            <button
              type="button"
              onClick={() => onClose(false)}
              aria-label="Skip walkthrough"
              className="p-1 rounded-full text-[#858585] hover:text-[#171717] hover:bg-[#F4F4F2] cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-1.5">
            <h3 className="font-heading text-base font-bold text-[#171717] leading-snug">
              {currentStep.title}
            </h3>
            <p className="text-xs text-[#3F3F46] leading-relaxed">{currentStep.instruction}</p>
            {currentStep.whyItMatters && (
              <p className="text-[11px] text-[#70706B] flex items-start gap-1.5 pt-1">
                <Sparkles className="w-3.5 h-3.5 text-[#FF7417] shrink-0 mt-0.5" />
                <span>{currentStep.whyItMatters}</span>
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#EFEFEB]">
            <button
              type="button"
              onClick={() => onClose(false)}
              className="text-[11px] font-medium text-[#858585] hover:text-[#171717] cursor-pointer"
            >
              Skip tour
            </button>
            <div className="flex items-center gap-2">
              {stepIndex > 0 && (
                <button
                  type="button"
                  onClick={handleBack}
                  className="inline-flex items-center gap-1 h-8 px-3 rounded-full border border-[#E6E6E2] bg-[#FAF9F5] hover:bg-[#EFEFEB] text-xs font-medium text-[#252525] cursor-pointer"
                >
                  <ArrowLeft className="w-3 h-3" />
                  Back
                </button>
              )}
              <button
                type="button"
                onClick={handleNext}
                className="inline-flex items-center gap-1.5 h-8 px-4 rounded-full bg-[#FF7417] hover:bg-[#E55F08] text-white text-xs font-semibold cursor-pointer shadow-xs transition-colors"
              >
                <span>{stepIndex + 1 >= steps.length ? 'Got it, Start!' : 'Next'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body
  );
};
