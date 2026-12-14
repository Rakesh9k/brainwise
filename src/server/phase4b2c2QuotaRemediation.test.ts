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

test('4B.2C.2 Task 1 (4B2C1-01): Competitor delete atomically decrements quota, handles races/repeats/cross-workspace/failures', async () => {
  db.resetForTesting();
  const { baseUrl, close } = await startTestServer();
  const ownerId = `p4b2c2_comp_owner_${Date.now()}`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer test-token-${ownerId}`,
  };

  try {
    const { workspace: wsA } = await workspaceService.createWorkspace({
      ownerUserId: ownerId,
      workspaceName: '4B2C2 Competitor WS A',
    });
    const { workspace: wsB } = await workspaceService.createWorkspace({
      ownerUserId: ownerId,
      workspaceName: '4B2C2 Competitor WS B',
    });

    // Fill 2/2 competitor slots on wsA (default free/starter limit = 2)
    const c1 = await fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ competitorId: 'comp_del_1', name: 'Rival One' }),
    });
    assert.equal(c1.status, 201);

    const c2 = await fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ competitorId: 'comp_del_2', name: 'Rival Two' }),
    });
    assert.equal(c2.status, 201);

    // 3rd competitor blocked at 2/2
    const c3Blocked = await fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ competitorId: 'comp_del_3', name: 'Rival Three' }),
    });
    assert.equal(c3Blocked.status, 403);

    let quotaA = await entitlementEngine.getQuotaState(wsA.workspaceId);
    assert.equal(quotaA?.counts.competitors, 2);

    // 1. Delete comp_del_1 -> decrements 2 -> 1
    const del1 = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors/comp_del_1`,
      {
        method: 'DELETE',
        headers,
      }
    );
    assert.equal(del1.status, 200);
    const del1Json = (await del1.json()) as { success: boolean; data: { deleted: boolean } };
    assert.equal(del1Json.success, true);
    assert.equal(del1Json.data.deleted, true);

    quotaA = await entitlementEngine.getQuotaState(wsA.workspaceId);
    assert.equal(
      quotaA?.counts.competitors,
      1,
      'Deleting competitor must decrement counts.competitors from 2 to 1'
    );
    const comp1Snap = await db.doc(`workspaces/${wsA.workspaceId}/competitors/comp_del_1`).get();
    assert.equal(comp1Snap.exists, false);

    // Re-adding a competitor now succeeds (1 -> 2)
    const c3Allowed = await fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ competitorId: 'comp_del_3', name: 'Rival Three' }),
    });
    assert.equal(c3Allowed.status, 201);
    quotaA = await entitlementEngine.getQuotaState(wsA.workspaceId);
    assert.equal(quotaA?.counts.competitors, 2);

    // 2. Concurrent DELETE requests on comp_del_2 must decrement only once (2 -> 1)
    const concurrentDeletes = await Promise.all([
      fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors/comp_del_2`, {
        method: 'DELETE',
        headers,
      }),
      fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors/comp_del_2`, {
        method: 'DELETE',
        headers,
      }),
      fetch(`${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors/comp_del_2`, {
        method: 'DELETE',
        headers,
      }),
    ]);
    for (const res of concurrentDeletes) {
      assert.equal(res.status, 200);
    }
    quotaA = await entitlementEngine.getQuotaState(wsA.workspaceId);
    assert.equal(
      quotaA?.counts.competitors,
      1,
      'Concurrent deletes of same competitor must decrement only once'
    );

    // 3. Repeat DELETE of already-deleted competitor does not decrement again
    const repeatDel = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors/comp_del_2`,
      {
        method: 'DELETE',
        headers,
      }
    );
    assert.equal(repeatDel.status, 200);
    const repeatJson = (await repeatDel.json()) as { data: { deleted: boolean } };
    assert.equal(repeatJson.data.deleted, false);
    quotaA = await entitlementEngine.getQuotaState(wsA.workspaceId);
    assert.equal(quotaA?.counts.competitors, 1);

    // 4. Nonexistent competitor DELETE does not alter counts
    const missingDel = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsA.workspaceId}/competitors/comp_does_not_exist`,
      {
        method: 'DELETE',
        headers,
      }
    );
    assert.equal(missingDel.status, 200);
    quotaA = await entitlementEngine.getQuotaState(wsA.workspaceId);
    assert.equal(quotaA?.counts.competitors, 1);

    // 5. Cross-workspace DELETE rejection: trying to delete wsA's comp_del_3 via wsB
    const crossDel = await fetch(
      `${baseUrl}/api/v1/workspaces/${wsB.workspaceId}/competitors/comp_del_3`,
      {
        method: 'DELETE',
        headers,
      }
    );
    assert.equal(crossDel.status, 200);
    const comp3Snap = await db.doc(`workspaces/${wsA.workspaceId}/competitors/comp_del_3`).get();
    assert.equal(
      comp3Snap.exists,
      true,
      'Cross-workspace delete via wsB must not delete wsA competitor'
    );
    quotaA = await entitlementEngine.getQuotaState(wsA.workspaceId);
    assert.equal(
      quotaA?.counts.competitors,
      1,
      'Cross-workspace delete must not decrement wsA quota'
    );

    // 6. Failed delete (ownership verification error) preserves competitor and count
    await assert.rejects(
      () =>
        entitlementEngine.deleteQuotaResourceAtomic({
          workspaceId: wsA.workspaceId,
          featureKey: 'competitorsMax',
          resourceKey: 'comp_del_3',
          resourcePath: `workspaces/${wsA.workspaceId}/competitors/comp_del_3`,
          verifyOwnership: () => {
            throw new Error('Simulated ownership check failure');
          },
        }),
      /Simulated ownership check failure/
    );
    const comp3AfterFail = await db
      .doc(`workspaces/${wsA.workspaceId}/competitors/comp_del_3`)
      .get();
    assert.equal(comp3AfterFail.exists, true, 'Failed delete must not remove competitor');
    quotaA = await entitlementEngine.getQuotaState(wsA.workspaceId);
    assert.equal(quotaA?.counts.competitors, 1, 'Failed delete must not decrement count');

    // 7. Audit events include RECONCILE for competitor deletion
    const events = await entitlementEngine.listEvents(wsA.workspaceId);
    assert.ok(
      events.some((e) => e.eventType === 'RECONCILE' && e.featureKey === 'competitorsMax'),
      'Expected RECONCILE audit event for competitor deletion'
    );
  } finally {
    await close();
  }
});

test('4B.2C.2 Task 2 (4B2C1-02): Same-automation concurrent reactivation, pause, active-to-active update, and deletion', async () => {
  db.resetForTesting();
  const ownerId = `p4b2c2_auto_owner_${Date.now()}`;

  const { workspace: ws } = await workspaceService.createWorkspace({
    ownerUserId: ownerId,
    workspaceName: '4B2C2 Automation WS',
  });

  // Activate starter plan (activeAutomationsMax = 2)
  await subscriptionEngine.activateSubscription({
    workspaceId: ws.workspaceId,
    planId: 'starter',
    billingCycle: 'monthly',
    currency: 'INR',
  });

  // Create one active automation (uses 1/2 starter activeAutomationsMax)
  const auto = await automationEngine.createAutomation(ws.workspaceId, {
    name: 'Daily Pulse',
    description: 'Daily pulse automation',
    trigger: { type: 'time_based', schedule: 'daily', timeOfDay: '09:00' },
    sourceProviders: ['google-analytics-4'],
    condition: { comparison: 'always' },
    action: {
      type: 'generate_intelligence_report',
      category: 'B_INTERNAL',
      reportTitle: 'Daily Pulse Report',
    },
    status: 'active',
  });

  let quota = await entitlementEngine.getQuotaState(ws.workspaceId);
  assert.equal(quota?.counts.activeAutomations, 1);

  // Pause it -> 0/1
  const paused = await automationEngine.updateAutomation(ws.workspaceId, auto.automationId, {
    status: 'paused',
  });
  assert.equal(paused.status, 'paused');
  quota = await entitlementEngine.getQuotaState(ws.workspaceId);
  assert.equal(quota?.counts.activeAutomations, 0);

  // 1. Concurrent reactivation of the SAME paused automation: counts.activeAutomations must become 1 (never 2 or 3)
  const reactivations = await Promise.all([
    automationEngine.updateAutomation(ws.workspaceId, auto.automationId, {
      status: 'active',
      name: 'Pulse R1',
    }),
    automationEngine.updateAutomation(ws.workspaceId, auto.automationId, {
      status: 'active',
      name: 'Pulse R2',
    }),
    automationEngine.updateAutomation(ws.workspaceId, auto.automationId, {
      status: 'active',
      name: 'Pulse R3',
    }),
  ]);
  for (const res of reactivations) {
    assert.equal(res.status, 'active');
  }
  quota = await entitlementEngine.getQuotaState(ws.workspaceId);
  assert.equal(
    quota?.counts.activeAutomations,
    1,
    'Concurrent reactivation of the same paused automation must consume only 1 slot'
  );

  // 2. Active-to-active update does NOT increment quota
  const updatedActive = await automationEngine.updateAutomation(ws.workspaceId, auto.automationId, {
    status: 'active',
    name: 'Pulse Renamed',
  });
  assert.equal(updatedActive.status, 'active');
  assert.equal(updatedActive.name, 'Pulse Renamed');
  quota = await entitlementEngine.getQuotaState(ws.workspaceId);
  assert.equal(quota?.counts.activeAutomations, 1);

  // 3. Concurrent pause requests decrement only once (1 -> 0, never negative)
  const pauses = await Promise.all([
    automationEngine.updateAutomation(ws.workspaceId, auto.automationId, { status: 'paused' }),
    automationEngine.updateAutomation(ws.workspaceId, auto.automationId, { status: 'paused' }),
    automationEngine.updateAutomation(ws.workspaceId, auto.automationId, { status: 'paused' }),
  ]);
  for (const res of pauses) {
    assert.equal(res.status, 'paused');
  }
  quota = await entitlementEngine.getQuotaState(ws.workspaceId);
  assert.equal(quota?.counts.activeAutomations, 0, 'Concurrent pauses must decrement only once');

  // 4. Repeat pause/resume cycle maintains exact count
  await automationEngine.updateAutomation(ws.workspaceId, auto.automationId, { status: 'active' });
  quota = await entitlementEngine.getQuotaState(ws.workspaceId);
  assert.equal(quota?.counts.activeAutomations, 1);

  await automationEngine.updateAutomation(ws.workspaceId, auto.automationId, { status: 'paused' });
  quota = await entitlementEngine.getQuotaState(ws.workspaceId);
  assert.equal(quota?.counts.activeAutomations, 0);

  // 5. Reactivation blocked when other active automations already hold the 2/2 starter slots
  const auto2 = await automationEngine.createAutomation(ws.workspaceId, {
    name: 'Second Active Automation',
    description: 'Holds slot 1',
    trigger: { type: 'time_based', schedule: 'daily', timeOfDay: '10:00' },
    sourceProviders: ['google-analytics-4'],
    condition: { comparison: 'always' },
    action: {
      type: 'generate_intelligence_report',
      category: 'B_INTERNAL',
      reportTitle: 'Second Report',
    },
    status: 'active',
  });
  const auto3 = await automationEngine.createAutomation(ws.workspaceId, {
    name: 'Third Active Automation',
    description: 'Holds slot 2',
    trigger: { type: 'time_based', schedule: 'daily', timeOfDay: '11:00' },
    sourceProviders: ['google-analytics-4'],
    condition: { comparison: 'always' },
    action: {
      type: 'generate_intelligence_report',
      category: 'B_INTERNAL',
      reportTitle: 'Third Report',
    },
    status: 'active',
  });
  quota = await entitlementEngine.getQuotaState(ws.workspaceId);
  assert.equal(quota?.counts.activeAutomations, 2);

  await assert.rejects(
    () =>
      automationEngine.updateAutomation(ws.workspaceId, auto.automationId, { status: 'active' }),
    (err: unknown) => err instanceof EntitlementError && err.statusCode === 403
  );
  const autoAfterReject = await db
    .doc(`workspaces/${ws.workspaceId}/automations/${auto.automationId}`)
    .get();
  assert.equal(
    (autoAfterReject.data() as { status: string } | undefined)?.status,
    'paused',
    'Rejected reactivation must leave automation paused'
  );

  // 6. Deleting paused auto leaves activeAutomations at 2; deleting active auto2 and auto3 decrements 2 -> 1 -> 0
  await automationEngine.deleteAutomation(ws.workspaceId, auto.automationId);
  quota = await entitlementEngine.getQuotaState(ws.workspaceId);
  assert.equal(quota?.counts.activeAutomations, 2);

  await automationEngine.deleteAutomation(ws.workspaceId, auto2.automationId);
  quota = await entitlementEngine.getQuotaState(ws.workspaceId);
  assert.equal(quota?.counts.activeAutomations, 1);

  await automationEngine.deleteAutomation(ws.workspaceId, auto3.automationId);
  quota = await entitlementEngine.getQuotaState(ws.workspaceId);
  assert.equal(quota?.counts.activeAutomations, 0);
});
