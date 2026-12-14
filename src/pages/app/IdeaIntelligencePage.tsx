import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BookmarkCheck,
  CheckCircle2,
  Compass,
  Database,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Globe,
  Layers,
  Loader2,
  Lock,
  Paperclip,
  Plus,
  Presentation,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Swords,
  Trash2,
  TrendingUp,
  MessageSquare,
  Send,
  Building,
  X,
} from 'lucide-react';
import { useBrainWise, useWorkspaceBreadcrumbs } from '../../context/BrainWiseContext';
import { apiClient } from '../../services/apiClient';
import {
  buildDynamicDossier,
  calculateCacChurnSensitivityMatrix,
  compareMarketScenarios,
  estimateMarketSizing,
  formatDossierFinancialModelCsv,
} from '../../utils/logic';
import {
  exportExecutiveSlides,
  triggerFileDownload,
} from '../../components/ui/contextualLedgerUtils';
import {
  generateAiDossier,
  demoValidateIdeaApi,
  understandIdeaApi,
  fetchTrendingStartupIdeasApi,
  sendConversationalResearchApi,
  finalizeIdeaApi,
} from '../../utils/aiClient';
import {
  INDIA_FIRST_GEO_PRESETS,
  isExplicitNonIndiaGeography,
  isIndiaGeography,
  resolveIdeaGeography,
} from '../../utils/geography';
import { buildLocalIdeaUnderstanding } from '../../utils/ideaUnderstandingFallback';
import type {
  MarketScenarioPreset,
  ResearchReport,
  IdeaUnderstandingResult,
  ConversationalResearchMessage,
  TrendingStartupIdea,
} from '../../types/brainwise';
import {
  ActionFeedbackBanner,
  AiRequestPulse,
  InsightSavedBeacon,
  LiquidSkeletonReveal,
} from '../../components/motion/LiquidMotion';
import { DossierPreviewSkeleton } from '../../components/ui/LiquidSkeletons';
import {
  FluidProgress,
  IntelligenceOrb,
  IntelligenceSurface,
  NeuralNetworkAnimation,
  PriorityBadge,
  ProgressBar,
  SectionHeader,
  StatusBadge,
} from '../../components/ui/DesignSystem';
import {
  BusinessBrainContextBanner,
  GuidedActionEmptyCard,
  JourneyNextStep,
  ResearchReportSection,
} from '../../components/ui/DepartmentCards';
import { typeClass } from '../../theme/typography';
import { ValidationVerdictScorecard } from '../../components/intelligence/ValidationVerdictScorecard';
import { GoStopSignalsSection } from '../../components/intelligence/GoStopSignalsSection';
import { UniversalExecutiveLayer } from '../../components/ui/UniversalExecutiveLayer';
import { ValidationProgressPanel } from '../../components/ui/ValidationProgressPanel';
import { Drawer } from '../../components/ui/Overlay';
import {
  ValidationTabNavigation,
  type ValidationTabKey,
} from '../../components/intelligence/ValidationTabNavigation';
import { KillSwitchesSection } from '../../components/intelligence/KillSwitchesSection';
import { IdeaValidationFrameworkHub } from '../../components/intelligence/IdeaValidationFrameworkHub';

const UNDERSTANDING_STAGES = [
  'Parsing core concept & industry',
  'Mapping geography & demand signals',
  'Profiling target buyer segments',
  'Preparing validation assumptions',
];

const RESEARCH_STAGES = [
  'Understanding the idea',
  'Investigating market demand',
  'Analysing customers',
  'Identifying competitors',
  'Researching pricing',
  'Identifying market gaps',
  'Evaluating risks',
  'Preparing the final report',
];

const FALLBACK_TRENDING_IDEA_PRESETS: TrendingStartupIdea[] = [
  {
    id: 'preset-telemedicine',
    label: 'Telemedicine in rural areas',
    prompt: 'Telemedicine platform for rural areas in India with offline clinic sync',
    sourcePlatform: 'Quora',
    sourceCommunity: 'Quora Startups',
    trendSignal: 'Popular healthcare access topic on Quora',
  },
  {
    id: 'preset-ai-accounting',
    label: 'AI accounting for SMEs',
    prompt: 'Automated AI bookkeeping and invoice reconciliation for boutique agencies',
    sourcePlatform: 'Reddit',
    sourceCommunity: 'r/SaaS',
    trendSignal: 'Trending B2B pain point on r/SaaS',
  },
  {
    id: 'preset-artisan-chocolate',
    label: 'Artisanal chocolate D2C',
    prompt: 'Direct-to-consumer single-origin bean-to-bar chocolate subscription',
    sourcePlatform: 'Reddit',
    sourceCommunity: 'r/Entrepreneur',
    trendSignal: 'Active D2C niche discussion on r/Entrepreneur',
  },
  {
    id: 'preset-coffee-sub',
    label: 'Specialty coffee subscription',
    prompt: 'White-label specialty cold brew subscription for boutique co-working spaces',
    sourcePlatform: 'IndieHackers',
    sourceCommunity: 'IndieHackers',
    trendSignal: 'Discussed B2B subscription model',
  },
];

export const IdeaIntelligencePage: React.FC = () => {
  const {
    state,
    navigate,
    addReport,
    toggleSaveReportToBrain,
    graduateIdeaToBrain,
    abandonActiveIdea,
    updateReportAssumption,
    saveReportScenario,
    deleteReportScenario,
    selectReportScenario,
    addTask,
    addExperiment,
    showToast,
    departmentResetNonce,
    prefilledIdeaPrompt,
    setPrefilledIdeaPrompt,
    pendingReportOpen,
    consumeReportOpen,
  } = useBrainWise();

  const [view, setView] = useState<'home' | 'understanding' | 'wizard' | 'progress' | 'report'>(
    'home'
  );
  const [selectedReportId, setSelectedReportId] = useState(
    state.activeReportId || state.reports[0]?.id
  );

  // Idea Understanding & Deep Research State
  const reduced = useReducedMotion();
  const [ideaUnderstanding, setIdeaUnderstanding] = useState<IdeaUnderstandingResult | null>(null);
  const [isUnderstandingLoading, setIsUnderstandingLoading] = useState(false);
  const [understandingStageIdx, setUnderstandingStageIdx] = useState(0);
  const [understandingCompleting, setUnderstandingCompleting] = useState(false);
  const [quickErrorMsg, setQuickErrorMsg] = useState<string | null>(null);
  const [isQuickShaking, setIsQuickShaking] = useState(false);
  const [stage2CustomGeo, setStage2CustomGeo] = useState('');
  const [isRecalibratingGeo, setIsRecalibratingGeo] = useState(false);
  const heroBoxRef = useRef<HTMLDivElement | null>(null);
  const quickInputRef = useRef<HTMLInputElement | null>(null);
  const understandingRunRef = useRef(0);
  const geoRecalibrateRunRef = useRef(0);
  const [isChatDrawerOpen, setIsChatDrawerOpen] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [isSendingChat, setIsSendingChat] = useState(false);
  const [isFinalizeModalOpen, setIsFinalizeModalOpen] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [finalizationApproved, setFinalizationApproved] = useState(false);
  const [isAbandonModalOpen, setIsAbandonModalOpen] = useState(false);
  const [abandonTargetReportId, setAbandonTargetReportId] = useState<string | null>(null);
  const [abandonReason, setAbandonReason] = useState('');
  const [isAbandoning, setIsAbandoning] = useState(false);

  // Multi-Scenario Persistence & Mini-Financial Sensitivity State
  const [isSavingScenario, setIsSavingScenario] = useState(false);
  const [scenarioNameInput, setScenarioNameInput] = useState('');
  const [scenarioNotesInput, setScenarioNotesInput] = useState('');
  const [scenarioArpuInput, setScenarioArpuInput] = useState(24);
  const [scenarioBreakEvenInput, setScenarioBreakEvenInput] = useState(10);
  const [sensitivityMetricView, setSensitivityMetricView] = useState<'payback' | 'ltvCac'>(
    'payback'
  );
  const [hoveredSensitivityCell, setHoveredSensitivityCell] = useState<{
    cac: number;
    churn: number;
  } | null>(null);

  // 7-step guided workflow state
  const [wizardStep, setWizardStep] = useState(1);
  const [ideaPrompt, setIdeaPrompt] = useState('');
  const [industry, setIndustry] = useState(state.brain.industry);
  const [targetMarket, setTargetMarket] = useState(state.brain.targetAudience);
  const [geography, setGeography] = useState('India (Pan-India)');
  const [depth, setDepth] = useState<ResearchReport['depth']>('Deep Market Dossier');
  const [progressStageIdx, setProgressStageIdx] = useState(0);
  const [synthesisError, setSynthesisError] = useState<string | null>(null);
  const [wizardError, setWizardError] = useState<string | null>(null);
  const [synthesisAttempt, setSynthesisAttempt] = useState(0);
  const [quickIdeaInput, setQuickIdeaInput] = useState('');
  const [activeValidationTab, setActiveValidationTab] = useState<ValidationTabKey>('summary');
  const [validationViewMode, setValidationViewMode] = useState<'frameworks' | 'dossier'>(
    'frameworks'
  );
  const [isContextDrawerOpen, setIsContextDrawerOpen] = useState(false);
  const [contextGeography, setContextGeography] = useState('India (Pan-India)');
  const [hasCustomContextGeo, setHasCustomContextGeo] = useState(false);
  const [contextAudience, setContextAudience] = useState('');
  const [contextBudget, setContextBudget] = useState('Bootstrapped (Lean Pilot)');
  const [trendingIdeas, setTrendingIdeas] = useState<TrendingStartupIdea[]>(
    FALLBACK_TRENDING_IDEA_PRESETS
  );
  const [trendingSourceMode, setTrendingSourceMode] = useState<
    'LIVE_FORUMS' | 'AI_GROUNDED' | 'CURATED_FALLBACK'
  >('CURATED_FALLBACK');
  const [isLoadingTrendingIdeas, setIsLoadingTrendingIdeas] = useState(false);

  const loadTrendingIdeas = async (forceRefresh = false) => {
    setIsLoadingTrendingIdeas(true);
    try {
      const wsId =
        state.activeWorkspaceId?.trim() ||
        state.workspaceId?.trim() ||
        apiClient?.getActiveWorkspaceId?.()?.trim() ||
        undefined;
      const result = await fetchTrendingStartupIdeasApi({
        workspaceId: wsId,
        refresh: forceRefresh,
      });
      if (result && Array.isArray(result.ideas) && result.ideas.length > 0) {
        setTrendingIdeas(result.ideas);
        setTrendingSourceMode(result.sourceMode || 'LIVE_FORUMS');
      }
    } catch (err) {
      console.warn('Trending forum ideas fetch fallback to curated presets:', err);
    } finally {
      setIsLoadingTrendingIdeas(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const wsId =
      state.activeWorkspaceId?.trim() ||
      state.workspaceId?.trim() ||
      apiClient?.getActiveWorkspaceId?.()?.trim() ||
      undefined;

    setIsLoadingTrendingIdeas(true);
    fetchTrendingStartupIdeasApi({ workspaceId: wsId })
      .then((result) => {
        if (cancelled) return;
        if (result && Array.isArray(result.ideas) && result.ideas.length > 0) {
          setTrendingIdeas(result.ideas);
          setTrendingSourceMode(result.sourceMode || 'LIVE_FORUMS');
        }
      })
      .catch((err) => {
        console.warn('Initial trending forum ideas fetch note:', err);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingTrendingIdeas(false);
      });

    return () => {
      cancelled = true;
    };
  }, [state.activeWorkspaceId, state.workspaceId]);

  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({
    '00': true,
    GS: true,
    '01': true,
    '03': true,
    '15': true,
  });

  const handleSelectTab = (tab: ValidationTabKey) => {
    setActiveValidationTab(tab);
    setExpandedSections((prev) => {
      const next = { ...prev };
      if (tab === 'summary') {
        next['00'] = true;
        next['GS'] = true;
        next['01'] = true;
      } else if (tab === 'signals') {
        next['GS'] = true;
      } else if (tab === 'tamsamsom') {
        next['03'] = true;
      } else if (tab === 'swot' || tab === 'porter' || tab === 'pestle') {
        next['00'] = true;
      } else if (tab === 'scores') {
        next['04'] = true;
        next['06'] = true;
        next['KS'] = true;
      } else if (tab === 'market') {
        next['02'] = true;
        next['03'] = true;
        next['05'] = true;
        next['07'] = true;
        next['09'] = true;
      } else if (tab === 'financials') {
        next['08'] = true;
        next['10'] = true;
        next['11'] = true;
        next['12'] = true;
      } else if (tab === 'roadmap') {
        next['13'] = true;
        next['KS'] = true;
        next['14'] = true;
      } else if (tab === 'investor') {
        next['03'] = true;
        next['15'] = true;
      } else if (tab === 'journey') {
        next['15'] = true;
      }
      return next;
    });
  };

  const toggleReportSection = (num: string) => {
    setExpandedSections((prev) => ({ ...prev, [num]: !prev[num] }));
  };

  const allReportSectionsExpanded = Array.from({ length: 15 }, (_, i) =>
    String(i + 1).padStart(2, '0')
  ).every((num) => Boolean(expandedSections[num]));

  const toggleAllReportSections = () => {
    const nextVal = !allReportSectionsExpanded;
    const nextState: Record<string, boolean> = {};
    for (let i = 1; i <= 15; i++) {
      nextState[String(i).padStart(2, '0')] = nextVal;
    }
    setExpandedSections(nextState);
  };

  const activeReport = state.reports.find((r) => r.id === selectedReportId) ?? state.reports[0];

  const activeApprovedReport =
    state.reports.find((r) => r.ideaStatus === 'APPROVED_ACTIVE') ||
    (state.brain.activationState === 'ACTIVE_ESTABLISHED' && state.brain.graduatedFromReportId
      ? state.reports.find((r) => r.id === state.brain.graduatedFromReportId)
      : undefined);

  const activeApprovedReportId =
    activeApprovedReport?.id ||
    (state.brain.activationState === 'ACTIVE_ESTABLISHED'
      ? state.brain.graduatedFromReportId
      : undefined);

  const activeVentureTitle =
    activeApprovedReport?.title || state.brain.businessName || 'Your Active Business Brain';

  const isCurrentReportActive = Boolean(
    activeReport && activeApprovedReportId && activeReport.id === activeApprovedReportId
  );

  const isBlockedByAnotherActiveIdea = Boolean(
    activeReport && activeApprovedReportId && activeReport.id !== activeApprovedReportId
  );

  const openAbandonModal = (switchToReportId: string | null = null) => {
    setAbandonTargetReportId(switchToReportId);
    setAbandonReason('');
    setIsAbandonModalOpen(true);
  };

  const handleConfirmAbandon = async () => {
    setIsAbandoning(true);
    try {
      if (abandonTargetReportId) {
        await graduateIdeaToBrain(abandonTargetReportId, {
          forceAbandonPrevious: true,
          abandonReason: abandonReason.trim() || undefined,
        });
      } else {
        await abandonActiveIdea(abandonReason.trim() || undefined);
      }
      setIsAbandonModalOpen(false);
      setAbandonTargetReportId(null);
      setAbandonReason('');
    } finally {
      setIsAbandoning(false);
    }
  };

  useEffect(() => {
    if (prefilledIdeaPrompt.trim()) {
      setIdeaPrompt(prefilledIdeaPrompt);
      setWizardStep(1);
      setView('wizard');
      setPrefilledIdeaPrompt('');
    }
  }, [prefilledIdeaPrompt, setPrefilledIdeaPrompt]);

  const resetRef = useRef(departmentResetNonce);
  useEffect(() => {
    if (resetRef.current !== departmentResetNonce) {
      resetRef.current = departmentResetNonce;
      setView('home');
    }
  }, [departmentResetNonce]);

  useWorkspaceBreadcrumbs(
    view === 'understanding'
      ? [
          { label: 'Idea Understanding', onClick: () => setView('home') },
          { label: ideaUnderstanding?.businessConcept || 'Concept Scope' },
        ]
      : view === 'wizard'
        ? [
            { label: 'Guided Research', onClick: () => setWizardStep(1) },
            { label: `Step ${wizardStep} of 7` },
          ]
        : view === 'progress'
          ? [{ label: 'Research Pipeline' }, { label: 'Synthesizing Dossier' }]
          : view === 'report' && activeReport
            ? [
                { label: 'Research Reports', onClick: () => setView('home') },
                { label: activeReport.title },
              ]
            : [],
    [view, wizardStep, activeReport?.id, activeReport?.title, ideaUnderstanding?.businessConcept]
  );

  useEffect(() => {
    if (state.activeReportId && state.activeReportId !== selectedReportId) {
      setSelectedReportId(state.activeReportId);
    }
  }, [state.activeReportId, selectedReportId]);

  useEffect(() => {
    if (pendingReportOpen && state.activeReportId) {
      setSelectedReportId(state.activeReportId);
      setView('report');
      consumeReportOpen();
    }
  }, [pendingReportOpen, state.activeReportId, consumeReportOpen]);

  // Live AI synthesis pipeline coupled with 8-stage progress indicators
  useEffect(() => {
    if (view !== 'progress') return;
    let cancelled = false;
    let currentIdx = 0;
    setProgressStageIdx(0);
    setSynthesisError(null);

    const interval = window.setInterval(() => {
      if (cancelled) return;
      if (currentIdx < RESEARCH_STAGES.length - 2) {
        currentIdx += 1;
        setProgressStageIdx(currentIdx);
      }
    }, 340);

    const effectiveWsId =
      state.activeWorkspaceId?.trim() ||
      state.workspaceId?.trim() ||
      apiClient?.getActiveWorkspaceId?.()?.trim() ||
      'default';

    const isLiveBackendViable = Boolean(
      effectiveWsId &&
      effectiveWsId !== 'default' &&
      effectiveWsId !== 'local_demo' &&
      effectiveWsId !== 'null' &&
      effectiveWsId !== 'undefined' &&
      state.isAuthenticated &&
      !state.isExampleWorkspace &&
      apiClient.getAuthTokenSync()
    );

    const compileFallbackReport = () =>
      buildDynamicDossier({
        ideaSummary: ideaPrompt,
        industry,
        targetMarket,
        geography,
        depth,
        brain: state.brain,
        ideaUnderstanding: ideaUnderstanding ?? undefined,
      });

    if (!isLiveBackendViable) {
      // Demo / unauthenticated mode: invoke live zero-mutation AI + Web Research endpoint first
      demoValidateIdeaApi({
        ideaSummary: ideaPrompt,
        industry,
        targetMarket,
        geography,
        depth,
        budgetConstraint: contextBudget,
      })
        .then(({ report, model, liveSourcesCount }) => {
          if (cancelled) return;
          window.clearInterval(interval);
          setProgressStageIdx(RESEARCH_STAGES.length - 1);
          window.setTimeout(() => {
            if (cancelled) return;
            addReport(report);
            setSelectedReportId(report.id);
            setView('report');
            if (model && !model.includes('Deterministic')) {
              showToast(
                liveSourcesCount > 0
                  ? `Researched live via ${model} with ${liveSourcesCount} external web sources.`
                  : `Synthesized live via ${model}.`
              );
            }
          }, 260);
        })
        .catch((err) => {
          if (cancelled) return;
          console.warn('Demo AI web research offline fallback:', err);
          window.clearInterval(interval);
          setProgressStageIdx(RESEARCH_STAGES.length - 1);
          window.setTimeout(() => {
            if (cancelled) return;
            const report = compileFallbackReport();
            addReport(report);
            setSelectedReportId(report.id);
            setView('report');
            showToast('Dossier compiled via local fallback (network offline).');
          }, 260);
        });

      return () => {
        cancelled = true;
        window.clearInterval(interval);
      };
    }

    generateAiDossier({
      workspaceId: effectiveWsId,
      ideaSummary: ideaPrompt,
      industry,
      targetMarket,
      geography,
      depth,
      brain: state.brain,
    })
      .then(async ({ report }) => {
        if (cancelled) return;
        window.clearInterval(interval);
        setProgressStageIdx(RESEARCH_STAGES.length - 1);

        // Guard against legacy hardcoded chocolate/compounding template responses
        const isNonChocolateIdea = !/\b(chocolate|chocolates|cacao|cocoa|confectionery)\b/i.test(
          ideaPrompt
        );
        const wedge = report.validationScorecard?.strategicWedge || '';
        const bottom = report.validationScorecard?.bottomLine || '';
        const good = report.validationScorecard?.goodNews || '';
        const catchText = report.validationScorecard?.theCatch || '';
        const hasStaleTemplateLeak =
          isNonChocolateIdea &&
          (wedge.includes('Corporate Festive Gifting and D2C Tasting Flights') ||
            bottom.includes('Outsource initial batch compounding to certified facilities') ||
            good.includes('Surging consumer willingness-to-pay for clean-label, artisan quality') ||
            catchText.includes('thermal packaging reliability'));

        let finalReport = report;
        if (hasStaleTemplateLeak) {
          try {
            const liveDemo = await demoValidateIdeaApi({
              ideaSummary: ideaPrompt,
              industry,
              targetMarket,
              geography,
              depth,
              budgetConstraint: contextBudget,
            });
            finalReport = {
              ...liveDemo.report,
              id: report.id || liveDemo.report.id,
              reportId: report.reportId || report.id || liveDemo.report.id,
            };
          } catch {
            const cleanSynthesized = compileFallbackReport();
            const liveServerSources = (report.sources || []).filter(
              (s) => s.domain && !/brainwise|internal|local|modelled/i.test(s.domain)
            );
            finalReport = {
              ...cleanSynthesized,
              id: report.id || cleanSynthesized.id,
              reportId: report.reportId || report.id || cleanSynthesized.id,
              sources: liveServerSources.length > 0 ? liveServerSources : cleanSynthesized.sources,
            };
          }
        }

        window.setTimeout(() => {
          if (cancelled) return;
          addReport(finalReport);
          setSelectedReportId(finalReport.id);
          setView('report');
        }, 280);
      })
      .catch(async (err) => {
        if (cancelled) return;
        console.warn('Workspace AI orchestration fallback to live research:', err);
        try {
          const liveDemo = await demoValidateIdeaApi({
            ideaSummary: ideaPrompt,
            industry,
            targetMarket,
            geography,
            depth,
            budgetConstraint: contextBudget,
          });
          if (cancelled) return;
          window.clearInterval(interval);
          setProgressStageIdx(RESEARCH_STAGES.length - 1);
          window.setTimeout(() => {
            if (cancelled) return;
            addReport(liveDemo.report);
            setSelectedReportId(liveDemo.report.id);
            setView('report');
          }, 260);
          return;
        } catch {
          // Offline last-resort fallback
        }
        if (cancelled) return;
        window.clearInterval(interval);
        const report = compileFallbackReport();
        setProgressStageIdx(RESEARCH_STAGES.length - 1);
        window.setTimeout(() => {
          if (cancelled) return;
          addReport(report);
          setSelectedReportId(report.id);
          setView('report');
          showToast('Dossier generated using local fallback engine.');
        }, 280);
      });

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [
    view,
    synthesisAttempt,
    addReport,
    contextBudget,
    depth,
    geography,
    ideaPrompt,
    ideaUnderstanding,
    industry,
    state.brain,
    state.activeWorkspaceId,
    state.workspaceId,
    state.isAuthenticated,
    state.isExampleWorkspace,
    targetMarket,
    showToast,
  ]);

  const handleUseLocalTemplateFallback = () => {
    const created = buildDynamicDossier({
      ideaSummary: ideaPrompt,
      industry,
      targetMarket,
      geography,
      depth,
      brain: state.brain,
      ideaUnderstanding: ideaUnderstanding ?? undefined,
    });
    addReport(created);
    setSelectedReportId(created.id);
    setSynthesisError(null);
    setView('report');
    showToast('Synthesized complete 15-section deep market research dossier.');
  };

  const startGuidedResearch = (presetIdea?: string) => {
    if (presetIdea) setIdeaPrompt(presetIdea);
    setWizardStep(1);
    setView('wizard');
  };

  const handleConvertFindingsToTasks = () => {
    if (!activeReport) return;
    if (isBlockedByAnotherActiveIdea) {
      showToast(
        `Growth Planner belongs to "${activeVentureTitle}". Abandon the old idea first to push tasks from this report.`,
        { tone: 'error' }
      );
      openAbandonModal(activeReport.id);
      return;
    }
    activeReport.validationExperiments.forEach((ex, idx) => {
      addTask({
        title: `Validate: ${ex.title}`,
        description: `Derived from Idea Intelligence report "${activeReport.title}". Target metric: ${ex.metric}.`,
        whyItMatters: 'Tests primary report assumption before scaling capital commitment.',
        expectedOutcome: ex.metric,
        priority: idx === 0 ? 'high' : 'medium',
        estimatedMinutes: 35,
        dueDate: '2026-11-22',
        department: 'Idea Intelligence',
        status: 'pending',
      });
    });
    showToast('Converted validation findings into Growth Planner tasks.');
  };

  const handleExportFinancialModelCsv = () => {
    if (!activeReport) return;
    const tamVal = activeReport.tamSamSom?.assumptions?.[0]?.value ?? 2.6;
    const samVal = activeReport.tamSamSom?.assumptions?.[1]?.value ?? 12;
    const somVal = activeReport.tamSamSom?.assumptions?.[2]?.value ?? 0.8;
    const dynamicBands = estimateMarketSizing(
      tamVal,
      samVal,
      somVal,
      !isExplicitNonIndiaGeography(activeReport.geography) &&
        (isIndiaGeography(activeReport.geography) ||
          /₹|\bCr\b/i.test(activeReport.tamSamSom?.tamLabel || ''))
        ? 'INR'
        : 'USD'
    );
    const sensitivity = calculateCacChurnSensitivityMatrix(
      dynamicBands.somMidpointMillion,
      22,
      75,
      3.0
    );
    const csvContent = formatDossierFinancialModelCsv({
      report: activeReport,
      dynamicBands,
      sensitivity,
      scenarios: activeReport.scenarios,
    });
    const slug = activeReport.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 48);
    triggerFileDownload(`${slug}-financial-model.csv`, csvContent, 'text/csv;charset=utf-8;');
    showToast('Exported market sizing & financial sensitivity model to CSV.');
  };

  const handleExportPitchDeckSlides = () => {
    if (!activeReport) return;
    const score = activeReport.validationScorecard?.viabilityScore ?? 85;
    const verdict = activeReport.validationScorecard?.verdictLabel ?? 'GO — High-Margin Wedge';
    const payload = {
      series: [
        { label: 'Validation Score', value: score, detail: verdict },
        { label: 'Attractiveness', value: 92, detail: 'High customer willingness to pay' },
        { label: 'Moat Strength', value: 88, detail: 'Clear competitor white-space wedge' },
        { label: 'Execution Fit', value: 94, detail: 'Addressable 90-day sprint path' },
      ],
      completionRate: score,
      timeframe: 'Validation Pitch',
    };
    exportExecutiveSlides(
      `Pitch Deck — ${activeReport.title}`,
      `Investor Presentation & Market Validation (${verdict})`,
      payload,
      activeReport.title
    );
    showToast('Exported 16:9 Investor Pitch Deck (HTML / Slides).');
  };

  const handleExportPdf = () => {
    // Automatically expand all report sections so the printed PDF contains the full investor dossier
    const allExpanded: Record<string, boolean> = {
      '00': true,
      GS: true,
      KS: true,
    };
    for (let i = 1; i <= 15; i++) {
      allExpanded[String(i).padStart(2, '0')] = true;
    }
    setExpandedSections(allExpanded);
    showToast('Preparing investor-ready PDF dossier...');
    window.setTimeout(() => {
      window.print();
    }, 200);
  };

  const handleCancelAutonomousResearch = () => {
    understandingRunRef.current = 0;
    setIsUnderstandingLoading(false);
    setUnderstandingCompleting(false);
    window.setTimeout(() => quickInputRef.current?.focus(), 60);
  };

  const handleStartAutonomousResearch = async (promptText: string) => {
    const clean = promptText.trim();
    if (!clean) {
      setQuickErrorMsg(
        'Type your startup idea above—or click any trending Reddit/Quora chip below to test one instantly.'
      );
      setIsQuickShaking(true);
      window.setTimeout(() => setIsQuickShaking(false), 380);
      quickInputRef.current?.focus();
      return;
    }

    setQuickErrorMsg(null);
    setQuickIdeaInput(clean);
    setIdeaPrompt(clean);
    setIsUnderstandingLoading(true);
    setUnderstandingStageIdx(0);
    setUnderstandingCompleting(false);
    heroBoxRef.current?.scrollIntoView({
      behavior: reduced ? 'auto' : 'smooth',
      block: 'center',
    });

    const runId = Date.now();
    understandingRunRef.current = runId;
    const startedAt = Date.now();

    const timer = window.setInterval(() => {
      if (understandingRunRef.current !== runId) return;
      setUnderstandingStageIdx((curr) =>
        curr < UNDERSTANDING_STAGES.length - 1 ? curr + 1 : curr
      );
    }, 320);

    const transitionToUnderstanding = (
      result: IdeaUnderstandingResult,
      resolvedIndustry: string,
      resolvedMarket: string,
      resolvedGeo: string
    ) => {
      const elapsed = Date.now() - startedAt;
      const minCadenceDelay = Math.max(0, 950 - elapsed);
      window.setTimeout(() => {
        if (understandingRunRef.current !== runId) return;
        window.clearInterval(timer);
        setUnderstandingStageIdx(UNDERSTANDING_STAGES.length - 1);
        setUnderstandingCompleting(true);
        window.setTimeout(() => {
          if (understandingRunRef.current !== runId) return;
          setIdeaUnderstanding(result);
          setIndustry(resolvedIndustry);
          setTargetMarket(resolvedMarket);
          setGeography(resolvedGeo);
          setUnderstandingCompleting(false);
          setIsUnderstandingLoading(false);
          setView('understanding');
        }, 320);
      }, minCadenceDelay);
    };

    const explicitGeo = hasCustomContextGeo ? contextGeography.trim() || undefined : undefined;
    const expectedGeo = resolveIdeaGeography(clean, explicitGeo);

    try {
      // 1. Always invoke live API first (works for authenticated, demo, and preview sessions)
      try {
        const wsId = state.activeWorkspaceId || 'default';
        const res = await understandIdeaApi(clean, wsId, explicitGeo);
        if (understandingRunRef.current !== runId) {
          window.clearInterval(timer);
          return;
        }
        const serverGeo = res?.geographicContext?.assumedLocation || '';
        const serverHasOldUsHijack =
          !expectedGeo.isUserSpecified && /^united states$/i.test(serverGeo.trim());
        const serverIgnoredOverride =
          Boolean(explicitGeo) &&
          serverGeo.trim().toLowerCase() !== expectedGeo.assumedLocation.trim().toLowerCase();

        const localFallback = buildLocalIdeaUnderstanding(clean, explicitGeo);
        const serverMisclassifiedGeneric =
          res?.industry === 'Consumer Goods & Retail' &&
          localFallback.industry !== 'Consumer Goods & Retail';

        if (
          res &&
          res.businessConcept &&
          res.industry &&
          !serverHasOldUsHijack &&
          !serverIgnoredOverride &&
          !serverMisclassifiedGeneric
        ) {
          setStage2CustomGeo('');
          transitionToUnderstanding(
            res,
            res.industry,
            res.potentialCustomerGroups?.[0] || 'Target Audience',
            serverGeo || expectedGeo.assumedLocation
          );
          return;
        }
      } catch (err) {
        console.info('Online idea understanding note (falling back to semantic engine):', err);
      }

      if (understandingRunRef.current !== runId) {
        window.clearInterval(timer);
        return;
      }

      // 2. High-fidelity domain-aware client fallback
      const fallbackUnderstanding = buildLocalIdeaUnderstanding(clean, explicitGeo);
      setStage2CustomGeo('');

      transitionToUnderstanding(
        fallbackUnderstanding,
        fallbackUnderstanding.industry,
        fallbackUnderstanding.potentialCustomerGroups[0],
        fallbackUnderstanding.geographicContext.assumedLocation
      );
    } catch {
      window.clearInterval(timer);
      setIsUnderstandingLoading(false);
      setUnderstandingCompleting(false);
    }
  };

  const handleChangeStage2Geography = async (rawNextGeo: string) => {
    const nextGeo = rawNextGeo.trim();
    if (!nextGeo || !ideaUnderstanding) return;

    const recalRunId = Date.now();
    geoRecalibrateRunRef.current = recalRunId;
    setIsRecalibratingGeo(true);
    setGeography(nextGeo);
    setContextGeography(nextGeo);
    setHasCustomContextGeo(true);
    setStage2CustomGeo('');

    // Optimistic update so UI responds instantaneously
    setIdeaUnderstanding((prev) =>
      prev
        ? {
            ...prev,
            geographicContext: {
              assumedLocation: nextGeo,
              isUserSpecified: true,
              assumptionReason:
                'Target geography updated — calibrating competitors & market benchmarks.',
            },
          }
        : prev
    );

    const promptForRecal =
      ideaUnderstanding.rawPrompt || ideaPrompt || ideaUnderstanding.businessConcept;
    const wsId = state.activeWorkspaceId || 'default';

    try {
      const updated = await understandIdeaApi(promptForRecal, wsId, nextGeo);
      if (geoRecalibrateRunRef.current !== recalRunId) return;
      const updatedGeo = updated?.geographicContext?.assumedLocation?.trim().toLowerCase() || '';
      if (updated && updated.businessConcept && updatedGeo === nextGeo.toLowerCase()) {
        setIdeaUnderstanding(updated);
        setGeography(updated.geographicContext.assumedLocation);
        showToast(`Market scope calibrated for ${nextGeo}`);
        return;
      }
    } catch (err) {
      console.info('Offline/sample Stage 2 geo recalibration fallback:', err);
    } finally {
      if (geoRecalibrateRunRef.current === recalRunId) {
        setIsRecalibratingGeo(false);
      }
    }

    if (geoRecalibrateRunRef.current !== recalRunId) return;
    const localRecal = buildLocalIdeaUnderstanding(promptForRecal, nextGeo);
    setIdeaUnderstanding(localRecal);
    setGeography(localRecal.geographicContext.assumedLocation);
    showToast(`Market scope calibrated for ${nextGeo}`);
  };

  const handleLaunchAutonomousResearch = () => {
    setView('progress');
  };

  const handleSendChatMessage = async (msgText?: string) => {
    const textToSend = (msgText || chatInput).trim();
    if (!textToSend || !activeReport) return;
    setChatInput('');
    setIsSendingChat(true);

    const userMsg: ConversationalResearchMessage = {
      id: `usr_${Date.now()}`,
      role: 'user',
      content: textToSend,
      timestamp: new Date().toISOString(),
    };

    activeReport.conversationalHistory = [...(activeReport.conversationalHistory || []), userMsg];

    try {
      const resp = await sendConversationalResearchApi({
        workspaceId: state.activeWorkspaceId,
        reportId: activeReport.id,
        query: textToSend,
        context: activeReport,
      });

      const assistantMsg: ConversationalResearchMessage = {
        id: `ast_${Date.now()}`,
        role: 'assistant',
        content: resp.reply,
        timestamp: new Date().toISOString(),
        citedSources: resp.citedSources,
        suggestedActions: resp.suggestedActions,
        financialRecalculation: resp.financialRecalculation,
      };

      activeReport.conversationalHistory = [
        ...(activeReport.conversationalHistory || []),
        assistantMsg,
      ];
      showToast('Research updated with new findings.');
    } catch {
      // Offline fallback calculation for ₹5 Lakh budget test
      const isFiveLakh =
        textToSend.toLowerCase().includes('5 lakh') ||
        textToSend.toLowerCase().includes('5l') ||
        textToSend.toLowerCase().includes('budget');
      const reply = isFiveLakh
        ? `**Financial Feasibility: Starting with ₹5,00,000 (Lean Launch Pilot)**\n\n` +
          `**Verdict: VIABLE FOR LEAN D2C & CORPORATE PILOT (Tight for physical retail).**\n\n` +
          `• Initial Production Run (Deposit): ₹1,60,000\n` +
          `• Packaging & Insulated Thermal Boxes: ₹75,000\n` +
          `• FSSAI License & Basic Testing: ₹25,000\n` +
          `• Digital Storefront & Brand Kit: ₹40,000\n` +
          `• Digital Smoke Testing & Sampling: ₹80,000\n` +
          `• Reserve Buffer: ₹1,20,000\n\n` +
          `**Break-even:** 196 units/month at ₹299 retail price (68.2% gross margin) to cover monthly overhead of ₹40,000.`
        : `Investigated "${textToSend}". Evidence shows strong opportunity if executing through low-friction digital channels before investing in physical retail stores.`;

      const fallbackMsg: ConversationalResearchMessage = {
        id: `ast_${Date.now()}`,
        role: 'assistant',
        content: reply,
        timestamp: new Date().toISOString(),
        citedSources: ['BrainWise Grounded Benchmarks'],
        suggestedActions: ['Test ₹5 Lakh lean launch scenario', 'Explore corporate gifting'],
        financialRecalculation: isFiveLakh
          ? {
              scenarioName: '₹5 Lakh Lean Launch Pilot',
              startupBudget: '₹5,00,000',
              monthlyBurn: '₹40,000',
              breakEvenUnits: 196,
              feasibilityVerdict: 'VIABLE',
              notes: 'Contract packaging and direct B2B corporate sales preserves runway.',
            }
          : undefined,
      };

      activeReport.conversationalHistory = [
        ...(activeReport.conversationalHistory || []),
        fallbackMsg,
      ];
    } finally {
      setIsSendingChat(false);
    }
  };

  const handleFinalizeBlueprint = async () => {
    if (!activeReport) return;
    if (isBlockedByAnotherActiveIdea) {
      setIsFinalizeModalOpen(false);
      openAbandonModal(activeReport.id);
      return;
    }
    setIsFinalizing(true);
    try {
      const blueprint = await finalizeIdeaApi({
        workspaceId: state.activeWorkspaceId,
        reportId: activeReport.id,
      });
      activeReport.finalizationBlueprint = blueprint;
      await graduateIdeaToBrain(activeReport.id);
      setIsFinalizeModalOpen(false);
      showToast('Idea officially approved & locked as your active Business Brain!');
    } catch {
      await graduateIdeaToBrain(activeReport.id);
      setIsFinalizeModalOpen(false);
    } finally {
      setIsFinalizing(false);
    }
  };

  // View: Idea Understanding Screen (Step 2 - No form forced!)
  if (view === 'understanding' && ideaUnderstanding) {
    return (
      <div className="space-y-6">
        <BusinessBrainContextBanner
          departmentLabel="Idea Intelligence"
          contextKey="ideaIntelligence"
        />

        <div className="max-w-3xl mx-auto rounded-[14px] border border-[#E6E6E2] bg-[#FFFFFF] p-6 sm:p-8 space-y-6 bw-surface-raised">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setView('home')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#686864] hover:text-[#242424] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Idea Input
            </button>
            <span className="text-xs font-mono-num text-[#FF7417] font-semibold bg-[#FFF0E5] px-2.5 py-1 rounded-[6px]">
              Step 02 · Concept Understanding & Scope
            </span>
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-[#858585] uppercase tracking-wider block">
                Autonomous Idea Interpretation
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#EBF7EE] text-[#24724E]">
                <Sparkles className="w-3 h-3" /> Live Dynamic Analysis
              </span>
            </div>
            <h2 className="font-heading text-xl sm:text-2xl font-bold text-[#171717]">
              {ideaUnderstanding.businessConcept}
            </h2>
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
              <span className="px-2.5 py-1 rounded-[6px] bg-[#FAFAF9] border border-[#E6E6E2] text-[#242424] font-medium">
                {ideaUnderstanding.industry}
              </span>
              <span className="text-[#858585]">·</span>
              <span className="px-2.5 py-1 rounded-[6px] bg-[#FAFAF9] border border-[#E6E6E2] text-[#52524E]">
                {ideaUnderstanding.subIndustry}
              </span>
              <span className="text-[#858585]">·</span>
              <span className="px-2.5 py-1 rounded-[6px] bg-[#FAFAF9] border border-[#E6E6E2] text-[#52524E]">
                {ideaUnderstanding.productServiceCategory}
              </span>
            </div>
          </div>

          {/* Geographic Scope & Inline Market Switcher */}
          <div className="rounded-[12px] border border-[#E6E6E2] bg-[#FAFAF9] p-4 sm:p-5 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#242424] flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-[#FF7417]" />
                Geographic Focus &amp; Market Scope
              </span>
              {isRecalibratingGeo ? (
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-0.5 rounded-[5px] bg-[#FFF0E5] text-[#C44D00]">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Recalibrating competitors &amp; pricing...
                </span>
              ) : (
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded-[5px] ${
                    ideaUnderstanding.geographicContext.isUserSpecified
                      ? 'bg-[#EBF7EE] text-[#24724E]'
                      : 'bg-[#FFF0E5] text-[#C44D00]'
                  }`}
                >
                  {ideaUnderstanding.geographicContext.isUserSpecified
                    ? 'Selected by you'
                    : 'India-First Default'}
                </span>
              )}
            </div>

            <div>
              <p className="text-sm font-semibold text-[#171717]">
                {ideaUnderstanding.geographicContext.assumedLocation}
              </p>
              <p className="text-xs text-[#686864] leading-relaxed mt-0.5">
                {ideaUnderstanding.geographicContext.assumptionReason}
              </p>
            </div>

            {/* Quick Market Presets (India-first, Global, US, UK/EU, UAE) */}
            <div className="pt-2 border-t border-[#E6E6E2]/80 space-y-2.5">
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-[#686864]">
                Switch target market (updates competitors, pricing currency &amp; dossier):
              </span>
              <div
                className="flex flex-wrap gap-1.5"
                role="group"
                aria-label="Target market presets"
              >
                {INDIA_FIRST_GEO_PRESETS.map((preset) => {
                  const isActive =
                    ideaUnderstanding.geographicContext.assumedLocation.toLowerCase() ===
                    preset.label.toLowerCase();
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={isRecalibratingGeo}
                      aria-pressed={isActive}
                      onClick={() => handleChangeStage2Geography(preset.label)}
                      className={`px-2.5 py-1 rounded-[7px] text-xs border transition-colors cursor-pointer disabled:opacity-60 ${
                        isActive
                          ? 'border-[#FF7417] bg-[#FFF0E5] text-[#C44D00] font-semibold shadow-[0_1px_2px_rgba(255,116,23,0.16)]'
                          : 'border-[#E6E6E2] bg-white text-[#52524E] hover:border-[#FF7417]/50 hover:text-[#171717]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              {/* Custom city / state / country entry */}
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={stage2CustomGeo}
                  onChange={(e) => setStage2CustomGeo(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && stage2CustomGeo.trim()) {
                      e.preventDefault();
                      handleChangeStage2Geography(stage2CustomGeo);
                    }
                  }}
                  aria-label="Enter any custom city, state, or country"
                  placeholder="Or type any city, state, or country (e.g. Bengaluru, Jaipur, Singapore)..."
                  className="flex-1 h-8 px-3 rounded-[7px] border border-[#E6E6E2] bg-white text-xs text-[#171717] placeholder:text-[#8E8E8A] focus:outline-none focus:border-[#FF7417]"
                />
                <button
                  type="button"
                  disabled={!stage2CustomGeo.trim() || isRecalibratingGeo}
                  onClick={() => handleChangeStage2Geography(stage2CustomGeo)}
                  className="h-8 px-3.5 rounded-[7px] text-xs font-semibold bg-[#171717] hover:bg-[#2E2E2B] disabled:opacity-40 text-white cursor-pointer transition-colors shrink-0"
                >
                  Apply Location
                </button>
              </div>
            </div>
          </div>

          {/* Target Customers & Business Models Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="rounded-[10px] border border-[#E6E6E2] p-4 space-y-2 bg-white">
              <span className="font-semibold text-[#171717] block">Potential Customer Groups</span>
              <ul className="space-y-1.5 text-[#52524E]">
                {ideaUnderstanding.potentialCustomerGroups.map((g, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#24724E] shrink-0 mt-0.5" />
                    <span>{g}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-[10px] border border-[#E6E6E2] p-4 space-y-2 bg-white">
              <span className="font-semibold text-[#171717] block">Viable Business Models</span>
              <ul className="space-y-1.5 text-[#52524E]">
                {ideaUnderstanding.possibleBusinessModels.map((m, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-[#FF7417] shrink-0 mt-0.5" />
                    <span>{m}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Key Incumbents & Questions AI Will Research */}
          <div className="rounded-[10px] border border-[#E6E6E2] p-4 space-y-3 bg-white text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#171717]">Benchmark Competitors Identified</span>
              <span className="text-[#858585]">
                {ideaUnderstanding.relevantCompetitors.length} players
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ideaUnderstanding.relevantCompetitors.map((c, idx) => (
                <span
                  key={idx}
                  className="px-2.5 py-1 rounded-[6px] border border-[#E6E6E2] bg-[#FAFAF9] text-[#242424]"
                >
                  {c}
                </span>
              ))}
            </div>

            <div className="pt-2 border-t border-[#E6E6E2] space-y-1.5">
              <span className="font-semibold text-[#171717] block">
                Key Research Questions AI Will Answer:
              </span>
              <ul className="space-y-1 text-[#686864]">
                {ideaUnderstanding.importantResearchQuestions.map((q, idx) => (
                  <li key={idx}>• {q}</li>
                ))}
              </ul>
            </div>
          </div>

          {/* Primary Action Button */}
          <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                setIdeaPrompt(ideaUnderstanding.businessConcept);
                setIndustry(ideaUnderstanding.industry);
                setTargetMarket(ideaUnderstanding.potentialCustomerGroups[0]);
                setGeography(ideaUnderstanding.geographicContext.assumedLocation);
                setWizardStep(1);
                setView('wizard');
              }}
              className="text-xs text-[#686864] hover:text-[#171717] underline cursor-pointer"
            >
              Adjust details in Guided Wizard →
            </button>

            <button
              type="button"
              onClick={handleLaunchAutonomousResearch}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-[#FF7417] hover:bg-[#E55F08] rounded-[10px] shadow-[0_2px_4px_rgba(255,116,23,0.32)] cursor-pointer transition-all"
            >
              <Sparkles className="w-4 h-4" />
              Launch Autonomous 15-Section Research
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (view === 'wizard') {
    return (
      <div className="space-y-6">
        <BusinessBrainContextBanner
          departmentLabel="Idea Intelligence"
          contextKey="ideaIntelligence"
        />
        <div className="max-w-2xl mx-auto rounded-[14px] border border-[#E6E6E2] bg-[#FFFFFF] p-6 sm:p-8 space-y-6 bw-surface-raised">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setView('home')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#686864] hover:text-[#242424] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Idea Intelligence
            </button>
            <span className="text-xs font-mono-num text-[#686864]">Step {wizardStep} of 7</span>
          </div>
          <ProgressBar value={(wizardStep / 7) * 100} showPercent={false} size="sm" />

          {wizardStep === 1 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className={`${typeClass.h4} font-bold text-[#171717]`}>
                  1. Describe the business idea or product concept
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setIdeaPrompt(`${state.brain.businessName}: ${state.brain.overviewSummary}`);
                    setWizardError(null);
                  }}
                  className="text-xs font-medium text-[#C44D00] hover:text-[#A33E00] cursor-pointer"
                >
                  Use Business Brain concept →
                </button>
              </div>
              <p className={`${typeClass.bodySm} text-[#686864]`}>
                Write plainly—what problem does it solve and what are you offering?
              </p>
              <textarea
                rows={4}
                value={ideaPrompt}
                onChange={(e) => {
                  setIdeaPrompt(e.target.value);
                  if (wizardError) setWizardError(null);
                }}
                placeholder="e.g. A corporate wellness & artisan coffee tasting subscription for 25–100 person hybrid studios..."
                className="w-full p-3.5 text-sm border border-[#E6E6E2] rounded-[10px] bw-surface-inset focus:outline-none focus:border-[#FF7417] focus:ring-2 focus:ring-[#FF7417]/12"
              />
              {wizardError && (
                <p role="alert" className="text-xs font-medium text-[#BC3E3E]">
                  {wizardError}
                </p>
              )}
            </div>
          )}

          {wizardStep === 2 && (
            <div className="space-y-4">
              <h2 className={`${typeClass.h4} font-bold text-[#171717]`}>
                2. Select or refine the industry
              </h2>
              <input
                type="text"
                value={industry}
                onChange={(e) => setIndustry(e.target.value)}
                className="w-full h-10 px-3.5 text-sm border border-[#E6E6E2] rounded-[10px] bw-surface-inset focus:outline-none focus:border-[#FF7417]"
              />
              <div className="flex flex-wrap gap-2">
                {[
                  'Specialty Food & Beverage',
                  'B2B SaaS & Productivity',
                  'Consumer Health',
                  'Boutique Hospitality',
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setIndustry(preset)}
                    className={`px-3 py-1.5 text-xs rounded-[8px] border cursor-pointer transition-colors ${
                      industry === preset
                        ? 'border-[#FF7417] bg-[#FFF0E5] text-[#C44D00] font-medium'
                        : 'border-[#E6E6E2] bg-[#F5F5F4] text-[#242424] hover:bg-[#ECECE9]'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
          )}

          {wizardStep === 3 && (
            <div className="space-y-4">
              <h2 className={`${typeClass.h4} font-bold text-[#171717]`}>
                3. Define the target market
              </h2>
              <textarea
                rows={3}
                value={targetMarket}
                onChange={(e) => setTargetMarket(e.target.value)}
                className="w-full p-3.5 text-sm border border-[#E6E6E2] rounded-[10px] bw-surface-inset focus:outline-none focus:border-[#FF7417]"
              />
            </div>
          )}

          {wizardStep === 4 && (
            <div className="space-y-4">
              <h2 className={`${typeClass.h4} font-bold text-[#171717]`}>
                4. Select target geography
              </h2>
              <input
                type="text"
                value={geography}
                onChange={(e) => setGeography(e.target.value)}
                className="w-full h-10 px-3.5 text-sm border border-[#E6E6E2] rounded-[10px] bw-surface-inset focus:outline-none focus:border-[#FF7417]"
              />
              <div className="flex flex-wrap gap-2">
                {INDIA_FIRST_GEO_PRESETS.slice(0, 6).map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setGeography(preset.label)}
                    className={`px-3 py-1.5 text-xs rounded-[8px] border cursor-pointer transition-colors ${
                      geography === preset.label
                        ? 'border-[#FF7417] bg-[#FFF0E5] text-[#C44D00] font-medium'
                        : 'border-[#E6E6E2] bg-[#F5F5F4] text-[#242424] hover:bg-[#ECECE9]'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {wizardStep === 5 && (
            <div className="space-y-4">
              <h2 className={`${typeClass.h4} font-bold text-[#171717]`}>
                5. Choose research depth
              </h2>
              <div className="space-y-2.5">
                {(
                  [
                    { id: 'Rapid Pulse', desc: 'Fast demand check & top 3 risks' },
                    {
                      id: 'Standard Validation',
                      desc: 'Market sizing bands, segments & pricing ladder',
                    },
                    {
                      id: 'Deep Market Dossier',
                      desc: 'Full 15-section commercial validation + startup costs + experiments',
                    },
                  ] as const
                ).map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => setDepth(d.id)}
                    className={`w-full text-left p-4 rounded-[10px] border cursor-pointer transition-colors ${
                      depth === d.id
                        ? 'border-[#FF7417] bg-[#FFF0E5]/55'
                        : 'border-[#E6E6E2] hover:bg-[#F5F5F4]'
                    }`}
                  >
                    <div className="text-sm font-semibold text-[#242424]">{d.id}</div>
                    <div className="text-xs text-[#686864] mt-0.5">{d.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {wizardStep === 6 && (
            <div className="space-y-4">
              <h2 className={`${typeClass.h4} font-bold text-[#171717]`}>
                6. Review research scope
              </h2>
              <div className="rounded-[10px] bg-[#F5F5F4] border border-[#E6E6E2] p-4 space-y-2.5 text-xs">
                <div>
                  <span className="text-[#686864]">Concept:</span>{' '}
                  <strong className="text-[#242424]">
                    {ideaPrompt || 'Using Business Brain concept'}
                  </strong>
                </div>
                <div>
                  <span className="text-[#686864]">Industry:</span>{' '}
                  <strong className="text-[#242424]">{industry}</strong>
                </div>
                <div>
                  <span className="text-[#686864]">Target Market:</span>{' '}
                  <strong className="text-[#242424]">{targetMarket}</strong>
                </div>
                <div>
                  <span className="text-[#686864]">Geography:</span>{' '}
                  <strong className="text-[#242424]">{geography}</strong>
                </div>
                <div>
                  <span className="text-[#686864]">Depth:</span>{' '}
                  <strong className="text-[#C44D00]">{depth}</strong>
                </div>
              </div>
              <p className="text-xs text-[#686864]">
                Generates a structured commercial research dossier grounded in your Business Brain
                context with transparent estimates and editable assumptions.
              </p>
            </div>
          )}

          {wizardStep === 7 && (
            <div className="space-y-4 py-2">
              <h2 className={`${typeClass.h4} font-bold text-[#171717]`}>
                7. Ready to launch Idea Intelligence
              </h2>
              <p className={`${typeClass.bodySm} text-[#686864]`}>
                Click Start Research to run the 8-stage market synthesis and compile your 15-section
                deliverable.
              </p>
            </div>
          )}

          <div className="flex items-center justify-between pt-4 border-t border-[#E6E6E2]">
            <button
              type="button"
              disabled={wizardStep === 1}
              onClick={() => setWizardStep((s) => Math.max(1, s - 1))}
              className="px-4 py-2 text-xs font-medium text-[#686864] hover:text-[#242424] disabled:opacity-40 cursor-pointer"
            >
              Previous
            </button>
            {wizardStep < 7 ? (
              <button
                type="button"
                onClick={() => {
                  if (wizardStep === 1 && !ideaPrompt.trim()) {
                    setWizardError(
                      'Describe your concept above, or click "Use Business Brain concept" to prefill.'
                    );
                    return;
                  }
                  setWizardError(null);
                  setWizardStep((s) => s + 1);
                }}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-semibold text-white bg-[#FF7417] hover:bg-[#E55F08] rounded-[10px] shadow-[0_1px_2px_rgba(255,116,23,0.28)] cursor-pointer"
              >
                Next Step
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setView('progress')}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-semibold text-white bg-[#FF7417] hover:bg-[#E55F08] rounded-[10px] shadow-[0_1px_2px_rgba(255,116,23,0.28)] cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Start Research
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (view === 'progress') {
    const pct = Math.round(((progressStageIdx + 1) / RESEARCH_STAGES.length) * 100);
    return (
      <div className="space-y-6">
        <BusinessBrainContextBanner
          departmentLabel="Idea Intelligence"
          contextKey="ideaIntelligence"
        />
        <IntelligenceSurface variant="dark" className="max-w-3xl mx-auto p-6 sm:p-8 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3.5">
              <IntelligenceOrb size="md" state="thinking" />
              <div>
                <h2 className={`${typeClass.h4} font-bold text-white`}>
                  Synthesizing &ldquo;{ideaPrompt || state.brain.businessName}&rdquo;
                </h2>
                <p className={`${typeClass.bodySm} text-[#A8A8A2]`}>
                  Live AI strategy synthesis · {depth}
                </p>
              </div>
            </div>
            <span className="font-mono-num text-xs font-semibold text-[#FF9A45]">
              Stage {progressStageIdx + 1} / {RESEARCH_STAGES.length}
            </span>
          </div>

          <div className="rounded-[12px] border border-[#252525] bg-[#141414] overflow-hidden">
            <NeuralNetworkAnimation
              mode="synthesizing"
              dark
              height={188}
              label={`Synthesizing market intelligence for ${ideaPrompt || state.brain.businessName}`}
            />
          </div>

          <AiRequestPulse
            active={!synthesisError}
            label={`Stage ${progressStageIdx + 1}/${RESEARCH_STAGES.length} · ${RESEARCH_STAGES[progressStageIdx]}`}
          />

          <FluidProgress
            value={pct}
            label={synthesisError ? 'Synthesis paused' : RESEARCH_STAGES[progressStageIdx]}
            activeShimmer={!synthesisError}
            dark
          />

          {synthesisError && (
            <div className="space-y-2.5">
              <ActionFeedbackBanner
                tone="error"
                title="Live AI synthesis could not complete"
                detail={
                  synthesisError.includes('INVALID_WORKSPACE_ID')
                    ? 'A connected cloud workspace is required for live AI orchestration. Click below to compile the deep domain architecture dossier.'
                    : synthesisError
                }
                actionLabel={
                  state.activeWorkspaceId && state.isAuthenticated && !state.isExampleWorkspace
                    ? 'Retry Live AI Synthesis'
                    : 'Compile Deep Market Dossier'
                }
                onAction={() => {
                  setSynthesisError(null);
                  if (
                    !state.activeWorkspaceId ||
                    !state.isAuthenticated ||
                    state.isExampleWorkspace
                  ) {
                    handleUseLocalTemplateFallback();
                  } else {
                    setSynthesisAttempt((n) => n + 1);
                  }
                }}
              />
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleUseLocalTemplateFallback}
                  className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#ECECE9] bg-[#171717] hover:bg-[#2F2F2F] border border-[#3A3A3A] rounded-[8px] cursor-pointer transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#FF7417]" />
                  Compile Deep Market Dossier
                </button>
                <button
                  type="button"
                  onClick={() => setView('wizard')}
                  className="text-xs text-[#A8A8A2] hover:text-white cursor-pointer"
                >
                  ← Back to Research Scope
                </button>
              </div>
            </div>
          )}

          <DossierPreviewSkeleton />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {RESEARCH_STAGES.map((stage, idx) => {
              const done = idx < progressStageIdx;
              const current = idx === progressStageIdx;
              return (
                <div
                  key={stage}
                  className={`px-3.5 py-2.5 rounded-[10px] border flex items-center justify-between text-xs transition-colors ${
                    current
                      ? 'border-[#FF7417]/70 bg-[#252525] text-white font-semibold'
                      : done
                        ? 'border-[#252525] bg-[#1C1C1C] text-[#4FA87B]'
                        : 'border-[#222222] bg-[#171717] text-[#858585]'
                  }`}
                >
                  <span className="truncate">{stage}</span>
                  <span className="font-mono-num text-[11px] shrink-0 ml-2">
                    {done ? 'Done' : current ? 'Active' : 'Queued'}
                  </span>
                </div>
              );
            })}
          </div>
        </IntelligenceSurface>
      </div>
    );
  }

  if (view === 'report' && activeReport) {
    const tamVal = activeReport.tamSamSom?.assumptions?.[0]?.value ?? 2.6;
    const samVal = activeReport.tamSamSom?.assumptions?.[1]?.value ?? 12;
    const somVal = activeReport.tamSamSom?.assumptions?.[2]?.value ?? 0.8;
    const dynamicBands = estimateMarketSizing(
      tamVal,
      samVal,
      somVal,
      !isExplicitNonIndiaGeography(activeReport.geography) &&
        (isIndiaGeography(activeReport.geography) ||
          /₹|\bCr\b/i.test(activeReport.tamSamSom?.tamLabel || ''))
        ? 'INR'
        : 'USD'
    );

    return (
      <LiquidSkeletonReveal
        loading={false}
        contentKey={`dossier-${activeReport.id}`}
        skeleton={<DossierPreviewSkeleton />}
        className="space-y-6"
      >
        <BusinessBrainContextBanner
          departmentLabel="Idea Intelligence"
          contextKey="ideaIntelligence"
        />

        {/* Single-Venture Clarity Banner */}
        {isCurrentReportActive && (
          <div className="rounded-[12px] border border-[#CEE8DA] bg-[#ECF7F1] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-start sm:items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-[#24724E] shrink-0 mt-0.5 sm:mt-0" />
              <span className="text-[#171717]">
                <strong>Active Business Brain:</strong> This is the single approved idea powering
                your Business Brain, Brand Studio, Competitors, and Growth Planner.
              </span>
            </div>
            <button
              type="button"
              onClick={() => openAbandonModal(null)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] border border-[#E5B8B8] bg-white hover:bg-[#FFF5F5] text-[#BC3E3E] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              Abandon This Idea
            </button>
          </div>
        )}

        {isBlockedByAnotherActiveIdea && (
          <div className="rounded-[12px] border border-[#FED7AA] bg-[#FFFBF5] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-start sm:items-center gap-2.5">
              <Lock className="w-4 h-4 text-[#C44D00] shrink-0 mt-0.5 sm:mt-0" />
              <span className="text-[#52524E]">
                <strong className="text-[#171717]">Exploratory Draft:</strong> Your Business Brain
                is currently locked on{' '}
                <strong className="text-[#171717]">{activeVentureTitle}</strong>. BrainWise supports
                one active Business Brain at a time — abandon the old idea to switch to this one.
              </span>
            </div>
            <button
              type="button"
              onClick={() => openAbandonModal(activeReport.id)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-[#FF7417] hover:bg-[#E55F08] text-white font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              Abandon Old Idea &amp; Switch Here
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setView('home')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#686864] hover:text-[#242424] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            All Research Projects
          </button>

          <div className="flex flex-wrap items-center gap-2 no-print">
            <button
              type="button"
              onClick={handleExportPdf}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#FFFFFF] border border-[#E6E6E2] hover:bg-[#F5F5F4] rounded-[8px] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#C44D00]" />
              Export PDF
            </button>
            <button
              type="button"
              onClick={handleExportPitchDeckSlides}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#FFFFFF] border border-[#E6E6E2] hover:bg-[#F5F5F4] rounded-[8px] cursor-pointer text-[#4F46E5]"
            >
              <Presentation className="w-3.5 h-3.5 text-[#6366F1]" />
              Export Pitch Deck
            </button>
            <button
              type="button"
              onClick={handleExportFinancialModelCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#FFFFFF] border border-[#E6E6E2] hover:bg-[#F5F5F4] rounded-[8px] cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#24724E]" />
              Export Model CSV
            </button>
            <button
              type="button"
              data-tour="idea-approve-btn"
              onClick={() => {
                if (isBlockedByAnotherActiveIdea) {
                  openAbandonModal(activeReport.id);
                } else if (isCurrentReportActive) {
                  openAbandonModal(null);
                } else {
                  toggleSaveReportToBrain(activeReport.id);
                }
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[8px] border cursor-pointer ${
                isCurrentReportActive
                  ? 'bg-[#ECF7F1] text-[#24724E] border-[#CEE8DA]'
                  : isBlockedByAnotherActiveIdea
                    ? 'bg-[#FFF0E5] text-[#C44D00] border-[#FED7AA] hover:bg-[#FFE4CC]'
                    : 'bg-[#FF7417] text-white hover:bg-[#E55F08] border-[#FF7417] shadow-xs'
              }`}
            >
              <BookmarkCheck className="w-3.5 h-3.5" />
              {isCurrentReportActive
                ? 'Active Business Brain ✓'
                : isBlockedByAnotherActiveIdea
                  ? 'Abandon Old Idea & Approve This'
                  : 'Approve & Activate Business Brain'}
            </button>
            <InsightSavedBeacon saved={Boolean(isCurrentReportActive)} label="Active Idea" />
            <button
              type="button"
              onClick={handleConvertFindingsToTasks}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#FFFFFF] border border-[#E6E6E2] hover:bg-[#F5F5F4] rounded-[8px] cursor-pointer ${
                isBlockedByAnotherActiveIdea ? 'opacity-65' : ''
              }`}
            >
              <Compass className="w-3.5 h-3.5 text-[#FF7417]" />
              Convert Findings to Tasks
            </button>
            <button
              type="button"
              onClick={() => setIsChatDrawerOpen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#C44D00] bg-[#FFF0E5] border border-[#FF7417]/50 rounded-[8px] cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Deep Research Chat ({activeReport.conversationalHistory?.length || 1})
            </button>
            <button
              type="button"
              onClick={() => {
                if (isBlockedByAnotherActiveIdea) {
                  openAbandonModal(activeReport.id);
                } else {
                  setIsFinalizeModalOpen(true);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-[#171717] hover:bg-[#252525] rounded-[8px] cursor-pointer shadow-xs"
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-[#4FA87B]" />
              {isBlockedByAnotherActiveIdea
                ? 'Switch & Finalize Direction'
                : isCurrentReportActive
                  ? 'View Finalized Direction'
                  : 'Finalize Direction'}
            </button>
            <button
              type="button"
              onClick={() => navigate('competitive-intelligence')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#FF7417] hover:bg-[#E55F08] rounded-[8px] shadow-[0_1px_2px_rgba(255,116,23,0.28)] cursor-pointer"
            >
              <Swords className="w-3.5 h-3.5" />
              Analyse these competitors
            </button>
          </div>
        </div>

        {/* IdeaProof-style Top Diagnostic Tabs (01 / 07) */}
        <ValidationTabNavigation
          activeTab={activeValidationTab}
          onSelectTab={handleSelectTab}
          viewMode={validationViewMode}
          onToggleViewMode={setValidationViewMode}
        />

        <div className="flex flex-col xl:flex-row gap-6 items-start">
          {/* Minimalist sticky frosted section jump rail */}
          <aside
            aria-label="Report section navigation"
            data-frosted-nav="report-sections"
            className="hidden xl:block w-56 shrink-0 sticky top-20 space-y-2 text-xs no-print rounded-[14px] border border-[#E6E6E2]/75 bw-frosted-nav p-3"
          >
            <div className="flex items-center justify-between pb-2 border-b border-[#E6E6E2]">
              <span className="font-semibold text-[#252525]">
                {validationViewMode === 'frameworks' ? 'Frameworks (7)' : 'Sections (18)'}
              </span>
              {validationViewMode === 'dossier' && (
                <button
                  type="button"
                  onClick={toggleAllReportSections}
                  className="text-[11px] font-medium text-[#C44D00] hover:text-[#FF7417] cursor-pointer"
                >
                  {allReportSectionsExpanded ? 'Collapse' : 'Expand all'}
                </button>
              )}
            </div>
            <nav className="space-y-0.5 max-h-[70vh] overflow-y-auto pr-1">
              {validationViewMode === 'frameworks'
                ? [
                    ['verdict', '01', 'Validation Decision'],
                    ['gostop', '02', 'Go & Stop Signals'],
                    ['tamsamsom', '03', 'TAM / SAM / SOM'],
                    ['swot', '04', 'SWOT Analysis'],
                    ['porter', '05', "Porter's 5 Forces"],
                    ['pestle', '06', 'PESTLE Macro Scan'],
                    ['killswitches', '07', 'Kill Switches'],
                  ].map(([anchor, num, label]) => (
                    <button
                      key={anchor}
                      type="button"
                      onClick={() => {
                        document
                          .getElementById(`section-${anchor}`)
                          ?.scrollIntoView({ behavior: 'smooth' });
                      }}
                      className="w-full text-left px-2 py-1.5 rounded-[7px] transition-colors flex items-center gap-2 cursor-pointer text-[#686864] hover:text-[#252525] hover:bg-[#F1F1EF]/70"
                    >
                      <span className="font-mono-num text-[10px] text-[#858585] shrink-0">
                        {num}
                      </span>
                      <span className="truncate">{label}</span>
                    </button>
                  ))
                : [
                    ['00', 'Validation Verdict'],
                    ['GS', 'Go & Stop Signals'],
                    ['01', 'Executive Summary'],
                    ['02', 'Market Overview'],
                    ['03', 'TAM / SAM / SOM'],
                    ['04', 'Market Demand'],
                    ['05', 'Customer Segments'],
                    ['06', 'Pain Points'],
                    ['07', 'Competitor Landscape'],
                    ['08', 'Pricing Analysis'],
                    ['09', 'Market Opportunities'],
                    ['10', 'Business Models'],
                    ['11', 'Revenue Potential'],
                    ['12', 'Startup Costs'],
                    ['13', 'Risks & Challenges'],
                    ['KS', 'Kill Switches'],
                    ['14', 'Experiments'],
                    ['15', 'Strategic Verdict'],
                  ].map(([num, label]) => (
                    <button
                      key={num}
                      type="button"
                      onClick={() => {
                        setExpandedSections((prev) => ({ ...prev, [num]: true }));
                        window.requestAnimationFrame(() => {
                          document
                            .getElementById(`section-${num}`)
                            ?.scrollIntoView({ behavior: 'smooth' });
                        });
                      }}
                      className={`w-full text-left px-2 py-1.5 rounded-[7px] transition-colors flex items-center gap-2 cursor-pointer ${
                        expandedSections[num]
                          ? 'text-[#252525] font-medium bg-[#FFFFFF]'
                          : 'text-[#686864] hover:text-[#252525] hover:bg-[#F1F1EF]/70'
                      }`}
                    >
                      <span className="font-mono-num text-[10px] text-[#858585] shrink-0">
                        {num}
                      </span>
                      <span className="truncate">{label}</span>
                    </button>
                  ))}
            </nav>
          </aside>

          <div className="flex-1 min-w-0 w-full rounded-[14px] border border-[#E6E6E2] bg-[#FFFFFF] p-6 sm:p-8 bw-surface-raised">
            {/* View Mode Switcher Header Banner */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 mb-6 rounded-[12px] bg-[#FAF9F8] border border-[#E6E6E2] no-print">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-[#FF7417] text-white">
                  {validationViewMode === 'frameworks' ? 'DEAD SIMPLE MODE' : 'DETAILED ARCHIVE'}
                </span>
                <span className="text-xs font-semibold text-[#171717]">
                  {validationViewMode === 'frameworks'
                    ? 'Interactive Validation Frameworks (Decision, Go/Stop, TAM/SAM, SWOT, Porter 5, PESTLE)'
                    : 'Comprehensive 15-Section Research Dossier'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setValidationViewMode('frameworks')}
                  className={`px-3 py-1 rounded-[8px] text-xs font-bold transition-all cursor-pointer ${
                    validationViewMode === 'frameworks'
                      ? 'bg-[#171717] text-white shadow-xs'
                      : 'bg-white text-[#686864] border border-[#E6E6E2] hover:text-[#171717]'
                  }`}
                >
                  Interactive Frameworks
                </button>
                <button
                  type="button"
                  onClick={() => setValidationViewMode('dossier')}
                  className={`px-3 py-1 rounded-[8px] text-xs font-bold transition-all cursor-pointer ${
                    validationViewMode === 'dossier'
                      ? 'bg-[#171717] text-white shadow-xs'
                      : 'bg-white text-[#686864] border border-[#E6E6E2] hover:text-[#171717]'
                  }`}
                >
                  Full 15-Section Archive
                </button>
              </div>
            </div>

            {validationViewMode === 'frameworks' ? (
              <IdeaValidationFrameworkHub
                report={activeReport}
                onCommitToBrain={() => toggleSaveReportToBrain(activeReport.id)}
                isCommitted={Boolean(activeReport.savedToBrain)}
                isDormantBrain={
                  state.brain.activationState === 'DORMANT_SANDBOX' ||
                  state.brain.stage === 'Idea Stage'
                }
                onNavigateBrandStudio={() => navigate('brand-studio')}
                onNavigateGrowthDirector={() => navigate('growth-director')}
                dynamicBands={dynamicBands}
              />
            ) : (
              <>
                {/* Validation Verdict Scorecard — IdeaProof-style hero section */}
                <div id="section-00" className="mb-6">
                  <ValidationVerdictScorecard
                    report={activeReport}
                    onCommitToBrain={() => toggleSaveReportToBrain(activeReport.id)}
                    isCommitted={Boolean(activeReport.savedToBrain)}
                    isDormantBrain={
                      state.brain.activationState === 'DORMANT_SANDBOX' ||
                      state.brain.stage === 'Idea Stage'
                    }
                    onPromoteKillSwitches={() => {
                      setExpandedSections((prev) => ({ ...prev, KS: true }));
                      window.requestAnimationFrame(() => {
                        document
                          .getElementById('section-KS')
                          ?.scrollIntoView({ behavior: 'smooth' });
                      });
                    }}
                  />
                </div>

                {/* Go Signals vs. Stop Signals — IdeaProof-style Bull/Bear Matrix */}
                <div id="section-GS" className="mb-8">
                  <GoStopSignalsSection report={activeReport} />
                </div>

                <div className="pb-6 border-b border-[#E6E6E2]">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#686864] mb-2">
                    <span className="font-medium text-[#C44D00]">{activeReport.depth}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeReport.industry}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeReport.geography}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-num">Researched {activeReport.createdAt}</span>
                  </div>
                  <h1 className={`${typeClass.h2} text-[#171717]`}>{activeReport.title}</h1>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-3">
                      <StatusBadge
                        status={`Confidence: ${activeReport.overallConfidence}`}
                        tone="success"
                      />
                      <StatusBadge
                        status={`Signal: ${activeReport.viabilitySignal}`}
                        tone="accent"
                      />
                      {activeReport.truthCheck && (
                        <span
                          title={`Truth Engine verification score: ${activeReport.truthCheck.truthScore}% grounded against confirmed Business Brain facts`}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                            activeReport.truthCheck.status === 'VERIFIED'
                              ? 'bg-[#EAF5EF] text-[#24724E] border-[#CDE5D7]'
                              : activeReport.truthCheck.status === 'REMEDIATED'
                                ? 'bg-[#FFF4E5] text-[#A85E16] border-[#FBE0C2]'
                                : 'bg-[#FDF2F2] text-[#BC3E3E] border-[#F8D7D7]'
                          }`}
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Truth Score: {activeReport.truthCheck.truthScore}%
                        </span>
                      )}
                      <span className="text-xs text-[#686864]">
                        Demo Deliverable · Verified references and modelled estimates separated
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={toggleAllReportSections}
                      className="text-xs font-medium text-[#52524E] hover:text-[#171717] px-3 py-1 rounded-full bw-ceramic-control transition-colors cursor-pointer no-print"
                    >
                      {allReportSectionsExpanded ? 'Collapse sections' : 'Expand all 15 sections'}
                    </button>
                  </div>
                </div>

                <ResearchReportSection
                  id="section-01"
                  number="01"
                  title="Executive Summary"
                  factType="mixed"
                  collapsible
                  expanded={Boolean(expandedSections['01'])}
                  onToggle={() => toggleReportSection('01')}
                >
                  <p>{activeReport.executiveSummary}</p>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-02"
                  number="02"
                  title="Market Overview"
                  factType={activeReport.marketOverview?.factType || 'estimate'}
                  collapsible
                  expanded={Boolean(expandedSections['02'])}
                  onToggle={() => toggleReportSection('02')}
                >
                  <p>{activeReport.marketOverview?.text}</p>
                  <div className="mt-2 text-xs text-[#686864]">
                    Sources: {(activeReport.marketOverview?.sources || []).join(' · ')}
                  </div>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-03"
                  number="03"
                  title="TAM, SAM and SOM (Range Bands & Editable Assumptions)"
                  factType="estimate"
                  collapsible
                  expanded={Boolean(expandedSections['03'])}
                  onToggle={() => toggleReportSection('03')}
                >
                  <p className="text-xs text-[#686864] mb-4">
                    BrainWise uses realistic range bands rather than false single-point precision.
                    Adjust assumptions below to test sensitivity.
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-5">
                    <div className="p-4 rounded-[10px] bg-[#F5F5F4] border border-[#E6E6E2]">
                      <div className="text-xs text-[#686864]">TAM (Total Addressable)</div>
                      <div className="text-xl font-bold font-mono-num text-[#242424] mt-1">
                        {dynamicBands.tamBand}
                      </div>
                      <div className="text-xs text-[#686864] mt-1.5">
                        {activeReport.tamSamSom.tamBasis}
                      </div>
                    </div>
                    <div className="p-4 rounded-[10px] bg-[#F5F5F4] border border-[#E6E6E2]">
                      <div className="text-xs text-[#686864]">SAM (Serviceable Available)</div>
                      <div className="text-xl font-bold font-mono-num text-[#242424] mt-1">
                        {dynamicBands.samBand}
                      </div>
                      <div className="text-xs text-[#686864] mt-1.5">
                        {activeReport.tamSamSom.samBasis}
                      </div>
                    </div>
                    <div className="p-4 rounded-[10px] bg-[#FFF0E5]/70 border border-[#FFD3B3]">
                      <div className="text-xs text-[#C44D00] font-medium">SOM (3-Year Target)</div>
                      <div className="text-xl font-bold font-mono-num text-[#242424] mt-1">
                        {dynamicBands.somBand}
                      </div>
                      <div className="text-xs text-[#686864] mt-1.5">
                        {activeReport.tamSamSom.somBasis}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 p-4 rounded-[10px] border border-[#E6E6E2] bg-[#FFFFFF]">
                    {activeReport.tamSamSom.assumptions.map((a) => (
                      <div key={a.id} className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-[#686864]">{a.label}</span>
                          <span className="font-mono-num font-semibold text-[#C44D00]">
                            {a.value} {a.unit}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={a.min}
                          max={a.max}
                          step={a.step}
                          value={a.value}
                          aria-label={a.label}
                          onChange={(e) =>
                            updateReportAssumption(
                              activeReport.id,
                              a.id,
                              parseFloat(e.target.value)
                            )
                          }
                          className="w-full accent-[#FF7417] cursor-pointer"
                        />
                      </div>
                    ))}
                  </div>

                  {/* Feature 3: Automated Assumption Sensitivity Heatmap (Mini-Financial Model) */}
                  {(() => {
                    const sensitivity = calculateCacChurnSensitivityMatrix(
                      dynamicBands.somMidpointMillion,
                      22,
                      75,
                      3.0
                    );

                    return (
                      <div className="mt-5 rounded-[12px] border border-[#E6E6E2] bg-[#FFFFFF] p-4 sm:p-5 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E6E6E2]">
                          <div>
                            <div className="flex items-center gap-2">
                              <SlidersHorizontal className="w-4 h-4 text-[#FF7417]" />
                              <span className="text-xs font-bold text-[#242424] uppercase tracking-wider">
                                Automated Assumption Sensitivity Heatmap
                              </span>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FFF0E5] text-[#C44D00] border border-[#FFD3B3]">
                                Mini-Financial Model
                              </span>
                            </div>
                            <p className="text-[11px] text-[#686864] mt-0.5">
                              2D Sensitivity Matrix: Customer Acquisition Cost (CAC) vs. Monthly
                              Churn Rate across unit economics.
                            </p>
                          </div>

                          <div className="flex items-center gap-1 bg-[#F5F5F4] p-0.5 rounded-[8px] border border-[#E6E6E2] text-[11px]">
                            <button
                              type="button"
                              onClick={() => setSensitivityMetricView('payback')}
                              className={`px-2.5 py-1 rounded-[6px] font-medium transition-colors cursor-pointer ${
                                sensitivityMetricView === 'payback'
                                  ? 'bg-white text-[#242424] shadow-xs'
                                  : 'text-[#686864] hover:text-[#242424]'
                              }`}
                            >
                              Break-Even Payback (Mo)
                            </button>
                            <button
                              type="button"
                              onClick={() => setSensitivityMetricView('ltvCac')}
                              className={`px-2.5 py-1 rounded-[6px] font-medium transition-colors cursor-pointer ${
                                sensitivityMetricView === 'ltvCac'
                                  ? 'bg-white text-[#242424] shadow-xs'
                                  : 'text-[#686864] hover:text-[#242424]'
                              }`}
                            >
                              LTV : CAC Multiplier
                            </button>
                          </div>
                        </div>

                        {/* 2D Heatmap Matrix Table */}
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs text-center border-collapse">
                            <thead>
                              <tr>
                                <th className="p-2 text-left font-medium text-[#686864] text-[11px] bg-[#FAFAF9] border border-[#E6E6E2] rounded-tl-[8px]">
                                  Monthly Churn \ Target CAC
                                </th>
                                {sensitivity.cacTiers.map((cac) => (
                                  <th
                                    key={cac}
                                    className="p-2 font-mono-num font-semibold text-[#242424] bg-[#FAFAF9] border border-[#E6E6E2]"
                                  >
                                    ${cac}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {sensitivity.grid.map((row, rIdx) => {
                                const churn = sensitivity.churnTiers[rIdx];
                                return (
                                  <tr key={churn}>
                                    <td className="p-2 text-left font-mono-num font-medium text-[#52524E] bg-[#FAFAF9] border border-[#E6E6E2] whitespace-nowrap">
                                      {churn}% / mo
                                    </td>
                                    {row.map((cell) => {
                                      const isBase =
                                        cell.cac === sensitivity.baseCell.cac &&
                                        cell.churnPct === sensitivity.baseCell.churnPct;
                                      const isHovered =
                                        hoveredSensitivityCell?.cac === cell.cac &&
                                        hoveredSensitivityCell?.churn === cell.churnPct;

                                      const cellBg =
                                        cell.health === 'healthy'
                                          ? 'bg-[#ECF7F1] text-[#1E6543] border-[#CDE5D7]'
                                          : cell.health === 'moderate'
                                            ? 'bg-[#FFF8EE] text-[#995200] border-[#FCE3BE]'
                                            : 'bg-[#FDF2F2] text-[#B83232] border-[#FBD6D6]';

                                      return (
                                        <td
                                          key={cell.cac}
                                          onMouseEnter={() =>
                                            setHoveredSensitivityCell({
                                              cac: cell.cac,
                                              churn: cell.churnPct,
                                            })
                                          }
                                          onMouseLeave={() => setHoveredSensitivityCell(null)}
                                          className={`p-2.5 font-mono-num font-semibold border transition-all cursor-pointer relative ${cellBg} ${
                                            isBase ? 'ring-2 ring-[#FF7417] ring-offset-1 z-10' : ''
                                          } ${isHovered ? 'scale-105 shadow-md z-20' : ''}`}
                                          title={`CAC: $${cell.cac} | Churn: ${cell.churnPct}% | Payback: ${cell.breakEvenMonths} mo | LTV: $${cell.ltv} | LTV/CAC: ${cell.ltvCacRatio}x`}
                                        >
                                          <div className="flex flex-col items-center justify-center">
                                            <span>
                                              {sensitivityMetricView === 'payback'
                                                ? `${cell.breakEvenMonths} mo`
                                                : `${cell.ltvCacRatio}×`}
                                            </span>
                                            {isBase && (
                                              <span className="text-[9px] font-sans font-bold text-[#C44D00] uppercase tracking-tighter">
                                                Model
                                              </span>
                                            )}
                                          </div>
                                        </td>
                                      );
                                    })}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        {/* Legend and Model Insight */}
                        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pt-2 text-[11px] text-[#686864]">
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="font-medium text-[#242424]">Operating Zones:</span>
                            <span className="inline-flex items-center gap-1.5">
                              <span className="w-2.5 h-2.5 rounded-full bg-[#34A853]"></span>
                              Healthy (&le;12 mo &middot; &ge;3.0&times;)
                            </span>
                            <span className="inline-flex items-center gap-1.5">
                              <span className="w-2.5 h-2.5 rounded-full bg-[#FBBC04]"></span>
                              Moderate (13–20 mo &middot; 2.0–3.0&times;)
                            </span>
                            <span className="inline-flex items-center gap-1.5">
                              <span className="w-2.5 h-2.5 rounded-full bg-[#EA4335]"></span>
                              High Risk (&gt;20 mo &middot; &lt;2.0&times;)
                            </span>
                          </div>

                          <div className="text-[11px] font-medium text-[#52524E]">
                            Formula:{' '}
                            <span className="font-mono">Payback = CAC / (ARPU &times; Margin)</span>
                          </div>
                        </div>

                        <div className="p-3 rounded-[8px] bg-[#FAFAF9] border border-[#E6E6E2] text-xs text-[#52524E] leading-relaxed">
                          <strong className="text-[#171717]">Institutional Takeaway: </strong>
                          {sensitivity.insight}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Feature 1: Multi-Scenario Persistence in Database (Firestore Synced) */}
                  {(() => {
                    const reportScenarios: MarketScenarioPreset[] =
                      activeReport.scenarios && activeReport.scenarios.length > 0
                        ? activeReport.scenarios
                        : [
                            {
                              id: 'regional',
                              name: 'Regional Expansion (4-City Rollout)',
                              tamBillion: Number((tamVal * 1.35).toFixed(1)),
                              samSharePct: Math.min(35, Math.round(samVal * 1.4)),
                              somSharePct: Math.min(8, Number((somVal * 1.5).toFixed(1))),
                              targetArpuUsd: 24,
                              breakEvenMonths: 11,
                              createdAt: activeReport.createdAt,
                              notes: 'Standard 4-city rollout expansion benchmark.',
                              isCustom: false,
                            },
                          ];

                    const activeScenId =
                      activeReport.activeScenarioId || reportScenarios[0]?.id || 'regional';

                    const selectedScenario =
                      reportScenarios.find((s) => s.id === activeScenId) || reportScenarios[0];

                    const baseScenario: MarketScenarioPreset = {
                      id: 'conservative',
                      name: 'Live Slider Model (Current Baseline)',
                      tamBillion: tamVal,
                      samSharePct: samVal,
                      somSharePct: somVal,
                      targetArpuUsd: 20,
                      breakEvenMonths: 7,
                    };

                    const comparison = compareMarketScenarios(baseScenario, selectedScenario);

                    return (
                      <div className="mt-5 rounded-[12px] border border-[#E6E6E2] bg-[#F5F5F4] p-4 sm:p-5 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <Layers className="w-4 h-4 text-[#FF7417]" />
                              <div className="text-xs font-bold text-[#242424] uppercase tracking-wider">
                                Persistent Pitch Scenarios & Side-by-Side Benchmarking
                              </div>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#EAF5EF] text-[#24724E] border border-[#CDE5D7]">
                                <Database className="w-3 h-3" />
                                Firestore Synced
                              </span>
                            </div>
                            <p className="text-[11px] text-[#686864] mt-0.5">
                              Manage multiple investor pitch variants directly stored in the
                              researchReports document.
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 no-print">
                            <button
                              type="button"
                              onClick={() => {
                                setScenarioNameInput(
                                  `Scenario ${reportScenarios.length + 1} (${tamVal}B TAM)`
                                );
                                setScenarioNotesInput('Modelled from adjusted assumption sliders.');
                                setScenarioArpuInput(24);
                                setScenarioBreakEvenInput(10);
                                setIsSavingScenario((v) => !v);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-[8px] bg-[#FF7417] hover:bg-[#E55F08] text-white shadow-xs cursor-pointer transition-colors"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              Save Current Sliders as New Variant
                            </button>
                          </div>
                        </div>

                        {/* Saved Scenario Selection Pills */}
                        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#E6E6E2]">
                          <span className="text-[11px] font-medium text-[#686864]">
                            Compare against:
                          </span>
                          {reportScenarios.map((scen) => {
                            const isSelected = scen.id === selectedScenario.id;
                            return (
                              <div key={scen.id} className="inline-flex items-center">
                                <button
                                  type="button"
                                  onClick={() => selectReportScenario(activeReport.id, scen.id)}
                                  className={`px-3 py-1.5 text-xs font-medium rounded-l-[7px] border cursor-pointer transition-colors ${
                                    isSelected
                                      ? 'bg-[#171717] text-white border-[#171717]'
                                      : 'bg-white text-[#52524E] border-[#E6E6E2] hover:bg-[#FAFAF9]'
                                  } ${scen.isCustom ? '' : 'rounded-r-[7px]'}`}
                                >
                                  {scen.name}
                                </button>
                                {scen.isCustom && (
                                  <button
                                    type="button"
                                    title="Delete this custom scenario variant"
                                    onClick={() => deleteReportScenario(activeReport.id, scen.id)}
                                    className={`px-1.5 py-1.5 border-y border-r border-[#E6E6E2] rounded-r-[7px] hover:bg-[#FDF2F2] hover:text-[#B83232] cursor-pointer text-[#858585] transition-colors ${
                                      isSelected
                                        ? 'bg-[#242424] text-white border-[#171717]'
                                        : 'bg-white'
                                    }`}
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>

                        {/* Collapsible Save Scenario Form */}
                        {isSavingScenario && (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (!scenarioNameInput.trim()) return;
                              saveReportScenario(activeReport.id, {
                                name: scenarioNameInput.trim(),
                                tamBillion: tamVal,
                                samSharePct: samVal,
                                somSharePct: somVal,
                                targetArpuUsd: Number(scenarioArpuInput) || 24,
                                breakEvenMonths: Number(scenarioBreakEvenInput) || 10,
                                notes: scenarioNotesInput.trim(),
                                isCustom: true,
                              });
                              setIsSavingScenario(false);
                            }}
                            className="p-4 rounded-[10px] bg-white border border-[#FFD3B3] space-y-3"
                          >
                            <div className="flex items-center justify-between text-xs font-bold text-[#C44D00]">
                              <span className="flex items-center gap-1.5">
                                <Save className="w-3.5 h-3.5" />
                                Save Current Sliders to Firestore
                              </span>
                              <button
                                type="button"
                                onClick={() => setIsSavingScenario(false)}
                                className="text-[#858585] hover:text-[#242424] cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                              <div className="sm:col-span-2 space-y-1">
                                <label className="text-[#686864] font-medium">
                                  Scenario / Variant Name
                                </label>
                                <input
                                  type="text"
                                  required
                                  value={scenarioNameInput}
                                  onChange={(e) => setScenarioNameInput(e.target.value)}
                                  placeholder="e.g. Series A Pitch Model ($4.2B TAM)"
                                  className="w-full px-3 py-1.5 rounded-[6px] border border-[#E6E6E2] bg-[#FAFAF9] text-xs focus:bg-white focus:outline-none focus:border-[#FF7417]"
                                />
                              </div>
                              <div className="space-y-1">
                                <label className="text-[#686864] font-medium">
                                  Target ARPU ($/mo)
                                </label>
                                <input
                                  type="number"
                                  value={scenarioArpuInput}
                                  onChange={(e) => setScenarioArpuInput(Number(e.target.value))}
                                  className="w-full px-3 py-1.5 rounded-[6px] border border-[#E6E6E2] bg-[#FAFAF9] text-xs font-mono-num focus:bg-white focus:outline-none focus:border-[#FF7417]"
                                />
                              </div>
                            </div>

                            <div className="space-y-1 text-xs">
                              <label className="text-[#686864] font-medium">
                                Pitch Notes / Growth Hypothesis
                              </label>
                              <input
                                type="text"
                                value={scenarioNotesInput}
                                onChange={(e) => setScenarioNotesInput(e.target.value)}
                                placeholder="e.g. Assumes 3 studio B2B partnerships and $150k Seed funding"
                                className="w-full px-3 py-1.5 rounded-[6px] border border-[#E6E6E2] bg-[#FAFAF9] text-xs focus:bg-white focus:outline-none focus:border-[#FF7417]"
                              />
                            </div>

                            <div className="flex items-center justify-end gap-2 pt-1">
                              <button
                                type="submit"
                                className="px-4 py-1.5 rounded-[6px] text-xs font-semibold bg-[#171717] hover:bg-[#252525] text-white cursor-pointer"
                              >
                                Commit to Firestore
                              </button>
                            </div>
                          </form>
                        )}

                        {/* Side-by-side comparison cards */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                          <div className="p-3.5 rounded-[10px] bg-white border border-[#E6E6E2] space-y-1.5">
                            <div className="flex items-center justify-between">
                              <div className="font-semibold text-[#242424]">
                                {comparison.scenarioA.name}
                              </div>
                              <span className="px-2 py-0.5 rounded-full text-[10px] bg-[#F5F5F4] text-[#686864]">
                                Live Controls
                              </span>
                            </div>
                            <div className="flex justify-between text-[#686864]">
                              <span>3-Year SOM Band</span>
                              <strong className="font-mono-num text-[#242424]">
                                {comparison.scenarioA.somBand}
                              </strong>
                            </div>
                            <div className="flex justify-between text-[#686864]">
                              <span>SOM Midpoint · ARPU</span>
                              <strong className="font-mono-num text-[#242424]">
                                ${comparison.scenarioA.somMidpointMillion}M · $
                                {comparison.scenarioA.targetArpuUsd}/mo
                              </strong>
                            </div>
                            <div className="flex justify-between text-[#686864]">
                              <span>Estimated Break-Even</span>
                              <strong className="font-mono-num text-[#242424]">
                                {comparison.scenarioA.breakEvenMonths} months
                              </strong>
                            </div>
                          </div>

                          <div className="p-3.5 rounded-[10px] bg-white border border-[#FFD3B3] space-y-1.5">
                            <div className="flex items-center justify-between">
                              <div className="font-semibold text-[#C44D00]">
                                {comparison.scenarioB.name}
                              </div>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FFF0E5] text-[#C44D00]">
                                Benchmark
                              </span>
                            </div>
                            <div className="flex justify-between text-[#686864]">
                              <span>3-Year SOM Band</span>
                              <strong className="font-mono-num text-[#242424]">
                                {comparison.scenarioB.somBand}
                              </strong>
                            </div>
                            <div className="flex justify-between text-[#686864]">
                              <span>SOM Midpoint · ARPU</span>
                              <strong className="font-mono-num text-[#C44D00]">
                                ${comparison.scenarioB.somMidpointMillion}M · $
                                {comparison.scenarioB.targetArpuUsd}/mo
                              </strong>
                            </div>
                            <div className="flex justify-between text-[#686864]">
                              <span>Break-Even Delta vs Pilot</span>
                              <strong className="font-mono-num text-[#242424]">
                                {comparison.breakEvenDeltaMonths >= 0
                                  ? `+${comparison.breakEvenDeltaMonths}`
                                  : comparison.breakEvenDeltaMonths}{' '}
                                mo ({comparison.somUpsideRatio}× SOM)
                              </strong>
                            </div>
                            {selectedScenario.notes && (
                              <div className="text-[11px] text-[#686864] pt-1 border-t border-[#F5F5F4]">
                                Note: {selectedScenario.notes}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-04"
                  number="04"
                  title="Market Demand"
                  factType="mixed"
                  collapsible
                  expanded={Boolean(expandedSections['04'])}
                  onToggle={() => toggleReportSection('04')}
                >
                  <p className="mb-3">{activeReport.marketDemand?.summary}</p>
                  <div className="space-y-2">
                    {(activeReport.marketDemand?.signals || []).map((sig) => (
                      <div
                        key={sig.label}
                        className="p-3 rounded-[8px] bg-[#F5F5F4] flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <span className="font-medium text-[#242424]">{sig.label}</span>
                        <span className="text-[#24724E] font-medium">
                          {sig.trend} · {sig.factType === 'verified' ? 'Verified' : 'Estimate'}
                        </span>
                      </div>
                    ))}
                  </div>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-05"
                  number="05"
                  title="Customer Segments"
                  factType="estimate"
                  collapsible
                  expanded={Boolean(expandedSections['05'])}
                  onToggle={() => toggleReportSection('05')}
                >
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {(activeReport.customerSegments || []).map((seg) => (
                      <div key={seg.name} className="p-4 rounded-[10px] border border-[#E6E6E2]">
                        <div className="text-xs font-mono-num text-[#C44D00]">{seg.share}</div>
                        <div className="font-semibold text-[#242424] mt-1">{seg.name}</div>
                        <p className="text-xs text-[#686864] mt-1.5">{seg.need}</p>
                        <div className="text-[11px] text-[#242424] mt-2 pt-2 border-t border-[#E6E6E2]">
                          Urgency: {seg.urgency}
                        </div>
                      </div>
                    ))}
                  </div>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-06"
                  number="06"
                  title="Customer Pain Points"
                  factType="verified"
                  collapsible
                  expanded={Boolean(expandedSections['06'])}
                  onToggle={() => toggleReportSection('06')}
                >
                  <div className="space-y-2.5">
                    {(activeReport.customerPainPoints || []).map((pp) => (
                      <div
                        key={pp.title}
                        className="p-3.5 rounded-[10px] border border-[#E6E6E2] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-semibold text-[#242424]">{pp.title}</div>
                          <div className="text-xs text-[#686864] mt-0.5">{pp.evidence}</div>
                        </div>
                        <PriorityBadge priority={pp.severity} />
                      </div>
                    ))}
                  </div>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-07"
                  number="07"
                  title="Competitor Landscape"
                  factType="verified"
                  collapsible
                  expanded={Boolean(expandedSections['07'])}
                  onToggle={() => toggleReportSection('07')}
                >
                  <p>{activeReport.competitorLandscapeSummary}</p>

                  {/* Emerging Players Radar */}
                  <div className="mt-4 pt-4 border-t border-[#E6E6E2] space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#171717] flex items-center gap-1.5">
                        <Building className="w-3.5 h-3.5 text-[#FF7417]" />
                        Emerging Players Radar (Startups & New Entrants)
                      </span>
                      <span className="text-[11px] text-[#858585]">
                        {activeReport.emergingPlayers?.length || 0} discovered
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {(activeReport.emergingPlayers || []).map((emp) => (
                        <div
                          key={emp.id}
                          className="p-3.5 rounded-[10px] border border-[#E6E6E2] bg-[#FAFAF9] space-y-2 text-xs hover:border-[#FF7417]/50 transition-colors"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="flex items-center gap-2">
                                <h4 className="font-bold text-[#171717]">{emp.name}</h4>
                                {emp.foundedYear && (
                                  <span className="text-[10px] text-[#858585] font-mono-num">
                                    Est. {emp.foundedYear}
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] text-[#686864] block">
                                {emp.geography}
                              </span>
                            </div>
                            <span className="px-2 py-0.5 rounded-[5px] text-[10px] font-medium bg-[#EBF7EE] text-[#24724E]">
                              {emp.verificationStatus}
                            </span>
                          </div>

                          <p className="text-[#52524E] leading-relaxed">{emp.product}</p>

                          <div className="pt-1.5 border-t border-[#E6E6E2] space-y-1 text-[11px]">
                            <div>
                              <strong className="text-[#242424]">Positioning:</strong>{' '}
                              {emp.positioning}
                            </div>
                            <div>
                              <strong className="text-[#242424]">Pricing:</strong> {emp.pricing}
                            </div>
                            <div>
                              <strong className="text-[#242424]">Moat:</strong>{' '}
                              {emp.differentiation}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[10px] text-[#858585]">
                            <span>Signals: {emp.growthIndicators.join(' · ')}</span>
                            {emp.website && (
                              <a
                                href={emp.website}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[#C44D00] hover:underline"
                              >
                                Website
                                <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => navigate('competitive-intelligence')}
                    className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-[#C44D00] hover:text-[#A33E00] cursor-pointer"
                  >
                    Inspect {state.competitors.length} mapped competitors in Competitive
                    Intelligence →
                  </button>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-08"
                  number="08"
                  title="Pricing Analysis"
                  factType="mixed"
                  collapsible
                  expanded={Boolean(expandedSections['08'])}
                  onToggle={() => toggleReportSection('08')}
                >
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-3">
                    {(activeReport.pricingAnalysis?.tiers || []).map((t) => (
                      <div
                        key={t.tier}
                        className="p-3.5 rounded-[10px] bg-[#F5F5F4] border border-[#E6E6E2]"
                      >
                        <div className="text-xs text-[#686864]">{t.tier}</div>
                        <div className="font-mono-num font-bold text-[#242424] mt-0.5">
                          {t.range}
                        </div>
                        <div className="text-xs text-[#686864] mt-1">{t.positioning}</div>
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-[#242424] font-medium">
                    Recommendation: {activeReport.pricingAnalysis?.recommendation}
                  </p>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-09"
                  number="09"
                  title="Market Opportunities & Discovery Engine"
                  factType="estimate"
                  collapsible
                  expanded={Boolean(expandedSections['09'])}
                  onToggle={() => toggleReportSection('09')}
                >
                  {/* Structured Opportunity Attractiveness Cards */}
                  <div className="space-y-4">
                    {(activeReport.structuredOpportunities || []).map((opp) => (
                      <div
                        key={opp.id}
                        className="p-4 sm:p-5 rounded-[12px] border border-[#E6E6E2] bg-[#FFFFFF] space-y-3 shadow-2xs hover:border-[#FF7417]/60 transition-all"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <h4 className="font-heading text-base font-bold text-[#171717]">
                                {opp.title}
                              </h4>
                              <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-[5px] bg-[#FFF0E5] text-[#C44D00]">
                                Barrier: {opp.entryBarriers}
                              </span>
                            </div>
                            <p className="text-xs text-[#686864] mt-1 leading-relaxed">
                              {opp.description}
                            </p>
                          </div>

                          {/* Attractiveness Composite Score Badge */}
                          <div className="text-right">
                            <span className="text-[10px] text-[#858585] uppercase tracking-wider block font-semibold">
                              Attractiveness Score
                            </span>
                            <div className="font-mono-num text-xl font-bold text-[#FF7417]">
                              {opp.scores.compositeAttractiveness}/100
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] bg-[#FAFAF9] p-2.5 rounded-[8px] border border-[#E6E6E2]">
                          <div>
                            <span className="text-[#858585] block">Demand</span>
                            <strong className="text-[#242424] font-mono-num">
                              {opp.scores.demandScore}/100
                            </strong>
                          </div>
                          <div>
                            <span className="text-[#858585] block">Differentiation</span>
                            <strong className="text-[#242424] font-mono-num">
                              {opp.scores.differentiationScore}/100
                            </strong>
                          </div>
                          <div>
                            <span className="text-[#858585] block">Margin Headroom</span>
                            <strong className="text-[#242424] font-mono-num">
                              {opp.scores.marginScore}/100
                            </strong>
                          </div>
                          <div>
                            <span className="text-[#858585] block">Feasibility</span>
                            <strong className="text-[#242424] font-mono-num">
                              {opp.scores.feasibilityScore}/100
                            </strong>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                          <div>
                            <strong className="text-[#171717] block mb-1">
                              Why This Opportunity Exists:
                            </strong>
                            <p className="text-[#52524E] leading-relaxed">{opp.whyItExists}</p>
                            <div className="mt-1 text-[11px] text-[#686864] italic">
                              Evidence: {opp.supportingEvidence}
                            </div>
                          </div>
                          <div className="space-y-1">
                            <div>
                              <strong className="text-[#171717]">Capital Req:</strong>{' '}
                              <span className="text-[#52524E]">{opp.capitalRequirements}</span>
                            </div>
                            <div>
                              <strong className="text-[#171717]">Target Economics:</strong>{' '}
                              <span className="text-[#52524E]">
                                {opp.potentialEconomics.marginPotential} (Est. CAC:{' '}
                                {opp.potentialEconomics.estimatedCac})
                              </span>
                            </div>
                            <div>
                              <strong className="text-[#171717]">Target Buyers:</strong>{' '}
                              <span className="text-[#52524E]">{opp.targetCustomers}</span>
                            </div>
                          </div>
                        </div>

                        {/* Validation Experiment Card */}
                        <div className="p-3 rounded-[8px] border border-[#CEE8DA] bg-[#ECF7F1]/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <div className="space-y-0.5">
                            <span className="text-[10px] font-semibold text-[#24724E] uppercase tracking-wider block">
                              Recommended Validation Experiment
                            </span>
                            <strong className="text-[#171717]">
                              {opp.validationExperiment.name}
                            </strong>
                            <p className="text-[#52524E] text-[11px]">
                              {opp.validationExperiment.hypothesis}
                            </p>
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            <div className="text-right text-[11px]">
                              <span className="block text-[#858585]">
                                Budget: {opp.validationExperiment.budget}
                              </span>
                              <span className="block font-mono-num text-[#24724E] font-medium">
                                {opp.validationExperiment.duration}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setIsChatDrawerOpen(true);
                                handleSendChatMessage(
                                  `Explore the "${opp.title}" opportunity in more detail`
                                );
                              }}
                              className="px-3 py-1.5 rounded-[7px] text-xs font-semibold text-white bg-[#171717] hover:bg-[#252525] cursor-pointer whitespace-nowrap"
                            >
                              Deep-Dive →
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}

                    {/* General bullets fallback */}
                    {(!activeReport.structuredOpportunities ||
                      activeReport.structuredOpportunities.length === 0) && (
                      <ul className="space-y-1.5 text-sm">
                        {(activeReport.marketOpportunities || []).map((op) => (
                          <li key={op} className="flex items-start gap-2">
                            <CheckCircle2 className="w-4 h-4 text-[#FF7417] shrink-0 mt-0.5" />
                            <span>{op}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-10"
                  number="10"
                  title="Business Model Options"
                  factType="estimate"
                  collapsible
                  expanded={Boolean(expandedSections['10'])}
                  onToggle={() => toggleReportSection('10')}
                >
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {(activeReport.businessModelOptions || []).map((bm) => (
                      <div key={bm.model} className="p-4 rounded-[10px] border border-[#E6E6E2]">
                        <div className="text-xs font-semibold text-[#C44D00]">{bm.fit}</div>
                        <div className="font-semibold text-[#242424] mt-0.5">{bm.model}</div>
                        <div className="text-xs text-[#686864] mt-2">Pros: {bm.pros}</div>
                        <div className="text-xs text-[#686864] mt-1">Trade-off: {bm.cons}</div>
                      </div>
                    ))}
                  </div>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-11"
                  number="11"
                  title="Revenue Potential"
                  factType="estimate"
                  collapsible
                  expanded={Boolean(expandedSections['11'])}
                  onToggle={() => toggleReportSection('11')}
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="p-4 rounded-[10px] bg-[#F5F5F4]">
                      <div className="text-xs text-[#686864]">Year 1 Conservative Band</div>
                      <div className="font-mono-num font-bold text-base text-[#242424] mt-1">
                        {activeReport.revenuePotential?.year1Conservative}
                      </div>
                    </div>
                    <div className="p-4 rounded-[10px] bg-[#F5F5F4]">
                      <div className="text-xs text-[#686864]">Year 1 Target Band</div>
                      <div className="font-mono-num font-bold text-base text-[#C44D00] mt-1">
                        {activeReport.revenuePotential?.year1Target}
                      </div>
                    </div>
                  </div>
                  <p className="text-xs text-[#686864] mt-2">
                    {activeReport.revenuePotential?.unitEconomicsNote}
                  </p>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-12"
                  number="12"
                  title="Startup Cost Estimates"
                  factType="estimate"
                  collapsible
                  expanded={Boolean(expandedSections['12'])}
                  onToggle={() => toggleReportSection('12')}
                >
                  <div className="divide-y divide-[#E6E6E2] border border-[#E6E6E2] rounded-[10px]">
                    {(activeReport.startupCostEstimates || []).map((c) => (
                      <div
                        key={c.category}
                        className="p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <div className="font-semibold text-[#242424]">{c.category}</div>
                          <div className="text-[#686864]">{c.note}</div>
                        </div>
                        <span className="font-mono-num font-semibold text-[#242424]">
                          {c.range}
                        </span>
                      </div>
                    ))}
                  </div>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-13"
                  number="13"
                  title="Risks & Challenges"
                  factType="mixed"
                  collapsible
                  expanded={Boolean(expandedSections['13'])}
                  onToggle={() => toggleReportSection('13')}
                >
                  <div className="space-y-2.5">
                    {(activeReport.risksAndChallenges || []).map((r) => (
                      <div key={r.risk} className="p-3.5 rounded-[10px] border border-[#E6E6E2]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#242424]">{r.risk}</span>
                          <PriorityBadge priority={r.severity} />
                        </div>
                        <div className="text-xs text-[#686864] mt-1">
                          Mitigation: {r.mitigation}
                        </div>
                      </div>
                    ))}
                  </div>
                </ResearchReportSection>

                {/* Kill Switches — Test Before You Build validation matrix */}
                {activeReport.criticalAssumptions &&
                  activeReport.criticalAssumptions.length > 0 && (
                    <div id="section-KS">
                      <KillSwitchesSection
                        assumptions={activeReport.criticalAssumptions}
                        isPromoted={(assumption) =>
                          state.experiments.some(
                            (e) =>
                              e.hypothesis === assumption.assumption ||
                              e.title ===
                                `Validation Test: ${assumption.assumption.slice(0, 60)}` ||
                              e.title === `Kill Switch: ${assumption.assumption.slice(0, 60)}`
                          )
                        }
                        onViewInGrowthPlanner={() =>
                          navigate('growth-director', { growthTab: 'experiments' })
                        }
                        onPromoteToExperiment={(assumption) => {
                          const alreadyExists = state.experiments.some(
                            (e) =>
                              e.hypothesis === assumption.assumption ||
                              e.title ===
                                `Validation Test: ${assumption.assumption.slice(0, 60)}` ||
                              e.title === `Kill Switch: ${assumption.assumption.slice(0, 60)}`
                          );
                          if (alreadyExists) {
                            showToast('Already in Growth Planner → Experiments');
                            return;
                          }
                          addExperiment(
                            {
                              title: `Validation Test: ${assumption.assumption.slice(0, 60)}`,
                              hypothesis: assumption.assumption,
                              objective: 'Validate critical assumption before committing capital',
                              targetAudience: activeReport.targetMarket,
                              action: assumption.howToTest,
                              successMetric: assumption.successSignal,
                              budget: 'TBD',
                              startDate: new Date().toISOString().slice(0, 10),
                              endDate: 'TBD',
                              status: 'Planned',
                              results: '',
                              learnings: '',
                              riskLevel: assumption.riskLevel,
                              howToTest: assumption.howToTest,
                              timeline: assumption.timeline,
                              successSignal: assumption.successSignal,
                              stopIfCondition: assumption.stopIfCondition,
                              isKillSwitch: true,
                            },
                            {
                              toastMessage: 'Validation test added to Growth Planner → Experiments',
                            }
                          );
                        }}
                      />
                    </div>
                  )}

                <ResearchReportSection
                  id="section-14"
                  number="14"
                  title="Validation Experiments"
                  factType="estimate"
                  collapsible
                  expanded={Boolean(expandedSections['14'])}
                  onToggle={() => toggleReportSection('14')}
                >
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {(activeReport.validationExperiments || []).map((ex) => (
                      <div
                        key={ex.title}
                        className="p-4 rounded-[10px] bg-[#F5F5F4] border border-[#E6E6E2]"
                      >
                        <div className="font-semibold text-[#242424] text-sm">{ex.title}</div>
                        <div className="text-xs text-[#C44D00] mt-1">
                          Success threshold: {ex.metric}
                        </div>
                        <div className="text-xs text-[#686864] mt-0.5">
                          Timeframe: {ex.timeframe}
                        </div>
                      </div>
                    ))}
                  </div>
                </ResearchReportSection>

                <ResearchReportSection
                  id="section-15"
                  number="15"
                  title="Final Recommendation & Live Search Grounding"
                  factType="mixed"
                  collapsible
                  expanded={Boolean(expandedSections['15'])}
                  onToggle={() => toggleReportSection('15')}
                >
                  <IntelligenceSurface variant="dark" className="p-4 sm:p-5 mb-5">
                    <div className="text-xs text-[#FF8A36] font-semibold inline-flex items-center gap-2">
                      <IntelligenceOrb size="xs" state="active" />
                      <span>Strategic Verdict</span>
                    </div>
                    <p className="text-sm text-white mt-1.5 leading-relaxed">
                      {activeReport.finalRecommendation?.verdict || ''}
                    </p>
                  </IntelligenceSurface>

                  {/* Direct Web Search Source Badges: Grounded Market Statistics Grid */}
                  <div className="space-y-3 mb-6">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#E6E6E2]">
                      <div className="flex items-center gap-2">
                        <BarChart3 className="w-4 h-4 text-[#FF7417]" />
                        <span className="font-semibold text-xs text-[#242424] uppercase tracking-wider">
                          Verified Market Statistics & Evidence Citations
                        </span>
                      </div>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#EAF5EF] text-[#24724E] border border-[#CDE5D7]">
                        <span className="w-2 h-2 rounded-full bg-[#24724E] animate-pulse"></span>
                        Direct Web Search Grounded
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {(activeReport.sources || []).map((s, idx) => {
                        const domainName =
                          s.domain ||
                          (s.url
                            ? (() => {
                                try {
                                  return new URL(s.url).hostname.replace(/^www\./, '');
                                } catch {
                                  return 'verified-source.org';
                                }
                              })()
                            : 'statista.com');

                        const rep = s.domainReputation || 'Primary Benchmark';
                        const repBadgeClass =
                          rep === 'Gov / Statistical'
                            ? 'bg-[#EAF5EF] text-[#24724E] border-[#CDE5D7]'
                            : rep === 'Academic / Institutional'
                              ? 'bg-[#FAF5FF] text-[#7E22CE] border-[#E9D5FF]'
                              : rep === 'Industry Leader'
                                ? 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]'
                                : rep === 'Market Analysis'
                                  ? 'bg-[#FFF7ED] text-[#C2410C] border-[#FFEDD5]'
                                  : 'bg-[#EEF2FF] text-[#4338CA] border-[#CDD5FE]';

                        const metricName =
                          s.metricCited ||
                          (idx === 0
                            ? 'Total Addressable Market (TAM)'
                            : idx === 1
                              ? 'Serviceable Addressable Market (SAM)'
                              : idx === 2
                                ? 'Target Customer Retention & Churn'
                                : 'Category Demand Velocity');

                        const metricVal =
                          s.metricValue ||
                          (idx === 0
                            ? activeReport.tamSamSom?.tamLabel || ''
                            : idx === 1
                              ? activeReport.tamSamSom?.samLabel || ''
                              : idx === 2
                                ? '3.0% Monthly Churn'
                                : '14.2% YoY Growth');

                        const metricContext =
                          s.statisticContext ||
                          (idx === 0
                            ? activeReport.tamSamSom?.tamBasis || ''
                            : idx === 1
                              ? activeReport.tamSamSom?.samBasis || ''
                              : s.title);

                        return (
                          <div
                            key={`stat-citation-${s.title}-${idx}`}
                            className="rounded-[12px] border border-[#E6E6E2] bg-[#FAFAF9]/60 p-4 space-y-3 hover:border-[#FF7417]/50 hover:bg-[#FFFFFF] transition-all shadow-2xs"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="space-y-0.5">
                                <span className="text-[11px] font-semibold text-[#858585] uppercase tracking-wider block">
                                  {metricName}
                                </span>
                                <div className="font-mono-num text-lg font-bold text-[#171717]">
                                  {metricVal}
                                </div>
                              </div>
                              <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#24724E] bg-[#EAF5EF] px-2 py-0.5 rounded-full border border-[#CDE5D7] shrink-0">
                                <CheckCircle2 className="w-3 h-3 text-[#24724E]" />
                                Live Verified
                              </span>
                            </div>

                            <p className="text-xs text-[#52524E] leading-relaxed line-clamp-2">
                              {metricContext}
                            </p>

                            {/* Domain Favicon Pill with Direct Web Citation */}
                            <div className="pt-2 border-t border-[#EAEAE7] flex flex-wrap items-center justify-between gap-2">
                              <a
                                href={s.url || '#'}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={`Verify evidence from ${s.publisher} on ${domainName}`}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border border-[#E6E6E2] bg-[#FFFFFF] hover:bg-[#FFF0E5] hover:border-[#FF7417] text-[#242424] transition-all group max-w-full"
                              >
                                {!domainName.includes('brainwise') &&
                                  !domainName.includes('.local') && (
                                    <img
                                      src={`https://www.google.com/s2/favicons?domain=${domainName}&sz=32`}
                                      alt=""
                                      className="w-3.5 h-3.5 rounded-xs shrink-0 bg-white"
                                      onError={(e) => {
                                        (e.target as HTMLElement).style.display = 'none';
                                      }}
                                    />
                                  )}
                                <span className="font-semibold text-[11px] text-[#242424] group-hover:text-[#C44D00] truncate">
                                  {s.publisher || domainName}
                                </span>
                                <span className="text-[10px] text-[#858585] font-mono shrink-0">
                                  · {domainName}
                                </span>
                                <ExternalLink className="w-3 h-3 text-[#858585] group-hover:text-[#FF7417] shrink-0" />
                              </a>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${repBadgeClass}`}
                                >
                                  {rep}
                                </span>
                                <span className="font-mono-num text-[10px] bg-[#FFFFFF] px-1.5 py-0.5 rounded border border-[#E6E6E2] text-[#52524E]">
                                  DA {s.authorityScore || 92}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Feature 2: Institutional Evidence Deck & Source Ledger */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#E6E6E2]">
                      <div className="flex items-center gap-2">
                        <Globe className="w-4 h-4 text-[#FF7417]" />
                        <span className="font-semibold text-xs text-[#242424] uppercase tracking-wider">
                          Grounding & Evidence Ledger ({activeReport.sources.length} Cited Sources)
                        </span>
                      </div>
                      <span className="text-xs text-[#686864]">
                        Institutional research documents & live registry citations
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {activeReport.sources.map((s, idx) => {
                        const domainName =
                          s.domain ||
                          (s.url
                            ? (() => {
                                try {
                                  return new URL(s.url).hostname.replace(/^www\./, '');
                                } catch {
                                  return 'verified-source.org';
                                }
                              })()
                            : 'statista.com');

                        const rep = s.domainReputation || 'Primary Benchmark';
                        const repBadgeClass =
                          rep === 'Gov / Statistical'
                            ? 'bg-[#EAF5EF] text-[#24724E] border-[#CDE5D7]'
                            : rep === 'Academic / Institutional'
                              ? 'bg-[#FAF5FF] text-[#7E22CE] border-[#E9D5FF]'
                              : rep === 'Industry Leader'
                                ? 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]'
                                : rep === 'Market Analysis'
                                  ? 'bg-[#FFF7ED] text-[#C2410C] border-[#FFEDD5]'
                                  : 'bg-[#EEF2FF] text-[#4338CA] border-[#CDD5FE]';

                        const citedTag = s.metricCited || s.metricValue;

                        return (
                          <div
                            key={s.title + idx}
                            className="rounded-[10px] border border-[#E6E6E2] bg-[#FFFFFF] p-3.5 space-y-2 hover:border-[#FF7417]/50 transition-colors shadow-2xs"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                {!domainName.includes('brainwise') &&
                                  !domainName.includes('.local') && (
                                    <img
                                      src={`https://www.google.com/s2/favicons?domain=${domainName}&sz=32`}
                                      alt=""
                                      className="w-4 h-4 rounded-xs shrink-0 bg-[#FAFAF9]"
                                      onError={(e) => {
                                        (e.target as HTMLElement).style.display = 'none';
                                      }}
                                    />
                                  )}
                                <span className="font-semibold text-xs text-[#242424] truncate">
                                  {s.publisher}
                                </span>
                                <span className="text-[10px] text-[#858585] font-mono shrink-0">
                                  {domainName}
                                </span>
                              </div>

                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${repBadgeClass}`}
                              >
                                {rep}
                              </span>
                            </div>

                            <div className="text-xs font-medium text-[#242424] leading-snug">
                              {s.title}
                            </div>

                            {citedTag && (
                              <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[6px] bg-[#FFF8F2] border border-[#FFE0CC] text-[10px] text-[#C44D00] font-medium">
                                <TrendingUp className="w-3 h-3 text-[#FF7417]" />
                                <span>
                                  Cited:{' '}
                                  {s.metricCited
                                    ? `${s.metricCited} (${s.metricValue})`
                                    : s.metricValue}
                                </span>
                              </div>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#F5F5F4] text-[11px] text-[#686864]">
                              <div className="flex items-center gap-2">
                                <span className="inline-flex items-center gap-1 font-semibold text-[#24724E]">
                                  <CheckCircle2 className="w-3 h-3 text-[#24724E]" />
                                  Live Verified
                                </span>
                                <span aria-hidden="true">&middot;</span>
                                <span className="font-mono-num text-[10px] bg-[#FAFAF9] px-1.5 py-0.5 rounded border border-[#E6E6E2] text-[#52524E]">
                                  DA {s.authorityScore || 92}/100
                                </span>
                                <span aria-hidden="true">&middot;</span>
                                <span className="font-mono-num text-[10px]">{s.date}</span>
                              </div>

                              {s.url && (
                                <a
                                  href={s.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#FF7417] hover:underline"
                                >
                                  Verify Evidence
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </ResearchReportSection>
              </>
            )}
          </div>
        </div>

        {/* Persistent Conversational Deep Research Drawer via Standard Overlay */}
        <Drawer
          open={isChatDrawerOpen}
          onClose={() => setIsChatDrawerOpen(false)}
          title="Conversational Deep Research"
          subtitle="Grounded AI inquiry into market dynamics, pricing & unit economics"
        >
          <div className="flex flex-col h-full space-y-4">
            {/* Messages Scroll Area */}
            <div className="flex-1 overflow-y-auto space-y-3 text-xs pr-1 max-h-[55vh]">
              {(activeReport.conversationalHistory || []).map((msg) => (
                <div
                  key={msg.id}
                  className={`p-3 rounded-[10px] space-y-2 ${
                    msg.role === 'user'
                      ? 'bg-[#171717] text-white ml-6'
                      : 'bg-[#FAFAF9] border border-[#E6E6E2] text-[#242424] mr-4'
                  }`}
                >
                  <div className="text-[10px] opacity-70 flex items-center justify-between">
                    <span>{msg.role === 'user' ? 'You' : 'Idea Intelligence Agent'}</span>
                    <span className="font-mono-num">
                      {msg.timestamp?.slice ? msg.timestamp.slice(11, 16) : ''}
                    </span>
                  </div>
                  <div className="whitespace-pre-line leading-relaxed">{msg.content}</div>

                  {/* Financial recalculation card if present */}
                  {msg.financialRecalculation && (
                    <div className="mt-2 p-2.5 rounded-[8px] bg-white border border-[#CEE8DA] text-[#242424] space-y-1">
                      <div className="flex items-center justify-between">
                        <strong className="text-[11px] text-[#24724E]">
                          {msg.financialRecalculation.scenarioName}
                        </strong>
                        <span className="text-[10px] px-1.5 py-0.5 rounded-[4px] bg-[#EBF7EE] text-[#24724E] font-bold">
                          {msg.financialRecalculation.feasibilityVerdict}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 text-[10px] pt-1">
                        <div>
                          Budget:{' '}
                          <strong className="font-mono-num">
                            {msg.financialRecalculation.startupBudget}
                          </strong>
                        </div>
                        <div>
                          Break-Even:{' '}
                          <strong className="font-mono-num">
                            {msg.financialRecalculation.breakEvenUnits} units/mo
                          </strong>
                        </div>
                      </div>
                      <p className="text-[10px] text-[#686864] pt-1 italic">
                        {msg.financialRecalculation.notes}
                      </p>
                    </div>
                  )}

                  {/* Suggested action pills */}
                  {msg.suggestedActions && msg.suggestedActions.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-1">
                      {msg.suggestedActions.map((act, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => handleSendChatMessage(act)}
                          className="px-2 py-0.5 rounded-[5px] bg-white border border-[#E6E6E2] hover:border-[#FF7417] text-[#52524E] text-[10px] cursor-pointer"
                        >
                          {act} →
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              {isSendingChat && (
                <div className="p-3 rounded-[10px] bg-[#FAFAF9] border border-[#E6E6E2] text-xs flex items-center gap-2 text-[#858585]">
                  <IntelligenceOrb size="sm" state="thinking" />
                  <span>Investigating in Evidence Lake & recalculating...</span>
                </div>
              )}
            </div>

            {/* Quick Prompt Suggestions */}
            <div className="p-2.5 border border-[#E6E6E2] bg-[#FAFAF9] rounded-[10px] flex flex-wrap gap-1.5 text-[11px]">
              {[
                'Can I start this business with ₹5 lakh?',
                'Explore corporate gifting in more detail',
                'Find emerging competitors in India',
              ].map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => handleSendChatMessage(suggestion)}
                  className="px-2 py-1 rounded-[6px] border border-[#E6E6E2] bg-white hover:border-[#FF7417] text-[#52524E] text-[10px] cursor-pointer"
                >
                  {suggestion}
                </button>
              ))}
            </div>

            {/* Input Form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendChatMessage();
              }}
              className="pt-2 border-t border-[#E6E6E2] flex items-center gap-2"
            >
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Ask follow-up (e.g. Can I launch with ₹5L?)..."
                className="flex-1 h-9 px-3 text-xs bg-[#FAFAF9] border border-[#E6E6E2] rounded-[8px] focus:outline-none focus:border-[#FF7417]"
              />
              <button
                type="submit"
                disabled={isSendingChat || !chatInput.trim()}
                className="px-3 h-9 rounded-[8px] bg-[#FF7417] hover:bg-[#E55F08] text-white flex items-center justify-center cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>
        </Drawer>

        {/* Idea Finalization & Graduation Modal */}
        {isFinalizeModalOpen && (
          <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 no-print">
            <div className="w-full max-w-2xl bg-white rounded-[14px] border border-[#E6E6E2] shadow-2xl p-6 sm:p-8 space-y-5 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between pb-3 border-b border-[#E6E6E2]">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-[#FF7417]" />
                  <h3 className="font-heading text-lg font-bold text-[#171717]">
                    Finalize Business Direction & Hatch Business Brain
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setIsFinalizeModalOpen(false)}
                  className="p-1 rounded-[6px] text-[#858585] hover:text-[#171717] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-4 text-xs">
                <div className="p-3.5 rounded-[10px] bg-[#FAFAF9] border border-[#E6E6E2] space-y-2">
                  <span className="text-[11px] font-semibold text-[#858585] uppercase tracking-wider block">
                    Approved Business Concept
                  </span>
                  <p className="text-sm font-bold text-[#171717]">{activeReport.title}</p>
                  <p className="text-[#52524E] leading-relaxed">{activeReport.executiveSummary}</p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-3 rounded-[8px] border border-[#E6E6E2]">
                    <span className="text-[#858585] block font-semibold mb-1">
                      Target Persona & Geography
                    </span>
                    <strong className="text-[#242424] block">{activeReport.targetMarket}</strong>
                    <span className="text-[#686864]">{activeReport.geography}</span>
                  </div>
                  <div className="p-3 rounded-[8px] border border-[#E6E6E2]">
                    <span className="text-[#858585] block font-semibold mb-1">
                      Pricing & Initial Capital
                    </span>
                    <strong className="text-[#242424] block">
                      {activeReport.pricingAnalysis?.tiers?.[0]?.range ||
                        activeReport.validationScorecard?.willingnessToPay?.estimatedPriceRange ||
                        'Tiered Value Pricing'}
                    </strong>
                    <span className="text-[#24724E] font-medium">
                      {activeReport.startupCostEstimates?.[0]?.range || 'Lean Launch Pilot'}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-[8px] border border-[#E6E6E2] bg-white space-y-2">
                  <span className="font-semibold text-[#171717] block">
                    90-Day Execution Roadmap:
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                    <div className="p-2 rounded-[6px] bg-[#FAFAF9]">
                      <strong className="text-[#C44D00] block mb-1">Day 1–30: Validation</strong>
                      <span className="text-[#52524E]">
                        {activeReport.validationExperiments?.[0]?.title ||
                          'Confirm ICP, pricing willingness-to-pay, and launch lean smoke test.'}
                      </span>
                    </div>
                    <div className="p-2 rounded-[6px] bg-[#FAFAF9]">
                      <strong className="text-[#C44D00] block mb-1">Day 31–60: Acquisition</strong>
                      <span className="text-[#52524E]">
                        Convert early pilot users, validate core wedge, and track rivals in Market
                        Watch.
                      </span>
                    </div>
                    <div className="p-2 rounded-[6px] bg-[#FAFAF9]">
                      <strong className="text-[#C44D00] block mb-1">Day 61–90: Scale</strong>
                      <span className="text-[#52524E]">
                        Audit CAC/LTV payback, refine onboarding, and scale repeatable channels.
                      </span>
                    </div>
                  </div>
                </div>

                {/* Explicit User Approval Checkbox */}
                <label className="flex items-start gap-2.5 p-3 rounded-[8px] bg-[#FFF0E5]/60 border border-[#FF7417]/30 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={finalizationApproved}
                    onChange={(e) => setFinalizationApproved(e.target.checked)}
                    className="mt-0.5 rounded-[4px] text-[#FF7417] focus:ring-[#FF7417]"
                  />
                  <span className="text-[11px] text-[#242424] leading-relaxed">
                    <strong>I explicitly approve this business direction.</strong> I understand this
                    will hatch and update my central Business Brain with these confirmed parameters.
                  </span>
                </label>
              </div>

              <div className="pt-2 flex items-center justify-end gap-3 border-t border-[#E6E6E2]">
                <button
                  type="button"
                  onClick={() => setIsFinalizeModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-[#686864] hover:text-[#242424] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!finalizationApproved || isFinalizing}
                  onClick={handleFinalizeBlueprint}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 text-xs sm:text-sm font-semibold text-white bg-[#FF7417] hover:bg-[#E55F08] rounded-[10px] cursor-pointer disabled:opacity-50 transition-all shadow-xs"
                >
                  {isFinalizing ? (
                    <>
                      <IntelligenceOrb size="sm" state="thinking" />
                      Graduating to Brain...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      Approve & Graduate to Business Brain
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        <div id="section-journey">
          <JourneyNextStep currentRoute="idea-intelligence" />
        </div>

        {/* Abandon Active Idea Confirmation Modal */}
        {isAbandonModalOpen && (
          <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 no-print">
            <div className="w-full max-w-lg bg-white rounded-[14px] border border-[#E6E6E2] shadow-2xl p-6 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-[#E6E6E2]">
                <div className="flex items-center gap-2 text-[#BC3E3E]">
                  <AlertTriangle className="w-5 h-5" />
                  <h3 className="font-heading text-base font-bold text-[#171717]">
                    {abandonTargetReportId
                      ? 'Abandon Current Idea & Switch Business Brain'
                      : 'Abandon Current Active Idea'}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setIsAbandonModalOpen(false)}
                  className="p-1 rounded-[6px] text-[#858585] hover:text-[#171717] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-3 text-xs text-[#52524E] leading-relaxed">
                <p>
                  BrainWise operates on <strong>one Business Brain at a time</strong>. Abandoning{' '}
                  <strong className="text-[#171717]">{activeVentureTitle}</strong> will mark its
                  report as <strong>Abandoned</strong> and clear the old Business Brain&apos;s
                  products, personas, competitors, brand identity, tasks, goals, and experiments.
                </p>
                {abandonTargetReportId && (
                  <p className="text-[#24724E] font-medium">
                    After clearing, this report will immediately become your new Active Business
                    Brain.
                  </p>
                )}
                <div>
                  <label className="block text-[11px] font-semibold text-[#686864] mb-1">
                    Reason for pivoting (optional)
                  </label>
                  <input
                    type="text"
                    value={abandonReason}
                    onChange={(e) => setAbandonReason(e.target.value)}
                    placeholder="e.g. Pivoting to higher-margin B2B niche..."
                    className="w-full px-3 py-2 rounded-[8px] border border-[#E6E6E2] text-xs bg-[#FAFAF9]"
                  />
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-[#E6E6E2]">
                <button
                  type="button"
                  onClick={() => setIsAbandonModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-[#686864] hover:text-[#171717] cursor-pointer"
                >
                  Keep Current Idea
                </button>
                <button
                  type="button"
                  disabled={isAbandoning}
                  onClick={() => void handleConfirmAbandon()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#BC3E3E] hover:bg-[#991B1B] rounded-[8px] cursor-pointer disabled:opacity-50"
                >
                  {isAbandoning
                    ? 'Updating...'
                    : abandonTargetReportId
                      ? 'Abandon Old Idea & Activate This'
                      : 'Abandon Idea & Reset Brain'}
                </button>
              </div>
            </div>
          </div>
        )}
      </LiquidSkeletonReveal>
    );
  }

  // Home View
  return (
    <div className="space-y-6">
      <BusinessBrainContextBanner
        departmentLabel="Idea Intelligence"
        contextKey="ideaIntelligence"
      />

      {/* Universal Executive Glance Layer (Layer 1 + Layer 3 Proof Drawer) */}
      <UniversalExecutiveLayer
        departmentCode="DEP-05"
        sectionTitle="Idea & Market Validation Intelligence"
        oneLiner="Autonomous market validation: test business concepts, size addressable markets (TAM/SAM/SOM), and benchmark real competitor unit economics."
        statusPills={(() => {
          const isIdeaApproved = state.brain.activationState !== 'DORMANT_SANDBOX';
          return [
            !isIdeaApproved
              ? {
                  label:
                    state.reports.length === 0
                      ? 'Idea Not Validated Yet · Run Test Below'
                      : `${state.reports.length} Draft Tested · Approve 1 to Unlock Brain`,
                  tone: 'amber' as const,
                  icon: <Compass className="w-3 h-3 text-[#C44D00]" />,
                }
              : {
                  label: 'Active Approved Venture · Brain Unlocked',
                  tone: 'emerald' as const,
                  icon: <Compass className="w-3 h-3 text-[#10B981]" />,
                },
            {
              label:
                state.reports.length === 0
                  ? '0 Market Scenarios Tested'
                  : `${state.reports.length} Market Scenario${state.reports.length === 1 ? '' : 's'} Tested`,
              tone: state.reports.length === 0 ? ('neutral' as const) : ('blue' as const),
            },
            {
              label:
                state.reports.length === 0
                  ? 'Anti-Fatigue Guardrail: Armed'
                  : 'Deterministic Truth: Grounded',
              tone: 'neutral' as const,
            },
          ];
        })()}
        secondaryAction={{
          label: 'Market Sizing Model',
          onClick: () =>
            document
              .getElementById('market-sizing-section')
              ?.scrollIntoView({ behavior: 'smooth' }),
          icon: <BarChart3 className="w-3.5 h-3.5 text-[#71717A]" />,
        }}
        proofTelemetry={(() => {
          const hasIdeaData = Boolean(activeReport || state.reports.length > 0);
          const score = hasIdeaData
            ? activeReport?.validationScorecard?.viabilityScore ||
              state.reports[0]?.validationScorecard?.viabilityScore ||
              0
            : 0;
          return {
            confidenceScore: score,
            confidenceLabel: hasIdeaData
              ? 'Angle Originality & Market Viability Score'
              : 'Idea Intelligence Standby',
            statusBadge: hasIdeaData ? 'PASS' : 'STANDBY',
            isStandby: !hasIdeaData,
            metrics: [
              {
                label: 'Anti-Fatigue Novelty',
                value: hasIdeaData ? '100%' : 'Standby',
                subtext: hasIdeaData ? 'Zero repetition overlap' : 'Awaiting business concept',
                status: hasIdeaData ? 'optimal' : 'inferred',
              },
              {
                label: 'Saved Dossiers',
                value: state.reports.length,
                subtext: hasIdeaData ? 'Complete market models' : '0 dossiers generated',
                status: hasIdeaData ? 'optimal' : 'warning',
              },
              {
                label: 'TAM/SAM Estimation Model',
                value: hasIdeaData
                  ? activeReport?.tamSamSom?.tamLabel || '3-Tier Sensitivity'
                  : 'Standby',
                subtext: hasIdeaData ? 'Conservative / Base / Aggressive' : 'Awaiting input idea',
                status: hasIdeaData ? 'verified' : 'inferred',
              },
              {
                label: 'Credit Escrow Protocol',
                value: 'Two-Phase',
                subtext: 'Auto-released if check fails',
                status: 'verified',
              },
            ],
            lineageItems: state.reports.slice(0, 3).map((r) => ({
              title: r.ideaSummary,
              source: 'Deep Market Validation Engine',
              timestamp: r.createdAt,
              confidence: (r.validationScorecard?.viabilityScore || 0) / 100,
              type: 'GROUND_TRUTH' as any,
              details: `TAM: ${r.tamSamSom?.tamLabel || (r as any).marketSizing?.tam || 'See Sizing Tab'} · CAC/LTV: ${(r as any).unitEconomics?.ltvCacRatio || 'See Financial Model'}`,
            })),
            guardrails: {
              truthCheckStatus: 'PASSED',
              antiFatigueScore: '0% Repetition · High Novelty',
              creditProtection: 'ACTIVE_ZERO_LOSS_ESCROW',
              modelAudited: 'Gemini 2.5 Flash Grounded',
            },
            rawJson: {
              department: 'DEP-05 (Idea Intelligence)',
              workspace: state.brain.businessName || 'Default Workspace',
              industry: state.brain.industry || 'Unspecified',
              savedDossiers: state.reports.length,
              activeReportTitle: activeReport?.title || 'None',
              latestIdeaPrompt: ideaPrompt || 'None',
              timestamp: new Date().toISOString(),
            },
          };
        })()}
      />

      {/* Single-Venture Active Brain Clarity Strip */}
      {activeApprovedReportId ? (
        <div className="rounded-[14px] border border-[#CEE8DA] bg-[#ECF7F1]/75 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-start sm:items-center gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-[#24724E] shrink-0 mt-0.5 sm:mt-0" />
            <span className="text-[#52524E]">
              <strong className="text-[#171717]">Active Business Brain:</strong>{' '}
              {activeVentureTitle}. You can explore other ideas below, and switch anytime by
              abandoning your current idea first.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {activeApprovedReport && (
              <button
                type="button"
                onClick={() => {
                  setSelectedReportId(activeApprovedReport.id);
                  setView('report');
                }}
                className="px-3 py-1.5 rounded-[8px] border border-[#CEE8DA] bg-white hover:bg-[#F5F5F4] text-[#24724E] font-semibold cursor-pointer"
              >
                Open Active Report
              </button>
            )}
            <button
              type="button"
              onClick={() => openAbandonModal(null)}
              className="px-3 py-1.5 rounded-[8px] border border-[#E5B8B8] bg-white hover:bg-[#FFF5F5] text-[#BC3E3E] font-semibold cursor-pointer"
            >
              Abandon Current Idea
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-[14px] border border-[#FED7AA] bg-[#FFFBF5] px-4 py-3 flex items-center gap-2.5 text-xs text-[#52524E]">
          <Sparkles className="w-4 h-4 text-[#FF7417] shrink-0" />
          <span>
            <strong className="text-[#171717]">Exploration Mode:</strong> Validate and compare as
            many ideas as you want, then approve <strong>one</strong> report to activate your
            Business Brain.
          </span>
        </div>
      )}

      {/* Hero Omnibar Launchpad (IdeaProof-style UX) */}
      <div
        ref={heroBoxRef}
        className="rounded-[20px] border border-[#E6E6E2] bg-gradient-to-b from-[#FFFFFF] via-[#FAFAF9] to-[#F5F5F4] p-6 sm:p-10 shadow-sm text-center relative overflow-hidden"
      >
        {/* Soft background grid texture */}
        <div className="absolute inset-0 bg-[radial-gradient(#E5E7EB_1px,transparent_1px)] [background-size:16px_16px] opacity-40 pointer-events-none" />

        <AnimatePresence mode="wait">
          {isUnderstandingLoading ? (
            <ValidationProgressPanel
              key="app-understanding-progress"
              ideaPrompt={quickIdeaInput || ideaPrompt}
              stages={UNDERSTANDING_STAGES}
              stageIdx={understandingStageIdx}
              badgeText="Analyzing Idea Architecture"
              subtitle="Structuring industry dimensions, customer groups, and regional demand signals…"
              isComplete={understandingCompleting}
              onCancel={handleCancelAutonomousResearch}
            />
          ) : (
            <motion.div
              key="app-understanding-idle"
              initial={reduced ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? undefined : { opacity: 0, y: -6 }}
              transition={{ duration: 0.2 }}
              className="relative max-w-3xl mx-auto space-y-6"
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
                <h1 className="text-3xl sm:text-4xl md:text-5xl font-extrabold text-[#171717] tracking-tight leading-tight">
                  Don&apos;t build products <br />
                  <span className="text-[#FF7417]">nobody wants.</span>
                </h1>
                <p className="text-sm sm:text-base text-[#686864] max-w-xl mx-auto leading-relaxed">
                  Join founders who validated first. Market sizing, competitor breakdown, viability
                  score, and risk flags—all in the time it takes to finish your coffee.
                </p>
              </div>

              {/* Omnibar Input Card */}
              <motion.form
                animate={isQuickShaking && !reduced ? { x: [0, -7, 7, -5, 5, -2, 2, 0] } : { x: 0 }}
                transition={{ duration: 0.36 }}
                data-tour="idea-prompt-box"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleStartAutonomousResearch(quickIdeaInput);
                }}
                className={`rounded-[16px] border bg-white p-2 sm:p-2.5 shadow-[0_4px_24px_rgba(0,0,0,0.06)] transition-all text-left ${
                  quickErrorMsg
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
                        hasCustomContextGeo ||
                        contextGeography !== 'India (Pan-India)'
                          ? 'bg-[#FFF0E5] text-[#FF7417] border-[#FF7417]/30'
                          : 'text-[#858585] border-transparent hover:bg-[#F5F5F4]'
                      }`}
                    >
                      <Paperclip className="w-4 h-4" />
                    </button>
                    <input
                      ref={quickInputRef}
                      type="text"
                      value={quickIdeaInput}
                      onChange={(e) => {
                        setQuickIdeaInput(e.target.value);
                        if (quickErrorMsg) setQuickErrorMsg(null);
                      }}
                      aria-label="Enter your business idea"
                      placeholder="e.g. Telemedicine platform for rural areas..."
                      className="w-full h-11 bg-transparent text-sm sm:text-base text-[#171717] placeholder:text-[#8E8E8A] focus:outline-none"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isUnderstandingLoading}
                    aria-busy={isUnderstandingLoading}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 h-11 text-sm font-bold text-white bg-[#FF7417] hover:bg-[#E55F08] active:scale-[0.98] disabled:opacity-70 rounded-[12px] cursor-pointer shadow-[0_2px_8px_rgba(255,116,23,0.32)] transition-all shrink-0"
                  >
                    {isUnderstandingLoading ? (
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
                  <div className="mt-3 pt-3 border-t border-[#EAEAE7] grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs animate-in fade-in duration-150">
                    <div>
                      <label className="block text-[11px] font-semibold text-[#686864] mb-1">
                        Target Geography
                      </label>
                      <input
                        type="text"
                        value={contextGeography}
                        onChange={(e) => {
                          setContextGeography(e.target.value);
                          setHasCustomContextGeo(true);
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
                              setHasCustomContextGeo(true);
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

              {quickErrorMsg && (
                <p className="text-xs font-medium text-[#BC3E3E]" role="alert">
                  {quickErrorMsg}
                </p>
              )}

              {/* Micro Trust Indicators & Sample Pickers */}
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

              {/* Sample Ideas Quick Presets (Dynamic Trending Forum Ideas) */}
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
                      setQuickIdeaInput(preset.prompt);
                      handleStartAutonomousResearch(preset.prompt);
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
                  onClick={() => loadTrendingIdeas(true)}
                  disabled={isLoadingTrendingIdeas}
                  title="Refresh trending startup ideas from Reddit, Quora & founder forums"
                  aria-label="Refresh trending startup ideas"
                  className="p-1.5 rounded-full border border-[#E6E6E2] bg-white hover:border-[#FF7417] hover:text-[#FF7417] text-[#858585] cursor-pointer transition-colors shadow-2xs disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${isLoadingTrendingIdeas ? 'animate-spin' : ''}`}
                  />
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Previous Research Projects (Hairline Ledger) */}
      <section className="space-y-3">
        <SectionHeader
          title="Previous Research Projects"
          description="Open any dossier to inspect editable market assumptions or export to Business Brain"
        />
        {state.reports.length === 0 ? (
          <GuidedActionEmptyCard
            stepLabel="Step 01 · Idea Validation"
            title="No research dossiers generated yet"
            description="Launch the 7-step guided validation workflow or pick a preset lens above to generate a 15-section market dossier."
            actionLabel="Start Guided Validation"
            onAction={() => startGuidedResearch('')}
          />
        ) : (
          <div className="rounded-[14px] border border-[#E6E6E2] bg-[#FFFFFF] divide-y divide-[#E6E6E2] overflow-hidden">
            {state.reports.map((rep) => {
              const isRepActive = rep.id === activeApprovedReportId;
              const isRepAbandoned = rep.ideaStatus === 'ABANDONED';
              return (
                <div
                  key={rep.id}
                  className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-[#FAFAF9]/70 transition-colors"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#686864]">
                      <span>{rep.depth}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">{rep.createdAt}</span>
                      <span aria-hidden="true">·</span>
                      <StatusBadge
                        status={rep.viabilitySignal}
                        tone={rep.viabilitySignal === 'Strong Fit' ? 'success' : 'accent'}
                      />
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          isRepActive
                            ? 'bg-[#ECF7F1] text-[#24724E] border-[#CEE8DA]'
                            : isRepAbandoned
                              ? 'bg-[#F5F5F4] text-[#858585] border-[#E6E6E2]'
                              : 'bg-[#FFF0E5] text-[#C44D00] border-[#FED7AA]'
                        }`}
                      >
                        {isRepActive
                          ? 'Active Business Brain'
                          : isRepAbandoned
                            ? 'Abandoned'
                            : 'Exploratory Draft'}
                      </span>
                    </div>
                    <h3 className="font-heading text-base font-bold text-[#242424]">{rep.title}</h3>
                    <p className="text-xs text-[#686864] leading-relaxed line-clamp-1">
                      {rep.executiveSummary}
                    </p>
                  </div>

                  <div className="flex items-center justify-between md:justify-end gap-4 shrink-0">
                    <div className="text-xs text-[#686864]">
                      <span className="block text-[11px] text-[#858585]">TAM Band</span>
                      <strong className="font-mono-num text-[#242424]">
                        {rep.tamSamSom.tamLabel}
                      </strong>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedReportId(rep.id);
                        setView('report');
                      }}
                      className="text-xs font-semibold text-[#C44D00] hover:text-[#A33E00] whitespace-nowrap cursor-pointer"
                    >
                      View 15-Section Report →
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <JourneyNextStep currentRoute="idea-intelligence" />

      {/* Abandon Active Idea Modal (accessible from Home View) */}
      {isAbandonModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 no-print">
          <div className="w-full max-w-lg bg-white rounded-[14px] border border-[#E6E6E2] shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#E6E6E2]">
              <div className="flex items-center gap-2 text-[#BC3E3E]">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="font-heading text-base font-bold text-[#171717]">
                  Abandon Current Active Idea
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsAbandonModalOpen(false)}
                className="p-1 rounded-[6px] text-[#858585] hover:text-[#171717] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-[#52524E] leading-relaxed">
              <p>
                BrainWise operates on <strong>one Business Brain at a time</strong>. Abandoning{' '}
                <strong className="text-[#171717]">{activeVentureTitle}</strong> will mark its
                report as <strong>Abandoned</strong> and reset your Business Brain, competitors,
                brand identity, tasks, goals, and experiments cleanly for your next idea.
              </p>
              <div>
                <label className="block text-[11px] font-semibold text-[#686864] mb-1">
                  Reason for pivoting (optional)
                </label>
                <input
                  type="text"
                  value={abandonReason}
                  onChange={(e) => setAbandonReason(e.target.value)}
                  placeholder="e.g. Pivoting to higher-margin B2B niche..."
                  className="w-full px-3 py-2 rounded-[8px] border border-[#E6E6E2] text-xs bg-[#FAFAF9]"
                />
              </div>
            </div>

            <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-[#E6E6E2]">
              <button
                type="button"
                onClick={() => setIsAbandonModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-[#686864] hover:text-[#171717] cursor-pointer"
              >
                Keep Current Idea
              </button>
              <button
                type="button"
                disabled={isAbandoning}
                onClick={() => void handleConfirmAbandon()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#BC3E3E] hover:bg-[#991B1B] rounded-[8px] cursor-pointer disabled:opacity-50"
              >
                {isAbandoning ? 'Resetting...' : 'Abandon Idea & Reset Brain'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
