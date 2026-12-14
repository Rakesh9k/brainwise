/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { learningEngineService } from './services/learningEngineService';
import { experimentRepository } from './repositories/experimentRepository';

describe('PHASE 4 LEARNING ENGINE — EXPERIMENT-DRIVEN CHANNEL & BUDGET SELECTION', () => {
  it('1. New business with zero experiments reports HYPOTHESIS and caps validation test budget (no hardcoded Instagram)', async () => {
    db.resetForTesting();
    const wsId = `ws_lrn_empty_${Date.now()}`;

    const rec = await learningEngineService.generateStrategyRecommendation(wsId, {
      objective: 'Acquire 20 B2B SaaS pilot customers',
      targetAudience: 'CTOs at Series A startups',
      product: 'CloudCost Guard',
      budget: 10000,
    });

    assert.equal((rec.withLearning as any).evidenceStatus, 'HYPOTHESIS');
    assert.equal((rec.withLearning as any).insufficientData, true);
    assert.equal(rec.withLearning.primaryChannel, 'LinkedIn');
    const totalAllocated = Object.values(rec.withLearning.budgetAllocation).reduce(
      (a, b) => a + b,
      0
    );
    assert.equal(totalAllocated, 10000);
    assert.ok(rec.withLearning.rationale.includes('Insufficient historical experiment data'));
  });

  it('2. Reads experimentRepository outcomes, bans failed Meta Ads, and dynamically shifts budget to winning LinkedIn channel', async () => {
    db.resetForTesting();
    const wsId = `ws_lrn_exp_${Date.now()}`;

    await experimentRepository.create({
      experimentId: 'exp_b2b_li_1',
      workspaceId: wsId,
      title: 'LinkedIn Outbound CTO Audit',
      hypothesis: 'Direct CTO outreach converts under $250 CPA',
      channel: 'LinkedIn',
      status: 'completed',
      budget: 5000,
      cost: 4000,
      conversions: 20,
      results: { clicks: 250, conversions: 20, revenue: 30000 },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);

    await experimentRepository.create({
      experimentId: 'exp_b2b_meta_1',
      workspaceId: wsId,
      title: 'Meta Broad Ads Test',
      hypothesis: 'Broad Meta ads convert SaaS buyers',
      channel: 'Meta Ads',
      status: 'failed',
      budget: 6000,
      cost: 6000,
      conversions: 1,
      results: { clicks: 140, conversions: 1, revenue: 500 },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);

    const patterns = await learningEngineService.analyzePatterns(wsId);
    assert.ok(patterns.length >= 2);

    const rec = await learningEngineService.generateStrategyRecommendation(wsId, {
      objective: 'Scale B2B pipeline',
      targetAudience: 'Engineering Leaders',
      product: 'CloudCost Guard',
      budget: 20000,
    });

    assert.equal(rec.withLearning.primaryChannel, 'LinkedIn');
    assert.equal((rec.withLearning as any).evidenceStatus, 'LIKELY');
    assert.equal(rec.withLearning.budgetAllocation['LinkedIn'], 12000);
    assert.ok(
      rec.withLearning.tacticsToAvoid.some((t) => t.includes('Meta Ads')),
      'Expected failed Meta Ads channel in tacticsToAvoid'
    );
    const totalAllocated = Object.values(rec.withLearning.budgetAllocation).reduce(
      (a, b) => a + b,
      0
    );
    assert.equal(totalAllocated, 20000);
  });

  it('3. Conflicting outcomes on the same channel do not get promoted to VERIFIED primary channel', async () => {
    db.resetForTesting();
    const wsId = `ws_lrn_conflict_${Date.now()}`;

    await experimentRepository.create({
      experimentId: 'exp_yt_win',
      workspaceId: wsId,
      title: 'YouTube Demo A',
      hypothesis: 'Demo video drives signups',
      channel: 'YouTube',
      status: 'completed',
      results: { clicks: 120, conversions: 12, revenue: 6000 },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);

    await experimentRepository.create({
      experimentId: 'exp_yt_loss',
      workspaceId: wsId,
      title: 'YouTube Demo B',
      hypothesis: 'Demo video drives signups',
      channel: 'YouTube',
      status: 'failed',
      results: { clicks: 110, conversions: 0, revenue: 0 },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);

    await learningEngineService.analyzePatterns(wsId);
    const rec = await learningEngineService.generateStrategyRecommendation(wsId, {
      objective: 'Grow D2C sales',
      targetAudience: 'Home coffee brewers',
      product: 'Pour-Over Kit',
      budget: 8000,
    });

    assert.notEqual((rec.withLearning as any).evidenceStatus, 'VERIFIED');
  });
});
