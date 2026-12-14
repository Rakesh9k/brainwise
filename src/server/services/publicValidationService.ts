/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import { serverConfig } from '../config/index';
import { db } from '../db/firestore';
import { aiOrchestrator } from '../ai/orchestrator';
import { researchEngine } from '../ai/researchEngine';
import { ideaIntelligenceService } from './ideaIntelligenceService';
import { researchRepository } from '../repositories/researchRepository';
import { departmentEventBus } from '../events/eventBus';
import { buildDynamicDossier } from '../../utils/logic';
import { executeTruthCheck } from '../../utils/truthCheck';
import type { ResearchReportEntity } from '../types/api';
import type {
  BusinessBrainData,
  PublicValidationPreviewResponse,
  PublicValidationTeaser,
  ResearchReport,
} from '../../types/brainwise';

interface StoredPublicPreviewRecord {
  previewId: string;
  claimTokenHash: string;
  report: ResearchReport;
  teaser: PublicValidationTeaser;
  modelUsed: string;
  createdAt: string;
  expiresAt: string;
  expiresAtMs: number;
}

const PREVIEW_COLLECTION = 'public_validation_previews';
const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const isOfflineOrTest = (): boolean => {
  const apiKey = (serverConfig.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
  return (
    !apiKey ||
    apiKey === 'MY_GEMINI_API_KEY' ||
    process.env.NODE_ENV === 'test' ||
    process.env.TEST_MODE === 'true' ||
    serverConfig.isTest
  );
};

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function constantTimeHexEqual(aHex: string, bHex: string): boolean {
  try {
    const a = Buffer.from(aHex, 'hex');
    const b = Buffer.from(bHex, 'hex');
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export class PublicValidationService {
  /**
   * Generates a complete 15-section dossier for a pre-login visitor,
   * stores it securely server-side behind a cryptographic claim token,
   * and returns ONLY a teaser summary so the full report stays gated behind login.
   */
  public async generatePublicPreview(params: {
    ideaSummary: string;
    geography?: string;
    targetAudience?: string;
    budgetConstraint?: string;
  }): Promise<PublicValidationPreviewResponse> {
    const cleanIdea = params.ideaSummary.trim();
    if (!cleanIdea) {
      throw new Error('ideaSummary is required.');
    }

    const understanding = await ideaIntelligenceService.understandIdea(
      cleanIdea,
      undefined,
      params.geography?.trim() || undefined
    );
    const industry = understanding.industry || 'Commercial Technology & Services';
    const geography =
      params.geography?.trim() ||
      understanding.geographicContext?.assumedLocation ||
      'India (Pan-India)';
    const targetMarket =
      params.targetAudience?.trim() ||
      understanding.potentialCustomerGroups?.[0] ||
      'Early Adopters & Commercial Buyers';
    const budgetNote = params.budgetConstraint?.trim() || 'Bootstrapped (Lean Pilot)';

    // Gather live web evidence when Tavily is configured (skipped cleanly in test mode)
    const researchResults = await researchEngine.conductResearch({
      workspaceId: 'public_preview',
      requestId: `pub_${Date.now()}`,
      query: `${cleanIdea} ${industry} ${geography} market demand pricing competitors`,
      intent: 'Public Pre-Login Idea Validation',
      category: 'market',
      geography,
      industry,
      maxSources: 4,
    });

    const syntheticBrain: BusinessBrainData = {
      businessName: understanding.businessConcept || cleanIdea.slice(0, 48),
      tagline: `${industry} Venture`,
      industry,
      stage: 'Idea Stage',
      activationState: 'DORMANT_SANDBOX',
      location: geography,
      website: '',
      foundedYear: new Date().getFullYear().toString(),
      overviewSummary: cleanIdea,
      targetAudience: targetMarket,
      brandPositioning: understanding.likelyMarketCategory || industry,
      businessModel: understanding.possibleBusinessModels?.[0] || 'Subscription / Direct Sales',
      revenueModel: 'Tiered Commercial Pricing',
      valueProposition: understanding.businessConcept || cleanIdea,
      primaryGoals: ['Validate market demand and unit economics'],
      products: [],
      personas: [],
      documents: [],
      decisions: [],
      history: [],
      lastUpdated: new Date().toISOString().slice(0, 10),
    };

    const baseReport = buildDynamicDossier({
      ideaSummary: cleanIdea,
      industry,
      targetMarket,
      geography,
      depth: 'Deep Market Dossier',
      brain: syntheticBrain,
    });

    const reportId = `rep_pub_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    let enrichedReport: ResearchReport = {
      ...baseReport,
      id: reportId,
      reportId,
      ideaUnderstanding: understanding,
      savedToBrain: false,
    };

    if (researchResults.sources.length > 0) {
      enrichedReport.sources = researchResults.sources.map((s) => ({
        title: s.title,
        publisher: s.domain,
        date: s.publishedAt || s.retrievedAt.slice(0, 10),
        reliability: (s.sourceType === 'GOVERNMENT' ? 'Primary' : 'Industry Report') as
          'Primary' | 'Industry Report',
        url: s.url,
        domain: s.domain,
        domainReputation:
          s.sourceType === 'GOVERNMENT' ? 'Gov / Statistical' : 'Market Intelligence',
        authorityScore: Math.round((s.relevanceScore || 0.85) * 100),
        verificationStatus: 'verified_live' as const,
        metricCited: 'Live Web Signal',
        metricValue: s.evidenceExcerpt.slice(0, 70),
        statisticContext: s.evidenceExcerpt.slice(0, 160),
      }));
    }

    let modelUsed = 'BrainWise Deterministic Engine';
    const aiEnriched = await this.enrichReportWithGemini({
      report: enrichedReport,
      ideaSummary: cleanIdea,
      industry,
      geography,
      targetMarket,
      budgetConstraint: budgetNote,
      understandingCompetitors: understanding.relevantCompetitors || [],
      evidenceExcerpts: researchResults.sources.map(
        (s) => `${s.domain}: ${s.evidenceExcerpt.slice(0, 160)}`
      ),
    });

    if (aiEnriched) {
      enrichedReport = aiEnriched.report;
      modelUsed = aiEnriched.modelUsed;
    }

    // Truth Check guardrail on executive summary
    const truthResult = executeTruthCheck(enrichedReport.executiveSummary, syntheticBrain);
    if (truthResult.remediatedContent) {
      enrichedReport.executiveSummary = truthResult.remediatedContent;
    }

    const teaser = this.buildTeaser(enrichedReport);
    const previewId = `prev_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const claimToken = crypto.randomBytes(24).toString('hex');
    const nowMs = Date.now();
    const expiresAtMs = nowMs + PREVIEW_TTL_MS;
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(expiresAtMs).toISOString();

    const record: StoredPublicPreviewRecord = {
      previewId,
      claimTokenHash: hashToken(claimToken),
      report: enrichedReport,
      teaser,
      modelUsed,
      createdAt,
      expiresAt,
      expiresAtMs,
    };

    await db.doc<StoredPublicPreviewRecord>(`${PREVIEW_COLLECTION}/${previewId}`).set(record);

    return {
      previewId,
      claimToken,
      expiresAt,
      modelUsed,
      teaser,
    };
  }

  /**
   * Claims a pre-login generated validation report after the user logs in or signs up,
   * persisting it directly into their authenticated workspace.
   */
  public async claimPublicPreview(params: {
    workspaceId: string;
    userId: string;
    previewId?: string;
    claimToken?: string;
    fallbackReport?: ResearchReport;
  }): Promise<{ report: ResearchReport; source: 'SERVER_PREVIEW' | 'CLIENT_FALLBACK_IMPORT' }> {
    const { workspaceId, userId, previewId, claimToken, fallbackReport } = params;
    let reportToSave: ResearchReport | null = null;
    let source: 'SERVER_PREVIEW' | 'CLIENT_FALLBACK_IMPORT' = 'SERVER_PREVIEW';

    if (previewId && claimToken) {
      const snap = await db
        .doc<StoredPublicPreviewRecord>(`${PREVIEW_COLLECTION}/${previewId}`)
        .get();
      if (snap.exists) {
        const record = snap.data();
        if (record && Date.now() < record.expiresAtMs) {
          const incomingHash = hashToken(claimToken);
          if (constantTimeHexEqual(record.claimTokenHash, incomingHash)) {
            reportToSave = record.report;
            // Consume preview so token cannot be replayed
            await db
              .doc(`${PREVIEW_COLLECTION}/${previewId}`)
              .delete()
              .catch(() => {});
          } else {
            throw new Error('INVALID_CLAIM_TOKEN: Preview claim token verification failed.');
          }
        }
      }
    }

    if (
      !reportToSave &&
      fallbackReport &&
      fallbackReport.title &&
      fallbackReport.executiveSummary
    ) {
      reportToSave = fallbackReport;
      source = 'CLIENT_FALLBACK_IMPORT';
    }

    if (!reportToSave) {
      throw new Error('PREVIEW_NOT_FOUND: Validation preview has expired or could not be located.');
    }

    const now = new Date().toISOString();
    const reportId =
      reportToSave.id && reportToSave.id.startsWith('rep_')
        ? reportToSave.id
        : `rep_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    const finalizedReport: ResearchReport = {
      ...reportToSave,
      id: reportId,
      reportId,
      savedToBrain: false,
    };

    const tamAssump = finalizedReport.tamSamSom?.assumptions?.[0]?.value ?? 3.5;
    const samAssump = finalizedReport.tamSamSom?.assumptions?.[1]?.value ?? 15;
    const somAssump = finalizedReport.tamSamSom?.assumptions?.[2]?.value ?? 1.8;

    const entityToSave: ResearchReportEntity = {
      reportId,
      workspaceId,
      title: finalizedReport.title,
      subtitle: `${finalizedReport.industry} · ${finalizedReport.geography}`,
      reportType: 'TAM_SAM_SOM',
      depth: finalizedReport.depth || 'Deep Market Dossier',
      executiveSummary: finalizedReport.executiveSummary,
      tamValue: finalizedReport.tamSamSom?.tamLabel || 'Estimated',
      samValue: finalizedReport.tamSamSom?.samLabel || 'Estimated',
      somValue: finalizedReport.tamSamSom?.somLabel || 'Estimated',
      tamBillion: tamAssump,
      samSharePct: samAssump,
      somSharePct: somAssump,
      cagr: '14.5%',
      growthDrivers: finalizedReport.marketOpportunities || [],
      isSavedToBrain: false,
      status: 'completed',
      sourceReferences: (finalizedReport.sources || []).map((s) => s.title),
      dossierData: finalizedReport as unknown as Record<string, unknown>,
      ideaUnderstanding: finalizedReport.ideaUnderstanding as unknown as Record<string, unknown>,
      structuredOpportunities: finalizedReport.structuredOpportunities as unknown as Array<
        Record<string, unknown>
      >,
      emergingPlayers: finalizedReport.emergingPlayers as unknown as Array<Record<string, unknown>>,
      conversationalHistory: finalizedReport.conversationalHistory as unknown as Array<
        Record<string, unknown>
      >,
      createdBy: userId,
      createdAt: now,
      updatedAt: now,
    };

    await researchRepository.create(entityToSave);

    await departmentEventBus.emit({
      workspaceId,
      userId,
      eventType: 'IDEA_VALIDATION_COMPLETED',
      resourceId: reportId,
      metadata: {
        title: finalizedReport.title,
        source,
        claimedFromPreLoginPreview: true,
      },
    });

    return { report: finalizedReport, source };
  }

  public buildTeaser(report: ResearchReport): PublicValidationTeaser {
    const score = report.validationScorecard?.viabilityScore ?? 78;
    const verdictLabel = report.validationScorecard?.verdictLabel || 'GO — Validated Market Wedge';
    const rawSummary = report.executiveSummary || '';
    const executiveSummaryPreview =
      rawSummary.length > 180 ? `${rawSummary.slice(0, 177).trim()}...` : rawSummary;

    const topCompetitors = Array.from(
      new Set([
        ...(report.ideaUnderstanding?.relevantCompetitors || []),
        ...(report.emergingPlayers || []).map((p) => p.name),
      ])
    ).slice(0, 4);

    const topHighlights = [
      report.validationScorecard?.goodNews,
      report.validationScorecard?.strategicWedge,
      report.validationScorecard?.theCatch,
    ]
      .filter((item): item is string => Boolean(item && item.trim()))
      .slice(0, 3);

    return {
      title: report.title,
      ideaSummary: report.ideaSummary,
      industry: report.industry,
      geography: report.geography,
      targetMarket: report.targetMarket,
      viabilityScore: score,
      viabilitySignal: report.viabilitySignal,
      verdictLabel,
      tamLabel: report.tamSamSom?.tamLabel || 'Sized',
      samLabel: report.tamSamSom?.samLabel || 'Sized',
      somLabel: report.tamSamSom?.somLabel || 'Sized',
      executiveSummaryPreview,
      competitorsCount: Math.max(topCompetitors.length, report.emergingPlayers?.length || 0),
      opportunitiesCount: Math.max(
        report.structuredOpportunities?.length || 0,
        report.marketOpportunities?.length || 0
      ),
      experimentsCount: report.validationExperiments?.length || 3,
      sectionsGenerated: 15,
      frameworksCount: 7,
      topCompetitors,
      topHighlights,
    };
  }

  private async enrichReportWithGemini(params: {
    report: ResearchReport;
    ideaSummary: string;
    industry: string;
    geography: string;
    targetMarket: string;
    budgetConstraint: string;
    understandingCompetitors: string[];
    evidenceExcerpts: string[];
  }): Promise<{ report: ResearchReport; modelUsed: string } | null> {
    if (isOfflineOrTest()) return null;

    const prompt = `You are BrainWise's Commercial Idea Validation Engine.
Generate authentic, domain-specific strategic validation content for this founder idea.
Do NOT mention video generation, reels, or unrelated industries. Do NOT fabricate guaranteed revenue claims.

IDEA: "${params.ideaSummary}"
INDUSTRY: ${params.industry}
GEOGRAPHY: ${params.geography}
TARGET CUSTOMER: ${params.targetMarket}
INITIAL BUDGET: ${params.budgetConstraint}
KNOWN COMPETITORS: ${params.understandingCompetitors.join(', ') || 'Industry incumbents'}
LIVE WEB EVIDENCE: ${params.evidenceExcerpts.join(' | ') || 'Synthesize realistic commercial benchmarks'}

Return only valid JSON matching this schema. Keep every string concise (one sentence, no more
than 25 words); do not use literal line breaks inside strings, markdown fences, or extra keys.
Use exactly three marketOpportunities, two risks, and two experiments:
{
  "title": "Concise 4-8 word report title",
  "viabilityScore": 78,
  "viabilitySignal": "Strong Fit" | "Promising with Niche Focus" | "Needs Pivot",
  "verdictLabel": "GO / CAUTION / PIVOT — short rationale",
  "executiveSummary": "2-3 sentence grounded executive summary tailored to ${params.geography} and ${params.budgetConstraint}",
  "goodNews": "1-2 sentences on strongest tailwind / wedge",
  "badNews": "1-2 sentences on primary risk or friction",
  "strategicWedge": "1-2 sentences on best go-to-market wedge",
  "theCatch": "1 sentence on critical dependency",
  "estimatedPriceRange": "Realistic pricing band for ${params.geography}",
  "bottomLine": "Actionable 1-2 sentence recommendation aligned with ${params.budgetConstraint}",
  "marketOverviewText": "2-3 sentence industry & demand overview",
  "competitorLandscapeSummary": "2-3 sentence breakdown referencing actual competitors (${params.understandingCompetitors.slice(0, 3).join(', ')})",
  "marketOpportunities": ["3 specific high-leverage market wedges"],
  "risks": [{"risk": "specific risk", "severity": "high" | "medium" | "low", "mitigation": "practical mitigation"}],
  "experiments": [{"title": "experiment name", "metric": "concrete target metric", "timeframe": "e.g. 14 Days"}]
}`;

    try {
      const managed = await aiOrchestrator.executeManagedPrompt({
        workspaceId: 'public_validation',
        department: 'IDEA_INTELLIGENCE',
        workflow: 'market_dossier',
        complexity: 'MEDIUM',
        prompt,
        temperature: 0.3,
        maxTokens: 4096,
      });

      if (managed.fallbackUsed || !managed.data) return null;
      const modelName = managed.modelUsed;
      const parsed = managed.data as {
        title?: string;
        viabilityScore?: number;
        viabilitySignal?: ResearchReport['viabilitySignal'];
        verdictLabel?: string;
        executiveSummary?: string;
        goodNews?: string;
        badNews?: string;
        strategicWedge?: string;
        theCatch?: string;
        estimatedPriceRange?: string;
        bottomLine?: string;
        marketOverviewText?: string;
        competitorLandscapeSummary?: string;
        marketOpportunities?: string[];
        risks?: Array<{ risk: string; severity?: 'high' | 'medium' | 'low'; mitigation: string }>;
        experiments?: Array<{ title: string; metric: string; timeframe: string }>;
      };

      const updated: ResearchReport = {
        ...params.report,
        title: parsed.title?.trim() || params.report.title,
        viabilitySignal:
          parsed.viabilitySignal === 'Strong Fit' ||
          parsed.viabilitySignal === 'Promising with Niche Focus' ||
          parsed.viabilitySignal === 'Needs Pivot'
            ? parsed.viabilitySignal
            : params.report.viabilitySignal,
        executiveSummary: parsed.executiveSummary?.trim() || params.report.executiveSummary,
        competitorLandscapeSummary:
          parsed.competitorLandscapeSummary?.trim() || params.report.competitorLandscapeSummary,
        marketOverview: {
          ...params.report.marketOverview,
          text: parsed.marketOverviewText?.trim() || params.report.marketOverview.text,
        },
        marketOpportunities:
          Array.isArray(parsed.marketOpportunities) && parsed.marketOpportunities.length >= 2
            ? parsed.marketOpportunities
            : params.report.marketOpportunities,
        risksAndChallenges:
          Array.isArray(parsed.risks) && parsed.risks.length >= 2
            ? parsed.risks.map((r) => ({
                risk: r.risk,
                severity: r.severity || 'medium',
                mitigation: r.mitigation,
              }))
            : params.report.risksAndChallenges,
        validationExperiments:
          Array.isArray(parsed.experiments) && parsed.experiments.length >= 2
            ? parsed.experiments
            : params.report.validationExperiments,
        validationScorecard: params.report.validationScorecard
          ? {
              ...params.report.validationScorecard,
              viabilityScore:
                typeof parsed.viabilityScore === 'number'
                  ? Math.max(35, Math.min(96, Math.round(parsed.viabilityScore)))
                  : params.report.validationScorecard.viabilityScore,
              verdictLabel:
                parsed.verdictLabel?.trim() || params.report.validationScorecard.verdictLabel,
              goodNews: parsed.goodNews?.trim() || params.report.validationScorecard.goodNews,
              badNews: parsed.badNews?.trim() || params.report.validationScorecard.badNews,
              strategicWedge:
                parsed.strategicWedge?.trim() || params.report.validationScorecard.strategicWedge,
              theCatch: parsed.theCatch?.trim() || params.report.validationScorecard.theCatch,
              bottomLine: parsed.bottomLine?.trim() || params.report.validationScorecard.bottomLine,
              willingnessToPay: {
                ...params.report.validationScorecard.willingnessToPay,
                estimatedPriceRange:
                  parsed.estimatedPriceRange?.trim() ||
                  params.report.validationScorecard.willingnessToPay.estimatedPriceRange,
              },
            }
          : params.report.validationScorecard,
      };

      return { report: updated, modelUsed: modelName };
    } catch (err) {
      console.warn('[PublicValidationService] Gemini dossier enrichment fallback:', err);
      return null;
    }
  }
}

export const publicValidationService = new PublicValidationService();
