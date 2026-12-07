/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app';
import { creditWalletRepository } from './repositories/creditWalletRepository';
import { ideaIntelligenceService } from './services/ideaIntelligenceService';
import { researchRepository } from './repositories/researchRepository';
import { competitorRepository } from './repositories/goalRepository';
import { taskRepository } from './repositories/experimentRepository';
import { businessProfileRepository } from './repositories/businessProfileRepository';
import type { StandardApiResponse } from './types/api';

describe('SINGLE-IDEA BUSINESS BRAIN LOCK & ABANDONMENT LIFECYCLE', () => {
  it('enforces one active approved idea per Business Brain, rejects second approval with 409, and cleanly abandons/resets before switching', async () => {
    const app = createApp();
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    const authHeaders = {
      Authorization: 'Bearer test-token-idea-lifecycle',
      'Content-Type': 'application/json',
    };

    try {
      // 1. Create workspace
      const wsRes = await fetch(`${baseUrl}/api/v1/workspaces`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          workspaceName: 'Idea Exploration Workspace',
          industry: 'Idea Sandbox',
          country: 'IN',
        }),
      });
      assert.equal(wsRes.status, 201);
      const wsBody = (await wsRes.json()) as StandardApiResponse<{
        workspace: { workspaceId: string };
      }>;
      const wsId = wsBody.data.workspace.workspaceId;
      await creditWalletRepository.initializeWallet(wsId, 800);
      const { subscriptionEngine } = await import('./billing/subscriptionEngine');
      await subscriptionEngine.activateSubscription({
        workspaceId: wsId,
        planId: 'professional',
        billingCycle: 'monthly',
        currency: 'INR',
      });

      // 2. Validate two distinct ideas (Idea A and Idea B)
      const resA = await ideaIntelligenceService.orchestrateResearch({
        workspaceId: wsId,
        userId: 'test-token-idea-lifecycle',
        ideaSummary: 'AI bookkeeping and invoice reconciliation for boutique agencies',
        depth: 'Deep Market Dossier',
      });
      const resB = await ideaIntelligenceService.orchestrateResearch({
        workspaceId: wsId,
        userId: 'test-token-idea-lifecycle',
        ideaSummary: 'Telemedicine triage platform for rural clinics',
        depth: 'Deep Market Dossier',
      });

      const reportIdA = resA.report.id;
      const reportIdB = resB.report.id;

      // 3. Approve Idea A -> activates Business Brain
      const approveARes = await fetch(
        `${baseUrl}/api/v1/workspaces/${wsId}/research/${reportIdA}/approve-idea`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        }
      );
      assert.equal(approveARes.status, 200);
      const approveABody = (await approveARes.json()) as StandardApiResponse<{
        profile: { activationState: string; graduatedFromReportId: string };
        report: { ideaStatus: string; isSavedToBrain: boolean };
      }>;
      assert.equal(approveABody.data.profile.activationState, 'ACTIVE_ESTABLISHED');
      assert.equal(approveABody.data.profile.graduatedFromReportId, reportIdA);
      assert.equal(approveABody.data.report.ideaStatus, 'APPROVED_ACTIVE');

      // Add a task tied to Idea A
      const taskRes = await fetch(
        `${baseUrl}/api/v1/workspaces/${wsId}/research/${reportIdA}/convert-to-tasks`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        }
      );
      assert.equal(taskRes.status, 201);
      assert.ok((await taskRepository.listByWorkspace(wsId)).length > 0);
      assert.ok((await competitorRepository.listByWorkspace(wsId)).length > 0);

      // 4. Attempting to approve Idea B while Idea A is active MUST fail with 409 ACTIVE_IDEA_EXISTS
      const conflictBRes = await fetch(
        `${baseUrl}/api/v1/workspaces/${wsId}/research/${reportIdB}/approve-idea`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        }
      );
      assert.equal(conflictBRes.status, 409);
      const conflictBody = (await conflictBRes.json()) as {
        success: boolean;
        error: { code: string };
      };
      assert.equal(conflictBody.error.code, 'ACTIVE_IDEA_EXISTS');

      // 5. Abandon Idea A -> marks Idea A ABANDONED, clears stale tasks/competitors, resets Brain to DORMANT_SANDBOX
      const abandonRes = await fetch(
        `${baseUrl}/api/v1/workspaces/${wsId}/research/abandon-active-idea`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ reason: 'Pivoting to healthcare access' }),
        }
      );
      assert.equal(abandonRes.status, 200);

      const repAAfterAbandon = await researchRepository.findById(wsId, reportIdA);
      assert.equal(repAAfterAbandon?.ideaStatus, 'ABANDONED');
      assert.equal(repAAfterAbandon?.isSavedToBrain, false);

      const profileAfterAbandon = await businessProfileRepository.getProfile(wsId);
      assert.equal(profileAfterAbandon?.activationState, 'DORMANT_SANDBOX');
      assert.equal(profileAfterAbandon?.graduatedFromReportId, undefined);
      assert.equal((await taskRepository.listByWorkspace(wsId)).length, 0);
      assert.equal((await competitorRepository.listByWorkspace(wsId)).length, 0);

      // 6. Now Idea B can be approved cleanly into Business Brain
      const approveBRes = await fetch(
        `${baseUrl}/api/v1/workspaces/${wsId}/research/${reportIdB}/approve-idea`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        }
      );
      assert.equal(approveBRes.status, 200);
      const approveBBody = (await approveBRes.json()) as StandardApiResponse<{
        profile: { activationState: string; graduatedFromReportId: string };
        report: { ideaStatus: string; finalizationBlueprint?: { productOrService?: string } };
      }>;
      assert.equal(approveBBody.data.profile.activationState, 'ACTIVE_ESTABLISHED');
      assert.equal(approveBBody.data.profile.graduatedFromReportId, reportIdB);
      assert.equal(approveBBody.data.report.ideaStatus, 'APPROVED_ACTIVE');
      assert.ok(
        !approveBBody.data.report.finalizationBlueprint?.productOrService
          ?.toLowerCase()
          .includes('confectionery'),
        'Non-chocolate finalized blueprint must not contain hardcoded chocolate fallback'
      );
    } finally {
      server.close();
    }
  });
});
