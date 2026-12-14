/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { businessProfileRepository } from '../../repositories/businessProfileRepository';
import { goalRepository, competitorRepository } from '../../repositories/goalRepository';
import { marketWatchRepository } from '../../repositories/marketWatchRepository';
import { businessMetricRepository } from '../../repositories/businessMetricRepository';
import { campaignPerformanceRepository } from '../../repositories/campaignPerformanceRepository';
import { experimentRepository } from '../../repositories/experimentRepository';
import { db } from '../../db/firestore';
import type { AssembledGrowthContext, FactProvenance } from './growthTypes';

export class GrowthContextEngine {
  /**
   * Retrieves and aggregates authoritative business context grounded in the Business Brain
   */
  public async assembleContext(workspaceId: string): Promise<AssembledGrowthContext> {
    const now = new Date().toISOString();

    // 1. Fetch Business Profile
    let profile: any;
    try {
      profile = await businessProfileRepository.getProfile(workspaceId);
    } catch {
      profile = null;
    }

    // 2. Fetch Active Goals
    let goals: any[];
    try {
      goals = await goalRepository.listByWorkspace(workspaceId);
    } catch {
      goals = [];
    }

    // 3. Fetch Competitors
    let competitors: any[];
    try {
      competitors = await competitorRepository.listByWorkspace(workspaceId);
    } catch {
      competitors = [];
    }
    const nearestComp = competitors[0];

    // 4. Fetch Market Watch signals
    let marketSignalsCount: number;
    try {
      const signals = await marketWatchRepository.listTopics(workspaceId);
      marketSignalsCount = signals.length;
    } catch {
      marketSignalsCount = 0;
    }

    // 5. Fetch Business Facts with Provenance
    const factsSnap = await db.collection(`workspaces/${workspaceId}/businessFacts`).get();
    const validatedFacts: AssembledGrowthContext['validatedFacts'] = factsSnap.docs.map((doc) => {
      const d = doc.data() as Record<string, any> | undefined;
      return {
        key: String(d?.attribute || doc.id),
        value: String(d?.value || ''),
        provenance: (d?.provenance as FactProvenance) || 'USER_CONFIRMED',
        confidence: typeof d?.confidence === 'number' ? d.confidence : 1.0,
      };
    });

    // 6. Unit Economics parsing with safe fallbacks and provenance checks
    const businessName = profile?.businessName || profile?.displayName || 'Active Business Venture';
    const stage = profile?.stage || 'Growing Business';
    const businessModel = profile?.businessModel || 'B2B SaaS / Services';
    const targetAudience = profile?.targetAudience || 'Target Business Customers & Decision Makers';
    const brandPositioning =
      profile?.brandPositioning || 'Verified, High-Efficiency Intelligence Provider';
    const valueProposition =
      profile?.valueProposition ||
      'Accelerating sustainable growth with deterministic operational precision';
    const revenueModel = profile?.revenueModel || 'Recurring Subscription & Direct Services';

    // Check critical fields
    const missingCriticalFields: string[] = [];
    if (!profile?.businessName) missingCriticalFields.push('businessName');
    if (!profile?.targetAudience) missingCriticalFields.push('targetAudience');
    if (!profile?.valueProposition) missingCriticalFields.push('valueProposition');
    if (!profile?.businessModel) missingCriticalFields.push('businessModel');

    const totalFieldsEvaluated = 10;
    const completenessPercent = Math.max(
      20,
      Math.min(
        100,
        Math.round(
          ((totalFieldsEvaluated - missingCriticalFields.length) / totalFieldsEvaluated) * 100
        )
      )
    );

    // Extract real unit economics from verified telemetry, business facts, or product pricing (never fabricate example numbers)
    let metrics: any[] = [];
    try {
      metrics = await businessMetricRepository.listByWorkspace(workspaceId);
    } catch {
      metrics = [];
    }

    const findMetric = (keys: string[]): number | undefined => {
      for (const k of keys) {
        const m = metrics.find(
          (x) => x.metricId === k || x.name?.toLowerCase() === k.toLowerCase()
        );
        if (m && typeof m.value === 'number' && Number.isFinite(m.value)) return m.value;
      }
      return undefined;
    };

    const findFactNumber = (keys: string[]): number | undefined => {
      for (const k of keys) {
        const f = validatedFacts.find((x) => x.key.toLowerCase().includes(k.toLowerCase()));
        if (f) {
          const n = Number(String(f.value).replace(/[^0-9.-]/g, ''));
          if (Number.isFinite(n) && n > 0) return n;
        }
      }
      return undefined;
    };

    const productPrices = Array.isArray(profile?.productsAndServices)
      ? profile.productsAndServices
          .map((p: any) => Number(String(p.priceRange || p.price || '').replace(/[^0-9.]/g, '')))
          .filter((n: number) => Number.isFinite(n) && n > 0)
      : [];
    const avgProductPrice =
      productPrices.length > 0
        ? Math.round(
            productPrices.reduce((a: number, b: number) => a + b, 0) / productPrices.length
          )
        : undefined;

    const aov =
      findMetric(['REV_AOV', 'AOV']) ??
      findFactNumber(['aov', 'average order']) ??
      avgProductPrice ??
      0;
    const cac = findMetric(['MKT_CAC', 'CAC']) ?? findFactNumber(['cac', 'acquisition cost']) ?? 0;
    const ltv = findMetric(['REV_LTV', 'LTV']) ?? findFactNumber(['ltv', 'lifetime value']) ?? 0;
    const burn = findMetric(['FIN_BURN', 'MONTHLY_BURN']) ?? findFactNumber(['burn']) ?? 0;
    const margin =
      findMetric(['FIN_GROSS_MARGIN', 'GROSS_MARGIN']) ??
      findFactNumber(['gross margin', 'margin']) ??
      0;

    if (aov === 0) missingCriticalFields.push('unitEconomics.averageOrderValue');
    if (cac === 0) missingCriticalFields.push('unitEconomics.customerAcquisitionCost');

    const parsedEconomics = {
      averageOrderValue: aov,
      customerAcquisitionCost: cac,
      customerLifetimeValue: ltv,
      monthlyBurnRate: burn,
      grossMarginPercent: margin,
      currency: (profile as any)?.currency || 'INR',
    };

    const founderCapacityHoursWeekly =
      Number((profile as any)?.resourcesAndConstraints?.weeklyHours) ||
      findFactNumber(['weeklyHours', 'capacity']) ||
      0;
    const marketingBudgetMonthly =
      Number((profile as any)?.resourcesAndConstraints?.monthlyBudget) ||
      Number((profile as any)?.resourcesAndConstraints?.monthlyMarketingBudget) ||
      findFactNumber(['monthlyBudget', 'marketing budget']) ||
      0;

    // 7. Retrieve Past Experiments for History-Aware Recommendations
    const [campExps, rawExps] = await Promise.all([
      campaignPerformanceRepository.listByWorkspace(workspaceId).catch(() => []),
      experimentRepository.listByWorkspace(workspaceId).catch(() => []),
    ]);
    const pastExperimentsSummary = [
      ...campExps.map((e) => ({
        title: e.campaignName,
        channel: e.channel || 'Unknown',
        outcome: e.outcome || 'INCONCLUSIVE',
      })),
      ...rawExps
        .filter((r) => !campExps.some((c) => c.experimentId === r.experimentId))
        .map((r) => ({
          title: r.title,
          channel: String((r as any).channel || 'General'),
          outcome: String((r as any).outcome || r.status || 'INCONCLUSIVE'),
        })),
    ].slice(0, 10);

    const industry = String((profile as any)?.industry || 'General Commerce');
    const location = String(profile?.location || 'India');
    const isLocalOrFood =
      /food|chocolate|bakery|cafe|restaurant|retail|local|d2c|salon|clinic|fitness/i.test(
        `${industry} ${businessModel}`
      );
    const derivedChannels = isLocalOrFood
      ? [
          'Google Business Profile & Local Search',
          'WhatsApp Broadcast & Repeat Order Loop',
          'Local Pop-ups & Corporate Gifting Outreach',
          'Instagram & Static Carousel Showcase',
        ]
      : [
          'Targeted Outbound & Direct Outreach',
          'High-Intent Search & SEO Content',
          'Static Educational Carousels',
          'Customer Referral Loop',
        ];

    return {
      workspaceId,
      businessName,
      industry,
      location,
      stage,
      businessModel,
      targetAudience,
      brandPositioning,
      valueProposition,
      revenueModel,
      unitEconomics: parsedEconomics,
      channels: derivedChannels,
      activeGoals: goals.map((g) => ({
        goalId: g.goalId,
        title: g.title,
        category: g.category,
        currentValue: g.currentValue,
        targetValue: g.targetValue,
        unit: g.unit,
        deadline: g.targetDate || g.startDate,
        status: g.status,
      })),
      validatedFacts,
      nearestCompetitor: nearestComp?.name || 'Local & Category Alternatives',
      competitorWeaknesses:
        Array.isArray(nearestComp?.weaknesses) && nearestComp.weaknesses.length > 0
          ? nearestComp.weaknesses
          : ['Unverified competitor differentiation (run Competitive Intelligence scan)'],
      marketSignalsCount,
      founderCapacityHoursWeekly,
      marketingBudgetMonthly,
      pastExperimentsSummary,
      freshness: {
        lastSynchronizedAt: now,
        completenessPercent,
        missingCriticalFields,
      },
    };
  }
}

export const growthContextEngine = new GrowthContextEngine();
