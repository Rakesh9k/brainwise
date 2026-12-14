/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from './app';
import { db } from './db/firestore';
import { workspaceService } from './services/workspaceService';
import { entitlementEngine, EntitlementError } from './billing/entitlementEngine';
import { subscriptionEngine } from './billing/subscriptionEngine';
import { automationEngine } from './automation/automationEngine';
import { businessWatchService } from './services/businessWatchService';
import { oauthService } from './integrations/oauthService';
import { competitorRepository } from './repositories/goalRepository';

async function startTestServer() {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('4B.2C: Atomic entitlement reservations, bypass routes, OAuth continuity, lifecycle, idempotency, concurrency, fail-closed & observability', async () => {
  db.resetForTesting();
  const { baseUrl, close } = await startTestServer();
  const ownerId = `p4b2c_owner_${Date.now()}`;
  const otherUserId = `p4b2c_other_${Date.now()}`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer test-token-${ownerId}`,
  };
  const otherHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer test-token-${otherUserId}`,
  };

  try {
    const { workspace: wsA } = await workspaceService.createWorkspace({
      ownerUserId: ownerId,
      workspaceName: 'Quota Hardening WS A',
    });
    const { workspace: wsB } = await workspaceService.createWorkspace({
      ownerUserId: ownerId,
      workspaceName: 'Quota Hardening WS B',
    });

    // 1. Idempotent competitor creation: same X-Idempotency-Key does not consume 2 slots
    const idem1 = await fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors`, {
      method: 'POST',
      headers: { ...headers, 'X-Idempotency-Key': 'idem-comp-1' },
      body: JSON.stringify({ competitorId: 'comp_fixed_1', name: 'Rival One' }),
    });
    assert.equal(idem1.status, 201);

    // Retry with same resourceKey/idempotencyKey succeeds without consuming slot #2
    const idem1Retry = await fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors`, {
      method: 'POST',
      headers: { ...headers, 'X-Idempotency-Key': 'idem-comp-1' },
      body: JSON.stringify({ competitorId: 'comp_fixed_1', name: 'Rival One' }),
    });
    assert.equal(idem1Retry.status, 201);

    // 2. Concurrent requests competing for final slot (1/2 used -> 3 concurrent POSTs -> only 1 succeeds)
    const concurrentResults = await Promise.all([
      fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Race Rival 1' }),
      }),
      fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Race Rival 2' }),
      }),
      fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Race Rival 3' }),
      }),
    ]);
    const statuses = concurrentResults.map((r) => r.status).sort();
    assert.deepEqual(
      statuses,
      [201, 403, 403],
      'Only one concurrent request may claim the final slot'
    );

    // 3. Internal service-level competitor creation exceeding limit is rejected
    await assert.rejects(
      () =>
        entitlementEngine.withQuotaSlot(
          {
            workspaceId: wsA.workspaceId,
            featureKey: 'competitorsMax',
            resourceKey: 'comp_internal_3',
          },
          async () =>
            competitorRepository.create({
              competitorId: 'comp_internal_3',
              workspaceId: wsA.workspaceId,
              name: 'Internal Bypass Rival',
              website: '',
              industry: 'SaaS',
              location: 'IN',
              positioning: '',
              marketShare: '1%',
              strengths: [],
              weaknesses: [],
              pricingRange: '',
              monitoringFrequency: 'Weekly',
              isMonitored: true,
              lastResearched: new Date().toISOString(),
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            })
        ),
      (err: unknown) =>
        err instanceof EntitlementError && err.details.featureKey === 'competitorsMax'
    );

    // 4. Cross-workspace isolation: non-member rejected (403) and WS B of same owner unaffected (201)
    const crossUser = await fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors`, {
      method: 'POST',
      headers: otherHeaders,
      body: JSON.stringify({ name: 'Cross Tenant' }),
    });
    assert.equal(crossUser.status, 403);

    const wsBComp = await fetch(`${baseUrl}/api/v1/workspaces/${wsB.workspaceId}/competitors`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'WS B Rival 1' }),
    });
    assert.equal(wsBComp.status, 201);

    // 5. Failed resource creation releases reservation and records RELEASE event
    await assert.rejects(
      () =>
        entitlementEngine.withQuotaSlot(
          {
            workspaceId: wsB.workspaceId,
            featureKey: 'competitorsMax',
            resourceKey: 'comp_fail_test',
          },
          async () => {
            throw new Error('Simulated DB write error');
          }
        ),
      /Simulated DB write error/
    );
    const quotaAfterFail = await entitlementEngine.getQuotaState(wsB.workspaceId);
    assert.equal(quotaAfterFail?.counts.competitors, 1);
    assert.equal(Object.keys(quotaAfterFail?.reservations || {}).length, 0);

    // 6. Expired reservation recovery: stale reservation is purged and does not block final slot
    await db.doc(`workspaces/${wsB.workspaceId}/entitlementQuota/state`).set({
      ...(quotaAfterFail as any),
      reservations: {
        qres_expired_test: {
          reservationId: 'qres_expired_test',
          featureKey: 'competitorsMax',
          expiresAtMs: Date.now() - 10_000,
          createdAt: new Date(Date.now() - 20_000).toISOString(),
        },
      },
    });
    const wsBComp2 = await fetch(`${baseUrl}/api/v1/workspaces/${wsB.workspaceId}/competitors`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'WS B Rival 2' }),
    });
    assert.equal(wsBComp2.status, 201);

    // 7. Integration bypass route (/connect-managed) & OAuth callback continuity
    // Free Starter has integrationsMax = 1
    const int1 = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/integrations/connect-managed`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ providerId: 'cashfree-payments', apiKey: 'cf_test_key' }),
      }
    );
    assert.equal(int1.status, 200);

    // Second provider via /connect-managed is blocked with 403
    const int2Bypass = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/integrations/connect-managed`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ providerId: 'email-service', apiKey: 're_test_key' }),
      }
    );
    assert.equal(int2Bypass.status, 403);
    const int2Body = (await int2Bypass.json()) as any;
    assert.equal(int2Body.error?.code, 'ENTITLEMENT_RESTRICTED');

    // Re-connecting the same providerId (cashfree-payments) is idempotent (200) and does not consume slot #2
    const int1Update = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/integrations/connect-managed`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ providerId: 'cashfree-payments', apiKey: 'cf_test_key_v2' }),
      }
    );
    assert.equal(int1Update.status, 200);

    // OAuth callback cannot exceed integration quota even with a valid state token
    const oauthState = oauthService.generateState(
      wsA.workspaceId,
      'google-analytics-4',
      'http://localhost/cb'
    );
    const oauthBlocked = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/integrations/oauth/callback`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          providerId: 'google-analytics-4',
          code: 'auth_code_123',
          state: oauthState.state,
        }),
      }
    );
    assert.equal(oauthBlocked.status, 403);

    // 8. Paused automation is excluded from activeAutomationsMax; pausing frees slot
    await subscriptionEngine.activateSubscription({
      workspaceId: wsA.workspaceId,
      planId: 'starter', // activeAutomationsMax = 2
      billingCycle: 'monthly',
      currency: 'INR',
    });

    const pausedAuto = await automationEngine.createAutomation(wsA.workspaceId, {
      name: 'Paused Draft',
      description: 'Paused draft automation excluded from active quota',
      trigger: { type: 'time_based', schedule: 'daily', timeOfDay: '09:00' },
      sourceProviders: ['google-analytics-4'],
      condition: { comparison: 'always' },
      action: {
        type: 'generate_intelligence_report',
        category: 'B_INTERNAL',
        reportTitle: 'Paused Draft Digest',
      },
      status: 'paused',
    });
    assert.equal(pausedAuto.status, 'paused');

    const active1 = await automationEngine.createFromTemplate(
      wsA.workspaceId,
      'tmpl_daily_business_intel'
    );
    const active2 = await automationEngine.createFromTemplate(
      wsA.workspaceId,
      'tmpl_daily_business_intel'
    );
    assert.equal(active1.status, 'active');
    assert.equal(active2.status, 'active');

    // 3rd active automation blocked (paused one did NOT consume quota, so 2/2 active used)
    await assert.rejects(
      () => automationEngine.createFromTemplate(wsA.workspaceId, 'tmpl_daily_business_intel'),
      (err: unknown) =>
        err instanceof EntitlementError && err.details.featureKey === 'activeAutomationsMax'
    );

    // Pausing active1 frees 1 slot -> resuming pausedAuto succeeds
    await automationEngine.updateAutomation(wsA.workspaceId, active1.automationId, {
      status: 'paused',
    });
    const resumed = await automationEngine.updateAutomation(
      wsA.workspaceId,
      pausedAuto.automationId,
      { status: 'active' }
    );
    assert.equal(resumed.status, 'active');

    // 9. Service-level scheduledReports enforcement
    await assert.rejects(
      () => businessWatchService.generateWeeklyDigest(wsB.workspaceId),
      (err: unknown) =>
        err instanceof EntitlementError && err.details.featureKey === 'scheduledReports'
    );

    // 10. Subscription lookup failure fails closed
    const origRunTx = db.runTransaction.bind(db);
    (db as any).runTransaction = async () => {
      throw new Error('FIRESTORE_UNAVAILABLE');
    };
    try {
      await assert.rejects(
        () =>
          entitlementEngine.reserveQuotaSlot({
            workspaceId: wsA.workspaceId,
            featureKey: 'competitorsMax',
          }),
        /FIRESTORE_UNAVAILABLE/
      );
    } finally {
      (db as any).runTransaction = origRunTx;
    }

    // 11. Quota observability events recorded
    const eventsWsA = await entitlementEngine.listEvents(wsA.workspaceId);
    const eventsWsB = await entitlementEngine.listEvents(wsB.workspaceId);
    const typesA = new Set(eventsWsA.map((e) => e.eventType));
    const typesB = new Set(eventsWsB.map((e) => e.eventType));
    assert.ok(typesA.has('RESERVE'));
    assert.ok(typesA.has('CONSUME'));
    assert.ok(typesA.has('REJECT'));
    assert.ok(typesA.has('RECONCILE'));
    assert.ok(typesB.has('RELEASE'));
  } finally {
    await close();
  }
});
