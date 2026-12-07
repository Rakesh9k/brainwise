/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { workspacePrivacyService } from './services/workspacePrivacyService';
import { businessBrainService } from './services/businessBrainService';
import { hybridRetrievalService } from './services/hybridRetrievalService';
import { evidenceEngineService } from './services/evidenceEngineService';
import { learningEngineService } from './services/learningEngineService';

describe('PHASE 7 — SECURITY, PRIVACY & DPDPA/GDPR GOVERNANCE SUITE', () => {
  it('1. Manages consent records and defaults cross-customer learning to false', async () => {
    db.resetForTesting();
    const wsId = `ws_p7_cons_${Date.now()}`;

    assert.equal(await workspacePrivacyService.hasCrossCustomerLearningConsent(wsId), false);

    await workspacePrivacyService.recordConsent({
      workspaceId: wsId,
      userId: 'founder_1',
      purpose: 'CROSS_CUSTOMER_ANONYMIZED_BENCHMARKING',
      granted: true,
    });
    assert.equal(await workspacePrivacyService.hasCrossCustomerLearningConsent(wsId), true);

    await workspacePrivacyService.recordConsent({
      workspaceId: wsId,
      userId: 'founder_1',
      purpose: 'CROSS_CUSTOMER_ANONYMIZED_BENCHMARKING',
      granted: false,
    });
    assert.equal(await workspacePrivacyService.hasCrossCustomerLearningConsent(wsId), false);

    const audits = await workspacePrivacyService.listDataAccessAudits(wsId);
    assert.equal(audits.length, 2);
  });

  it('2. Exports full workspace intelligence data and records audit log', async () => {
    db.resetForTesting();
    const wsId = `ws_p7_exp_${Date.now()}`;

    await businessBrainService.upsertFact({
      workspaceId: wsId,
      entityType: 'PRODUCT',
      attribute: 'price',
      value: '₹999/mo',
      status: 'CONFIRMED',
      provenance: 'USER_CONFIRMED',
    });

    await evidenceEngineService.ingestFinding({
      workspaceId: wsId,
      topic: 'Market Size',
      sourceTitle: 'Gov Report',
      sourceUrl: 'https://gov.in/report',
      sourceType: 'GOVERNMENT_PUBLICATION',
      extractedEvidence: 'Market size ₹100 Cr',
      quoteOrSummary: '₹100 Cr',
      relatedDepartment: 'MARKET',
    });

    const exported = await workspacePrivacyService.exportWorkspaceData(wsId, 'founder_1');
    assert.equal(exported.workspaceId, wsId);
    assert.equal(exported.facts.current.length, 1);
    assert.equal(exported.evidenceFindings.length, 1);

    const audits = await workspacePrivacyService.listDataAccessAudits(wsId);
    assert.ok(audits.some((a) => a.action === 'WORKSPACE_DATA_EXPORTED'));
  });

  it('3. Executes cascading erasure across facts, embeddings, evidence, and outcomes', async () => {
    db.resetForTesting();
    const wsA = `ws_p7_del_a_${Date.now()}`;
    const wsB = `ws_p7_del_b_${Date.now()}`;

    await businessBrainService.upsertFact({
      workspaceId: wsA,
      entityType: 'MARKET',
      attribute: 'tam',
      value: '₹500 Cr',
      status: 'CONFIRMED',
      provenance: 'USER_CONFIRMED',
    });
    await hybridRetrievalService.indexKnowledgeItem(wsA, {
      id: 'emb_a_1',
      type: 'product',
      title: 'Secret Product A',
      content: 'Proprietary pricing roadmap',
      sourceType: 'USER_CONFIRMED_FACT',
      sourceTitle: 'Roadmap',
      confidence: 1.0,
      verificationStatus: 'VERIFIED',
      timestamp: new Date().toISOString(),
    });
    await learningEngineService.recordOutcomeEvent({
      workspaceId: wsA,
      sourceType: 'CAMPAIGN',
      sourceId: 'camp_a',
      channel: 'LinkedIn',
      metricName: 'Leads',
      actualValue: 12,
      attributionType: 'OBSERVED_CORRELATION',
      summary: 'Test',
    });

    // Seed Workspace B to ensure zero cross-tenant deletion
    await businessBrainService.upsertFact({
      workspaceId: wsB,
      entityType: 'MARKET',
      attribute: 'tam',
      value: '₹900 Cr',
      status: 'CONFIRMED',
      provenance: 'USER_CONFIRMED',
    });

    const erasure = await workspacePrivacyService.executeCascadingErasure(wsA, 'founder_a');
    assert.ok(erasure.deletionReceiptId.startsWith('del_'));
    assert.ok(erasure.purgedCollections.includes('businessFacts'));
    assert.ok(erasure.purgedCollections.includes('knowledgeIndex'));
    assert.ok(erasure.purgedCollections.includes('outcomeEvents'));

    const factsA = await businessBrainService.listFacts(wsA, { includeHistorical: true });
    assert.equal(factsA.current.length, 0);

    const idxA = await db.collection(`workspaces/${wsA}/knowledgeIndex`).get();
    assert.equal(idxA.docs.length, 0);

    // Workspace B remains untouched
    const factsB = await businessBrainService.listFacts(wsB, { currentOnly: true });
    assert.equal(factsB.current.length, 1);
  });
});
