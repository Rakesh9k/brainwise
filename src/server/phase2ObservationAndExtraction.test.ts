/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { hybridRetrievalService } from './services/hybridRetrievalService';
import { campaignPerformanceRepository } from './repositories/campaignPerformanceRepository';
import { recommendationRepository } from './repositories/researchRepository';
import {
  competitorExtractorService,
  TavilyExtractionProvider,
  CloudRunCrawlerProvider,
  type ICompetitorExtractionProvider,
} from './services/competitorExtractor';
import { competitiveIntelligenceService } from './services/competitiveIntelligenceService';
import { competitorRepository } from './repositories/competitorRepository';
import { automationEngine } from './automation/automationEngine';

describe('PHASE 2 — COMPETITOR EXTRACTION, 5/5 HISTORICAL RETRIEVAL & REAL AUTOMATION', () => {
  it('1. HybridRetrievalService indexes campaignPerformance and recommendations alongside experiments, decisions, and research', async () => {
    db.resetForTesting();
    const wsId = `ws_p2_ret_${Date.now()}`;
    const now = new Date().toISOString();

    await campaignPerformanceRepository.create({
      experimentId: 'camp_p2_1',
      workspaceId: wsId,
      campaignName: 'Hyderabad Diwali Box Campaign',
      hypothesis: 'WhatsApp catalog drives repeat orders',
      channel: 'WhatsApp',
      budget: 5000,
      cost: 4200,
      conversions: 38,
      outcome: 'SUCCESS',
      results: { clicks: 450, conversions: 38, revenue: 38000 },
      conversionMetrics: { ctr: 4.5, cvr: 8.4, cpa: 110, roas: 9.0 },
      executionDate: now,
      createdAt: now,
      updatedAt: now,
    } as any);

    await recommendationRepository.create({
      recommendationId: 'rec_p2_1',
      workspaceId: wsId,
      whatToDo: 'Launch corporate gifting tasting kit',
      whyToDoIt: 'High B2B gifting margin in Hyderabad',
      expectedBenefit: '20 recurring corporate accounts',
      difficulty: 'Low',
      estimatedCost: '₹3,000',
      priority: 'high',
      status: 'accepted',
      createdAt: now,
      updatedAt: now,
    } as any);

    const res = await hybridRetrievalService.search({
      workspaceId: wsId,
      query: 'Hyderabad Diwali WhatsApp corporate gifting tasting kit',
      maxResults: 10,
    });
    const ids = res.items.map((i) => i.id);
    assert.ok(ids.includes('camp_p2_1'), 'Should retrieve campaignPerformance record');
    assert.ok(ids.includes('rec_p2_1'), 'Should retrieve recommendation record');
  });

  it('2. CompetitorExtractorService enforces SSRF validation, rate limiting, and provider-independent extraction', async () => {
    const wsId = `ws_p2_ssrf_${Date.now()}`;

    const blockedLocal = await competitorExtractorService.extractCompetitorPage({
      workspaceId: wsId,
      competitorName: 'EvilLocal',
      url: 'http://127.0.0.1:8080/admin',
    });
    assert.equal(blockedLocal.status, 'SSRF_BLOCKED');
    assert.equal(blockedLocal.confidenceLabel, 'UNCERTAIN');

    const blockedMetadata = await competitorExtractorService.extractCompetitorPage({
      workspaceId: wsId,
      competitorName: 'EvilMeta',
      url: 'http://169.254.169.254/latest/meta-data',
    });
    assert.equal(blockedMetadata.status, 'SSRF_BLOCKED');

    const rateLimited = await competitorExtractorService.extractCompetitorPage({
      workspaceId: wsId,
      competitorName: 'FreshRival',
      url: 'https://example.org/pricing',
      lastCapturedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      minCrawlIntervalMs: 60 * 60 * 1000,
    });
    assert.equal(rateLimited.status, 'RATE_LIMITED');

    // CloudRunCrawlerProvider reports PROVIDER_UNAVAILABLE cleanly when unconfigured
    const cloudRun = new CloudRunCrawlerProvider();
    const crRes = await cloudRun.extractRaw('https://example.org/pricing');
    assert.equal(crRes.ok, false);
    assert.equal(crRes.status, 'PROVIDER_UNAVAILABLE');
  });

  it('3. executeCompetitorWatchRun distinguishes extraction failures from real competitor changes (zero false alerts on failure)', async () => {
    db.resetForTesting();
    const wsId = `ws_p2_fail_${Date.now()}`;
    const now = new Date().toISOString();

    await competitorRepository.create({
      competitorId: 'comp_p2_1',
      workspaceId: wsId,
      companyName: 'Rival Cacao',
      website: 'https://rivalcacao.example.org',
      isMonitored: true,
      positioning: 'Luxury gifting',
      businessDescription: 'Artisanal chocolate',
      pricingTiers: [
        { tierName: 'Gift Box', price: 999, billingPeriod: 'monthly', features: ['12 pcs'] },
      ],
      productsAndServices: [{ name: '12-Piece Box' }],
      createdAt: now,
      updatedAt: now,
    } as any);

    const failingProvider: ICompetitorExtractionProvider = {
      providerName: 'MOCK_FAILING',
      extractRaw: async (url) => ({
        ok: false,
        status: 'EXTRACTION_FAILED',
        sourceUrl: url,
        rawText: '',
        extractedAt: new Date().toISOString(),
        byteLength: 0,
        providerName: 'MOCK_FAILING',
        errorMessage: 'Simulated upstream 503',
      }),
    };

    competitorExtractorService.setProvider(failingProvider);
    try {
      const run = await competitiveIntelligenceService.executeCompetitorWatchRun(wsId, {
        forceExtraction: true,
      });
      assert.equal(run.monitoredCount, 1);
      assert.equal(
        run.diffsDetected.length,
        0,
        'Extraction failure must never produce false diffs'
      );
      assert.equal(
        run.alertsGenerated.length,
        0,
        'Extraction failure must never produce false alerts'
      );
      assert.equal(run.extractionStatuses[0]?.status, 'EXTRACTION_FAILED');
    } finally {
      competitorExtractorService.setProvider(new TavilyExtractionProvider());
    }
  });

  it('4. AutomationEngine executes real monitoring, reporting, and persisted notifications (no hardcoded stubs)', async () => {
    db.resetForTesting();
    const wsId = `ws_p2_auto_${Date.now()}`;
    const { subscriptionEngine } = await import('./billing/subscriptionEngine');
    await subscriptionEngine.activateSubscription({
      workspaceId: wsId,
      planId: 'professional',
      billingCycle: 'monthly',
      currency: 'INR',
    });

    const autoNotif = await automationEngine.createAutomation(wsId, {
      name: 'Test Notification Alert',
      description: 'Persist notification',
      trigger: { type: 'manual' },
      sourceProviders: [],
      action: {
        type: 'create_notification',
        category: 'B_INTERNAL',
        notificationTitle: 'Price Shift Alert',
      },
      status: 'active',
    } as any);

    const exec = await automationEngine.triggerExecution(
      wsId,
      autoNotif.automationId,
      'MANUAL_TRIGGER'
    );
    assert.ok(exec.executionId);
    // Allow microtask to complete
    await new Promise((r) => setTimeout(r, 50));

    const notifSnap = await db.collection(`workspaces/${wsId}/notifications`).get();
    assert.equal(notifSnap.docs.length, 1);
    assert.equal(notifSnap.docs[0].data()?.title, 'Price Shift Alert');
  });

  it('5. CompetitorExtractorService falls back to CloudRunCrawlerProvider when Tavily returns EXTRACTION_FAILED and CLOUD_RUN_CRAWLER_URL is set', async () => {
    db.resetForTesting();
    const wsId = `ws_p2_crawler_fb_${Date.now()}`;
    const prevCrawlerUrl = process.env.CLOUD_RUN_CRAWLER_URL;
    const origFetch = globalThis.fetch;

    process.env.CLOUD_RUN_CRAWLER_URL = 'https://crawler-fallback.example.com';

    let crawlerCalled = false;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = String(input);
      if (urlStr.endsWith('/robots.txt')) {
        return new Response('', { status: 404 });
      }
      if (urlStr.startsWith('https://crawler-fallback.example.com/extract')) {
        crawlerCalled = true;
        return new Response(
          JSON.stringify({
            ok: true,
            text: 'Starter Plan $29/month. Growth Plan $79/month. AI Workflow Automation.',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    try {
      const failingTavily: ICompetitorExtractionProvider = {
        providerName: 'TAVILY_EXTRACT',
        async extractRaw(sanitizedUrl: string) {
          return {
            ok: false,
            status: 'EXTRACTION_FAILED',
            sourceUrl: sanitizedUrl,
            providerName: 'TAVILY_EXTRACT',
            rawText: '',
            byteLength: 0,
            extractedAt: new Date().toISOString(),
            errorMessage: 'JS-rendered page returned empty text',
          };
        },
      };

      const ServiceCtor = competitorExtractorService.constructor as new (
        provider?: ICompetitorExtractionProvider
      ) => typeof competitorExtractorService;
      const service = new ServiceCtor(failingTavily);

      const result = await service.extractCompetitorPage({
        workspaceId: wsId,
        competitorName: 'Acme JS Rival',
        url: 'https://example.com/pricing',
        force: true,
      });

      assert.equal(crawlerCalled, true);
      assert.equal(result.providerName, 'CLOUD_RUN_CRAWLER');
      assert.notEqual(result.status, 'EXTRACTION_FAILED');
    } finally {
      globalThis.fetch = origFetch;
      if (prevCrawlerUrl === undefined) {
        delete process.env.CLOUD_RUN_CRAWLER_URL;
      } else {
        process.env.CLOUD_RUN_CRAWLER_URL = prevCrawlerUrl;
      }
    }
  });
});
