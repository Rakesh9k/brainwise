/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createApp } from './app';
import { db } from './db/firestore';
import { rateLimiter, FirestoreRateLimitStore } from './middleware/rateLimit';
import { backgroundJobService } from './services/backgroundJobService';
import { aiJobRepository } from './repositories/aiJobRepository';

describe('PHASE 2 INFRASTRUCTURE — DISTRIBUTED RATE LIMITING, WORKER LEASES & SCHEDULER', () => {
  let serverA: ReturnType<ReturnType<typeof createApp>['listen']>;
  let serverB: ReturnType<ReturnType<typeof express>['listen']>;
  let baseUrlA: string;
  let baseUrlB: string;

  before(() => {
    db.resetForTesting();
    process.env.INTERNAL_WORKER_SECRET = 'test_worker_secret_phase2';

    const appA = createApp();
    serverA = appA.listen(0);
    baseUrlA = `http://127.0.0.1:${(serverA.address() as any).port}`;

    // Second independent Express instance sharing the same FirestoreRateLimitStore
    const sharedStore = new FirestoreRateLimitStore();
    const appB1 = express();
    appB1.use(
      '/limited',
      rateLimiter({
        windowMs: 60_000,
        max: 3,
        prefix: 'multi_instance_test',
        store: sharedStore,
        keyGenerator: () => 'shared_client_key',
      }),
      (_req, res) => res.json({ ok: true })
    );
    const appB2 = express();
    appB2.use(
      '/limited',
      rateLimiter({
        windowMs: 60_000,
        max: 3,
        prefix: 'multi_instance_test',
        store: sharedStore,
        keyGenerator: () => 'shared_client_key',
      }),
      (_req, res) => res.json({ ok: true })
    );
    serverB = appB1.listen(0);
    baseUrlB = `http://127.0.0.1:${(serverB.address() as any).port}`;

    // Attach appB2 on another ephemeral server for true cross-instance calls
    const s2 = appB2.listen(0);
    (serverB as any)._second = s2;
    (serverB as any)._url2 = `http://127.0.0.1:${(s2.address() as any).port}`;
  });

  after(() => {
    serverA.close();
    serverB.close();
    (serverB as any)._second?.close();
    delete process.env.INTERNAL_WORKER_SECRET;
  });

  it('1. Enforces global rate limits across two independent app instances via FirestoreRateLimitStore', async () => {
    const url2 = (serverB as any)._url2 as string;

    const r1 = await fetch(`${baseUrlB}/limited`);
    const r2 = await fetch(`${url2}/limited`);
    const r3 = await fetch(`${baseUrlB}/limited`);
    const r4 = await fetch(`${url2}/limited`); // 4th call hits instance 2 and must be 429

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
    assert.equal(r4.status, 429);
    assert.ok(Number(r4.headers.get('retry-after')) >= 1);
  });

  it('2. Internal Cloud Tasks worker requires authentication and prevents stealing active job leases', async () => {
    const wsId = `ws_worker_${Date.now()}`;
    const jobId = `job_lease_${Date.now()}`;

    await db.doc(`workspaces/${wsId}`).set({ workspaceId: wsId, workspaceName: 'Worker Space' });
    await aiJobRepository.create({
      jobId,
      workspaceId: wsId,
      userId: 'usr_worker',
      jobType: 'recommendations',
      status: 'processing',
      creditsConsumed: 0,
      inputPayload: {},
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    });

    // Attach an active future lease (held by another Cloud Run instance)
    await db.doc(`workspaces/${wsId}/aiJobs/${jobId}`).update({
      leaseOwner: 'worker_other_instance',
      leaseExpiresAt: Date.now() + 60_000,
    } as any);

    // Unauthenticated invocation must be rejected
    const unauthRes = await fetch(`${baseUrlA}/api/v1/internal/tasks/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: wsId, jobId }),
    });
    assert.equal(unauthRes.status, 401);

    // Stale-job recovery must NOT steal a job with an active lease
    const recoveredActive = await backgroundJobService.recoverStaleJobs(1000);
    assert.equal(recoveredActive, 0);

    // Expire the lease and invoke via authenticated internal worker endpoint
    await db.doc(`workspaces/${wsId}/aiJobs/${jobId}`).update({
      leaseExpiresAt: Date.now() - 1000,
    } as any);

    const authRes = await fetch(`${baseUrlA}/api/v1/internal/tasks/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-brainwise-worker-secret': 'test_worker_secret_phase2',
      },
      body: JSON.stringify({ workspaceId: wsId, jobId }),
    });
    assert.equal(authRes.status, 200);
    const body = (await authRes.json()) as any;
    assert.equal(body.data.executed, true);
    assert.equal(body.data.status, 'completed');
  });

  it('3. Internal Cloud Scheduler tick endpoint enforces authentication and executes distributed tick', async () => {
    const unauth = await fetch(`${baseUrlA}/api/v1/internal/scheduler/tick`, { method: 'POST' });
    assert.equal(unauth.status, 401);

    const auth = await fetch(`${baseUrlA}/api/v1/internal/scheduler/tick`, {
      method: 'POST',
      headers: { 'x-brainwise-worker-secret': 'test_worker_secret_phase2' },
    });
    assert.equal(auth.status, 200);
    const json = (await auth.json()) as any;
    assert.equal(json.success, true);
  });

  it('4. Lease fencing blocks an expired worker from overwriting a newer worker job result', async () => {
    const wsId = `ws_fence_${Date.now()}`;
    const jobId = `job_fence_${Date.now()}`;

    await db.doc(`workspaces/${wsId}`).set({ workspaceId: wsId, workspaceName: 'Fence Space' });
    await aiJobRepository.create({
      jobId,
      workspaceId: wsId,
      userId: 'usr_fence',
      jobType: 'recommendations',
      status: 'completed',
      creditsConsumed: 0,
      inputPayload: {},
      createdAt: new Date().toISOString(),
    });
    await db.doc(`workspaces/${wsId}/aiJobs/${jobId}`).update({
      leaseOwner: 'worker_new_owner',
      resultPayload: { winner: 'new_worker' },
    } as any);

    const committed = await backgroundJobService.commitJobWithLeaseFence(
      wsId,
      jobId,
      'worker_expired_old',
      { status: 'failed', errorMessage: 'Stale overwrite attempt' }
    );
    assert.equal(committed, false);

    const finalJob = await aiJobRepository.findById(wsId, jobId);
    assert.equal(finalJob?.status, 'completed');
    assert.deepEqual(finalJob?.resultPayload, { winner: 'new_worker' });
  });
});
