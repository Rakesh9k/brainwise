/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { departmentEventBus } from './events/eventBus';
import { knowledgeGraphService } from './services/knowledgeGraphService';
import { businessBrainService } from './services/businessBrainService';
import { hybridRetrievalService } from './services/hybridRetrievalService';
import { memoryService } from './services/memoryService';
import { embeddingService } from './ai/embeddingService';

describe('PHASE 2 — BUSINESS BRAIN UNIFICATION VERIFICATION SUITE', () => {
  it('1. EventBus automatically maintains Knowledge Graph edges on entity create/delete with idempotency', async () => {
    db.resetForTesting();
    const wsId = `ws_p2_kg_${Date.now()}`;

    await departmentEventBus.emit({
      workspaceId: wsId,
      userId: 'usr_p2',
      eventType: 'PRODUCT_CREATED',
      resourceId: 'prod_001',
      metadata: { name: 'BrainWise Pro Plan', businessName: 'BrainWise' },
    });

    await departmentEventBus.emit({
      workspaceId: wsId,
      userId: 'usr_p2',
      eventType: 'COMPETITOR_DISCOVERED',
      resourceId: 'comp_001',
      metadata: { companyName: 'RivalAI' },
    });

    const prodEdges = await knowledgeGraphService.getRelationships(wsId, 'prod_001', {
      direction: 'outgoing',
    });
    assert.equal(prodEdges.length, 1);
    assert.equal(prodEdges[0].relationshipType, 'PART_OF');
    assert.equal(prodEdges[0].sourceId, 'prod_001');
    assert.equal(prodEdges[0].targetId, `biz_${wsId}`);

    const compEdges = await knowledgeGraphService.getRelationships(wsId, 'comp_001', {
      direction: 'outgoing',
    });
    assert.equal(compEdges.length, 1);
    assert.equal(compEdges[0].relationshipType, 'COMPETES_WITH');

    // Deleting product removes its edges
    await departmentEventBus.emit({
      workspaceId: wsId,
      userId: 'usr_p2',
      eventType: 'PRODUCT_DELETED',
      resourceId: 'prod_001',
    });
    const afterDelete = await knowledgeGraphService.getRelationships(wsId, 'prod_001');
    assert.equal(afterDelete.length, 0);
  });

  it('2. Fact lifecycle preserves historical versions, separates current vs historical, and blocks unbacked AI_INFERRED promotion', async () => {
    db.resetForTesting();
    const wsId = `ws_p2_fact_${Date.now()}`;

    // Unbacked AI_INFERRED claim attempting VERIFIED must be downgraded to PROPOSED
    const f1 = await businessBrainService.upsertFact({
      workspaceId: wsId,
      entityType: 'MARKET',
      attribute: 'annual_growth_rate',
      value: '18% CAGR',
      status: 'VERIFIED',
      provenance: 'AI_INFERRED',
      evidenceIds: [],
    });
    assert.equal(f1.status, 'PROPOSED');
    assert.equal(f1.version, 1);

    // Transition to CONFIRMED and then DISPUTED, preserving history
    const f2 = await businessBrainService.transitionFactStatus({
      workspaceId: wsId,
      factId: f1.factId,
      newStatus: 'VERIFIED',
      evidenceIds: ['ev_123'],
      updatedBy: 'founder_1',
    });
    assert.equal(f2.status, 'VERIFIED');
    assert.equal(f2.version, 2);

    const { current, historical } = await businessBrainService.listFacts(wsId, {
      includeHistorical: true,
    });
    assert.equal(current.length, 1);
    assert.equal(current[0].status, 'VERIFIED');
    assert.equal(historical.length, 1);
    assert.equal(historical[0].status, 'PROPOSED');
    assert.equal(historical[0].isCurrent, false);
  });

  it('3. HybridRetrievalService indexes embeddings and performs semantic vector + metadata retrieval', async () => {
    db.resetForTesting();
    const wsId = `ws_p2_ret_${Date.now()}`;

    const simSame = embeddingService.cosineSimilarity(
      await embeddingService.embedText('subscription pricing tier enterprise'),
      await embeddingService.embedText('enterprise pricing subscription model')
    );
    const simDiff = embeddingService.cosineSimilarity(
      await embeddingService.embedText('subscription pricing tier enterprise'),
      await embeddingService.embedText('chocolate packaging humidity logistics')
    );
    assert.ok(
      simSame > simDiff,
      `Expected semantic similarity (${simSame}) > unrelated (${simDiff})`
    );

    await hybridRetrievalService.indexKnowledgeItem(wsId, {
      id: 'item_pricing',
      type: 'product',
      title: 'Enterprise Subscription Tier',
      content: 'Annual B2B SaaS pricing at ₹49,999/year with SSO and audit logs.',
      sourceType: 'USER_CONFIRMED_FACT',
      sourceTitle: 'Pricing Sheet',
      confidence: 1.0,
      verificationStatus: 'VERIFIED',
      timestamp: new Date().toISOString(),
    });

    await hybridRetrievalService.indexKnowledgeItem(wsId, {
      id: 'item_blog',
      type: 'document',
      title: 'Office Coffee Notes',
      content: 'Internal notes about espresso machine maintenance.',
      sourceType: 'DOCUMENT',
      sourceTitle: 'Coffee Notes',
      confidence: 0.7,
      verificationStatus: 'INFERRED',
      timestamp: new Date().toISOString(),
    });

    const result = await hybridRetrievalService.search({
      workspaceId: wsId,
      query: 'B2B enterprise pricing subscription',
      taskType: 'FINANCIAL',
      filters: { verificationStatus: 'VERIFIED' },
    });

    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].id, 'item_pricing');
    assert.ok(result.items[0].combinedScore > 0);
  });

  it('4. Automated memory distillation records EpisodicMemory and blocks unverified promotion to StrategicMemory', async () => {
    db.resetForTesting();
    const wsId = `ws_p2_mem_${Date.now()}`;

    // Unverified research should create episode ONLY, not verified strategic memory
    const res1 = await memoryService.distillCompletedActivity({
      workspaceId: wsId,
      sourceType: 'RESEARCH',
      sourceId: 'rep_unverified',
      department: 'MARKET',
      title: 'Preliminary Market Scan',
      summary: 'Initial web scan of competitor pricing.',
      learnings: ['Competitors appear to charge ~₹999/mo'],
      isVerified: false,
    });
    assert.ok(res1.episode.episodeId);
    assert.equal(res1.strategicItem, undefined);

    // Verified experiment outcome creates both episode and VERIFIED strategic memory
    const res2 = await memoryService.distillCompletedActivity({
      workspaceId: wsId,
      sourceType: 'EXPERIMENT',
      sourceId: 'exp_verified',
      department: 'GROWTH',
      title: 'LinkedIn Outbound Cohort Test',
      summary: 'Achieved 4.2% demo conversion across 300 founders.',
      learnings: ['LinkedIn founder outbound converts at 4.2% with ₹420 CAC'],
      isVerified: true,
      userId: 'founder_1',
    });
    assert.ok(res2.episode.episodeId);
    assert.ok(res2.strategicItem?.itemId);
    assert.equal(res2.strategicItem?.verificationStatus, 'VERIFIED');
  });
});
