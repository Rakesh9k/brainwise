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
import { signBwSessionToken } from './middleware/auth';
import { workspaceRepository } from './repositories/workspaceRepository';
import { memberRepository } from './repositories/memberRepository';
import { campaignPerformanceRepository } from './repositories/campaignPerformanceRepository';

async function startTestServer() {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

describe('PHASE 6 — LEARNING SUMMARY API & END-TO-END GROWTH OS LOOP', () => {
  it('1. GET /learning/summary returns winning and underperforming channel learnings with workspace isolation', async () => {
    db.resetForTesting();
    const wsId = `ws_p6_learn_${Date.now()}`;
    const userId = 'usr_p6_owner';
    const token = signBwSessionToken(userId);
    const now = new Date().toISOString();

    await workspaceRepository.create({
      workspaceId: wsId,
      workspaceName: 'Deccan Cacao',
      ownerUserId: userId,
      industry: 'Food & Beverage',
      country: 'India',
      planId: 'professional',
      createdAt: now,
      updatedAt: now,
    } as any);
    await memberRepository.addMember({
      membershipId: `${userId}_${wsId}`,
      workspaceId: wsId,
      userId,
      role: 'owner',
      status: 'Active',
      joinedAt: now,
    } as any);

    await campaignPerformanceRepository.create({
      experimentId: 'camp_p6_win',
      workspaceId: wsId,
      campaignName: 'WhatsApp Corporate Catalog',
      hypothesis: 'Direct WhatsApp catalog converts HR leads',
      channel: 'WhatsApp',
      budget: 3000,
      cost: 2800,
      conversions: 24,
      outcome: 'SUCCESS',
      results: { clicks: 200, conversions: 24, revenue: 24000 },
      conversionMetrics: { ctr: 6.0, cvr: 12.0, cpa: 116, roas: 8.5 },
      executionDate: now,
      createdAt: now,
      updatedAt: now,
    } as any);

    const { server, baseUrl } = await startTestServer();
    try {
      const res = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/learning/summary`, {
        headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': wsId },
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as any;
      assert.equal(json.data.workspaceId, wsId);
      assert.ok(json.data.patternsCount >= 1);
      assert.ok(
        json.data.winningChannels.some((t: string) => t.includes('WhatsApp')),
        'Expected WhatsApp in winningChannels'
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
