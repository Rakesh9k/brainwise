/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { creditWalletRepository } from './repositories/creditWalletRepository';
import { aiOrchestrationService } from './services/aiOrchestrationService';
import { competitiveIntelligenceService } from './services/competitiveIntelligenceService';
import { marketIntelligenceService } from './services/marketIntelligenceService';
import { evidenceEngineService } from './services/evidenceEngineService';
import { businessBrainService } from './services/businessBrainService';
import { sharedBusinessContextService } from './services/sharedBusinessContextService';
import { exchangeOAuthCode, refreshOAuthToken } from './integrations/oauthHelper';

describe('PHASE 1 — INTELLIGENCE FOUNDATION 1.0 VERIFICATION SUITE', () => {
  it('1. CompetitiveIntelligenceService & AiOrchestrationService record canonical AiExecution telemetry', async () => {
    db.resetForTesting();
    const wsId = `ws_p1_orch_${Date.now()}`;
    await creditWalletRepository.initializeWallet(wsId, 50);

    await aiOrchestrationService.generateDossier({
      workspaceId: wsId,
      userId: 'usr_p1',
      ideaSummary: 'B2B Compliance Automation for Indian SMEs',
      industry: 'FinTech SaaS',
      targetMarket: 'CFOs & Finance Controllers',
      geography: 'Bengaluru, India',
    });

    await competitiveIntelligenceService.orchestrateCompetitiveResearch({
      workspaceId: wsId,
      userId: 'usr_p1',
      businessPrompt: 'B2B Compliance Automation for Indian SMEs in Bengaluru',
    });

    const execSnap = await db.collection(`workspaces/${wsId}/aiExecutions`).get();
    assert.ok(
      execSnap.docs.length >= 2,
      `Expected >= 2 AiExecution records, got ${execSnap.docs.length}`
    );
  });

  it('2. Evidence-driven market sizing derives Top-Down from verified EvidenceFinding and includes provenance & scenario ranges', async () => {
    db.resetForTesting();
    const wsId = `ws_p1_mkt_${Date.now()}`;

    // Unbacked sizing must remain ESTIMATED / isVerified=false
    const unbacked = marketIntelligenceService.generateMarketSizing({
      workspaceId: wsId,
      industry: 'B2B SaaS',
      geography: 'India',
      targetSegment: 'Mid-market Finance Teams',
      averageAnnualContractValue: 12000,
      currency: 'INR',
    });
    assert.equal(unbacked.topDown.tam.isVerified, false);
    assert.equal(unbacked.topDown.tam.confidenceLabel, 'ESTIMATED');
    assert.ok(unbacked.topDown.tam.scenarioRanges);
    assert.ok(
      unbacked.topDown.tam.scenarioRanges.conservative < unbacked.topDown.tam.scenarioRanges.base
    );
    assert.ok(
      unbacked.topDown.tam.scenarioRanges.base < unbacked.topDown.tam.scenarioRanges.upside
    );
    assert.equal(unbacked.topDown.tam.calcVersion, '2.0.0-evidence-driven');

    // Backed by primary verified EvidenceFinding (₹500 Cr)
    const finding = await evidenceEngineService.ingestFinding({
      workspaceId: wsId,
      topic: 'India B2B Compliance SaaS TAM',
      sourceTitle: 'Ministry of Corporate Affairs Digital Compliance Report',
      sourceUrl: 'https://mca.gov.in/reports/compliance-saas-2026',
      sourceType: 'GOVERNMENT_PUBLICATION',
      extractedEvidence:
        'Total addressable market for SME compliance software in India reached ₹500 Cr in FY26.',
      quoteOrSummary: 'SME compliance software market size is ₹500 Cr.',
      evidenceConfidence: 0.92,
      relatedDepartment: 'MARKET',
    });

    const backed = marketIntelligenceService.generateMarketSizing({
      workspaceId: wsId,
      industry: 'B2B SaaS',
      geography: 'India',
      targetSegment: 'Mid-market Finance Teams',
      averageAnnualContractValue: 12000,
      currency: 'INR',
      verifiedEvidence: [finding],
    });

    assert.equal(backed.topDown.tam.isVerified, true);
    assert.equal(backed.topDown.tam.confidenceLabel, 'VERIFIED');
    assert.equal(backed.topDown.tam.valueNumeric, 5_000_000_000); // ₹500 Cr
    assert.equal(backed.topDown.tam.inputProvenance?.isEvidenceBacked, true);
    assert.ok(backed.topDown.tam.inputProvenance?.evidenceIds.includes(finding.findingId));
  });

  it('3. OAuth helper fails closed when credentials are missing outside test mode', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevTestMode = process.env.TEST_MODE;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.TEST_MODE;

      await assert.rejects(
        () =>
          exchangeOAuthCode({
            providerId: 'google-analytics-4',
            tokenUrl: 'https://oauth2.googleapis.com/token',
            code: 'auth_code_123',
            redirectUri: 'https://brain-wise.com/oauth/callback',
            clientId: undefined,
            clientSecret: undefined,
            defaultScopes: ['https://www.googleapis.com/auth/analytics.readonly'],
          }),
        /OAUTH_CONFIG_MISSING/
      );

      await assert.rejects(
        () =>
          refreshOAuthToken({
            providerId: 'google-analytics-4',
            tokenUrl: 'https://oauth2.googleapis.com/token',
            refreshToken: 'ref_123',
            clientId: undefined,
            clientSecret: undefined,
            defaultScopes: ['https://www.googleapis.com/auth/analytics.readonly'],
          }),
        /OAUTH_CONFIG_MISSING/
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevTestMode !== undefined) {
        process.env.TEST_MODE = prevTestMode;
      }
    }
  });

  it('4. BusinessBrainService.updateProfile invalidates SharedBusinessContextService cache', async () => {
    db.resetForTesting();
    const wsId = `ws_p1_ctx_${Date.now()}`;
    await businessBrainService.updateProfile(wsId, {
      businessName: 'Alpha FinTech',
      industry: 'FinTech',
      location: 'Mumbai, India',
    });

    const ctx1 = await sharedBusinessContextService.getBusinessContext({
      workspaceId: wsId,
      taskType: 'STRATEGY',
    });
    assert.equal(ctx1.companyName, 'Alpha FinTech');

    await businessBrainService.updateProfile(wsId, {
      businessName: 'Beta FinTech Pro',
      industry: 'Enterprise FinTech',
    });

    const ctx2 = await sharedBusinessContextService.getBusinessContext({
      workspaceId: wsId,
      taskType: 'STRATEGY',
    });
    assert.equal(ctx2.companyName, 'Beta FinTech Pro');
    assert.equal(ctx2.industry, 'Enterprise FinTech');
  });
});
