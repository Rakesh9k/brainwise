/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { workflowRegistry } from './ai/workflowRegistry';
import { researchEngine } from './ai/researchEngine';
import { researchBenchmarkRunner } from './ai/researchBenchmarkRunner';

describe('PHASE 4 — RESEARCH WORKFLOW INTELLIGENCE & 10-SCENARIO BENCHMARK SUITE', () => {
  it('1. Registers specialized workflows across all 6 intelligence domains with methodology, costLimits & benchmarks', () => {
    const expected = [
      ['MARKET_INTELLIGENCE', 'market_overview'],
      ['COMPETITOR_INTELLIGENCE', 'competitor_discovery'],
      ['CUSTOMER_INTELLIGENCE', 'customer_segmentation'],
      ['FINANCIAL_INTELLIGENCE', 'unit_economics_model'],
      ['OPPORTUNITY_INTELLIGENCE', 'opportunity_discovery'],
      ['GROWTH_INTELLIGENCE', 'experiment_prioritization'],
    ] as const;

    for (const [dept, wfName] of expected) {
      const wf = workflowRegistry.get(dept, wfName);
      assert.ok(wf, `Missing workflow ${dept}:${wfName}`);
      assert.ok(wf.creditCost > 0);
    }

    const fin = workflowRegistry.get('FINANCIAL_INTELLIGENCE', 'unit_economics_model')!;
    assert.ok(fin.methodology);
    assert.ok(fin.validationRules?.includes('truth_check_price_grounding'));
    assert.ok(fin.qualityBenchmarks?.minTruthScore === 85);
  });

  it('2. ResearchEngine executes adaptive multi-stage follow-up when Stage 1 yields sparse coverage', async () => {
    db.resetForTesting();
    const dossier = await researchEngine.conductDeepResearch({
      workspaceId: `ws_p4_adapt_${Date.now()}`,
      query: 'B2B SaaS compliance automation',
      category: 'industry',
      depthTier: 'DEEP_INTELLIGENCE',
      geography: 'India',
      allowMockInTest: true,
    });

    assert.ok(
      dossier.subQueriesExecuted.length >= 5,
      `Expected Stage 2 follow-up query, got ${dossier.subQueriesExecuted.length}`
    );
    assert.ok(dossier.sources.length >= 2);
  });

  it('3. Executes the 10-Scenario Research Quality Benchmark Suite with 100% pass rate', async () => {
    db.resetForTesting();
    const summary = await researchBenchmarkRunner.runTenScenarioBenchmark(
      `ws_p4_bench_${Date.now()}`
    );

    assert.equal(summary.totalScenarios, 10);
    assert.equal(
      summary.passedScenarios,
      10,
      `Failed scenarios: ${JSON.stringify(summary.results.filter((r) => !r.passed))}`
    );
    assert.ok(summary.avgAccuracyScore >= 85);
    assert.ok(summary.avgProvenanceScore >= 85);
    assert.ok(summary.avgCompletenessScore >= 85);
  });
});
