/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AssembledGrowthContext,
  GrowthBottleneckDiagnosis,
  GrowthRiskAlert,
  WhatNotToDoRecommendation,
} from './growthTypes';

export type ConfidenceLabel = 'VERIFIED' | 'ESTIMATED' | 'HYPOTHESIS' | 'UNCERTAIN';

export interface GroundedRecommendationItem {
  id: string;
  whatToDo: string;
  whyToDoIt: string;
  supportingResearch: string;
  expectedBenefit: string;
  difficulty: 'Low' | 'Medium' | 'High';
  estimatedCost: string;
  priority: 'high' | 'medium' | 'low';
  validUntil: string;
  category: 'GROWTH_LEVERAGE' | 'CONVERSION' | 'ACQUISITION' | 'RETENTION';
  confidenceLabel: ConfidenceLabel;
}

export class GrowthRecommendationEngine {
  /**
   * Generates grounded, industry-, stage-, location-, budget-, and history-aware recommendations.
   * Respects anti-fatigue themes, past failed experiments, and strict zero-video boundary.
   */
  public generateRecommendations(params: {
    context: AssembledGrowthContext;
    diagnoses: GrowthBottleneckDiagnosis[];
    fatiguedThemes?: string[];
    existingRecommendations?: Array<{ whatToDo: string }>;
  }): GroundedRecommendationItem[] {
    const { context, diagnoses, fatiguedThemes = [], existingRecommendations = [] } = params;
    const items: GroundedRecommendationItem[] = [];
    const now = new Date();
    const validUntil = new Date(now.getTime() + 14 * 86400000).toISOString().slice(0, 10);
    const existingTitles = new Set(
      existingRecommendations.map((r) => r.whatToDo.toLowerCase().trim())
    );

    const industry = context.industry || 'General Commerce';
    const location = context.location || 'Target Region';
    const budget = context.marketingBudgetMonthly || 0;
    const isLowBudget = budget < 10000;
    const budgetNote =
      budget > 0
        ? `Within ₹${Math.min(budget, isLowBudget ? budget : Math.round(budget * 0.25)).toLocaleString()}/mo budget`
        : '₹0 organic / founder-time only (budget unrecorded)';

    const failedChannels = new Set(
      (context.pastExperimentsSummary || [])
        .filter((e) => String(e.outcome).toUpperCase() === 'FAILURE')
        .map((e) => e.channel.toLowerCase())
    );
    const winningExp = (context.pastExperimentsSummary || []).find(
      (e) => String(e.outcome).toUpperCase() === 'SUCCESS'
    );

    const isLocalRetailOrFood =
      /food|chocolate|bakery|cafe|restaurant|retail|d2c|salon|clinic|fitness|apparel/i.test(
        `${industry} ${context.businessModel}`
      );
    const primaryGoalTitle = context.activeGoals[0]?.title || `Grow ${context.businessName}`;

    // 1. Primary Bottleneck / Stage-Specific Recommendation
    const primaryDiag = diagnoses[0];
    if (primaryDiag && !fatiguedThemes.includes(primaryDiag.dimension)) {
      const title = isLocalRetailOrFood
        ? `Launch ${location} ${industry} Tasting / Discovery Sampling Loop for ${context.targetAudience}`
        : `Run ${context.stage} Customer Discovery & Direct Outreach Sprint for ${primaryGoalTitle}`;

      if (!existingTitles.has(title.toLowerCase())) {
        items.push({
          id: `rec_${Date.now()}_1`,
          whatToDo: title,
          whyToDoIt: `${primaryDiag.problem} Tailored for ${context.businessName} (${industry}, ${location}).`,
          supportingResearch: `${primaryDiag.classification}: ${primaryDiag.supportingEvidence[0] || 'Based on current Business Brain stage & goals.'}`,
          expectedBenefit: primaryDiag.recommendedCorrectiveAction,
          difficulty:
            context.founderCapacityHoursWeekly > 0 && context.founderCapacityHoursWeekly < 10
              ? 'Low'
              : 'Medium',
          estimatedCost: budgetNote,
          priority: 'high',
          validUntil,
          category: primaryDiag.dimension === 'CONVERSION' ? 'CONVERSION' : 'ACQUISITION',
          confidenceLabel:
            primaryDiag.classification === 'INSUFFICIENT_EVIDENCE' ? 'UNCERTAIN' : 'HYPOTHESIS',
        });
      }
    }

    // 2. History-Aware Channel Scaling or Competitor Differentiation (Avoiding Failed Channels)
    if (winningExp && !fatiguedThemes.includes(winningExp.channel)) {
      const title = `Double Down on Proven Channel: ${winningExp.channel} (${winningExp.title})`;
      if (!existingTitles.has(title.toLowerCase())) {
        items.push({
          id: `rec_${Date.now()}_2`,
          whatToDo: title,
          whyToDoIt: `Historical experiment '${winningExp.title}' succeeded on ${winningExp.channel} for ${context.businessName}.`,
          supportingResearch: `Verified in workspace experiment history (${winningExp.channel}: ${winningExp.outcome}).`,
          expectedBenefit: `Replicate proven conversion path toward '${primaryGoalTitle}' while avoiding fatigued angles.`,
          difficulty: 'Low',
          estimatedCost: budgetNote,
          priority: 'high',
          validUntil,
          category: 'GROWTH_LEVERAGE',
          confidenceLabel: 'VERIFIED',
        });
      }
    } else if (!fatiguedThemes.includes(`Targeting ${context.nearestCompetitor} Whitespace`)) {
      const safeChannel =
        context.channels.find((c) => !failedChannels.has(c.toLowerCase())) || context.channels[0];
      const title = isLocalRetailOrFood
        ? `Position ${context.businessName} vs ${context.nearestCompetitor} via ${safeChannel} in ${location}`
        : `Publish Static Comparison & Positioning Pack vs ${context.nearestCompetitor} on ${safeChannel}`;
      if (!existingTitles.has(title.toLowerCase())) {
        items.push({
          id: `rec_${Date.now()}_2`,
          whatToDo: title,
          whyToDoIt: `Differentiates ${context.businessName}'s '${context.valueProposition}' against ${context.nearestCompetitor} in ${location}.`,
          supportingResearch: `Competitor context: ${context.competitorWeaknesses.join('; ')}.${failedChannels.size > 0 ? ` Excludes previously failed channels: ${Array.from(failedChannels).join(', ')}.` : ''}`,
          expectedBenefit: `Capture high-intent ${context.targetAudience} buyers without unbudgeted ad spend.`,
          difficulty: 'Medium',
          estimatedCost: budgetNote,
          priority: 'high',
          validUntil,
          category: 'GROWTH_LEVERAGE',
          confidenceLabel: context.competitorWeaknesses[0]?.includes('Unverified')
            ? 'UNCERTAIN'
            : 'HYPOTHESIS',
        });
      }
    }

    // 3. Retention / Repeat Purchase Loop Tailored to Business Model
    const refTheme = 'Customer Retention & Repeat Loop';
    if (!fatiguedThemes.includes(refTheme)) {
      const title = isLocalRetailOrFood
        ? `Set Up WhatsApp / Packaging QR Repeat-Order & Gifting Referral for ${context.businessName}`
        : `Build Structured Onboarding Check-In & Customer Referral Loop for ${context.targetAudience}`;
      if (!existingTitles.has(title.toLowerCase())) {
        items.push({
          id: `rec_${Date.now()}_3`,
          whatToDo: title,
          whyToDoIt: isLowBudget
            ? `With ${budgetNote}, repeat orders and word-of-mouth referrals outperform paid acquisition.`
            : `Increases LTV for ${context.businessModel} (${industry}) and builds compounding demand.`,
          supportingResearch: `Aligned to ${context.businessModel} in ${location} (${context.stage} stage).`,
          expectedBenefit:
            'Improves repeat purchase / referral velocity (requires 14-day measurement baseline).',
          difficulty: 'Low',
          estimatedCost: isLowBudget ? '₹0 (Organic / Existing Packaging & WhatsApp)' : budgetNote,
          priority: 'medium',
          validUntil,
          category: 'RETENTION',
          confidenceLabel: 'HYPOTHESIS',
        });
      }
    }

    return items;
  }

  /**
   * Scans workspace metrics and telemetry to detect growth risks
   */
  public monitorGrowthRisks(params: {
    context: AssembledGrowthContext;
    activeChannelsCount?: number;
    founderUtilizationPercent?: number;
    budgetSpentMonthly?: number;
  }): GrowthRiskAlert[] {
    const alerts: GrowthRiskAlert[] = [];
    const timestamp = Date.now();
    const now = new Date().toISOString();
    const { context } = params;

    // Risk 1: Channel Concentration
    const channelCount = params.activeChannelsCount || 1;
    if (channelCount <= 1) {
      alerts.push({
        alertId: `risk_${timestamp}_1`,
        workspaceId: context.workspaceId,
        riskType: 'CHANNEL_CONCENTRATION',
        severity: 'HIGH',
        evidence: `Workspace relies entirely on a single active customer acquisition channel (${context.channels[0] || 'Direct Outbound'}).`,
        potentialConsequence:
          'Sudden channel fatigue, policy changes, or algorithmic disruption will cause immediate pipeline collapse.',
        recommendedAction:
          'Queue and test a second orthogonal acquisition channel within the next 30-day roadmap phase.',
        detectedAt: now,
      });
    }

    // Risk 2: Capacity Overload
    const utilization = params.founderUtilizationPercent || 75;
    if (utilization > 100) {
      alerts.push({
        alertId: `risk_${timestamp}_2`,
        workspaceId: context.workspaceId,
        riskType: 'CAPACITY_OVERLOAD',
        severity: 'CRITICAL',
        evidence: `Current sprint workload exceeds available founder capacity (${utilization}% utilization).`,
        potentialConsequence:
          'Burnout, missed deadlines, and compromised execution quality across critical customer deliverables.',
        recommendedAction:
          'Apply What-Not-To-Do intelligence to postpone non-essential tasks and enforce top-3 focus task cap.',
        detectedAt: now,
      });
    }

    return alerts;
  }

  /**
   * Generates actionable "Stop, Avoid, or Postpone" directives to protect founder focus
   */
  public generateWhatNotToDo(params: {
    context: AssembledGrowthContext;
    fatiguedThemes?: string[];
  }): WhatNotToDoRecommendation[] {
    const recommendations: WhatNotToDoRecommendation[] = [];
    const timestamp = Date.now();
    const now = new Date().toISOString();
    const { stage, nearestCompetitor } = params.context;

    // Rule 1: Zero Video Policy Enforcement
    recommendations.push({
      recommendationId: `wntd_${timestamp}_video`,
      workspaceId: params.context.workspaceId,
      actionType: 'STOP',
      activityTitle: 'AI Video Generation, Video Editing, or Reel Production',
      reasoning:
        'BrainWise strictly forbids AI video production. Vector SVGs, static carousels, and deterministic copy deliver 5x higher B2B ROI without rendering delays or video credit burns.',
      resourceFreedUp: '₹15,000+ monthly video tooling costs and 12+ hours of video editing time.',
      alternativePriority: 'High-authority 5-slide SVG carousels and direct ICP outbound copy.',
      createdAt: now,
    });

    // Rule 2: Premature Paid Scaling for Early Stage
    if (stage === 'Idea Stage' || stage === 'Pre-Launch') {
      recommendations.push({
        recommendationId: `wntd_${timestamp}_paid_scaling`,
        workspaceId: params.context.workspaceId,
        actionType: 'AVOID',
        activityTitle: 'Large-Budget Paid Ad Campaigns on Social / Search',
        reasoning: `Scaling paid ads before achieving verified product-market fit burns capital with negative unit economics.`,
        resourceFreedUp: '₹30,000+ unvalidated ad spend.',
        alternativePriority: `Direct 50-account outbound validation against ${nearestCompetitor} whitespace.`,
        createdAt: now,
      });
    }

    // Rule 3: Fatigued Channel or Theme Avoidance
    if (params.fatiguedThemes && params.fatiguedThemes.length > 0) {
      recommendations.push({
        recommendationId: `wntd_${timestamp}_fatigued`,
        workspaceId: params.context.workspaceId,
        actionType: 'POSTPONE',
        activityTitle: `Repeating Saturated / Fatigued Themes: ${params.fatiguedThemes.slice(0, 2).join(', ')}`,
        reasoning: `These messaging angles have repeatedly underperformed or reached diminishing returns in strategic memory.`,
        resourceFreedUp: '6+ hours of wasted campaign creation time.',
        alternativePriority:
          'Formulate fresh, contrarian value angles emphasizing transparent mathematical proof.',
        createdAt: now,
      });
    }

    return recommendations;
  }
}

export const growthRecommendationEngine = new GrowthRecommendationEngine();
