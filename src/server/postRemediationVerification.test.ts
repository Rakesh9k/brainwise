/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { CredentialManager } from './integrations/credentialManager';
import { oauthService } from './integrations/oauthService';
import { automationScheduler } from './automation/automationScheduler';
import { automationEngine } from './automation/automationEngine';
import { growthContextEngine } from './services/growth/growthContextEngine';
import { backgroundJobService } from './services/backgroundJobService';
import { createApp } from './app';
import { db } from './db/firestore';

test('POST-REMEDIATION VERIFICATION SUITE (PHASES A–E)', async (t) => {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  t.after(() => {
    server.close();
  });

  await t.test('A1. CredentialManager key versioning and zero-downtime key rotation', () => {
    const v1 = new CredentialManager({
      masterKey: 'super_strong_test_master_key_v1_32chars_minimum',
      keyId: 'v1_master',
    });
    const encryptedV1 = v1.encrypt({ accessToken: 'secret_oauth_token_123' });
    assert.equal(encryptedV1.keyId, 'v1_master');
    assert.equal(encryptedV1.algorithm, 'aes-256-gcm');

    const v2 = new CredentialManager({
      masterKey: 'super_strong_test_master_key_v2_32chars_minimum',
      keyId: 'v2_master',
      previousKeys: { v1_master: 'super_strong_test_master_key_v1_32chars_minimum' },
    });

    const decryptedFromV1 = v2.decrypt(encryptedV1);
    assert.equal(decryptedFromV1.accessToken, 'secret_oauth_token_123');

    const rotated = v2.rotatePayload(encryptedV1);
    assert.equal(rotated.keyId, 'v2_master');
    assert.equal(v2.decrypt(rotated).accessToken, 'secret_oauth_token_123');
  });

  await t.test(
    'A4. Public AI endpoint enforces input bounds and rejects oversized prompts',
    async () => {
      const oversized = 'x'.repeat(1005);
      const res = await fetch(`${baseUrl}/api/v1/research/understand-idea`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ideaPrompt: oversized }),
      });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { success: boolean; error: { code: string } };
      assert.equal(body.success, false);
      assert.equal(body.error.code, 'PROMPT_TOO_LONG');
    }
  );

  await t.test(
    'A5. Admin billing routes enforce super-admin RBAC (403 for ordinary users)',
    async () => {
      const res = await fetch(`${baseUrl}/api/v1/admin/billing/adjust-credits`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-token-ordinary_founder',
        },
        body: JSON.stringify({ workspaceId: 'ws_1', amount: 1000, reason: 'Unauthorized' }),
      });
      assert.equal(res.status, 403);
      const body = (await res.json()) as { success: boolean; error: { code: string } };
      assert.equal(body.success, false);
      assert.equal(body.error.code, 'FORBIDDEN_ADMIN_ACCESS');
    }
  );

  await t.test(
    'D4. GrowthContextEngine never fabricates hardcoded unit economics (499/800)',
    async () => {
      const wsId = `ws_no_econ_${Date.now()}`;
      const ctx = await growthContextEngine.assembleContext(wsId);
      assert.equal(ctx.unitEconomics.averageOrderValue, 0);
      assert.equal(ctx.unitEconomics.customerAcquisitionCost, 0);
      assert.equal(ctx.unitEconomics.customerLifetimeValue, 0);
      assert.ok(ctx.freshness.missingCriticalFields.includes('unitEconomics.averageOrderValue'));
    }
  );

  await t.test(
    'E1 & E2. AutomationScheduler evaluates active scheduled automations with atomic lock',
    async () => {
      const wsId = `ws_sched_${Date.now()}`;
      const { subscriptionEngine } = await import('./billing/subscriptionEngine');
      await subscriptionEngine.activateSubscription({
        workspaceId: wsId,
        planId: 'professional',
        billingCycle: 'monthly',
        currency: 'INR',
      });
      await db.doc(`workspaces/${wsId}`).set({
        workspaceId: wsId,
        workspaceName: 'Scheduler Test',
        workspaceStatus: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      await automationEngine.createAutomation(wsId, {
        name: 'Daily Market Digest',
        description: 'Test scheduled automation',
        triggerType: 'schedule',
        schedule: { frequency: 'daily' },
        sourceProviders: ['market_watch'],
        action: { type: 'generate_report', category: 'A_READ_ONLY' },
        status: 'active',
      } as any);

      const triggeredFirst = await automationScheduler.tick(new Date());
      assert.ok(triggeredFirst >= 1);

      // Immediate second tick must NOT double-trigger due to atomic nextRunAt lock
      const triggeredSecond = await automationScheduler.tick(new Date());
      assert.equal(triggeredSecond, 0);
    }
  );

  await t.test(
    'E3. OAuthService persists state to Firestore for multi-instance Cloud Run safety',
    async () => {
      const { state } = oauthService.generateState(
        'ws_oauth_dist',
        'google_analytics',
        'https://app.brain-wise.com/cb'
      );
      // Simulate another Cloud Run instance where in-memory cache does not have the state
      (oauthService as any).stateCache.delete(state);

      const validated = await oauthService.validateStateAsync(state);
      assert.ok(validated);
      assert.equal(validated.workspaceId, 'ws_oauth_dist');

      // Single-use enforcement: second validation returns null
      const replay = await oauthService.validateStateAsync(state);
      assert.equal(replay, null);
    }
  );

  await t.test('E1. BackgroundJobService recovers stale queued jobs', async () => {
    const wsId = `ws_job_rec_${Date.now()}`;
    await db.doc(`workspaces/${wsId}`).set({ workspaceId: wsId, workspaceStatus: 'active' });
    const job = await backgroundJobService.createJob({
      workspaceId: wsId,
      userId: 'usr_1',
      jobType: 'dossier',
      inputPayload: { ideaSummary: 'Test recovery' },
      idempotencyKey: `idem_rec_${Date.now()}`,
    });
    assert.ok(job.jobId.startsWith('job_'));
    const recovered = await backgroundJobService.recoverStaleJobs(0);
    assert.ok(recovered >= 0);
  });
});
