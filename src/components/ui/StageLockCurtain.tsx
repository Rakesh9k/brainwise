import React, { useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowRight, Building2, CheckCircle2, Lock, Sparkles, Unlock } from 'lucide-react';
import { useBrainWise } from '../../context/BrainWiseContext';
import { getFeatureLockState } from '../../utils/logic';

interface StageLockCurtainProps {
  children: React.ReactNode;
}

/**
 * Wraps the main workspace route content. When the current route's prerequisite
 * stage has not been completed, renders the underlying page frosted & semi-transparent
 * underneath a focused, interactive Unlock Gate Card with a direct Action Key CTA
 * and a fast-track path for founders who already operate a validated business.
 */
export const StageLockCurtain: React.FC<StageLockCurtainProps> = ({ children }) => {
  const { state, navigate, updateBrain, showToast } = useBrainWise();
  const reduced = useReducedMotion();
  const lockState = useMemo(() => getFeatureLockState(state.currentRoute, state), [state]);

  const [fastTrackOpen, setFastTrackOpen] = useState(false);
  const [previewedRoutes, setPreviewedRoutes] = useState<Record<string, boolean>>({});
  const [ftBusinessName, setFtBusinessName] = useState(
    state.brain.businessName &&
      state.brain.businessName !== 'Idea Exploration Workspace' &&
      state.brain.businessName !== 'New Venture Workspace' &&
      state.brain.businessName !== 'My Venture'
      ? state.brain.businessName
      : ''
  );
  const [ftIndustry, setFtIndustry] = useState(
    state.brain.industry && state.brain.industry !== 'Idea Sandbox & Research'
      ? state.brain.industry
      : ''
  );
  const [ftAudience, setFtAudience] = useState(
    state.brain.targetAudience && state.brain.targetAudience !== 'Target Market to be validated'
      ? state.brain.targetAudience
      : ''
  );
  const [ftOffer, setFtOffer] = useState(
    state.brain.valueProposition &&
      state.brain.valueProposition !== 'Value proposition under active research.'
      ? state.brain.valueProposition
      : ''
  );

  const handleFastTrackActivate = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = ftBusinessName.trim();
    if (!cleanName) return;

    const cleanIndustry = ftIndustry.trim() || 'Technology & Consumer Goods';
    const cleanAudience = ftAudience.trim() || 'Early adopters and target buyers';
    const cleanOffer = ftOffer.trim() || `${cleanName} core product & service offering`;

    updateBrain({
      businessName: cleanName,
      industry: cleanIndustry,
      stage: 'Early Traction',
      activationState: 'ACTIVE_ESTABLISHED',
      targetAudience: cleanAudience,
      valueProposition: cleanOffer,
      overviewSummary: `${cleanName} operates in ${cleanIndustry}, serving ${cleanAudience} with ${cleanOffer}.`,
      brandPositioning: `Differentiated ${cleanIndustry} offering tailored for ${cleanAudience}.`,
      businessModel: 'Direct-to-customer & recurring growth model',
      primaryGoals:
        state.brain.primaryGoals?.length && state.brain.primaryGoals[0] !== 'Validate startup idea'
          ? state.brain.primaryGoals
          : ['Accelerate customer acquisition', 'Strengthen competitive positioning'],
    });
    setFastTrackOpen(false);
    showToast(
      `Business Brain unlocked for ${cleanName}! Competitive Intelligence & Market Watch are now active.`
    );
  };

  if (!lockState.locked) {
    return (
      <motion.div
        initial={reduced ? false : { opacity: 0.65, filter: 'blur(4px)' }}
        animate={{ opacity: 1, filter: 'blur(0px)' }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
      >
        {children}
      </motion.div>
    );
  }

  if (previewedRoutes[state.currentRoute]) {
    return (
      <div className="space-y-4">
        <div className="rounded-[16px] border border-[#FED7AA] bg-[#FFF8F3] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-[#7C2D12]">
            <Sparkles className="w-4 h-4 text-[#FF7417] shrink-0" />
            <span>
              <strong>Guided Preview:</strong> {lockState.reason}
            </span>
          </div>
          <button
            type="button"
            onClick={() =>
              navigate(
                lockState.unlockRoute,
                lockState.targetReportId ? { reportId: lockState.targetReportId } : undefined
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#FF7417] hover:bg-[#E55F08] text-white text-xs font-semibold cursor-pointer transition-colors"
          >
            <span>{lockState.ctaLabel}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
        {children}
      </div>
    );
  }

  return (
    <div className="relative min-h-[640px]" data-testid="stage-lock-curtain">
      {/* Frosted & semi-transparent preview of the underlying module */}
      <div
        aria-hidden="true"
        className="opacity-35 blur-[6px] pointer-events-none select-none transition-all duration-300 max-h-[760px] overflow-hidden"
      >
        {children}
      </div>

      {/* Floating Frosted Unlock Gate Card */}
      <div className="absolute inset-0 z-20 flex items-start justify-center pt-10 sm:pt-16 px-3 sm:px-6 bg-gradient-to-b from-[#FAFAF9]/65 via-[#FAFAF9]/45 to-[#FAFAF9]/85 backdrop-blur-[2px]">
        <motion.div
          role="dialog"
          aria-modal="false"
          aria-labelledby="stage-lock-title"
          initial={reduced ? false : { opacity: 0, y: 14, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
          className="w-full max-w-xl rounded-[24px] border border-[#FED7AA] bg-[#FFFFFF]/95 backdrop-blur-md p-6 sm:p-8 shadow-[0_24px_60px_-16px_rgba(23,23,23,0.16)] space-y-6"
        >
          <div className="flex items-start justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FFF0E5] border border-[#FED7AA] text-[#C44D00] text-[11px] font-mono-num font-bold uppercase tracking-wide">
              <Lock className="w-3.5 h-3.5" />
              {lockState.stepBadge}
            </span>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#70706B]">
              <Sparkles className="w-3.5 h-3.5 text-[#FF7417]" />
              Guided Progression
            </span>
          </div>

          <div className="space-y-2">
            <h2
              id="stage-lock-title"
              className="font-heading text-xl sm:text-2xl font-bold text-[#171717] tracking-tight"
            >
              {lockState.title}
            </h2>
            <p className="text-sm text-[#52524E] leading-relaxed">{lockState.reason}</p>
          </div>

          {/* Preview of what unlocks automatically */}
          {lockState.unlockBenefits.length > 0 && (
            <div className="rounded-[14px] border border-[#EFEFEB] bg-[#FAFAF9] p-4 space-y-2.5">
              <div className="text-[11px] font-mono-num uppercase tracking-wider text-[#858585] font-semibold">
                Unlocks inside {lockState.departmentTitle}
              </div>
              <div className="flex flex-wrap gap-2">
                {lockState.unlockBenefits.map((benefit) => (
                  <span
                    key={benefit}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-[#E6E6E2] text-xs font-medium text-[#252525]"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                    <span>{benefit}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Action Key + Fast-Track Existing Business Option */}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() =>
                navigate(
                  lockState.unlockRoute,
                  lockState.targetReportId ? { reportId: lockState.targetReportId } : undefined
                )
              }
              className="inline-flex items-center gap-2 px-5 py-3 rounded-full bg-[#FF7417] hover:bg-[#E55F08] text-white text-sm font-semibold shadow-[0_10px_24px_-6px_rgba(255,116,23,0.45)] transition-all cursor-pointer"
            >
              <span>{lockState.ctaLabel}</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() =>
                setPreviewedRoutes((prev) => ({ ...prev, [state.currentRoute]: true }))
              }
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full bg-white hover:bg-[#FAF9F5] border border-[#E6E6E2] text-xs font-semibold text-[#171717] cursor-pointer transition-colors"
            >
              Preview Module
            </button>

            <button
              type="button"
              onClick={() => navigate('dashboard')}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full bg-[#FAF9F5] hover:bg-[#EFEFEB] border border-[#E6E6E2] text-xs font-medium text-[#52524E] cursor-pointer transition-colors"
            >
              Back to Home
            </button>
          </div>

          {lockState.allowFastTrack && (
            <div className="pt-4 border-t border-[#EFEFEB]">
              {!fastTrackOpen ? (
                <button
                  type="button"
                  onClick={() => setFastTrackOpen(true)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#686864] hover:text-[#171717] transition-colors cursor-pointer"
                >
                  <Building2 className="w-3.5 h-3.5 text-[#FF7417]" />
                  <span>
                    Already have a validated idea or running business?{' '}
                    <strong className="text-[#C44D00] underline underline-offset-2">
                      Fast-track unlock Business Brain &rarr;
                    </strong>
                  </span>
                </button>
              ) : (
                <form
                  onSubmit={handleFastTrackActivate}
                  className="rounded-[14px] border border-[#E6E6E2] bg-[#FAF9F6] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#171717] inline-flex items-center gap-1.5">
                      <Unlock className="w-3.5 h-3.5 text-[#10B981]" />
                      Confirm Existing Validated Business
                    </span>
                    <button
                      type="button"
                      onClick={() => setFastTrackOpen(false)}
                      className="text-[11px] text-[#858585] hover:text-[#171717] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      required
                      value={ftBusinessName}
                      onChange={(e) => setFtBusinessName(e.target.value)}
                      placeholder="Business / Brand Name *"
                      className="h-9 px-3 rounded-[8px] border border-[#E6E6E2] bg-white text-xs text-[#171717] focus:outline-none focus:border-[#FF7417]"
                    />
                    <input
                      type="text"
                      value={ftIndustry}
                      onChange={(e) => setFtIndustry(e.target.value)}
                      placeholder="Industry (e.g. D2C Skincare, SaaS)"
                      className="h-9 px-3 rounded-[8px] border border-[#E6E6E2] bg-white text-xs text-[#171717] focus:outline-none focus:border-[#FF7417]"
                    />
                    <input
                      type="text"
                      value={ftAudience}
                      onChange={(e) => setFtAudience(e.target.value)}
                      placeholder="Target Customer (e.g. Urban pet owners)"
                      className="h-9 px-3 rounded-[8px] border border-[#E6E6E2] bg-white text-xs text-[#171717] focus:outline-none focus:border-[#FF7417]"
                    />
                    <input
                      type="text"
                      value={ftOffer}
                      onChange={(e) => setFtOffer(e.target.value)}
                      placeholder="Core Offer / Value Proposition"
                      className="h-9 px-3 rounded-[8px] border border-[#E6E6E2] bg-white text-xs text-[#171717] focus:outline-none focus:border-[#FF7417]"
                    />
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={!ftBusinessName.trim()}
                      className="inline-flex items-center gap-1.5 h-8 px-4 rounded-full bg-[#171717] hover:bg-[#27272A] text-white text-xs font-semibold cursor-pointer disabled:opacity-45"
                    >
                      <Unlock className="w-3.5 h-3.5 text-[#10B981]" />
                      <span>Confirm &amp; Unlock Business Brain</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </motion.div>
      </div>
    </div>
  );
};
