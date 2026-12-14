/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { aiOrchestrationService } from './services/aiOrchestrationService';
import { marketIntelligenceService } from './services/marketIntelligenceService';
import { growthIntelligenceOrchestrator } from './services/growth/growthIntelligenceOrchestrator';
import { businessProfileRepository } from './repositories/businessProfileRepository';
import { experimentRepository } from './repositories/experimentRepository';
import { creditWalletRepository } from './repositories/creditWalletRepository';
import { creditService } from './services/creditService';
import { researchEngine } from './ai/researchEngine';
import { contextEngine } from './ai/contextEngine';

describe('PHASE 1C — PRODUCTION VERIFICATION SUITE', () => {
  it('1. AI workflows route through canonical AiOrchestrator and preserve ADR-006 credit reservation/refund integrity', async () => {
    db.resetForTesting();
    const wsId = `ws_p1c_cred_${Date.now()}`;
    await creditWalletRepository.initializeWallet(wsId, 50);

    const dossier = await aiOrchestrationService.generateDossier({
      workspaceId: wsId,
      userId: 'usr_p1c',
      ideaSummary: 'Artisanal Bean-to-Bar Chocolate',
      industry: 'Food & Beverage',
      targetMarket: 'Corporate Gifting Buyers',
      geography: 'Hyderabad, India',
    });

    assert.equal(dossier.creditsDeducted, 8);
    assert.equal(dossier.creditBalanceRemaining, 42);

    // Unsupported/offline dossier must NOT fabricate verified numeric TAM
    assert.ok(
      String(dossier.report.tamValue || '').includes('UNCERTAIN'),
      'Offline/unverified dossier must explicitly mark TAM as UNCERTAIN'
    );

    // Verify canonical telemetry was recorded
    const execSnap = await db.collection(`workspaces/${wsId}/aiExecutions`).get();
    assert.ok(execSnap.docs.length >= 1, 'Expected canonical AiExecution telemetry');

    // Verify ADR-006 refund restores exact balance on failure
    const resHold = await creditService.reserveCredits({
      workspaceId: wsId,
      userId: 'usr_p1c',
      featureId: 'FEAT-RES-001',
    });
    await creditService.refundCredits({
      workspaceId: wsId,
      reservation: resHold,
      reason: 'Simulated upstream failure refund verification',
    });
    const walletAfter = await creditWalletRepository.getWallet(wsId);
    assert.equal(walletAfter?.balance, 42);
  });

  it('2. Unsupported market estimates cannot be presented as verified (isVerified=false, confidenceLabel=ESTIMATED/HYPOTHESIS)', () => {
    const wsId = `ws_p1c_mkt_${Date.now()}`;
    const sizing = marketIntelligenceService.generateMarketSizing({
      workspaceId: wsId,
      industry: 'Artisanal Chocolate',
      geography: 'Hyderabad, India',
      targetSegment: 'Premium Gifting Buyers',
      averageAnnualContractValue: 4800,
      currency: 'INR',
    });

    assert.equal(sizing.topDown.tam.isVerified, false);
    assert.equal(sizing.topDown.tam.confidenceLabel, 'ESTIMATED');
    assert.equal(sizing.bottomUp.tam.isVerified, false);
    assert.equal(sizing.bottomUp.som.confidenceLabel, 'HYPOTHESIS');
    assert.ok(
      sizing.topDown.tam.sourceReferences.every((s) => !String(s.url || '').includes('nasscom.in')),
      'Must not emit fabricated static NASSCOM URLs'
    );

    // City-level sizing must be smaller than national sizing (no single hardcoded ₹25,000 Cr)
    const nationalSizing = marketIntelligenceService.generateMarketSizing({
      workspaceId: wsId,
      industry: 'Artisanal Chocolate',
      geography: 'India',
      targetSegment: 'Premium Gifting Buyers',
      averageAnnualContractValue: 4800,
      currency: 'INR',
    });
    assert.ok(sizing.topDown.tam.valueNumeric < nationalSizing.topDown.tam.valueNumeric);
  });

  it('3. Industry-specific recommendations are genuinely different for a Hyderabad chocolate shop vs a B2B SaaS platform', async () => {
    db.resetForTesting();
    const wsChoc = `ws_p1c_choc_${Date.now()}`;
    const wsSaas = `ws_p1c_saas_${Date.now()}`;
    const now = new Date().toISOString();

    await businessProfileRepository.saveProfile({
      workspaceId: wsChoc,
      businessName: 'Nizam Cacao',
      tagline: 'Small-batch Hyderabad craft chocolate',
      stage: 'Early Traction',
      location: 'Hyderabad, India',
      industry: 'Food & Beverage / Artisanal Chocolate',
      website: 'https://nizamcacao.in',
      foundedYear: '2025',
      overviewSummary: 'Craft chocolate maker in Jubilee Hills, Hyderabad',
      targetAudience: 'Corporate gifting & specialty food buyers',
      brandPositioning: 'Single-origin Telangana cacao',
      valueProposition: 'Zero palm oil, bean-to-bar craft',
      businessModel: 'D2C & Local Retail',
      revenueModel: 'Direct Gift Box Sales',
      primaryGoals: ['Reach 200 monthly gift box orders'],
      resourcesAndConstraints: { monthlyMarketingBudget: 5000 } as any,
      provenance: {},
      strategicMemory: {
        usedAngles: [],
        fatiguedThemes: [],
        explicitExclusions: [],
        lastUpdated: now,
      },
      approvalStatus: 'APPROVED',
      lastUpdated: now,
      version: 1,
    });

    await experimentRepository.create({
      experimentId: 'exp_choc_whatsapp',
      workspaceId: wsChoc,
      title: 'Diwali Corporate WhatsApp Catalog',
      hypothesis: 'Direct WhatsApp catalog outreach converts local HR teams',
      channel: 'WhatsApp Broadcast',
      outcome: 'SUCCESS',
      status: 'completed',
      createdAt: now,
      updatedAt: now,
    } as any);

    await businessProfileRepository.saveProfile({
      workspaceId: wsSaas,
      businessName: 'LedgerPulse AI',
      tagline: 'Automated GST reconciliation for CA firms',
      stage: 'Growing Business',
      location: 'Bengaluru, India',
      industry: 'B2B SaaS / FinTech',
      website: 'https://ledgerpulse.io',
      foundedYear: '2024',
      overviewSummary: 'Cloud GST reconciliation SaaS',
      targetAudience: 'Chartered Accountant firms & SMB CFOs',
      brandPositioning: 'Zero-error automated GST matching',
      valueProposition: 'Saves 12 hours/week per CA team',
      businessModel: 'B2B SaaS Subscription',
      revenueModel: 'Annual SaaS ARR',
      primaryGoals: ['Add 50 paying CA firms'],
      resourcesAndConstraints: { monthlyMarketingBudget: 50000 } as any,
      provenance: {},
      strategicMemory: {
        usedAngles: [],
        fatiguedThemes: [],
        explicitExclusions: [],
        lastUpdated: now,
      },
      approvalStatus: 'APPROVED',
      lastUpdated: now,
      version: 1,
    });

    const chocOverview = await growthIntelligenceOrchestrator.orchestrateGrowthIntelligence({
      workspaceId: wsChoc,
    });
    const saasOverview = await growthIntelligenceOrchestrator.orchestrateGrowthIntelligence({
      workspaceId: wsSaas,
    });

    const chocTitles = chocOverview.recommendations.map((r) => r.whatToDo).join(' | ');
    const saasTitles = saasOverview.recommendations.map((r) => r.whatToDo).join(' | ');

    assert.notEqual(
      chocTitles,
      saasTitles,
      'Recommendations must differ by industry, location, and history'
    );
    assert.ok(
      /Hyderabad|Tasting|WhatsApp|Nizam Cacao/i.test(chocTitles),
      `Expected chocolate/Hyderabad context in: ${chocTitles}`
    );
    assert.ok(
      !/Evidence Badges to Pricing Cards/i.test(chocTitles),
      'Must not emit hardcoded SaaS pricing-card template'
    );
    assert.ok(
      chocOverview.recommendations.every((r) =>
        ['VERIFIED', 'ESTIMATED', 'HYPOTHESIS', 'UNCERTAIN'].includes(r.confidenceLabel)
      )
    );
    assert.ok(
      saasOverview.recommendations.every((r) =>
        ['VERIFIED', 'ESTIMATED', 'HYPOTHESIS', 'UNCERTAIN'].includes(r.confidenceLabel)
      )
    );
  });

  it('4. Context isolation, historical retrieval, and source provenance hold under multi-tenant checks', async () => {
    db.resetForTesting();
    const ws1 = `ws_p1c_1_${Date.now()}`;
    const ws2 = `ws_p1c_2_${Date.now()}`;
    const now = new Date().toISOString();

    await experimentRepository.create({
      experimentId: 'exp_ws1_only',
      workspaceId: ws1,
      title: 'Workspace 1 Exclusive Launch',
      hypothesis: 'Test hypothesis 1',
      status: 'completed',
      createdAt: now,
      updatedAt: now,
    } as any);

    const ctx2 = await contextEngine.retrieveContext({
      workspaceId: ws2,
      department: 'BUSINESS_STRATEGY',
      workflow: 'growth_plan',
      userPrompt: 'Workspace 1 Exclusive Launch',
    });
    const mem2 = (ctx2.relevantFields.historicalMemory as any[]) || [];
    assert.ok(
      !mem2.some((m) => m.id === 'exp_ws1_only'),
      'Workspace 2 must not retrieve Workspace 1 experiments'
    );

    const res = await researchEngine.conductResearch({
      workspaceId: ws1,
      requestId: 'req_p1c_prov',
      query: 'Indian craft chocolate market',
      intent: 'market_overview',
      allowMockInTest: false,
    });
    assert.ok(Array.isArray(res.sources));
    assert.ok(Array.isArray(res.aiHypotheses) || res.status !== undefined);
  });
});
