/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { serverConfig } from '../config/index';
import { aiOrchestrator } from '../ai/orchestrator';
import { creditService } from './creditService';
import { executeTruthCheck } from '../../utils/truthCheck';
import { buildAntiFatiguePromptDirectives } from '../../utils/strategicMemory';
import { researchRepository } from '../repositories/researchRepository';
import { brandAssetRepository } from '../repositories/brandAssetRepository';
import { businessProfileRepository } from '../repositories/businessProfileRepository';
import { sharedBusinessContextService } from './sharedBusinessContextService';
import { departmentEventBus } from '../events/eventBus';
import type { ResearchReportEntity, BrandAssetEntity } from '../types/api';

const isTestOrOffline = (): boolean =>
  process.env.NODE_ENV === 'test' ||
  process.env.TEST_MODE === 'true' ||
  process.env.NODE_TEST_CONTEXT !== undefined ||
  serverConfig.isTest ||
  !serverConfig.geminiApiKey;

async function withTimeout<T>(promise: Promise<T>, ms = 22000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`AI generation timed out after ${Math.round(ms / 1000)}s`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class AiOrchestrationService {
  /**
   * Generates a commercial TAM/SAM/SOM research dossier
   * Feature: FEAT-RES-001 (8 Credits)
   */
  public async generateDossier(params: {
    workspaceId: string;
    userId: string;
    ideaSummary: string;
    industry: string;
    targetMarket: string;
    geography: string;
    depth?: 'Quick Scan' | 'Full Dossier' | 'Deep Dive';
    idempotencyKey?: string;
  }): Promise<{
    report: ResearchReportEntity;
    truthScore: number;
    creditsDeducted: number;
    creditBalanceRemaining: number;
    modelUsed: string;
  }> {
    const { workspaceId, userId, ideaSummary, industry, targetMarket, geography } = params;
    const featureId = 'FEAT-RES-001';

    // 1. Phase 1: Two-Phase Credit Reservation Hold
    const reservation = await creditService
      .reserveCredits({
        workspaceId,
        userId,
        featureId,
        idempotencyKey: params.idempotencyKey,
      })
      .catch((err) => {
        throw new Error(
          `BILLING_ERROR: ${err instanceof Error ? err.message : 'Credit reservation failed'}`,
          { cause: err }
        );
      });

    // 2. Load Shared Business Context & Profile for fact grounding & anti-fatigue
    const [profile, sharedCtx] = await Promise.all([
      businessProfileRepository.getProfile(workspaceId),
      sharedBusinessContextService
        .getBusinessContext({ workspaceId, taskType: 'STRATEGY' })
        .catch(() => null),
    ]);

    let reportData: Partial<ResearchReportEntity>;
    let modelUsed: string;

    try {
      if (!isTestOrOffline()) {
        const prompt = [
          'Generate a commercial validation dossier strictly grounded in honest range estimates.',
          `Concept: ${ideaSummary}`,
          `Industry: ${industry}`,
          `Target Market: ${targetMarket}`,
          `Geography: ${geography}`,
          sharedCtx
            ? `Business Context: ${sharedCtx.companyName || sharedCtx.businessSummary} (${sharedCtx.industry || industry}) | Constraints: ${(sharedCtx.relevantConstraints || []).join('; ')}`
            : profile
              ? `Business Context: ${profile.businessName} (${profile.stage})`
              : '',
          profile?.strategicMemory ? buildAntiFatiguePromptDirectives(profile.strategicMemory) : '',
          'Return JSON with keys: title, executiveSummary, tamBillion (0.5-25), samSharePct (4-30), somSharePct (0.4-5), cagr, growthDrivers.',
        ]
          .filter(Boolean)
          .join('\n');

        const managed = await withTimeout(
          aiOrchestrator.executeManagedPrompt({
            workspaceId,
            userId,
            department: 'MARKET_INTELLIGENCE',
            workflow: 'market_dossier',
            complexity: 'HIGH',
            prompt,
          })
        );
        modelUsed = managed.modelUsed;
        const parsed = managed.data || {};
        const hasTam = Number.isFinite(Number(parsed.tamBillion)) && Number(parsed.tamBillion) > 0;
        const hasSam =
          Number.isFinite(Number(parsed.samSharePct)) && Number(parsed.samSharePct) > 0;
        const hasSom =
          Number.isFinite(Number(parsed.somSharePct)) && Number(parsed.somSharePct) > 0;

        reportData = {
          title: parsed.title || `${ideaSummary} Commercial Validation`,
          subtitle: `${industry} in ${geography}`,
          executiveSummary:
            parsed.executiveSummary ||
            `INSUFFICIENT_EVIDENCE: Live research did not return verified market sizing for ${ideaSummary} in ${geography}.`,
          tamBillion: hasTam ? Number(parsed.tamBillion) : undefined,
          samSharePct: hasSam ? Number(parsed.samSharePct) : undefined,
          somSharePct: hasSom ? Number(parsed.somSharePct) : undefined,
          tamValue: hasTam
            ? `$${Number(parsed.tamBillion).toFixed(1)}B (Est.)`
            : 'UNCERTAIN (Insufficient Evidence)',
          samValue:
            hasTam && hasSam
              ? `$${(Number(parsed.tamBillion) * (Number(parsed.samSharePct) / 100) * 1000).toFixed(0)}M (Est.)`
              : 'UNCERTAIN',
          somValue:
            hasTam && hasSam && hasSom
              ? `$${(Number(parsed.tamBillion) * (Number(parsed.samSharePct) / 100) * (Number(parsed.somSharePct) / 100) * 1000).toFixed(1)}M (Est.)`
              : 'UNCERTAIN',
          cagr: parsed.cagr || 'UNCERTAIN (Unverified)',
          growthDrivers: Array.isArray(parsed.growthDrivers) ? parsed.growthDrivers : [],
        };
      } else {
        // Offline / test fallback: explicitly mark as UNCERTAIN / unverified rather than fabricating numbers
        modelUsed = 'deterministic-fallback';
        await aiOrchestrator.recordWorkflowStepExecution({
          workspaceId,
          workflowId: reservation?.reservationId || `res_${Date.now()}`,
          department: 'MARKET_INTELLIGENCE',
          workflow: 'market_dossier',
          provider: 'CanonicalAiOrchestrator',
          model: modelUsed,
          complexity: 'COMPLEX',
        });
        reportData = {
          title: `${ideaSummary} Market Dossier`,
          subtitle: `${industry} in ${geography}`,
          executiveSummary: `ESTIMATED / UNCERTAIN: Commercial assessment for ${ideaSummary} (${industry} in ${geography}) generated in offline mode; live market research is required to verify TAM/SAM/SOM figures.`,
          tamValue: 'UNCERTAIN (Offline Mode)',
          samValue: 'UNCERTAIN (Offline Mode)',
          somValue: 'UNCERTAIN (Offline Mode)',
          cagr: 'UNCERTAIN',
          growthDrivers: [
            `Local demand validation needed in ${geography}`,
            `Channel economics testing for ${targetMarket}`,
          ],
        };
      }

      // 3. Truth Check Guardrail Verification
      const truthCheckResult = executeTruthCheck(
        reportData.executiveSummary || '',
        (profile as any) || {}
      );

      if (!truthCheckResult.isValid && truthCheckResult.violations.length > 0) {
        // Auto-refund credits on severe truth violation
        await creditService.refundCredits({
          workspaceId,
          reservation,
          reason: `TruthCheck violation: ${truthCheckResult.violations.map((v) => v.expectedFact).join('; ')}`,
        });
        throw new Error(
          `TRUTH_CHECK_FAILED: Generated dossier contained unverified facts: ${truthCheckResult.violations[0].expectedFact}`
        );
      }

      // 4. Phase 2A: Commit Credits
      const settlement = await creditService.settleCredits({
        workspaceId,
        reservation,
        featureId,
        notes: `Market Dossier: ${reportData.title}`,
      });

      // 5. Persist Research Report Entity
      const reportId = `rep_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      const now = new Date().toISOString();
      const report: ResearchReportEntity = {
        reportId,
        workspaceId,
        title: reportData.title || `${ideaSummary} Dossier`,
        subtitle: reportData.subtitle || `${industry} · ${geography}`,
        reportType: 'TAM_SAM_SOM',
        depth: params.depth || 'Full Dossier',
        executiveSummary: reportData.executiveSummary || '',
        tamValue: reportData.tamValue,
        samValue: reportData.samValue,
        somValue: reportData.somValue,
        tamBillion: reportData.tamBillion,
        samSharePct: reportData.samSharePct,
        somSharePct: reportData.somSharePct,
        cagr: reportData.cagr,
        growthDrivers: reportData.growthDrivers,
        isSavedToBrain: true,
        status: 'completed',
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
      };

      await researchRepository.create(report);

      await departmentEventBus
        .emit({
          workspaceId,
          userId,
          eventType: 'RESEARCH_GENERATED' as any,
          resourceId: reportId,
          metadata: {
            reportType: 'TAM_SAM_SOM',
            modelUsed,
            truthScore: truthCheckResult.truthScore,
          },
        })
        .catch(() => {});

      return {
        report,
        truthScore: truthCheckResult.truthScore,
        creditsDeducted: 8,
        creditBalanceRemaining: settlement.remainingBalance,
        modelUsed,
      };
    } catch (err) {
      // 4. Phase 2B: Automatic Rollback Refund on Upstream Error
      if (reservation && reservation.status === 'HOLD') {
        await creditService.refundCredits({
          workspaceId,
          reservation,
          reason: `Upstream AI Failure: ${err instanceof Error ? err.message : 'Unknown error'}`,
        });
      }
      throw err;
    }
  }

  /**
   * Generates a brand vector SVG asset
   * Feature: FEAT-BRD-001 (5 Credits)
   * STRICT VIDEO EXCLUSION: SVG ONLY
   */
  public async generateBrandAssetSvg(params: {
    workspaceId: string;
    userId: string;
    name: string;
    category: BrandAssetEntity['category'];
    conceptPrompt: string;
    idempotencyKey?: string;
  }): Promise<{
    asset: BrandAssetEntity;
    creditsDeducted: number;
    creditBalanceRemaining: number;
    modelUsed: string;
  }> {
    const { workspaceId, userId, name, category, conceptPrompt } = params;
    const featureId = 'FEAT-BRD-001';

    const reservation = await creditService
      .reserveCredits({
        workspaceId,
        userId,
        featureId,
        idempotencyKey: params.idempotencyKey,
      })
      .catch((err) => {
        throw new Error(
          `BILLING_ERROR: ${err instanceof Error ? err.message : 'Credit reservation failed'}`,
          { cause: err }
        );
      });

    try {
      const profile = await businessProfileRepository.getProfile(workspaceId);
      let svgContent = '';
      let modelUsed = serverConfig.geminiModel;

      if (!isTestOrOffline()) {
        const prompt = [
          'Generate clean, valid, standalone SVG vector code.',
          `Brand: ${profile?.businessName || name}`,
          `Category: ${category}`,
          `Design Brief: ${conceptPrompt}`,
          'STRICT MANDATE: Return JSON { "svg": "<svg viewBox=\\"0 0 800 600\\" xmlns=\\"http://www.w3.org/2000/svg\\">...</svg>" } or standalone SVG. No scripts, no HTML, no video.',
        ].join('\n');

        const managed = await withTimeout(
          aiOrchestrator.executeManagedPrompt({
            workspaceId,
            userId,
            department: 'BRAND_STUDIO',
            workflow: 'brand_asset_svg',
            complexity: 'MEDIUM',
            prompt,
          })
        );
        modelUsed = managed.modelUsed;
        let rawSvg =
          typeof managed.data === 'string'
            ? managed.data
            : String(managed.data?.svg || managed.data?.summary || '');
        rawSvg = rawSvg.replace(/```xml|```svg|```/gi, '').trim();
        const startIdx = rawSvg.indexOf('<svg');
        const endIdx = rawSvg.lastIndexOf('</svg>');
        if (startIdx >= 0 && endIdx > startIdx) {
          svgContent = rawSvg.slice(startIdx, endIdx + 6);
        } else {
          svgContent = `<svg viewBox="0 0 800 600" xmlns="http://www.w3.org/2000/svg"><rect width="800" height="600" fill="#18181B"/><text x="400" y="300" fill="#E4E4E7" font-family="sans-serif" font-size="28" text-anchor="middle">${name}</text></svg>`;
        }
      } else {
        modelUsed = 'deterministic-svg-engine';
        svgContent = `<svg viewBox="0 0 800 600" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#FF6B35"/><stop offset="100%" stop-color="#1E293B"/></linearGradient></defs><rect width="800" height="600" fill="url(#g)" rx="16"/><text x="400" y="310" fill="#FFFFFF" font-family="Cinzel, serif" font-size="36" font-weight="bold" text-anchor="middle">${name}</text></svg>`;
      }

      // Settle credits
      const settlement = await creditService.settleCredits({
        workspaceId,
        reservation,
        featureId,
        notes: `Brand Asset: ${name} (${category})`,
      });

      // Persist Asset Entity
      const assetId = `ast_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      const now = new Date().toISOString();
      const storagePath = `workspaces/${workspaceId}/brand/${assetId}.svg`;

      const asset: BrandAssetEntity = {
        assetId,
        workspaceId,
        name,
        category,
        assetType: 'svg',
        storagePath,
        fileSize: Buffer.byteLength(svgContent, 'utf-8'),
        mimeType: 'image/svg+xml',
        svgContent,
        version: 1,
        status: 'active',
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
      };

      await brandAssetRepository.create(asset);

      return {
        asset,
        creditsDeducted: 5,
        creditBalanceRemaining: settlement.remainingBalance,
        modelUsed,
      };
    } catch (err) {
      if (reservation && reservation.status === 'HOLD') {
        await creditService.refundCredits({
          workspaceId,
          reservation,
          reason: `Asset Generation Failure: ${err instanceof Error ? err.message : 'Unknown'}`,
        });
      }
      throw err;
    }
  }

  /**
   * Synthesizes a structured Business Brain from onboarding answers.
   * Phase 5 Core Pipeline
   */
  public async synthesizeBusinessBrain(onboardingData: Record<string, any>): Promise<{
    brain: any;
    modelUsed: string;
  }> {
    const bName = onboardingData.businessName || 'New Venture Workspace';
    const bType = onboardingData.businessType || 'Technology Startup';
    const bStage = onboardingData.businessStage || 'Early Traction';
    const bLoc =
      [onboardingData.city, onboardingData.region, onboardingData.country]
        .filter(Boolean)
        .join(', ') || 'Global';
    const priorities = Array.isArray(onboardingData.primaryPriorities)
      ? onboardingData.primaryPriorities
      : ['Find more customers'];
    const diffs = Array.isArray(onboardingData.differentiators)
      ? onboardingData.differentiators
      : ['Quality & Innovation'];

    const prompt = `You are a Principal Business Architect and Strategic Intelligence Analyst at BrainWise.
Analyze the following business onboarding information and synthesize a comprehensive, structured Business Brain JSON document.

Business Inputs:
- Name: "${bName}"
- Type: "${bType}"
- Stage: "${bStage}"
- Location & Target Markets: "${bLoc}" (Target: "${onboardingData.targetMarket || bLoc}")
- Website / Channels: "${onboardingData.website || 'None provided'}"
- Primary Objectives: ${JSON.stringify(priorities)}
- Objective Details: "${onboardingData.objectiveDetails || ''}"
- Target Audience: "${onboardingData.targetAudienceType || 'B2C'}", B2B: ${Boolean(onboardingData.isB2B)}
- Customer Pain Points: ${JSON.stringify(onboardingData.customerPainPoints || [])}
- Demographics: "${onboardingData.demographics || ''}"
- Offerings Summary: "${onboardingData.offeringsSummary || ''}"
- Products: ${JSON.stringify(onboardingData.products || [])}
- Services: ${JSON.stringify(onboardingData.services || [])}
- Pricing Model: "${onboardingData.pricingModel || 'Fixed Pricing'}"
- Differentiators: ${JSON.stringify(diffs)}
- Adaptive Details: ${JSON.stringify(onboardingData.adaptiveResponses || {})}

Strict Guidelines:
1. Ground the business identity, offerings, and location strictly in the user's provided facts. Never fabricate unverified claims or pricing.
2. Differentiate between facts and strategic interpretations.
3. Formulate realistic customer personas with actionable buying triggers and willingness to pay.
4. Formulate crisp brand personality tokens, brand voice, and clear marketing restrictions.
5. Identify explicit "informationGaps" (areas where the business needs to clarify assumptions).

Return ONLY valid JSON with this exact structure:
{
  "businessName": string,
  "tagline": string,
  "stage": "Idea Stage" | "Pre-Launch" | "Early Traction" | "Growing Business" | "Established",
  "location": string,
  "website": string,
  "foundedYear": string,
  "overviewSummary": string,
  "targetAudience": string,
  "brandPositioning": string,
  "valueProposition": string,
  "businessModel": string,
  "revenueModel": string,
  "productsAndServices": Array<{
    "id": string,
    "name": string,
    "category": string,
    "priceRange": string,
    "description": string,
    "marginEstimate": string
  }>,
  "customerPersonas": Array<{
    "id": string,
    "name": string,
    "segment": string,
    "ageOrFirmographics": string,
    "painPoints": string[],
    "buyingTriggers": string[],
    "willingnessToPay": string
  }>,
  "primaryGoals": string[],
  "brandPersonality": string[],
  "brandVoice": string[],
  "marketingRestrictions": string[],
  "intelligence": {
    "summary": string,
    "strengths": string[],
    "informationGaps": string[],
    "assumptions": string[],
    "confidence": Record<string, number>
  }
}`;

    if (!isTestOrOffline()) {
      try {
        const managed = await withTimeout(
          aiOrchestrator.executeManagedPrompt({
            workspaceId: String(onboardingData.workspaceId || 'ws_onboarding'),
            department: 'BUSINESS_STRATEGY',
            workflow: 'onboarding_brain_synthesis',
            complexity: 'MEDIUM',
            prompt,
            temperature: 0.3,
          })
        );
        const parsed = managed.data;
        if (parsed && parsed.businessName) {
          return { brain: parsed, modelUsed: managed.modelUsed };
        }
      } catch (err) {
        console.warn(
          'Managed AI onboarding synthesis failed, utilizing deterministic intelligence fallback:',
          err
        );
      }
    }

    // High-fidelity deterministic synthesis fallback
    const fallbackProducts =
      onboardingData.products && onboardingData.products.length > 0
        ? onboardingData.products.map((p: any, idx: number) => ({
            id: `prod_${idx + 1}`,
            name: p.name || `Core ${bType} Offering ${idx + 1}`,
            category: bType,
            priceRange: p.price ? `$${p.price}` : 'Premium Tier',
            description:
              p.description ||
              `${bName}'s flagship solution designed for ${onboardingData.targetAudienceType || 'target customers'}.`,
            marginEstimate: '65-75%',
          }))
        : [
            {
              id: 'prod_1',
              name: `${bName} Core Offering`,
              category: bType,
              priceRange: 'Variable',
              description:
                onboardingData.offeringsSummary ||
                `Comprehensive ${bType.toLowerCase()} solutions tailored for modern business requirements.`,
              marginEstimate: '70%',
            },
          ];

    const fallbackPersonas = [
      {
        id: 'pers_1',
        name: onboardingData.isB2B ? 'Growth Decision Maker' : 'Discerning Primary Consumer',
        segment: onboardingData.targetAudienceType || 'Core Segment',
        ageOrFirmographics:
          onboardingData.demographics ||
          (onboardingData.isB2B
            ? 'SMB / Mid-Market Founders & Executives'
            : '25-45 Urban Professionals'),
        painPoints:
          onboardingData.customerPainPoints && onboardingData.customerPainPoints.length > 0
            ? onboardingData.customerPainPoints
            : ['Fragmented alternatives', 'Inconsistent quality', 'Lack of transparent execution'],
        buyingTriggers: [
          'Observed competitive advantage',
          'Proven customer experience',
          'Trust and reliability',
        ],
        willingnessToPay: 'Mid-to-High Tier',
      },
      {
        id: 'pers_2',
        name: 'Efficiency-Driven Early Adopter',
        segment: 'Secondary Segment',
        ageOrFirmographics: 'Forward-looking operators seeking distinct differentiation',
        painPoints: ['Slow turnaround time', 'High friction in vendor communication'],
        buyingTriggers: ['Speed of execution', 'Clear positioning and transparent value'],
        willingnessToPay: 'Value-Focused',
      },
    ];

    const deterministicBrain = {
      businessName: bName,
      tagline: `${bName} — Leading ${bType} in ${bLoc}`,
      stage: bStage,
      location: bLoc,
      website: onboardingData.website || '',
      foundedYear: new Date().getFullYear().toString(),
      overviewSummary: `${bName} is an emerging ${bType.toLowerCase()} headquartered in ${bLoc}, dedicated to solving critical customer pain points through ${diffs.join(' and ')}.`,
      targetAudience: `${onboardingData.targetAudienceType || 'Customers'} seeking ${diffs[0] || 'superior quality'} in ${bLoc}.`,
      brandPositioning: `${bName} combines ${diffs.join(' with ')} to deliver uncompromising performance and measurable impact.`,
      valueProposition: `Empowering clients through ${diffs[0] || 'innovative solutions'} tailored specifically for ${bLoc}.`,
      businessModel: onboardingData.isB2B
        ? 'B2B Retainer / Project Service'
        : 'Direct-to-Consumer / Value-Added Sales',
      revenueModel: onboardingData.pricingModel || 'Value-Based Pricing',
      productsAndServices: fallbackProducts,
      customerPersonas: fallbackPersonas,
      primaryGoals: priorities,
      brandPersonality: ['Authoritative', 'Innovative', 'Disciplined', 'Customer-Obsessed'],
      brandVoice: ['Direct', 'Confident', 'Empathetic', 'Analytical'],
      marketingRestrictions: [
        'Never guarantee unsubstantiated numerical returns',
        'Avoid discount-led promotional messaging',
      ],
      intelligence: {
        summary: `Structured business profile established for ${bName} based on verified ${bType} characteristics in ${bLoc}.`,
        strengths: [
          `Clear differentiation through ${diffs.join(', ')}`,
          `Defined operating territory in ${bLoc}`,
          `Focused initial customer segments`,
        ],
        informationGaps: [
          'Detailed unit economics and gross margin breakdown',
          'Primary digital customer acquisition channel conversion rates',
          'Specific direct competitor pricing benchmark',
        ],
        assumptions: [
          'Target market demonstrates willingness to pay for premium quality',
          'Current distribution infrastructure can sustain early growth trajectory',
        ],
        confidence: {
          identity: 1.0,
          offerings: 0.9,
          positioning: 0.85,
          marketFit: 0.8,
        },
      },
    };

    return { brain: deterministicBrain, modelUsed: 'deterministic-intelligence-engine' };
  }
}

export const aiOrchestrationService = new AiOrchestrationService();
