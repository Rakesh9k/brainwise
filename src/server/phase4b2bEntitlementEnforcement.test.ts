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
import { subscriptionEngine } from './billing/subscriptionEngine';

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

test('4B1-03: Feature routes enforce competitorsMax, activeAutomationsMax, and scheduledReports via entitlementEngine', async () => {
  db.resetForTesting();
  const { baseUrl, close } = await startTestServer();
  const ownerId = `ent_owner_${Date.now()}`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer test-token-${ownerId}`,
  };

  try {
    const { workspace } = await workspaceService.createWorkspace({
      ownerUserId: ownerId,
      workspaceName: 'Entitlement Test Co',
    });
    const wsId = workspace.workspaceId;

    // 1. Free Starter allows up to 2 competitors, rejects 3rd with 403 ENTITLEMENT_RESTRICTED
    for (let i = 1; i <= 2; i++) {
      const r = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/competitors`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: `Rival ${i}` }),
      });
      assert.equal(r.status, 201, `Competitor ${i} should be allowed on Free Starter`);
    }

    const r3 = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/competitors`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Rival 3' }),
    });
    assert.equal(r3.status, 403);
    const body3 = (await r3.json()) as any;
    assert.equal(body3.error?.code, 'ENTITLEMENT_RESTRICTED');
    assert.equal(body3.error?.details?.featureKey, 'competitorsMax');
    assert.equal(body3.error?.details?.limit, 2);

    // 2. Free Starter blocks automations (activeAutomationsMax = 0)
    const autoFree = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsId}/integrations/automations/create`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Auto Digest', trigger: 'weekly', action: 'notify' }),
      }
    );
    assert.equal(autoFree.status, 403);
    const autoFreeBody = (await autoFree.json()) as any;
    assert.equal(autoFreeBody.error?.code, 'ENTITLEMENT_RESTRICTED');
    assert.equal(autoFreeBody.error?.details?.featureKey, 'activeAutomationsMax');

    // 3. Free Starter blocks scheduled weekly digest (scheduledReports = false)
    const digestFree = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsId}/market-watch/digest/weekly`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      }
    );
    assert.equal(digestFree.status, 403);
    const digestFreeBody = (await digestFree.json()) as any;
    assert.equal(digestFreeBody.error?.code, 'ENTITLEMENT_RESTRICTED');
    assert.equal(digestFreeBody.error?.details?.featureKey, 'scheduledReports');

    // 4. Upgrading to Launchpad (starter) unlocks 3rd competitor, automations, and weekly digest
    await subscriptionEngine.activateSubscription({
      workspaceId: wsId,
      planId: 'starter',
      billingCycle: 'monthly',
      currency: 'INR',
    });

    const r3Upgraded = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/competitors`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Rival 3' }),
    });
    assert.equal(r3Upgraded.status, 201);

    const autoUpgraded = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsId}/integrations/automations/from-template`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          templateId: 'tmpl_daily_business_intel',
        }),
      }
    );
    assert.equal(autoUpgraded.status, 201);

    const digestUpgraded = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsId}/market-watch/digest/weekly`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      }
    );
    assert.equal(digestUpgraded.status, 200);
  } finally {
    await close();
  }
});
