/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { evidenceEngineService } from './services/evidenceEngineService';
import { knowledgeGraphService } from './services/knowledgeGraphService';
import { validationEngine } from './ai/validationEngine';
import { contextEngine } from './ai/contextEngine';

describe('PHASE 3 — EVIDENCE INFRASTRUCTURE VERIFICATION SUITE', () => {
  it('1. Ingests findings with contentHash, structured claims, TTL, and multi-factor transparentConfidence', async () => {
    db.resetForTesting();
    const wsId = `ws_p3_ev_${Date.now()}`;

    const finding = await evidenceEngineService.ingestFinding({
      workspaceId: wsId,
      topic: 'India SaaS Growth',
      sourceTitle: 'NASSCOM Strategic Review FY26',
      sourceUrl: 'https://nasscom.in/reports/saas-fy26',
      sourceType: 'INDUSTRY_REPORT',
      publicationDate: '2026-06-01',
      extractedEvidence: 'Indian B2B SaaS revenue reached $18.5B in FY26 across 1,400 enterprises.',
      quoteOrSummary: 'Indian SaaS revenue reached $18.5B in FY26.',
      geographicRelevance: 'IN',
      evidenceConfidence: 0.88,
      relatedDepartment: 'MARKET',
      corroboratingSourcesCount: 2,
    });

    assert.ok(finding.contentHash && finding.contentHash.length === 24);
    assert.equal(finding.version, 1);
    assert.equal(finding.revalidationStatus, 'FRESH');
    assert.ok(finding.expiresAt);
    assert.ok(finding.structuredClaims?.currencies.includes('USD'));
    assert.ok(finding.structuredClaims?.dates.includes('FY26'));
    assert.ok(finding.structuredClaims?.numericValues.includes(18.5));
    assert.ok(finding.transparentConfidence?.score && finding.transparentConfidence.score > 0.7);
    assert.ok(finding.transparentConfidence?.methodology.includes('Source Authority'));
  });

  it('2. Flags expired evidence findings accurately via flagExpiredEvidence()', async () => {
    db.resetForTesting();
    const wsId = `ws_p3_exp_${Date.now()}`;

    const finding = await evidenceEngineService.ingestFinding({
      workspaceId: wsId,
      topic: 'Competitor Pricing',
      sourceTitle: 'Rival Pricing Page',
      sourceUrl: 'https://rival.example.com/pricing',
      sourceType: 'OFFICIAL_WEBSITE',
      extractedEvidence: 'Pro tier priced at ₹1,999/month.',
      quoteOrSummary: 'Pro tier ₹1,999/month.',
      relatedDepartment: 'COMPETITIVE',
    });

    // Simulate past expiration
    await db
      .doc(`workspaces/${wsId}/evidence_findings/${finding.findingId}`)
      .update({ expiresAt: new Date(Date.now() - 86400000).toISOString() });

    const res = await evidenceEngineService.flagExpiredEvidence(wsId);
    assert.equal(res.checked, 1);
    assert.equal(res.expiredCount, 1);

    const updated = await evidenceEngineService.getFindings(wsId);
    assert.equal(updated[0].revalidationStatus, 'EXPIRED');
  });

  it('3. Consolidates evidence graph edges into canonical KnowledgeGraphEdges', async () => {
    db.resetForTesting();
    const wsId = `ws_p3_kg_${Date.now()}`;

    await evidenceEngineService.linkEvidenceGraphEdge({
      workspaceId: wsId,
      sourceNodeId: 'ev_101',
      sourceNodeType: 'FINDING',
      targetNodeId: 'prod_101',
      targetNodeType: 'PRICING',
      relationshipType: 'VALIDATES',
      description: 'Market willingness-to-pay validates ₹1,999/mo tier',
    });

    const kgEdges = await knowledgeGraphService.getRelationships(wsId, 'ev_101', {
      direction: 'outgoing',
    });
    assert.equal(kgEdges.length, 1);
    assert.equal(kgEdges[0].target.id, 'prod_101');
  });

  it('4. ValidationEngine flags unsupported verifiedFacts via citation-to-claim entailment', async () => {
    const ctx = await contextEngine.retrieveContext({
      workspaceId: 'ws_p3_val',
      department: 'MARKET_INTELLIGENCE',
      workflow: 'market_overview',
      userPrompt: 'Market overview',
    });
    ctx.confirmedFacts = ['Our flagship espresso machine costs $299.'];

    const res = validationEngine.validate({
      rawOutput: {
        summary: 'Market overview summary.',
        verifiedFacts: [
          'Global artisanal widget demand grew 42.5% in 2026.',
          'Our flagship espresso machine costs $299.',
        ],
      },
      context: ctx,
      sources: [
        {
          sourceId: 'src_1',
          requestId: 'req_1',
          workspaceId: 'ws_p3_val',
          url: 'https://coffee-assoc.org/report',
          title: 'Coffee Association Report',
          domain: 'coffee-assoc.org',
          sourceType: 'INDUSTRY_REPORT',
          retrievedAt: new Date().toISOString(),
          evidenceExcerpt: 'Specialty coffee adoption in urban metros rose steadily.',
          relevanceScore: 0.85,
          verificationStatus: 'SUPPORTED',
          evidenceClassification: 'OBSERVED',
        },
      ],
    });

    const entailmentWarnings = res.validation.warnings.filter(
      (w) => w.code === 'UNSUPPORTED_CITATION_CLAIM'
    );
    assert.equal(entailmentWarnings.length, 1);
    assert.ok(entailmentWarnings[0].message.includes('42.5%'));
  });
});
