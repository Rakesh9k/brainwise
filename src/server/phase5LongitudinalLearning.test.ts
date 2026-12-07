/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { automationScheduler } from './automation/automationScheduler';
import { learningEngineService } from './services/learningEngineService';
import { businessBrainService } from './services/businessBrainService';
import { knowledgeGraphService } from './services/knowledgeGraphService';
import type { StructuredGrowthExperiment } from './services/growth/growthTypes';

describe('PHASE 5 — LONGITUDINAL LEARNING & SCALABLE SCHEDULER VERIFICATION SUITE', () => {
  it('1. AutomationScheduler.tick() queries collectionGroup(automations) with atomic lock & idempotency', async () => {
    db.resetForTesting();
    const wsId = `ws_p5_sched_${Date.now()}`;
    const autoId = 'auto_weekly_watch';
    const pastIso = new Date(Date.now() - 60_000).toISOString();

    await db.doc(`workspaces/${wsId}/automations/${autoId}`).set({
      automationId: autoId,
      workspaceId: wsId,
      name: 'Weekly Market Watch',
      triggerType: 'schedule',
      schedule: { frequency: 'weekly' },
      status: 'active',
      nextRunAt: pastIso,
      actionType: 'PROACTIVE_ALERT',
      createdAt: pastIso,
      updatedAt: pastIso,
    });

    const firstCount = await automationScheduler.tick(new Date());
    assert.equal(firstCount, 1);

    // Immediate second tick must not double-fire due to atomic nextRunAt update
    const secondCount = await automationScheduler.tick(new Date());
    assert.equal(secondCount, 0);
  });

  it('2. Distinguishes CAUSAL_CONTROLLED_TEST vs OBSERVED_CORRELATION and preserves human confirmation', async () => {
    db.resetForTesting();
    const wsId = `ws_p5_attr_${Date.now()}`;

    const observed = await learningEngineService.recordOutcomeEvent({
      workspaceId: wsId,
      sourceType: 'CAMPAIGN',
      sourceId: 'camp_01',
      channel: 'Instagram',
      metricName: 'Signups',
      actualValue: 45,
      attributionType: 'OBSERVED_CORRELATION',
      summary: 'Traffic spike coincided with Instagram post.',
    });
    assert.equal(observed.requiresHumanConfirmation, true);
    assert.equal(observed.confirmationStatus, 'PENDING_CONFIRMATION');

    const causal = await learningEngineService.recordOutcomeEvent({
      workspaceId: wsId,
      sourceType: 'EXPERIMENT',
      sourceId: 'exp_01',
      channel: 'LinkedIn',
      metricName: 'Demo Conversion %',
      expectedValue: 3.0,
      actualValue: 4.5,
      attributionType: 'CAUSAL_CONTROLLED_TEST',
      summary: 'Controlled holdout test confirmed 4.5% conversion.',
    });
    assert.equal(causal.requiresHumanConfirmation, false);
    assert.equal(causal.confirmationStatus, 'CONFIRMED');
  });

  it('3. Ingests experiment outcome into Business Brain, Knowledge Graph, and Channel/Segment performance', async () => {
    db.resetForTesting();
    const wsId = `ws_p5_exp_${Date.now()}`;

    const exp: StructuredGrowthExperiment = {
      experimentId: 'exp_li_cohort_1',
      workspaceId: wsId,
      title: 'LinkedIn Founder Outbound',
      hypothesis: 'Founder-led case studies convert > 3%',
      channel: 'LinkedIn',
      status: 'RUNNING',
      budgetCap: 5000,
      currentExpenditure: 3200,
      primaryMetric: { metricName: 'Demo Rate', targetValue: 3.0, unit: '%' },
      killSwitch: {
        metricName: 'Demo Rate',
        comparison: 'LESS_THAN',
        stopThresholdValue: 1.0,
        minSampleSize: 100,
        currentSampleSize: 220,
        currentExpenditure: 3200,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any;

    const res = await learningEngineService.ingestExperimentOutcome({
      workspaceId: wsId,
      channel: 'LinkedIn',
      segment: 'B2B SaaS Founders',
      experiment: exp,
      actualPrimaryMetricValue: 4.4,
      actualSampleSize: 220,
      actualExpenditure: 3200,
      executionCompletedSuccessfully: true,
      measurementValid: true,
      notes: 'Clean UTM tracking across 220 clicks.',
      userId: 'founder_1',
    });

    assert.equal(res.evaluation.evaluation, 'HYPOTHESIS_SUPPORTED');
    assert.equal(res.brainFactUpdated, true);

    const facts = await businessBrainService.listFacts(wsId, { currentOnly: true });
    assert.equal(facts.current.length, 1);
    assert.equal(facts.current[0].status, 'VERIFIED');

    const edges = await knowledgeGraphService.getRelationships(wsId, 'exp_li_cohort_1');
    assert.ok(edges.length >= 1);

    const perf = await learningEngineService.getChannelAndSegmentPerformance(wsId);
    assert.equal(perf.channels[0].channel, 'LinkedIn');
    assert.equal(perf.channels[0].causalWins, 1);
    assert.equal(perf.segments[0].segment, 'B2B SaaS Founders');
  });

  it('4. Blocks Business Brain promotion when measurementValid is false', async () => {
    db.resetForTesting();
    const wsId = `ws_p5_invalid_${Date.now()}`;

    const exp: StructuredGrowthExperiment = {
      experimentId: 'exp_bad_track',
      workspaceId: wsId,
      title: 'Meta Carousel Test',
      hypothesis: 'Carousel lowers CPA',
      channel: 'Meta',
      status: 'RUNNING',
      budgetCap: 2000,
      currentExpenditure: 1000,
      primaryMetric: { metricName: 'Signups', targetValue: 20, unit: 'users' },
      killSwitch: {
        metricName: 'CPA',
        comparison: 'GREATER_THAN',
        stopThresholdValue: 500,
        minSampleSize: 50,
        currentSampleSize: 60,
        currentExpenditure: 1000,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any;

    const res = await learningEngineService.ingestExperimentOutcome({
      workspaceId: wsId,
      channel: 'Meta',
      experiment: exp,
      actualPrimaryMetricValue: 35,
      actualSampleSize: 60,
      actualExpenditure: 1000,
      executionCompletedSuccessfully: true,
      measurementValid: false,
      notes: 'Pixel double-counted events.',
    });

    assert.equal(res.evaluation.evaluation, 'MEASUREMENT_FAILURE');
    assert.equal(res.brainFactUpdated, false);
    const facts = await businessBrainService.listFacts(wsId, { currentOnly: true });
    assert.equal(facts.current.length, 0);
  });
});
