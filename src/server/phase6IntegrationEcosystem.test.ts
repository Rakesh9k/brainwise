/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { providerRegistry } from './integrations/providerRegistry';
import { integrationManager } from './integrations/integrationManager';
import { dataIngestionService } from './integrations/dataIngestionService';
import { businessBrainService } from './services/businessBrainService';
import { learningEngineService } from './services/learningEngineService';

describe('PHASE 6 — INTEGRATION ECOSYSTEM VERIFICATION SUITE', () => {
  it('1. Registers Shopify, HubSpot, Zoho Books, Slack, and Meta Ads in ProviderRegistry', () => {
    const expectedIds = ['shopify', 'hubspot', 'zoho-books', 'slack', 'meta-ads'];
    for (const id of expectedIds) {
      assert.ok(providerRegistry.hasProvider(id), `Expected provider '${id}' to be registered`);
    }
    assert.ok(providerRegistry.listProviders().length >= 13);
  });

  it('2. DataIngestionService deduplicates records and enriches Business Brain & Outcome Events', async () => {
    db.resetForTesting();
    const wsId = `ws_p6_ing_${Date.now()}`;
    const shopify = providerRegistry.getProvider('shopify')!;
    const pkg = await shopify.fetchData(
      { accessToken: 'mock_token' },
      { params: { workspaceId: wsId, allowMockInTest: true } }
    );

    const first = await dataIngestionService.ingestRecords(wsId, 'shopify', pkg);
    assert.equal(first.ingestedCount, 1);
    assert.equal(first.duplicateCount, 0);

    // Duplicate ingestion must be idempotent
    const second = await dataIngestionService.ingestRecords(wsId, 'shopify', pkg);
    assert.equal(second.ingestedCount, 0);
    assert.equal(second.duplicateCount, 1);

    const facts = await businessBrainService.listFacts(wsId, { currentOnly: true });
    assert.equal(facts.current.length, 1);
    assert.equal(facts.current[0].provenance, 'INTEGRATION_SYNC');
    assert.equal(facts.current[0].status, 'CONFIRMED');

    const perf = await learningEngineService.getChannelAndSegmentPerformance(wsId);
    assert.equal(perf.channels[0].channel, 'shopify');
  });

  it('3. Verifies HMAC-SHA256 webhooks and rejects invalid signatures', async () => {
    db.resetForTesting();
    const wsId = `ws_p6_wh_${Date.now()}`;
    const secret = 'test_webhook_secret_32bytes_long!!';
    const body = JSON.stringify({ event: 'order.paid', total: 2500 });
    const validSig = crypto.createHmac('sha256', secret).update(body).digest('hex');

    await assert.rejects(
      () =>
        integrationManager.verifyAndProcessWebhook({
          workspaceId: wsId,
          providerId: 'shopify',
          eventId: 'evt_1',
          rawBody: body,
          signature: 'deadbeef'.repeat(8),
          secret,
        }),
      /WEBHOOK_SIGNATURE_INVALID/
    );

    const res1 = await integrationManager.verifyAndProcessWebhook({
      workspaceId: wsId,
      providerId: 'shopify',
      eventId: 'evt_1',
      rawBody: body,
      signature: `sha256=${validSig}`,
      secret,
    });
    assert.equal(res1.accepted, true);
    assert.equal(res1.duplicate, false);

    const res2 = await integrationManager.verifyAndProcessWebhook({
      workspaceId: wsId,
      providerId: 'shopify',
      eventId: 'evt_1',
      rawBody: body,
      signature: validSig,
      secret,
    });
    assert.equal(res2.accepted, true);
    assert.equal(res2.duplicate, true);
  });

  it('4. Meta Ads returns honest PERMISSION_REQUIRED in production mode', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const metaAds = providerRegistry.getProvider('meta-ads')!;
      const pkg = await metaAds.fetchData({ accessToken: 'live_tok' }, {});
      assert.equal(pkg.state, 'PERMISSION_REQUIRED');
      assert.equal(pkg.records.length, 0);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
