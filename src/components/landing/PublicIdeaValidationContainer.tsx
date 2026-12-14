import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Compass,
  Globe,
  Loader2,
  Lock,
  Paperclip,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Swords,
  Target,
} from 'lucide-react';
import { useBrainWise } from '../../context/BrainWiseContext';
import { fetchTrendingStartupIdeasApi, publicValidateIdeaApi } from '../../utils/aiClient';
import {
  INDIA_FIRST_GEO_PRESETS,
  isIndiaGeography,
  resolveIdeaGeography,
} from '../../utils/geography';
import { buildDynamicDossier } from '../../utils/logic';
import { INITIAL_BRAINWISE_STATE } from '../../data/mockData';
import type {
  PendingValidationPreview,
  PublicValidationTeaser,
  TrendingStartupIdea,
} from '../../types/brainwise';
import { StatusBadge } from '../ui/DesignSystem';
import { ValidationProgressPanel } from '../ui/ValidationProgressPanel';

const PUBLIC_RESEARCH_STAGES = [
  'Understanding the idea',
  'Investigating market demand',
  'Analysing customers',
  'Identifying competitors',
  'Researching pricing',
  'Identifying market gaps',
  'Evaluating risks',
  'Preparing the final report',
];

const DEFAULT_TRENDING_PRESETS: TrendingStartupIdea[] = [
  {
    id: 'pub-preset-telemedicine',
    label: 'Telemedicine in rural areas',
    prompt: 'Telemedicine platform for rural areas in India with offline clinic sync',
    sourcePlatform: 'Quora',
    sourceCommunity: 'Quora Startups',
    trendSignal: 'Popular healthcare access topic on Quora',
  },
  {
    id: 'pub-preset-ai-accounting',
    label: 'AI accounting for SMEs',
    prompt: 'Automated AI bookkeeping and invoice reconciliation for boutique agencies',
    sourcePlatform: 'Reddit',
    sourceCommunity: 'r/SaaS',
    trendSignal: 'Trending B2B pain point on r/SaaS',
  },
  {
    id: 'pub-preset-artisan-chocolate',
    label: 'Artisanal chocolate D2C',
    prompt: 'Direct-to-consumer single-origin bean-to-bar chocolate subscription',
    sourcePlatform: 'Reddit',
    sourceCommunity: 'r/Entrepreneur',
    trendSignal: 'Active D2C niche discussion on r/Entrepreneur',
  },
  {
    id: 'pub-preset-coffee-sub',
    label: 'Specialty coffee subscription',
    prompt: 'White-label specialty cold brew subscription for boutique co-working spaces',
    sourcePlatform: 'IndieHackers',
    sourceCommunity: 'IndieHackers',
    trendSignal: 'Discussed B2B subscription model',
  },
];

export const PublicIdeaValidationContainer: React.FC = () => {
  const { navigate, loginWithGoogle, pendingValidationPreview, setPendingValidationPreview } =
    useBrainWise();

  const [quickIdeaInput, setQuickIdeaInput] = useState(
    pendingValidationPreview?.teaser.ideaSummary || ''
  );
  const [isContextDrawerOpen, setIsContextDrawerOpen] = useState(false);
  const [contextGeography, setContextGeography] = useState('India (Pan-India)');
  const [hasCustomGeography, setHasCustomGeography] = useState(false);
  const [previewCustomGeo, setPreviewCustomGeo] = useState('');
  const [contextAudience, setContextAudience] = useState('');
  const [contextBudget, setContextBudget] = useState('Bootstrapped (Lean Pilot)');

  const [trendingIdeas, setTrendingIdeas] =
    useState<TrendingStartupIdea[]>(DEFAULT_TRENDING_PRESETS);
  const [trendingSourceMode, setTrendingSourceMode] = useState<
    'LIVE_FORUMS' | 'AI_GROUNDED' | 'CURATED_FALLBACK'
  >('CURATED_FALLBACK');
  const [isLoadingTrendingIdeas, setIsLoadingTrendingIdeas] = useState(false);

  const reduced = useReducedMotion();
  const [phase, setPhase] = useState<'idle' | 'generating' | 'ready_locked'>(
    pendingValidationPreview ? 'ready_locked' : 'idle'
  );
  const [stageIdx, setStageIdx] = useState(0);
  const [isCompleting, setIsCompleting] = useState(false);
  const [isShaking, setIsShaking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isGoogleSigningIn, setIsGoogleSigningIn] = useState(false);
  const [activePreview, setActivePreview] = useState<PendingValidationPreview | null>(
    pendingValidationPreview
  );
  const activeRunRef = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setIsLoadingTrendingIdeas(true);
    fetchTrendingStartupIdeasApi()
      .then((res) => {
        if (cancelled) return;
        if (res && Array.isArray(res.ideas) && res.ideas.length > 0) {
          setTrendingIdeas(res.ideas);
          setTrendingSourceMode(res.sourceMode || 'LIVE_FORUMS');
        }
      })
      .catch((err) => {
        console.warn('Public trending forum ideas fetch note:', err);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingTrendingIdeas(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleRefreshTrending = async () => {
    setIsLoadingTrendingIdeas(true);
    try {
      const res = await fetchTrendingStartupIdeasApi({ refresh: true });
      if (res && Array.isArray(res.ideas) && res.ideas.length > 0) {
        setTrendingIdeas(res.ideas);
        setTrendingSourceMode(res.sourceMode || 'LIVE_FORUMS');
      }
    } catch (err) {
      console.warn('Refresh trending ideas failed:', err);
    } finally {
      setIsLoadingTrendingIdeas(false);
    }
  };

  const handleRunValidation = async (rawPrompt: string, overrideGeo?: string) => {
    const clean = rawPrompt.trim();
    if (!clean) {
      setErrorMsg(
        'Type your startup idea above—or click any trending Reddit/Quora chip below to test one instantly.'
      );
      setIsShaking(true);
      window.setTimeout(() => setIsShaking(false), 380);
      inputRef.current?.focus();
      return;
    }

    const explicitGeo = overrideGeo?.trim()
      ? overrideGeo.trim()
      : hasCustomGeography
        ? contextGeography.trim() || undefined
        : undefined;
    const resolvedTargetGeo = resolveIdeaGeography(clean, explicitGeo).assumedLocation;

    if (overrideGeo?.trim()) {
      setContextGeography(overrideGeo.trim());
      setHasCustomGeography(true);
      setPreviewCustomGeo('');
    } else if (!hasCustomGeography) {
      setContextGeography(resolvedTargetGeo);
    }

    setErrorMsg(null);
    setQuickIdeaInput(clean);
    setIsCompleting(false);
    setPhase('generating');
    setStageIdx(0);
    containerRef.current?.scrollIntoView({
      behavior: reduced ? 'auto' : 'smooth',
      block: 'center',
    });

    const runId = Date.now();
    activeRunRef.current = runId;
    const startedAt = Date.now();

    const timer = window.setInterval(() => {
      if (activeRunRef.current !== runId) return;
      setStageIdx((curr) => (curr < PUBLIC_RESEARCH_STAGES.length - 1 ? curr + 1 : curr));
    }, 320);

    const finalizePreview = (pending: PendingValidationPreview) => {
      const elapsed = Date.now() - startedAt;
      const minCadenceDelay = Math.max(0, 1100 - elapsed);
      window.setTimeout(() => {
        if (activeRunRef.current !== runId) return;
        window.clearInterval(timer);
        setStageIdx(PUBLIC_RESEARCH_STAGES.length - 1);
        setIsCompleting(true);
        setActivePreview(pending);
        setPendingValidationPreview(pending);
        window.setTimeout(() => {
          if (activeRunRef.current === runId) {
            setIsCompleting(false);
            setPhase('ready_locked');
          }
        }, 380);
      }, minCadenceDelay);
    };

    try {
      const serverPreview = await publicValidateIdeaApi({
        ideaSummary: clean,
        geography: resolvedTargetGeo,
        targetAudience: contextAudience.trim() || undefined,
        budgetConstraint: contextBudget.trim() || undefined,
      });

      if (activeRunRef.current !== runId) {
        window.clearInterval(timer);
        return;
      }

      const normalizeUsdBandToInrCr = (label: string): string => {
        if (!label.includes('$')) return label;
        return label.replace(/\$(\d+(?:\.\d+)?)([BM])/gi, (_m, numStr, unit) => {
          const val = Number(numStr);
          if (unit.toUpperCase() === 'B') {
            const cr = Math.round(val * 1000);
            return `₹${cr.toLocaleString('en-IN')} Cr`;
          }
          return val < 100
            ? `₹${val.toFixed(1)} Cr`
            : `₹${Math.round(val).toLocaleString('en-IN')} Cr`;
        });
      };

      const teaserNormalized = isIndiaGeography(resolvedTargetGeo)
        ? {
            ...serverPreview.teaser,
            geography: resolvedTargetGeo,
            tamLabel: normalizeUsdBandToInrCr(serverPreview.teaser.tamLabel),
            samLabel: normalizeUsdBandToInrCr(serverPreview.teaser.samLabel),
            somLabel: normalizeUsdBandToInrCr(serverPreview.teaser.somLabel),
          }
        : serverPreview.teaser;

      const pending: PendingValidationPreview = {
        previewId: serverPreview.previewId,
        claimToken: serverPreview.claimToken,
        createdAt: new Date().toISOString(),
        teaser: teaserNormalized,
      };
      finalizePreview(pending);
    } catch (err) {
      console.warn('Public validation API fallback to local architecture engine:', err);
      if (activeRunRef.current !== runId) {
        window.clearInterval(timer);
        return;
      }

      const resolvedGeo = resolveIdeaGeography(clean, explicitGeo).assumedLocation;

      // Deterministic local fallback so visitors are never stranded
      const fallbackReport = buildDynamicDossier({
        ideaSummary: clean,
        industry: 'Commercial Venture',
        targetMarket: contextAudience.trim() || 'Target Adopters & Buyers',
        geography: resolvedGeo,
        depth: 'Deep Market Dossier',
        brain: {
          ...INITIAL_BRAINWISE_STATE.brain,
          businessName: clean.slice(0, 48),
          overviewSummary: clean,
          location: resolvedGeo,
          targetAudience: contextAudience.trim() || 'Early Adopters',
        },
      });
      fallbackReport.id = `rep_pub_${Date.now()}`;
      fallbackReport.reportId = fallbackReport.id;

      const teaser: PublicValidationTeaser = {
        title: fallbackReport.title,
        ideaSummary: clean,
        industry: fallbackReport.industry,
        geography: fallbackReport.geography,
        targetMarket: fallbackReport.targetMarket,
        viabilityScore: fallbackReport.validationScorecard?.viabilityScore ?? 80,
        viabilitySignal: fallbackReport.viabilitySignal,
        verdictLabel:
          fallbackReport.validationScorecard?.verdictLabel || 'GO — Market Validation Ready',
        tamLabel: fallbackReport.tamSamSom?.tamLabel || 'Sized',
        samLabel: fallbackReport.tamSamSom?.samLabel || 'Sized',
        somLabel: fallbackReport.tamSamSom?.somLabel || 'Sized',
        executiveSummaryPreview: `${fallbackReport.executiveSummary.slice(0, 175)}...`,
        competitorsCount: fallbackReport.emergingPlayers?.length || 3,
        opportunitiesCount: fallbackReport.marketOpportunities?.length || 3,
        experimentsCount: fallbackReport.validationExperiments?.length || 3,
        sectionsGenerated: 15,
        frameworksCount: 7,
        topCompetitors: (fallbackReport.emergingPlayers || []).map((p) => p.name).slice(0, 3),
        topHighlights: [
          fallbackReport.validationScorecard?.goodNews || '',
          fallbackReport.validationScorecard?.strategicWedge || '',
        ].filter(Boolean),
      };

      const pending: PendingValidationPreview = {
        createdAt: new Date().toISOString(),
        teaser,
        fallbackReport,
      };
      finalizePreview(pending);
    }
  };

  const handleCancelValidation = () => {
    activeRunRef.current = 0;
    setIsCompleting(false);
    setPhase('idle');
    window.setTimeout(() => inputRef.current?.focus(), 60);
  };

  const handleReset = () => {
    activeRunRef.current = 0;
    setPhase('idle');
    setErrorMsg(null);
    setActivePreview(null);
    setPendingValidationPreview(null);
    setPreviewCustomGeo('');
    setHasCustomGeography(false);
    setContextGeography('India (Pan-India)');
  };

  const handleGoogleUnlock = async () => {
    setIsGoogleSigningIn(true);
    setErrorMsg(null);
    try {
      const res = await loginWithGoogle();
      if (!res.success && res.error) {
        setErrorMsg(res.error);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setIsGoogleSigningIn(false);
    }
  };

  return (
    <div
      ref={containerRef}
      id="idea-validation-launchpad"
      className="rounded-[24px] border border-[#E6E6E2] bg-gradient-to-b from-[#FFFFFF] via-[#FAFAF9] to-[#F5F5F4] p-6 sm:p-10 shadow-[0_12px_40px_-16px_rgba(23,23,23,0.08)] relative overflow-hidden"
    >
      {/* Soft background grid texture */}
      <div className="absolute inset-0 bg-[radial-gradient(#E5E7EB_1px,transparent_1px)] [background-size:16px_16px] opacity-40 pointer-events-none" />

      <AnimatePresence mode="wait">
        {phase === 'idle' && (
          <motion.div
            key="public-idle"
            initial={reduced ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? undefined : { opacity: 0, y: -6 }}
            transition={{ duration: 0.2 }}
            className="relative max-w-3xl mx-auto text-center space-y-6"
          >
            {/* Trust & Social Proof Header */}
            <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-white border border-[#E6E6E2] shadow-2xs text-xs">
              <div className="flex -space-x-1.5 overflow-hidden">
                <span className="inline-block h-4 w-4 rounded-full ring-1 ring-white bg-[#FF7417]/20 text-[9px] font-bold text-[#FF7417] text-center leading-4">
                  B
                </span>
                <span className="inline-block h-4 w-4 rounded-full ring-1 ring-white bg-[#1E6543]/20 text-[9px] font-bold text-[#1E6543] text-center leading-4">
                  W
                </span>
                <span className="inline-block h-4 w-4 rounded-full ring-1 ring-white bg-[#2563EB]/20 text-[9px] font-bold text-[#2563EB] text-center leading-4">
                  AI
                </span>
              </div>
              <span className="text-[#FF7417] font-bold">★★★★★</span>
              <span className="text-[#52524E] font-medium">
                10,000+ Business Scenarios Validated
              </span>
            </div>

            {/* Hero Headline */}
            <div className="space-y-2.5">
              <h2 className="text-3xl sm:text-4xl md:text-5xl font-extrabold text-[#171717] tracking-tight leading-tight">
                Don&apos;t build products <br />
                <span className="text-[#FF7417]">nobody wants.</span>
              </h2>
              <p className="text-sm sm:text-base text-[#686864] max-w-xl mx-auto leading-relaxed">
                Validate your business idea before writing a line of code. Market sizing, competitor
                breakdown, viability score, and risk flags—ready in seconds.
              </p>
            </div>

            {/* Omnibar Input Card */}
            <motion.form
              animate={isShaking && !reduced ? { x: [0, -7, 7, -5, 5, -2, 2, 0] } : { x: 0 }}
              transition={{ duration: 0.36 }}
              onSubmit={(e) => {
                e.preventDefault();
                void handleRunValidation(quickIdeaInput);
              }}
              className={`rounded-[16px] border bg-white p-2 sm:p-2.5 shadow-[0_4px_24px_rgba(0,0,0,0.06)] transition-all text-left ${
                errorMsg
                  ? 'border-[#BC3E3E] ring-2 ring-[#BC3E3E]/15'
                  : 'border-[#E6E6E2] hover:border-[#FF7417]/50 focus-within:border-[#FF7417] focus-within:ring-2 focus-within:ring-[#FF7417]/15'
              }`}
            >
              <div className="flex flex-col sm:flex-row items-center gap-2">
                <div className="flex items-center gap-2 w-full flex-1 px-2.5">
                  <Sparkles className="w-5 h-5 text-[#FF7417] shrink-0" />
                  <button
                    type="button"
                    title="Attach extra context or assumptions"
                    onClick={() => setIsContextDrawerOpen((prev) => !prev)}
                    className={`p-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                      isContextDrawerOpen ||
                      contextAudience ||
                      hasCustomGeography ||
                      contextGeography !== 'India (Pan-India)'
                        ? 'bg-[#FFF0E5] text-[#FF7417] border-[#FF7417]/30'
                        : 'text-[#858585] border-transparent hover:bg-[#F5F5F4]'
                    }`}
                  >
                    <Paperclip className="w-4 h-4" />
                  </button>
                  <input
                    ref={inputRef}
                    type="text"
                    value={quickIdeaInput}
                    onChange={(e) => {
                      setQuickIdeaInput(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    aria-label="Enter your business idea"
                    placeholder="e.g. Telemedicine platform for rural areas..."
                    className="w-full h-11 bg-transparent text-sm sm:text-base text-[#171717] placeholder:text-[#8E8E8A] focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={(phase as string) === 'generating'}
                  aria-busy={(phase as string) === 'generating'}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 h-11 text-sm font-bold text-white bg-[#FF7417] hover:bg-[#E55F08] active:scale-[0.98] disabled:opacity-70 rounded-[12px] cursor-pointer shadow-[0_2px_8px_rgba(255,116,23,0.32)] transition-all shrink-0"
                >
                  {(phase as string) === 'generating' ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Validating…</span>
                    </>
                  ) : (
                    <>
                      <span>Validate My Idea</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </div>

              {/* Expandable Context Drawer */}
              {isContextDrawerOpen && (
                <div className="mt-3 pt-3 border-t border-[#EAEAE7] grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#686864] mb-1">
                      Target Geography
                    </label>
                    <input
                      type="text"
                      value={contextGeography}
                      onChange={(e) => {
                        setContextGeography(e.target.value);
                        setHasCustomGeography(true);
                      }}
                      placeholder="e.g. India (Pan-India), Global, Austin..."
                      className="w-full px-2.5 py-1.5 rounded-md border border-[#E6E6E2] text-xs bg-[#FAFAF9]"
                    />
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {INDIA_FIRST_GEO_PRESETS.slice(0, 4).map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => {
                            setContextGeography(preset.label);
                            setHasCustomGeography(true);
                          }}
                          className={`px-2 py-0.5 rounded text-[10px] border cursor-pointer transition-colors ${
                            contextGeography === preset.label
                              ? 'border-[#FF7417] bg-[#FFF0E5] text-[#C44D00] font-semibold'
                              : 'border-[#E6E6E2] bg-white text-[#686864] hover:text-[#171717]'
                          }`}
                        >
                          {preset.shortLabel}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#686864] mb-1">
                      Target Customer / Persona
                    </label>
                    <input
                      type="text"
                      value={contextAudience}
                      onChange={(e) => setContextAudience(e.target.value)}
                      placeholder="e.g. Busy mothers, SME law firms..."
                      className="w-full px-2.5 py-1.5 rounded-md border border-[#E6E6E2] text-xs bg-[#FAFAF9]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#686864] mb-1">
                      Initial Budget / Capital
                    </label>
                    <input
                      type="text"
                      value={contextBudget}
                      onChange={(e) => setContextBudget(e.target.value)}
                      placeholder="e.g. ₹5 Lakh, Bootstrapped, $50k..."
                      className="w-full px-2.5 py-1.5 rounded-md border border-[#E6E6E2] text-xs bg-[#FAFAF9]"
                    />
                  </div>
                </div>
              )}
            </motion.form>

            {errorMsg && (
              <p className="text-xs font-medium text-[#BC3E3E]" role="alert">
                {errorMsg}
              </p>
            )}

            {/* Micro Trust Indicators */}
            <div className="flex flex-wrap items-center justify-center gap-4 text-xs text-[#858585]">
              <button
                type="button"
                onClick={() => setIsContextDrawerOpen((v) => !v)}
                className="text-[#FF7417] hover:underline font-semibold cursor-pointer"
              >
                {isContextDrawerOpen ? '− Hide context' : '+ Add context (Optional)'}
              </button>
              <span aria-hidden="true">·</span>
              <span className="flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#1E6543]" />
                No card required
              </span>
              <span aria-hidden="true">·</span>
              <span className="flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-[#2563EB]" />
                Your idea is confidential &amp; safe
              </span>
            </div>

            {/* Dynamic Trending Forum Presets */}
            <div className="pt-2 flex flex-wrap items-center justify-center gap-2 text-xs">
              <span
                className="text-[#858585] inline-flex items-center gap-1"
                title={
                  trendingSourceMode === 'LIVE_FORUMS'
                    ? 'Live trending startup discussions from Reddit, Quora & founder forums'
                    : trendingSourceMode === 'AI_GROUNDED'
                      ? 'AI-grounded startup trends from Reddit & Quora'
                      : 'Curated founder forum startup ideas'
                }
              >
                No ideas? Try one:
              </span>
              {trendingIdeas.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  title={
                    preset.trendSignal
                      ? `${preset.sourcePlatform}${preset.sourceCommunity ? ` (${preset.sourceCommunity})` : ''} — ${preset.trendSignal}`
                      : preset.prompt
                  }
                  onClick={() => {
                    void handleRunValidation(preset.prompt);
                  }}
                  className="px-2.5 py-1 rounded-full border border-[#E6E6E2] bg-white hover:border-[#FF7417] hover:text-[#FF7417] text-[#52524E] cursor-pointer transition-colors shadow-2xs inline-flex items-center gap-1.5"
                >
                  {preset.sourcePlatform && (
                    <span className="text-[10px] font-semibold text-[#858585]">
                      {preset.sourcePlatform}
                    </span>
                  )}
                  <span>{preset.label} →</span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => void handleRefreshTrending()}
                disabled={isLoadingTrendingIdeas}
                title="Refresh trending startup ideas from Reddit, Quora & founder forums"
                aria-label="Refresh trending startup ideas"
                className="p-1.5 rounded-full border border-[#E6E6E2] bg-white hover:border-[#FF7417] hover:text-[#FF7417] text-[#858585] cursor-pointer transition-colors shadow-2xs disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${isLoadingTrendingIdeas ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </motion.div>
        )}

        {phase === 'generating' && (
          <ValidationProgressPanel
            key="public-generating"
            ideaPrompt={quickIdeaInput}
            stages={PUBLIC_RESEARCH_STAGES}
            stageIdx={stageIdx}
            badgeText="Synthesizing 15-Section Validation Dossier"
            isComplete={isCompleting}
            onCancel={handleCancelValidation}
          />
        )}

        {phase === 'ready_locked' && activePreview && (
          <motion.div
            key="public-ready"
            initial={reduced ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? undefined : { opacity: 0, y: -8 }}
            transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
            className="relative max-w-4xl mx-auto space-y-5 text-left"
          >
            {/* Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E6E6E2]">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#1E6543] text-xs font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Validation Report Generated
                </span>
                <StatusBadge
                  status={`${activePreview.teaser.viabilityScore}/100 · ${activePreview.teaser.viabilitySignal}`}
                  tone={
                    activePreview.teaser.viabilitySignal === 'Strong Fit' ? 'success' : 'accent'
                  }
                />
              </div>

              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#686864] hover:text-[#171717] cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Validate another idea</span>
              </button>
            </div>

            {/* Teaser Summary Header */}
            <div className="space-y-2.5">
              <div className="text-[11px] font-mono-num uppercase tracking-wider text-[#C44D00] font-semibold">
                {activePreview.teaser.industry} · {activePreview.teaser.geography}
              </div>
              <h3 className="font-heading text-xl sm:text-2xl font-bold text-[#171717]">
                {activePreview.teaser.title}
              </h3>
              <p className="text-xs sm:text-sm text-[#5C5C58] leading-relaxed">
                {activePreview.teaser.verdictLabel}
              </p>

              {/* Quick Market Recalibration Strip */}
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#686864] mr-1">
                  <Globe className="w-3.5 h-3.5 text-[#FF7417]" />
                  Target market:
                </span>
                {INDIA_FIRST_GEO_PRESETS.slice(0, 5).map((preset) => {
                  const isSelected =
                    activePreview.teaser.geography.toLowerCase() === preset.label.toLowerCase();
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() =>
                        void handleRunValidation(activePreview.teaser.ideaSummary, preset.label)
                      }
                      className={`px-2.5 py-1 rounded-[7px] text-[11px] border cursor-pointer transition-colors ${
                        isSelected
                          ? 'border-[#FF7417] bg-[#FFF0E5] text-[#C44D00] font-semibold'
                          : 'border-[#E6E6E2] bg-white text-[#52524E] hover:border-[#FF7417]/50 hover:text-[#171717]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
                <div className="inline-flex items-center gap-1">
                  <input
                    type="text"
                    value={previewCustomGeo}
                    onChange={(e) => setPreviewCustomGeo(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && previewCustomGeo.trim()) {
                        e.preventDefault();
                        void handleRunValidation(
                          activePreview.teaser.ideaSummary,
                          previewCustomGeo.trim()
                        );
                      }
                    }}
                    aria-label="Enter custom target market for preview"
                    placeholder="Other city/country..."
                    className="h-7 w-36 px-2 rounded-[7px] border border-[#E6E6E2] bg-white text-[11px] text-[#171717] placeholder:text-[#8E8E8A] focus:outline-none focus:border-[#FF7417]"
                  />
                  {previewCustomGeo.trim() && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleRunValidation(
                          activePreview.teaser.ideaSummary,
                          previewCustomGeo.trim()
                        )
                      }
                      className="h-7 px-2.5 rounded-[7px] bg-[#171717] text-white text-[11px] font-semibold cursor-pointer"
                    >
                      Switch
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Unlocked Headline KPIs */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-[12px] border border-[#E6E6E2] bg-white p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#858585]">
                  <BarChart3 className="w-3.5 h-3.5 text-[#FF7417]" />
                  <span>Estimated TAM</span>
                </div>
                <div className="font-mono-num text-base font-bold text-[#171717] mt-1">
                  {activePreview.teaser.tamLabel}
                </div>
              </div>
              <div className="rounded-[12px] border border-[#E6E6E2] bg-white p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#858585]">
                  <Target className="w-3.5 h-3.5 text-[#1E6543]" />
                  <span>Serviceable SAM</span>
                </div>
                <div className="font-mono-num text-base font-bold text-[#171717] mt-1">
                  {activePreview.teaser.samLabel}
                </div>
              </div>
              <div className="rounded-[12px] border border-[#E6E6E2] bg-white p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#858585]">
                  <Swords className="w-3.5 h-3.5 text-[#2563EB]" />
                  <span>Competitors Mapped</span>
                </div>
                <div className="font-mono-num text-base font-bold text-[#171717] mt-1">
                  {activePreview.teaser.competitorsCount} Rivals
                </div>
              </div>
              <div className="rounded-[12px] border border-[#E6E6E2] bg-white p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#858585]">
                  <Compass className="w-3.5 h-3.5 text-[#C44D00]" />
                  <span>Full Dossier Built</span>
                </div>
                <div className="font-mono-num text-base font-bold text-[#171717] mt-1">
                  {activePreview.teaser.sectionsGenerated} Sections ·{' '}
                  {activePreview.teaser.frameworksCount} Frameworks
                </div>
              </div>
            </div>

            {/* Gated / Locked Full Report Card */}
            <div className="relative rounded-[16px] border border-[#FFD6BA] bg-white overflow-hidden">
              {/* Blurred Preview Background */}
              <div
                aria-hidden="true"
                className="p-5 sm:p-6 space-y-3 select-none blur-[4px] opacity-55 pointer-events-none"
              >
                <div className="text-xs font-bold text-[#171717]">
                  01 Executive Summary &amp; Strategic Wedge
                </div>
                <p className="text-xs text-[#5C5C58]">
                  {activePreview.teaser.executiveSummaryPreview ||
                    'Comprehensive commercial assessment evaluating addressable demand, willingness-to-pay, competitive moat, and 90-day lean validation roadmap.'}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2">
                  <div className="p-3 rounded-lg bg-[#FAFAF9] border border-[#E6E6E2] text-xs">
                    03 Interactive TAM/SAM/SOM Sensitivity Model
                  </div>
                  <div className="p-3 rounded-lg bg-[#FAFAF9] border border-[#E6E6E2] text-xs">
                    07 Competitor Pricing &amp; White-Space Matrix
                  </div>
                  <div className="p-3 rounded-lg bg-[#FAFAF9] border border-[#E6E6E2] text-xs">
                    14 Lean Validation Experiments &amp; Kill Switches
                  </div>
                </div>
              </div>

              {/* Login Prompt Overlay */}
              <div className="relative sm:absolute sm:inset-0 bg-white/92 backdrop-blur-[2px] p-5 sm:p-7 flex flex-col items-center justify-center text-center space-y-4 border-t sm:border-t-0 border-[#EFEFEB]">
                <div className="w-10 h-10 rounded-full bg-[#FFF0E5] border border-[#FFD6BA] text-[#FF7417] flex items-center justify-center">
                  <Lock className="w-5 h-5" />
                </div>

                <div className="space-y-1 max-w-lg">
                  <h4 className="font-heading text-lg sm:text-xl font-bold text-[#171717]">
                    Login to check your full 15-section report
                  </h4>
                  <p className="text-xs sm:text-sm text-[#5C5C58]">
                    Your validation dossier (including SWOT, Porter&apos;s 5 Forces, PESTLE, unit
                    economics, and {activePreview.teaser.experimentsCount} validation experiments)
                    is ready and saved. Sign in or create a free account to unlock it.
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2.5 w-full">
                  <button
                    type="button"
                    onClick={() => navigate('login')}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full bg-[#171717] hover:bg-[#2A2A2A] text-white text-xs sm:text-sm font-semibold cursor-pointer transition-colors"
                  >
                    <span>Sign in to Check Report</span>
                    <ArrowRight className="w-4 h-4 text-[#FF8A36]" />
                  </button>

                  <button
                    type="button"
                    onClick={() => navigate('signup')}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full bg-[#FF7417] hover:bg-[#E55F08] text-white text-xs sm:text-sm font-semibold shadow-[0_6px_18px_-4px_rgba(255,116,23,0.45)] cursor-pointer transition-colors"
                  >
                    <span>Create Free Account (150 Credits)</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    disabled={isGoogleSigningIn}
                    onClick={() => void handleGoogleUnlock()}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-full border border-[#E6E6E2] bg-white hover:bg-[#F5F5F4] text-[#242424] text-xs sm:text-sm font-medium cursor-pointer transition-colors disabled:opacity-50"
                  >
                    <span>{isGoogleSigningIn ? 'Signing in…' : 'Continue with Google'}</span>
                  </button>
                </div>

                {errorMsg && (
                  <p className="text-xs text-[#BC3E3E]" role="alert">
                    {errorMsg}
                  </p>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
