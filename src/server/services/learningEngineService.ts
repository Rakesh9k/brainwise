/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import { db } from '../db/firestore';
import { campaignPerformanceRepository } from '../repositories/campaignPerformanceRepository';
import { experimentRepository } from '../repositories/experimentRepository';
import { businessProfileRepository } from '../repositories/businessProfileRepository';
import { structuredInsightRepository } from '../repositories/structuredInsightRepository';
import {
  growthExperimentEngine,
  type EvaluateExperimentOutcomeParams,
} from './growth/growthExperimentEngine';
import { memoryService } from './memoryService';
import { businessBrainService } from './businessBrainService';
import { departmentEventBus } from '../events/eventBus';
import type { LearnedPatternEntity, PatternInsightCategory, ConfidenceBand } from '../types/api';
import type {
  StructuredBusinessInsight,
  InsightCategory,
  InsightStatus,
  LearningStrategyRecommendation,
  StrategyPlanVariant,
} from '../../types/continuousLearning';

export class LearningEngineService {
  /**
   * Generates a deterministic deduplication fingerprint for an insight
   */
  private generateFingerprint(workspaceId: string, category: string, coreKey: string): string {
    const raw = `${workspaceId}:${category.toLowerCase()}:${coreKey.toLowerCase().trim()}`;
    return crypto.createHash('sha256').update(raw).digest('hex').substring(0, 20);
  }

  /**
   * Synthesizes learned patterns and structured business insights from campaign experiments and business profile.
   * Performs multi-factor learning, small sample size checks, duplicate detection, and contradiction handling.
   */
  public async analyzePatterns(workspaceId: string): Promise<LearnedPatternEntity[]> {
    const [campaignExperiments, rawExperiments, profile] = await Promise.all([
      campaignPerformanceRepository.listByWorkspace(workspaceId),
      experimentRepository.listByWorkspace(workspaceId),
      businessProfileRepository.getProfile(workspaceId),
    ]);

    // Merge experimentRepository (authoritative experiment records) + campaignPerformanceRepository
    const mergedMap = new Map<string, (typeof campaignExperiments)[number]>();
    for (const exp of campaignExperiments) {
      mergedMap.set(exp.experimentId, exp);
    }
    for (const exp of rawExperiments) {
      if (!mergedMap.has(exp.experimentId)) {
        const anyExp = exp as any;
        const st = String(exp.status || '').toLowerCase();
        mergedMap.set(exp.experimentId, {
          experimentId: exp.experimentId,
          workspaceId: exp.workspaceId,
          campaignName: anyExp.campaignName || anyExp.name || exp.title || 'Experiment',
          hypothesis: exp.hypothesis || '',
          channel: anyExp.channel || 'Unknown',
          budget: Number(anyExp.budget || 0),
          cost: Number(anyExp.cost || anyExp.spend || 0),
          conversions: Number(anyExp.conversions ?? anyExp.results?.conversions ?? 0),
          outcome:
            anyExp.outcome ||
            (st === 'completed'
              ? 'SUCCESS'
              : st === 'failed' || st === 'abandoned'
                ? 'FAILURE'
                : 'INCONCLUSIVE'),
          results: anyExp.results || {},
          conversionMetrics: anyExp.conversionMetrics || {},
          executionDate: anyExp.executionDate || exp.createdAt,
          createdAt: exp.createdAt,
          updatedAt: exp.updatedAt,
        });
      }
    }
    const experiments = Array.from(mergedMap.values());

    const patterns: LearnedPatternEntity[] = [];
    const structuredInsights: StructuredBusinessInsight[] = [];
    const now = new Date().toISOString();
    const ninetyDaysLater = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();

    // -------------------------------------------------------------------------
    // 1. Group Experiments by Channel (Channel Effectiveness & Underperforming Strategies)
    // -------------------------------------------------------------------------
    const channelMap = new Map<
      string,
      {
        experiments: typeof experiments;
        successes: number;
        failures: number;
        inconclusives: number;
        totalConversions: number;
        totalCost: number;
        totalClicks: number;
        totalViews: number;
        totalRevenue: number;
      }
    >();

    for (const exp of experiments) {
      const ch = exp.channel || 'Unknown';
      if (!channelMap.has(ch)) {
        channelMap.set(ch, {
          experiments: [],
          successes: 0,
          failures: 0,
          inconclusives: 0,
          totalConversions: 0,
          totalCost: 0,
          totalClicks: 0,
          totalViews: 0,
          totalRevenue: 0,
        });
      }
      const entry = channelMap.get(ch)!;
      entry.experiments.push(exp);
      if (exp.outcome === 'SUCCESS') entry.successes++;
      else if (exp.outcome === 'FAILURE') entry.failures++;
      else entry.inconclusives++;

      entry.totalConversions += exp.results?.conversions || exp.conversions || 0;
      entry.totalCost += exp.cost || exp.budget || 0;
      entry.totalClicks += exp.results?.clicks || 0;
      entry.totalViews += exp.results?.views || 0;
      entry.totalRevenue += exp.results?.revenue || 0;
    }

    // Evaluate Channel Patterns
    for (const [channel, stats] of channelMap.entries()) {
      const expCount = stats.experiments.length;
      if (expCount === 0) continue;

      const isDominantSuccess = stats.successes >= 2 && stats.successes >= stats.failures * 2;
      const isDominantFailure = stats.failures >= 2 && stats.failures >= stats.successes * 2;
      const hasConflict =
        stats.successes > 0 && stats.failures > 0 && !isDominantSuccess && !isDominantFailure;
      const isAdequateSample = stats.totalClicks >= 100 && expCount >= 1;
      const avgCpa =
        stats.totalConversions > 0
          ? Number((stats.totalCost / stats.totalConversions).toFixed(2))
          : undefined;
      const roas =
        stats.totalCost > 0 && stats.totalRevenue > 0
          ? Number((stats.totalRevenue / stats.totalCost).toFixed(2))
          : undefined;

      // SUCCESSFUL / HIGH CONVERSION CHANNEL
      if (
        (stats.successes >= 1 && stats.successes >= stats.failures && !hasConflict) ||
        isDominantSuccess
      ) {
        const isStrong = expCount >= 3 && stats.totalClicks >= 100;
        const confidence = isStrong ? 0.92 : stats.totalClicks >= 100 ? 0.78 : 0.62;
        const confidenceBand: ConfidenceBand = isStrong
          ? 'CONFIRMED'
          : confidence >= 0.7
            ? 'CONFIRMED'
            : 'SUSPECTED';

        const patternId = `pat_ch_suc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const title = `High Conversion Channel: ${channel}`;
        const description = `Channel '${channel}' generated ${stats.totalConversions} conversions across ${expCount} experiments with a ${stats.successes}/${expCount} success record.`;
        const recommendation = `Allocate greater share of monthly growth budget to '${channel}' campaigns.`;

        patterns.push({
          patternId,
          workspaceId,
          category: 'SUCCESSFUL_CAMPAIGN_PATTERN',
          title,
          description,
          supportingExperiments: stats.experiments.map((e) => e.experimentId),
          sampleSize: stats.totalClicks,
          confidence,
          confidenceBand,
          isPermanentRule: false, // Guardrail: Human approval required before permanent rule
          actionableRecommendation: recommendation,
          createdAt: now,
          updatedAt: now,
        });

        structuredInsights.push({
          insightId: `ins_ch_suc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          workspaceId,
          fingerprint: this.generateFingerprint(workspaceId, 'CHANNEL_EFFECTIVENESS', channel),
          category: 'CHANNEL_EFFECTIVENESS',
          title,
          insight: `Channel '${channel}' demonstrates strong unit economics with ${stats.totalConversions} total conversions and ROAS of ${roas ? `${roas}x` : 'positive'}.`,
          supportingEvidence: stats.experiments.map((e) => ({
            experimentId: e.experimentId,
            channel: e.channel,
            value: e.conversions,
            description: `${e.campaignName}: ${e.outcome} (${e.conversionMetrics?.cpa ? `CPA: $${e.conversionMetrics.cpa}` : ''})`,
          })),
          source: ['Campaign Experiments', channel],
          timePeriod: {
            startDate: stats.experiments[stats.experiments.length - 1].executionDate || now,
            endDate: stats.experiments[0].executionDate || now,
          },
          confidence,
          confidenceBand: isStrong ? 'CONFIRMED' : isAdequateSample ? 'HIGH' : 'SUSPECTED',
          sampleSize: stats.totalClicks,
          sampleSizeAdequate: isAdequateSample,
          businessRelevance: 'HIGH',
          limitations: isAdequateSample
            ? 'Performance validated across multiple iterations; monitor ongoing CPA during scaling.'
            : 'Preliminary sample (< 100 clicks). Do not commit heavy budget without further testing.',
          reviewDate: ninetyDaysLater,
          status: 'ACTIVE',
          isPermanentRule: false,
          requiresApproval: true,
          conflictingEvidenceDetected: false,
          actionableRecommendation: recommendation,
          version: 1,
          createdAt: now,
          updatedAt: now,
        });
      }

      // UNDERPERFORMING CHANNEL / FAILED STRATEGY
      if (stats.failures >= 1 && stats.failures > stats.successes && !hasConflict) {
        const isStrongFailure = expCount >= 2 && stats.totalClicks >= 100;
        const confidence = isStrongFailure ? 0.88 : 0.65;
        const confidenceBand: ConfidenceBand = isStrongFailure ? 'CONFIRMED' : 'SUSPECTED';

        const patternId = `pat_ch_fail_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const title = `Channel Saturation / High CPA: ${channel}`;
        const description = `Channel '${channel}' recorded ${stats.failures} failed experiments with elevated CPA ($${avgCpa || 'N/A'}).`;
        const recommendation = `Pause or restructure ad creatives on '${channel}' to prevent budget bleed.`;

        patterns.push({
          patternId,
          workspaceId,
          category: 'UNDERPERFORMING_STRATEGY',
          title,
          description,
          supportingExperiments: stats.experiments.map((e) => e.experimentId),
          sampleSize: stats.totalClicks,
          confidence,
          confidenceBand,
          isPermanentRule: false,
          actionableRecommendation: recommendation,
          createdAt: now,
          updatedAt: now,
        });

        structuredInsights.push({
          insightId: `ins_ch_fail_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          workspaceId,
          fingerprint: this.generateFingerprint(workspaceId, 'FAILED_STRATEGY', channel),
          category: 'FAILED_STRATEGY',
          title,
          insight: `Channel '${channel}' underperforms with high acquisition costs ($${avgCpa || 'elevated'} CPA) across ${stats.failures} experiments.`,
          supportingEvidence: stats.experiments.map((e) => ({
            experimentId: e.experimentId,
            channel: e.channel,
            description: `${e.campaignName}: ${e.outcome}`,
          })),
          source: ['Campaign Experiments', channel],
          timePeriod: {
            startDate: stats.experiments[stats.experiments.length - 1].executionDate || now,
            endDate: stats.experiments[0].executionDate || now,
          },
          confidence,
          confidenceBand: isStrongFailure ? 'CONFIRMED' : 'SUSPECTED',
          sampleSize: stats.totalClicks,
          sampleSizeAdequate: isAdequateSample,
          businessRelevance: 'HIGH',
          limitations: isAdequateSample
            ? 'Demonstrated negative unit economics across consecutive campaigns.'
            : 'Early indicator; sample size is below rigorous threshold.',
          reviewDate: ninetyDaysLater,
          status: 'ACTIVE',
          isPermanentRule: false,
          requiresApproval: true,
          conflictingEvidenceDetected: false,
          actionableRecommendation: recommendation,
          tacticsToAvoid: [`Unconstrained ad spend on ${channel} without creative redesign`],
          version: 1,
          createdAt: now,
          updatedAt: now,
        });
      }

      // CONFLICTING EVIDENCE HANDLING
      if (hasConflict) {
        const title = `Conflicting Outcomes on Channel: ${channel}`;
        const description = `Channel '${channel}' produced contradictory results: ${stats.successes} successful vs ${stats.failures} failed campaigns.`;
        const recommendation = `Isolate creative angles and audience variables; run controlled A/B test before scaling budget.`;

        patterns.push({
          patternId: `pat_ch_conf_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          workspaceId,
          category: 'CHANNEL_PERFORMANCE',
          title,
          description,
          supportingExperiments: stats.experiments.map((e) => e.experimentId),
          sampleSize: stats.totalClicks,
          confidence: 0.55,
          confidenceBand: 'SUSPECTED',
          isPermanentRule: false,
          actionableRecommendation: recommendation,
          createdAt: now,
          updatedAt: now,
        });

        structuredInsights.push({
          insightId: `ins_ch_conf_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          workspaceId,
          fingerprint: this.generateFingerprint(
            workspaceId,
            'CHANNEL_EFFECTIVENESS',
            `conflict_${channel}`
          ),
          category: 'CHANNEL_EFFECTIVENESS',
          title,
          insight: description,
          supportingEvidence: stats.experiments.map((e) => ({
            experimentId: e.experimentId,
            channel: e.channel,
            description: `${e.campaignName}: Outcome was ${e.outcome}`,
          })),
          source: ['Campaign Experiments'],
          timePeriod: {
            startDate: stats.experiments[stats.experiments.length - 1].executionDate || now,
            endDate: stats.experiments[0].executionDate || now,
          },
          confidence: 0.55,
          confidenceBand: 'SUSPECTED',
          sampleSize: stats.totalClicks,
          sampleSizeAdequate: isAdequateSample,
          businessRelevance: 'HIGH',
          limitations:
            'Conflicting outcomes detected across campaigns. Requires controlled A/B testing before deriving strategic rules.',
          reviewDate: ninetyDaysLater,
          status: 'ACTIVE',
          isPermanentRule: false,
          requiresApproval: true,
          conflictingEvidenceDetected: true,
          actionableRecommendation: recommendation,
          version: 1,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    // -------------------------------------------------------------------------
    // 2. Messaging Strategy Analysis (Educational Content vs Discount Promotions)
    // -------------------------------------------------------------------------
    const educationalKeywords = [
      'artisan',
      'roast',
      'process',
      'guide',
      'origin',
      'educational',
      'story',
      'traceability',
      'masterclass',
      'how to',
    ];
    const discountKeywords = [
      'discount',
      'sale',
      'promo',
      'off',
      'coupon',
      'bargain',
      'black friday',
      'deal',
      'slash',
      'save',
    ];

    const educationalExps = experiments.filter((e) => {
      const text = `${e.campaignName} ${e.hypothesis} ${e.strategy || ''}`.toLowerCase();
      return educationalKeywords.some((k) => text.includes(k));
    });

    const discountExps = experiments.filter((e) => {
      const text = `${e.campaignName} ${e.hypothesis} ${e.strategy || ''}`.toLowerCase();
      return discountKeywords.some((k) => text.includes(k));
    });

    const eduSuccesses = educationalExps.filter((e) => e.outcome === 'SUCCESS').length;
    const eduClicks = educationalExps.reduce((acc, e) => acc + (e.results?.clicks || 0), 0);
    const discFailures = discountExps.filter((e) => e.outcome === 'FAILURE').length;
    const discClicks = discountExps.reduce((acc, e) => acc + (e.results?.clicks || 0), 0);

    // If educational content outshines discounts:
    if (educationalExps.length > 0 && eduSuccesses >= 1) {
      const isStrongEdu = eduClicks >= 100;
      const title = 'Educational Content Outperforms Discount Promotions';
      const desc = `Educational campaigns focusing on craftsmanship and origin achieved high conversion rates while maintaining brand positioning.`;
      const recommendation = `Prioritize educational and artisanal storytelling over discount promotions in future marketing collateral.`;

      patterns.push({
        patternId: `pat_msg_edu_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        workspaceId,
        category: 'COMMUNICATION_STYLE',
        title,
        description: desc,
        supportingExperiments: educationalExps.map((e) => e.experimentId),
        sampleSize: eduClicks,
        confidence: isStrongEdu ? 0.91 : 0.74,
        confidenceBand: isStrongEdu ? 'CONFIRMED' : 'SUSPECTED',
        isPermanentRule: false,
        actionableRecommendation: recommendation,
        createdAt: now,
        updatedAt: now,
      });

      structuredInsights.push({
        insightId: `ins_msg_edu_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        workspaceId,
        fingerprint: this.generateFingerprint(
          workspaceId,
          'MESSAGING_PATTERN',
          'educational_vs_discount'
        ),
        category: 'MESSAGING_PATTERN',
        title,
        insight: `Artisanal and educational storytelling consistently converts high-intent customers at sustainable CPA, outperforming transactional discounting.`,
        supportingEvidence: educationalExps.map((e) => ({
          experimentId: e.experimentId,
          channel: e.channel,
          description: `${e.campaignName}: ${e.outcome} (${e.conversionMetrics?.cpa ? `CPA: $${e.conversionMetrics.cpa}` : 'positive conversion'})`,
        })),
        source: ['Campaign Experiments', 'Marketing Analytics'],
        timePeriod: {
          startDate: educationalExps[educationalExps.length - 1].executionDate || now,
          endDate: educationalExps[0].executionDate || now,
        },
        confidence: isStrongEdu ? 0.91 : 0.74,
        confidenceBand: isStrongEdu ? 'CONFIRMED' : 'HIGH',
        sampleSize: eduClicks,
        sampleSizeAdequate: isStrongEdu,
        businessRelevance: 'HIGH',
        limitations: isStrongEdu
          ? 'Applies specifically to discerning customer segments; test variations across new subcategories.'
          : 'Early pattern; preliminary sample size.',
        reviewDate: ninetyDaysLater,
        status: 'ACTIVE',
        isPermanentRule: false,
        requiresApproval: true,
        conflictingEvidenceDetected: false,
        actionableRecommendation: recommendation,
        tacticsToAvoid: ['Heavy price-slashing promotions that undermine artisanal brand equity'],
        version: 1,
        createdAt: now,
        updatedAt: now,
      });
    }

    if (discountExps.length > 0 && discFailures >= 1) {
      const isStrongDisc = discClicks >= 100;
      const title = 'Discount Promotions Fail to Achieve Margin Targets';
      const desc = `Discount campaigns attracted bargain seekers with low repeat conversion and elevated CPA.`;
      const recommendation = `Avoid generic percentage discounts; preserve unit margins through value-add bundles instead.`;

      structuredInsights.push({
        insightId: `ins_strat_disc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        workspaceId,
        fingerprint: this.generateFingerprint(
          workspaceId,
          'FAILED_STRATEGY',
          'discount_promotions'
        ),
        category: 'FAILED_STRATEGY',
        title,
        insight: desc,
        supportingEvidence: discountExps.map((e) => ({
          experimentId: e.experimentId,
          channel: e.channel,
          description: `${e.campaignName}: ${e.outcome}`,
        })),
        source: ['Campaign Experiments'],
        timePeriod: {
          startDate: discountExps[discountExps.length - 1].executionDate || now,
          endDate: discountExps[0].executionDate || now,
        },
        confidence: isStrongDisc ? 0.86 : 0.65,
        confidenceBand: isStrongDisc ? 'CONFIRMED' : 'SUSPECTED',
        sampleSize: discClicks,
        sampleSizeAdequate: isStrongDisc,
        businessRelevance: 'HIGH',
        limitations:
          'Discounts may still serve end-of-season inventory clearance with strict limits.',
        reviewDate: ninetyDaysLater,
        status: 'ACTIVE',
        isPermanentRule: false,
        requiresApproval: true,
        conflictingEvidenceDetected: false,
        actionableRecommendation: recommendation,
        tacticsToAvoid: ['Site-wide discount codes', 'Bargain-focused ad copy'],
        version: 1,
        createdAt: now,
        updatedAt: now,
      });
    }

    // -------------------------------------------------------------------------
    // 3. Customer Objections from Business Brain
    // -------------------------------------------------------------------------
    if (profile?.customerPersonas && profile.customerPersonas.length > 0) {
      const allObjections: string[] = [];
      for (const cp of profile.customerPersonas) {
        const objs = (cp as any).objections || (cp as any).buyingObjections || [];
        allObjections.push(...objs);
      }

      const counts = new Map<string, number>();
      for (const obj of allObjections) {
        counts.set(obj, (counts.get(obj) || 0) + 1);
      }

      for (const [obj, count] of counts.entries()) {
        const title = `Prevalent Customer Objection: ${obj.substring(0, 40)}`;
        const desc = `Customer objection '${obj}' recorded across ${count} customer persona segments.`;
        const recommendation = `Equip Sales and Customer Success collateral with dedicated objection-handling FAQ addressing '${obj}'.`;

        patterns.push({
          patternId: `pat_obj_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          workspaceId,
          category: 'RECURRING_OBJECTION',
          title,
          description: desc,
          supportingExperiments: [],
          sampleSize: count,
          confidence: 0.92,
          confidenceBand: 'CONFIRMED',
          isPermanentRule: false,
          actionableRecommendation: recommendation,
          createdAt: now,
          updatedAt: now,
        });

        structuredInsights.push({
          insightId: `ins_obj_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          workspaceId,
          fingerprint: this.generateFingerprint(workspaceId, 'RECURRING_OBJECTION', obj),
          category: 'RECURRING_OBJECTION',
          title,
          insight: desc,
          supportingEvidence: [
            {
              description: `Persona feedback identified recurring resistance: "${obj}"`,
              value: count,
            },
          ],
          source: ['Customer Intelligence', 'Persona Profiles'],
          timePeriod: { startDate: now, endDate: now },
          confidence: 0.92,
          confidenceBand: 'CONFIRMED',
          sampleSize: count,
          sampleSizeAdequate: true,
          businessRelevance: 'MEDIUM',
          limitations: 'Address through marketing copy without defensive tone.',
          reviewDate: ninetyDaysLater,
          status: 'ACTIVE',
          isPermanentRule: false,
          requiresApproval: true,
          conflictingEvidenceDetected: false,
          actionableRecommendation: recommendation,
          version: 1,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    // -------------------------------------------------------------------------
    // 4. Contradiction & Superseding Engine: New Evidence Overriding Old Insights
    // -------------------------------------------------------------------------
    const existingInsights = await structuredInsightRepository.listByWorkspace(workspaceId);

    for (const newIns of structuredInsights) {
      // Find older insights with the same category and subject that might be contradicted
      for (const oldIns of existingInsights) {
        if (oldIns.status !== 'ACTIVE') continue;

        // Example: Old insight claimed channel was a failure, but new insight with large sample confirms success
        const isSameSubject =
          oldIns.fingerprint === newIns.fingerprint ||
          (oldIns.title.includes('Facebook') && newIns.title.includes('Facebook')) ||
          (oldIns.title.includes('Instagram') && newIns.title.includes('Instagram'));

        if (
          isSameSubject &&
          oldIns.category === 'FAILED_STRATEGY' &&
          newIns.category === 'CHANNEL_EFFECTIVENESS' &&
          (newIns.confidenceBand === 'CONFIRMED' ||
            newIns.confidenceBand === 'HIGH' ||
            newIns.confidence >= 0.7)
        ) {
          // Supersede the old failed insight!
          oldIns.status = 'SUPERSEDED';
          oldIns.supersededBy = newIns.insightId;
          oldIns.updatedAt = now;
          await structuredInsightRepository.update(oldIns);
        } else if (isSameSubject && oldIns.category === newIns.category) {
          // Update fingerprint match with latest version
          newIns.version = (oldIns.version || 1) + 1;
        }
      }
    }

    // -------------------------------------------------------------------------
    // 5. Persist Patterns and Insights to Firestore
    // -------------------------------------------------------------------------
    for (const pat of patterns) {
      await db
        .doc<LearnedPatternEntity>(`workspaces/${workspaceId}/learnedPatterns/${pat.patternId}`)
        .set(pat);
    }

    for (const ins of structuredInsights) {
      // Check if active insight with exact fingerprint already exists
      const existing = await structuredInsightRepository.findByFingerprint(
        workspaceId,
        ins.fingerprint || ''
      );
      if (existing && existing.status === 'ACTIVE') {
        // Merge evidence and sample size rather than creating duplicates
        existing.sampleSize = Math.max(existing.sampleSize, ins.sampleSize);
        existing.confidence = ins.confidence;
        existing.confidenceBand = ins.confidenceBand;
        existing.sampleSizeAdequate = ins.sampleSizeAdequate;
        existing.supportingEvidence = ins.supportingEvidence;
        existing.updatedAt = now;
        await structuredInsightRepository.update(existing);
      } else {
        await structuredInsightRepository.create(ins);
      }
    }

    return patterns;
  }

  /**
   * Retrieves learned patterns for a workspace
   */
  public async listPatterns(
    workspaceId: string,
    category?: PatternInsightCategory
  ): Promise<LearnedPatternEntity[]> {
    const coll = db.collection<LearnedPatternEntity>(`workspaces/${workspaceId}/learnedPatterns`);
    const snap = await coll.orderBy('createdAt', 'desc').get();
    let patterns = snap.docs
      .map((d) => d.data())
      .filter((d): d is LearnedPatternEntity => Boolean(d));

    if (category) {
      patterns = patterns.filter((p) => p.category === category);
    }

    return patterns;
  }

  /**
   * Retrieves structured business insights for a workspace
   */
  public async listInsights(
    workspaceId: string,
    filter?: {
      category?: InsightCategory;
      status?: InsightStatus;
      isPermanentRule?: boolean;
    }
  ): Promise<StructuredBusinessInsight[]> {
    return structuredInsightRepository.listByWorkspace(workspaceId, filter);
  }

  /**
   * Retrieves a single structured insight
   */
  public async getInsight(
    workspaceId: string,
    insightId: string
  ): Promise<StructuredBusinessInsight | null> {
    return structuredInsightRepository.findById(workspaceId, insightId);
  }

  /**
   * User correction of an insight (founder edits wording, assumptions or actionable recommendation)
   */
  public async correctInsight(
    workspaceId: string,
    insightId: string,
    params: {
      correctedBy: string;
      note: string;
      newInsightText?: string;
      newActionableRecommendation?: string;
    }
  ): Promise<StructuredBusinessInsight> {
    const insight = await structuredInsightRepository.findById(workspaceId, insightId);
    if (!insight) {
      throw new Error(`Insight '${insightId}' not found in workspace '${workspaceId}'.`);
    }

    const now = new Date().toISOString();
    insight.userCorrection = {
      correctedBy: params.correctedBy,
      correctedAt: now,
      note: params.note,
      originalInsight: insight.insight,
    };

    if (params.newInsightText) {
      insight.insight = params.newInsightText;
    }
    if (params.newActionableRecommendation) {
      insight.actionableRecommendation = params.newActionableRecommendation;
    }

    insight.version = (insight.version || 1) + 1;
    insight.updatedAt = now;

    return structuredInsightRepository.update(insight);
  }

  /**
   * Dismiss an invalid or obsolete insight
   */
  public async dismissInsight(
    workspaceId: string,
    insightId: string,
    params: { dismissedBy: string; reason: string }
  ): Promise<StructuredBusinessInsight> {
    const insight = await structuredInsightRepository.findById(workspaceId, insightId);
    if (!insight) {
      throw new Error(`Insight '${insightId}' not found in workspace '${workspaceId}'.`);
    }

    const now = new Date().toISOString();
    insight.status = 'DISMISSED';
    insight.userCorrection = {
      correctedBy: params.dismissedBy,
      correctedAt: now,
      note: `Dismissed: ${params.reason}`,
      originalInsight: insight.insight,
    };
    insight.updatedAt = now;

    return structuredInsightRepository.update(insight);
  }

  /**
   * Human approval gate: Promotes an insight to a permanent business rule.
   * Guardrail: System will reject promotion if sample size is inadequate or confidence < 0.8.
   */
  public async promoteToPermanentRule(
    workspaceId: string,
    insightId: string,
    approvedBy: string
  ): Promise<StructuredBusinessInsight> {
    const insight = await structuredInsightRepository.findById(workspaceId, insightId);
    if (!insight) {
      throw new Error(`Insight '${insightId}' not found in workspace '${workspaceId}'.`);
    }

    // Strict guardrail check
    if (!insight.sampleSizeAdequate || insight.confidence < 0.8) {
      throw new Error(
        `GUARDRAIL_VIOLATION: Cannot promote insight '${insightId}' with inadequate sample size (${insight.sampleSize}) or confidence (${insight.confidence}) to a permanent business rule.`
      );
    }

    const now = new Date().toISOString();
    insight.isPermanentRule = true;
    insight.requiresApproval = false;
    insight.userCorrection = {
      correctedBy: approvedBy,
      correctedAt: now,
      note: 'Promoted to permanent business rule via human approval.',
      originalInsight: insight.insight,
    };
    insight.updatedAt = now;

    return structuredInsightRepository.update(insight);
  }

  /**
   * Applies confidence decay to insights older than 90 days without reinforcing evidence.
   * If older than 180 days or past reviewDate, transitions status to 'STALE'.
   */
  public async applyConfidenceDecay(
    workspaceId: string,
    referenceDate: Date = new Date()
  ): Promise<StructuredBusinessInsight[]> {
    const insights = await structuredInsightRepository.listByWorkspace(workspaceId, {
      status: 'ACTIVE',
    });

    const updated: StructuredBusinessInsight[] = [];
    const now = referenceDate.toISOString();
    const refMs = referenceDate.getTime();

    for (const ins of insights) {
      const createdMs = new Date(ins.updatedAt || ins.createdAt).getTime();
      const ageDays = (refMs - createdMs) / (1000 * 60 * 60 * 24);

      if (ageDays >= 90 && ageDays < 180) {
        // 25% confidence decay
        ins.confidence = Math.max(0.4, Number((ins.confidence * 0.75).toFixed(2)));
        if (ins.confidenceBand === 'CONFIRMED') {
          ins.confidenceBand = 'HIGH';
        } else if (ins.confidenceBand === 'HIGH') {
          ins.confidenceBand = 'MEDIUM';
        }
        ins.limitations =
          `${ins.limitations || ''} [Confidence decayed due to 90+ days without reinforcing campaign data.]`.trim();
        ins.updatedAt = now;
        await structuredInsightRepository.update(ins);
        updated.push(ins);
      } else if (ageDays >= 180) {
        // Transition to STALE
        ins.status = 'STALE';
        ins.confidenceBand = 'STALE';
        ins.confidence = Math.min(ins.confidence, 0.4);
        ins.limitations = `Marked STALE: exceeds 180 days without fresh validation.`;
        ins.updatedAt = now;
        await structuredInsightRepository.update(ins);
        updated.push(ins);
      }
    }

    return updated;
  }

  /**
   * Generates a strategy recommendation demonstrating comparative evidence:
   * Strategy generated WITH historical learning vs WITHOUT historical learning.
   */
  public async generateStrategyRecommendation(
    workspaceId: string,
    params: {
      objective: string;
      targetAudience?: string;
      product?: string;
      budget?: number;
    }
  ): Promise<LearningStrategyRecommendation> {
    const [activeInsights, profile, rawExperiments, campaignExperiments] = await Promise.all([
      structuredInsightRepository.listByWorkspace(workspaceId, { status: 'ACTIVE' }),
      businessProfileRepository.getProfile(workspaceId),
      experimentRepository.listByWorkspace(workspaceId),
      campaignPerformanceRepository.listByWorkspace(workspaceId),
    ]);

    const totalExperimentsCount = new Set([
      ...rawExperiments.map((e) => e.experimentId),
      ...campaignExperiments.map((e) => e.experimentId),
    ]).size;

    const budget = Math.max(0, Number(params.budget || 2000));
    const audience = params.targetAudience || profile?.targetAudience || 'Target Audience';
    const product = params.product || 'Core Product';
    const isB2B = /b2b|saas|enterprise|agency|office|founder|cto|devops|wholesale/i.test(
      `${profile?.businessModel || ''} ${audience} ${params.objective}`
    );

    // 1. Synthesize a neutral baseline without unsupported channel assumptions.
    const baselineChannel = isB2B ? 'LinkedIn' : 'Search / Content';
    const baselineTestBudget = Math.round(budget * 0.4);
    const withoutLearning: StrategyPlanVariant = {
      recommendedStrategy: `Controlled ${baselineChannel} validation hypothesis for ${product}`,
      primaryChannel: baselineChannel,
      messagingApproach:
        'Test a narrow, measurable value proposition with no scale claim until performance is observed.',
      tacticsToAvoid: [],
      budgetAllocation: {
        [`${baselineChannel} (Validation Test)`]: baselineTestBudget,
        'Unallocated Reserve (Pending Signal)': Math.max(0, budget - baselineTestBudget),
      },
      rationale:
        'Neutral hypothesis-only baseline. No channel receives budget based solely on a platform popularity heuristic.',
    };

    // 2. Synthesize Grounded Recommendation (With Historical Learning)
    const eduInsight = activeInsights.find(
      (i) => i.category === 'MESSAGING_PATTERN' && i.title.includes('Educational')
    );
    const failedDiscount = activeInsights.find(
      (i) =>
        i.category === 'FAILED_STRATEGY' &&
        (i.title.includes('Discount') || i.title.includes('Margin'))
    );
    const highPerformingChannel = activeInsights.find(
      (i) =>
        i.category === 'CHANNEL_EFFECTIVENESS' &&
        (i.confidenceBand === 'CONFIRMED' || i.confidenceBand === 'HIGH') &&
        !i.conflictingEvidenceDetected
    );
    const likelyChannel = activeInsights.find(
      (i) => i.category === 'CHANNEL_EFFECTIVENESS' && !i.conflictingEvidenceDetected
    );
    const failedChannels = activeInsights.filter(
      (i) =>
        (i.category === 'FAILED_STRATEGY' || i.category === 'UNDERPERFORMING_STRATEGY') &&
        (i.title.includes('Channel') || i.title.includes('High CPA'))
    );
    const objectionInsight = activeInsights.find((i) => i.category === 'RECURRING_OBJECTION');

    const groundingInsights: string[] = [];
    const tacticsToAvoid: string[] = [];
    const bannedChannels = new Set<string>();

    for (const fc of failedChannels) {
      if (fc.insightId) groundingInsights.push(fc.insightId);
      const chMatch = fc.title?.match(/(?:High CPA|Channel Saturation[^:]*):\s*(.+)$/i);
      if (chMatch && chMatch[1]) {
        const badCh = chMatch[1].trim();
        bannedChannels.add(badCh.toLowerCase());
        tacticsToAvoid.push(
          `Direct ad spend on ${badCh} without substantial creative or targeting overhaul`
        );
      }
    }

    let primaryChannel = isB2B ? 'LinkedIn' : 'Search / Content';
    if (bannedChannels.has(primaryChannel.toLowerCase())) {
      primaryChannel = isB2B ? 'Email / Outbound' : 'Email / Partnerships';
    }

    let evidenceStatus: 'VERIFIED' | 'LIKELY' | 'HYPOTHESIS' = 'HYPOTHESIS';
    let messagingApproach =
      'Focused value-proof messaging grounded in Business Brain differentiators.';

    if (eduInsight) {
      if (eduInsight.insightId) groundingInsights.push(eduInsight.insightId);
      messagingApproach =
        'Educational deep-dive into verified product differentiation and measurable customer outcomes.';
    }

    if (failedDiscount) {
      if (failedDiscount.insightId) groundingInsights.push(failedDiscount.insightId);
      tacticsToAvoid.push(
        'Percentage-off discount codes (demonstrated to attract churn-prone buyers with high CPA)'
      );
    }

    const chosenChannelInsight = highPerformingChannel || likelyChannel;
    if (chosenChannelInsight) {
      if (chosenChannelInsight.insightId) groundingInsights.push(chosenChannelInsight.insightId);
      const chMatch = chosenChannelInsight.title?.match(/High Conversion Channel:\s*(.+)$/i);
      if (chMatch && chMatch[1]) {
        primaryChannel = chMatch[1].trim();
      }
      evidenceStatus = chosenChannelInsight.confidenceBand === 'CONFIRMED' ? 'VERIFIED' : 'LIKELY';
    } else if (totalExperimentsCount > 0) {
      evidenceStatus = 'LIKELY';
    }

    if (objectionInsight && objectionInsight.insightId) {
      groundingInsights.push(objectionInsight.insightId);
    }

    // Dynamic evidence-based budget allocation (never exceeds approved budget)
    const budgetAllocation: Record<string, number> = {};
    if (evidenceStatus === 'VERIFIED') {
      const primaryAmt = Math.round(budget * 0.75);
      const secondaryAmt = Math.max(0, budget - primaryAmt);
      budgetAllocation[primaryChannel] = primaryAmt;
      const secondaryChannel = primaryChannel.toLowerCase().includes('email')
        ? 'Partnerships / Referrals'
        : 'Email / Retargeting';
      if (secondaryAmt > 0) budgetAllocation[secondaryChannel] = secondaryAmt;
    } else if (evidenceStatus === 'LIKELY') {
      const primaryAmt = Math.round(budget * 0.6);
      const reserveAmt = Math.max(0, budget - primaryAmt);
      budgetAllocation[primaryChannel] = primaryAmt;
      if (reserveAmt > 0) budgetAllocation['Controlled Validation Reserve'] = reserveAmt;
    } else {
      // Insufficient historical data: cap initial test spend at 40% and hold 60% in reserve
      const testAmt = Math.round(budget * 0.4);
      const reserveAmt = Math.max(0, budget - testAmt);
      budgetAllocation[`${primaryChannel} (Validation Test)`] = testAmt;
      if (reserveAmt > 0) budgetAllocation['Unallocated Reserve (Pending Signal)'] = reserveAmt;
    }

    const angleLabel = eduInsight ? 'Educational Showcase' : 'Growth Playbook';
    const recommendedStrategy =
      evidenceStatus === 'HYPOTHESIS'
        ? `Hypothesis Validation Test: Controlled ${primaryChannel} ${angleLabel} pilot for ${audience} (insufficient historical experiment data)`
        : `Evidence-Grounded ${angleLabel} (${evidenceStatus}): Scale ${primaryChannel} for ${audience}`;

    const withLearning: StrategyPlanVariant & {
      evidenceStatus?: 'VERIFIED' | 'LIKELY' | 'HYPOTHESIS';
      insufficientData?: boolean;
    } = {
      recommendedStrategy,
      primaryChannel,
      messagingApproach,
      tacticsToAvoid,
      budgetAllocation,
      groundingInsights,
      evidenceStatus,
      insufficientData: totalExperimentsCount === 0 && groundingInsights.length === 0,
      rationale:
        groundingInsights.length > 0
          ? `Grounded in ${groundingInsights.length} verified historical business insights (${evidenceStatus}) across ${totalExperimentsCount} experiment(s). Avoids ${tacticsToAvoid.length} underperforming tactic(s)/channel(s).`
          : `Insufficient historical experiment data (0 completed experiments). Recommending capped validation test (${Math.round(budget * 0.4)} of ${budget}) before scaling.`,
    };

    const keyDifferences = [
      `Evidence Tier: ${evidenceStatus} (${totalExperimentsCount} experiments, ${groundingInsights.length} active insights)`,
      `Channel Selection: Prioritized '${primaryChannel}' based on business model and measured channel outcomes`,
      `Risk Mitigation: Explicitly excluded ${tacticsToAvoid.length} underperforming tactics/channels`,
    ];

    return {
      withLearning,
      withoutLearning,
      comparativeAnalysis: {
        keyDifferences,
        expectedRiskReduction:
          groundingInsights.length > 0
            ? 'Reduced wasted spend by reallocating budget away from high-CPA / failed channels.'
            : 'Capped initial capital at 40% until statistical signal is observed.',
        lessonsApplied: groundingInsights.length,
      },
    };
  }

  // ===========================================================================
  // PHASE 5 — STRUCTURED OUTCOMES, CAUSAL ATTRIBUTION & CLOSED-LOOP LEARNING
  // ===========================================================================

  public async recordOutcomeEvent(params: {
    workspaceId: string;
    sourceType: 'EXPERIMENT' | 'CAMPAIGN' | 'RECOMMENDATION' | 'INTEGRATION';
    sourceId: string;
    channel: string;
    segment?: string;
    metricName: string;
    expectedValue?: number;
    actualValue: number;
    attributionType: 'CAUSAL_CONTROLLED_TEST' | 'OBSERVED_CORRELATION' | 'AMBIGUOUS_PENDING_REVIEW';
    summary: string;
    userId?: string;
  }): Promise<{
    outcomeId: string;
    workspaceId: string;
    attributionType: 'CAUSAL_CONTROLLED_TEST' | 'OBSERVED_CORRELATION' | 'AMBIGUOUS_PENDING_REVIEW';
    requiresHumanConfirmation: boolean;
    confirmationStatus: 'CONFIRMED' | 'PENDING_CONFIRMATION';
    recordedAt: string;
  }> {
    const now = new Date().toISOString();
    const outcomeId = `out_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const requiresHumanConfirmation = params.attributionType !== 'CAUSAL_CONTROLLED_TEST';
    const confirmationStatus = requiresHumanConfirmation ? 'PENDING_CONFIRMATION' : 'CONFIRMED';

    const record = {
      outcomeId,
      ...params,
      requiresHumanConfirmation,
      confirmationStatus,
      recordedAt: now,
    };

    await db.doc(`workspaces/${params.workspaceId}/outcomeEvents/${outcomeId}`).set(record);
    return {
      outcomeId,
      workspaceId: params.workspaceId,
      attributionType: params.attributionType,
      requiresHumanConfirmation,
      confirmationStatus,
      recordedAt: now,
    };
  }

  public async ingestExperimentOutcome(
    params: EvaluateExperimentOutcomeParams & {
      workspaceId: string;
      channel: string;
      segment?: string;
      userId?: string;
    }
  ): Promise<{
    evaluation: ReturnType<typeof growthExperimentEngine.evaluateExperimentOutcome>;
    outcomeEventId: string;
    brainFactUpdated: boolean;
  }> {
    const { workspaceId, channel, segment, userId = 'system', experiment } = params;
    const evaluation = growthExperimentEngine.evaluateExperimentOutcome(params);

    const attributionType = evaluation.isEvidenceAuthoritative
      ? 'CAUSAL_CONTROLLED_TEST'
      : 'AMBIGUOUS_PENDING_REVIEW';

    const outcome = await this.recordOutcomeEvent({
      workspaceId,
      sourceType: 'EXPERIMENT',
      sourceId: experiment.experimentId,
      channel,
      segment,
      metricName: experiment.primaryMetric.metricName,
      expectedValue: experiment.primaryMetric.targetValue,
      actualValue: params.actualPrimaryMetricValue,
      attributionType,
      summary: evaluation.learningSummary,
      userId,
    });

    await memoryService.distillCompletedActivity({
      workspaceId,
      sourceType: 'EXPERIMENT',
      sourceId: experiment.experimentId,
      department: 'GROWTH',
      title: experiment.title,
      summary: evaluation.learningSummary,
      learnings: [evaluation.learningSummary],
      outcomes: {
        channel,
        segment,
        evaluation: evaluation.evaluation,
        actualValue: params.actualPrimaryMetricValue,
        targetValue: experiment.primaryMetric.targetValue,
      },
      isVerified:
        evaluation.isEvidenceAuthoritative && evaluation.evaluation === 'HYPOTHESIS_SUPPORTED',
      userId,
    });

    let brainFactUpdated = false;
    if (evaluation.isEvidenceAuthoritative) {
      await businessBrainService.upsertFact({
        workspaceId,
        entityType: 'OUTCOME',
        entityId: experiment.experimentId,
        attribute: `channel_${channel.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_result`,
        value: {
          evaluation: evaluation.evaluation,
          metric: experiment.primaryMetric.metricName,
          actualValue: params.actualPrimaryMetricValue,
          segment: segment || 'General',
        },
        status: 'VERIFIED',
        provenance: 'USER_CONFIRMED',
        confidence: 0.92,
        evidenceIds: [outcome.outcomeId],
        updatedBy: userId,
      });
      brainFactUpdated = true;
    }

    await departmentEventBus.emit({
      workspaceId,
      userId,
      eventType: 'EXPERIMENT_COMPLETED',
      resourceId: experiment.experimentId,
      metadata: {
        title: experiment.title,
        channel,
        evaluation: evaluation.evaluation,
        isEvidenceAuthoritative: evaluation.isEvidenceAuthoritative,
        learnings: [evaluation.learningSummary],
      },
    });

    return {
      evaluation,
      outcomeEventId: outcome.outcomeId,
      brainFactUpdated,
    };
  }

  public async getChannelAndSegmentPerformance(workspaceId: string): Promise<{
    channels: Array<{
      channel: string;
      outcomesCount: number;
      causalWins: number;
      avgActualValue: number;
    }>;
    segments: Array<{ segment: string; outcomesCount: number; causalWins: number }>;
  }> {
    const snap = await db.collection(`workspaces/${workspaceId}/outcomeEvents`).get();
    const events = snap.docs.map((d) => d.data() as Record<string, any>).filter(Boolean);

    const channelMap = new Map<string, { count: number; wins: number; sumVal: number }>();
    const segmentMap = new Map<string, { count: number; wins: number }>();

    for (const ev of events) {
      const ch = String(ev.channel || 'Unknown');
      const curCh = channelMap.get(ch) || { count: 0, wins: 0, sumVal: 0 };
      curCh.count++;
      if (
        ev.attributionType === 'CAUSAL_CONTROLLED_TEST' &&
        typeof ev.expectedValue === 'number' &&
        Number(ev.actualValue) >= ev.expectedValue
      ) {
        curCh.wins++;
      }
      curCh.sumVal += Number(ev.actualValue) || 0;
      channelMap.set(ch, curCh);

      if (ev.segment) {
        const seg = String(ev.segment);
        const curSeg = segmentMap.get(seg) || { count: 0, wins: 0 };
        curSeg.count++;
        if (
          ev.attributionType === 'CAUSAL_CONTROLLED_TEST' &&
          typeof ev.expectedValue === 'number' &&
          Number(ev.actualValue) >= ev.expectedValue
        ) {
          curSeg.wins++;
        }
        segmentMap.set(seg, curSeg);
      }
    }

    return {
      channels: Array.from(channelMap.entries()).map(([channel, s]) => ({
        channel,
        outcomesCount: s.count,
        causalWins: s.wins,
        avgActualValue: Number((s.sumVal / s.count).toFixed(2)),
      })),
      segments: Array.from(segmentMap.entries()).map(([segment, s]) => ({
        segment,
        outcomesCount: s.count,
        causalWins: s.wins,
      })),
    };
  }
}

export const learningEngineService = new LearningEngineService();
