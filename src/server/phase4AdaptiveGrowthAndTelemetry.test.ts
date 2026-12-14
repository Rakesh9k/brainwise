/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { dataIngestionService } from './integrations/dataIngestionService';
import { googleSearchConsoleProvider } from './integrations/providers/googleSearchConsoleProvider';
import { growthIntelligenceOrchestrator } from './services/growth/growthIntelligenceOrchestrator';
import { businessProfileRepository } from './repositories/businessProfileRepository';

describe('PHASE 4 — GA4/GSC TELEMETRY INGESTION & ADAPTIVE GROWTH ENGINE', () => {
  it('1. GoogleSearchConsoleProvider fetches structured search analytics in test mode and rejects missing credentials', async () => {
    const unauth = await googleSearchConsoleProvider.fetchData({}, {});
    assert.equal(unauth.state, 'UNCONNECTED');

    const pkg = await googleSearchConsoleProvider.fetchData(
      { accessToken: 'mock_token' },
      {
        resourceId: 'sc-domain:deccancacao.in',
        params: { workspaceId: 'ws_p4_gsc', allowMockInTest: true },
      }
    );
    assert.equal(pkg.state, 'CONNECTED');
    assert.equal(pkg.records.length, 1);
    assert.ok(Number(pkg.records[0].metrics.totalClicks) > 0);
  });

  it('2. GrowthIntelligenceOrchestrator auto-hydrates GA4 telemetry to diagnose confirmed conversion bottlenecks', async () => {
    db.resetForTesting();
    const wsId = `ws_p4_ga4_${Date.now()}`;
    const now = new Date().toISOString();

    await businessProfileRepository.saveProfile({
      workspaceId: wsId,
      businessName: 'Deccan Cacao',
      tagline: 'Craft chocolate',
      stage: 'Early Traction',
      location: 'Hyderabad, India',
      industry: 'Food & Beverage',
      website: 'https://deccancacao.in',
      foundedYear: '2025',
      overviewSummary: 'Artisanal chocolate',
      targetAudience: 'Corporate gifting buyers',
      brandPositioning: 'Single origin',
      valueProposition: 'Bean to bar',
      businessModel: 'D2C',
      revenueModel: 'Direct',
      primaryGoals: ['Increase website conversion'],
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

    // Ingest GA4 telemetry showing 2,000 visitors but only 15 conversions (0.75% CVR < 2.0% benchmark)
    await dataIngestionService.ingestRecords(wsId, 'google-analytics-4', {
      state: 'CONNECTED',
      hasMore: false,
      summary: { totalUsers: 2000, conversions: 15 },
      records: [
        {
          recordId: 'rec_ga4_p4_1',
          workspaceId: wsId,
          integrationId: 'google-analytics-4',
          provider: 'google-analytics-4',
          externalResourceId: 'properties/12345',
          category: 'website_seo',
          retrievedAt: now,
          sourceTimestamp: now,
          sourceReference: 'properties/12345',
          syncJobId: 'sync_p4_1',
          dataVersion: 1,
          provenance: { sourceType: 'GA4_RUN_REPORT_API', verified: true, confidenceScore: 0.92 },
          metrics: { activeUsers: 2000, sessions: 2400, conversions: 15 },
          dimensions: { channelGroup: 'Organic Search' },
        },
      ],
    });

    const overview = await growthIntelligenceOrchestrator.orchestrateGrowthIntelligence({
      workspaceId: wsId,
    });

    const convDiag = overview.diagnoses.find((d) => d.dimension === 'CONVERSION');
    assert.ok(convDiag, 'Expected CONVERSION diagnosis');
    assert.equal(
      convDiag?.classification,
      'CONFIRMED_BOTTLENECK',
      'Should diagnose CONFIRMED_BOTTLENECK from ingested GA4 telemetry rather than INSUFFICIENT_EVIDENCE'
    );
  });
});
