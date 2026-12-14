/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { aiOrchestrator } from './ai/orchestrator';
import { promptRegistry } from './ai/promptRegistry';
import { contextEngine } from './ai/contextEngine';
import { hybridRetrievalService } from './services/hybridRetrievalService';
import { askYourBusinessRetrievalService } from './services/askYourBusinessRetrievalService';
import { experimentRepository } from './repositories/experimentRepository';
import { decisionRepository } from './repositories/decisionRepository';
import { businessProfileRepository } from './repositories/businessProfileRepository';

describe('PHASE 1A — CANONICAL ORCHESTRATOR & HYBRID HISTORICAL RETRIEVAL', () => {
  it('1. PromptRegistry registers all migrated workflows (ask_business, strategist_chat, brand_identity_chat, weekly_growth_plan, market_watch_scan, growth_recommendations)', () => {
    const workflows: Array<[any, string, string]> = [
      ['BUSINESS_STRATEGY', 'ask_business', 'business_strategy.ask_business.v1'],
      ['BUSINESS_STRATEGY', 'strategist_chat', 'business_strategy.strategist_chat.v1'],
      ['BRAND_STUDIO', 'brand_identity_chat', 'brand_studio.brand_identity_chat.v1'],
      [
        'MARKETING_INTELLIGENCE',
        'weekly_growth_plan',
        'marketing_intelligence.weekly_growth_plan.v1',
      ],
      ['MARKET_INTELLIGENCE', 'market_watch_scan', 'market_intelligence.market_watch_scan.v1'],
      [
        'BUSINESS_STRATEGY',
        'growth_recommendations',
        'business_strategy.growth_recommendations.v1',
      ],
    ];

    for (const [dept, wf, expectedId] of workflows) {
      const def = promptRegistry.getActivePrompt(dept, wf);
      assert.equal(def.promptId, expectedId);
      assert.equal(def.isActive, true);
    }
  });

  it('2. AiOrchestrator.executeManagedPrompt supports responseFormat="text" and records centralized telemetry', async () => {
    db.resetForTesting();
    const wsId = `ws_p1a_text_${Date.now()}`;

    const res = await aiOrchestrator.executeManagedPrompt({
      workspaceId: wsId,
      userId: 'usr_p1a',
      department: 'BUSINESS_STRATEGY',
      workflow: 'strategist_chat',
      complexity: 'MEDIUM',
      prompt: 'Summarize our best performing acquisition channel.',
      responseFormat: 'text',
    });

    assert.ok(res.executionId.startsWith('exe_mgr_'));
    assert.ok(res.rawText.length > 0);
    assert.equal(res.promptVersion, '1.0.0');

    const execSnap = await db.collection(`workspaces/${wsId}/aiExecutions`).get();
    assert.equal(execSnap.docs.length, 1);
    assert.equal(execSnap.docs[0].data()?.status, 'FALLBACK');
  });

  it('3. HybridRetrievalService & ContextEngine retrieve historical experiments & strategic decisions with strict tenant isolation', async () => {
    db.resetForTesting();
    const wsA = `ws_p1a_a_${Date.now()}`;
    const wsB = `ws_p1a_b_${Date.now()}`;
    const now = new Date().toISOString();

    await businessProfileRepository.saveProfile({
      workspaceId: wsA,
      businessName: 'Deccan Cacao Co',
      tagline: 'Single-origin Indian craft chocolate',
      stage: 'Early Traction',
      location: 'Hyderabad, India',
      industry: 'Food & Beverage',
      website: 'https://deccancacao.in',
      foundedYear: '2025',
      overviewSummary: 'Artisanal bean-to-bar chocolate maker in Hyderabad',
      targetAudience: 'Urban gifting buyers in Hyderabad',
      brandPositioning: 'Single-origin Telangana & Andhra cacao',
      valueProposition: 'Bean-to-bar craft without palm oil',
      businessModel: 'D2C + Boutique Retail',
      revenueModel: 'Direct Pack Sales',
      primaryGoals: ['Grow corporate gifting revenue'],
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
      experimentId: 'exp_hyderabad_tasting',
      workspaceId: wsA,
      title: 'Hyderabad Corporate Gifting Tasting Pop-up',
      hypothesis: 'In-office chocolate tastings convert 25% of HR leads',
      status: 'completed',
      createdAt: now,
      updatedAt: now,
    } as any);

    await decisionRepository.recordDecision({
      decisionId: 'dec_no_paid_ads',
      workspaceId: wsA,
      title: 'Pause Meta Paid Ads for Q1',
      rationale: 'CAC exceeded ₹1,200 on cold traffic; focus on corporate gifting pop-ups',
      responsibleDepartment: 'Marketing',
      decisionDate: now,
      userApproval: { status: 'approved', approvedBy: 'founder', approvedAt: now },
      outcomeSummary: 'Saved ₹25,000/mo in ad spend',
      createdAt: now,
      updatedAt: now,
    } as any);

    // Unrelated workspace B data must never leak into workspace A
    await experimentRepository.create({
      experimentId: 'exp_secret_b',
      workspaceId: wsB,
      title: 'Secret Workspace B SaaS Experiment',
      hypothesis: 'Confidential B2B SaaS test',
      status: 'completed',
      createdAt: now,
      updatedAt: now,
    } as any);

    const hybridA = await hybridRetrievalService.search({
      workspaceId: wsA,
      query: 'corporate gifting chocolate tasting Meta ads decision',
      maxResults: 8,
    });

    const idsA = hybridA.items.map((i) => i.id);
    assert.ok(idsA.includes('exp_hyderabad_tasting'), 'Should retrieve past experiment');
    assert.ok(idsA.includes('dec_no_paid_ads'), 'Should retrieve past strategic decision');
    assert.ok(!idsA.includes('exp_secret_b'), 'Must strictly isolate workspace B data');

    const ctxA = await contextEngine.retrieveContext({
      workspaceId: wsA,
      department: 'BUSINESS_STRATEGY',
      workflow: 'growth_plan',
      userPrompt: 'corporate gifting tasting pop-up',
    });
    assert.ok(Array.isArray(ctxA.relevantFields.historicalMemory));
    assert.ok((ctxA.relevantFields.historicalMemory as any[]).length >= 1);

    const askCtxA = await askYourBusinessRetrievalService.retrieveContext(
      wsA,
      'What happened with our corporate gifting tasting experiment and Meta ads decision?'
    );
    const evidenceIds = askCtxA.evidence.map((e) => e.sourceId);
    assert.ok(evidenceIds.includes('exp_hyderabad_tasting'));
    assert.ok(evidenceIds.includes('dec_no_paid_ads'));
    assert.ok(!evidenceIds.includes('exp_secret_b'));
  });
});
