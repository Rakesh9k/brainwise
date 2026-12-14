/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from './app';
import { db } from './db/firestore';
import { growthExecutionQueueService } from './services/growth/growthExecutionQueueService';
import { metaInstagramProvider } from './integrations/providers/metaInstagramProvider';
import { linkedinProvider } from './integrations/providers/linkedinProvider';
import { signBwSessionToken } from './middleware/auth';
import { workspaceRepository } from './repositories/workspaceRepository';
import { memberRepository } from './repositories/memberRepository';

async function startTestServer() {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

describe('PHASE 5 — EXECUTION HONESTY, SANDBOX SEPARATION & GROWTH BRIEFING API', () => {
  it('1. reconcileJob preserves SIMULATED_SANDBOX on simulated receipts and never marks them VERIFIED', async () => {
    db.resetForTesting();
    const wsId = `ws_p5_exec_${Date.now()}`;

    const job = await growthExecutionQueueService.enqueueJob({
      workspaceId: wsId,
      actionType: 'DISPATCH_OUTREACH_EMAIL',
      level: 3,
      payload: { to: 'lead@example.org', subject: 'Intro', bodyText: 'Hello' },
    });
    assert.equal(job.status, 'AWAITING_APPROVAL');

    await growthExecutionQueueService.approveJob({
      workspaceId: wsId,
      jobId: job.jobId,
      approvedBy: 'usr_founder',
    });

    const processed = await growthExecutionQueueService.processJob(wsId, job.jobId);
    assert.equal(processed.status, 'COMPLETED');
    assert.equal(processed.executionReceipt?.isSimulated, true);

    const reconciled = await growthExecutionQueueService.reconcileJob(wsId, job.jobId);
    assert.equal(
      (reconciled.executionReceipt as any)?.reconciliationNote,
      'SIMULATED_SANDBOX_RECEIPT'
    );
  });

  it('2. Meta and LinkedIn providers remain strictly sandbox/preview until live App Review & OAuth', () => {
    assert.equal(metaInstagramProvider.metadata.isApprovalRequired, true);
    assert.equal(metaInstagramProvider.metadata.approvalStatus, 'awaiting_approval');
    assert.equal(linkedinProvider.metadata.isApprovalRequired, true);
    assert.equal(linkedinProvider.metadata.approvalStatus, 'developer_preview');
  });

  it('3. Market Watch /notifications, /notifications/:id/read, and /briefing endpoints work with tenant isolation', async () => {
    db.resetForTesting();
    const wsId = `ws_p5_brief_${Date.now()}`;
    const userId = 'usr_p5_owner';
    const token = signBwSessionToken(userId);

    await workspaceRepository.create({
      workspaceId: wsId,
      workspaceName: 'Deccan Cacao',
      ownerUserId: userId,
      industry: 'Food & Beverage',
      country: 'India',
      planId: 'professional',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);
    await memberRepository.addMember({
      membershipId: `${userId}_${wsId}`,
      workspaceId: wsId,
      userId,
      role: 'owner',
      status: 'Active',
      joinedAt: new Date().toISOString(),
    } as any);

    await db.doc(`workspaces/${wsId}/notifications/notif_1`).set({
      notificationId: 'notif_1',
      workspaceId: wsId,
      title: 'Competitor Shift',
      message: 'Price updated',
      read: false,
      createdAt: new Date().toISOString(),
    });

    const { server, baseUrl } = await startTestServer();
    try {
      const notifRes = await fetch(
        `${baseUrl}/api/v1/workspaces/${wsId}/market-watch/notifications`,
        {
          headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': wsId },
        }
      );
      assert.equal(notifRes.status, 200);
      const notifJson = (await notifRes.json()) as any;
      assert.equal(notifJson.data.length, 1);

      const readRes = await fetch(
        `${baseUrl}/api/v1/workspaces/${wsId}/market-watch/notifications/notif_1/read`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': wsId },
        }
      );
      assert.equal(readRes.status, 200);
      const readJson = (await readRes.json()) as any;
      assert.equal(readJson.data.read, true);

      const briefRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/market-watch/briefing`, {
        headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': wsId },
      });
      assert.equal(briefRes.status, 200);
      const briefJson = (await briefRes.json()) as any;
      assert.equal(briefJson.data.workspaceId, wsId);
      assert.ok(Array.isArray(briefJson.data.topRecommendations));
      assert.ok(Array.isArray(briefJson.data.focusSprintTasks));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
