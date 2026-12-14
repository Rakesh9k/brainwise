/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app';
import { publicValidationService } from './services/publicValidationService';
import type { StandardApiResponse } from './types/api';
import type { PublicValidationPreviewResponse, ResearchReport } from '../types/brainwise';

describe('PUBLIC PRE-LOGIN IDEA VALIDATION & POST-LOGIN CLAIM FLOW', () => {
  it('generates gated public preview without exposing full report, and enforces claim token verification', async () => {
    const preview = await publicValidationService.generatePublicPreview({
      ideaSummary: 'Automated AI bookkeeping and invoice reconciliation for boutique agencies',
      geography: 'Bengaluru, India',
      targetAudience: 'Boutique digital agencies',
      budgetConstraint: '₹5 Lakh',
    });

    assert.ok(preview.previewId.startsWith('prev_'));
    assert.ok(preview.claimToken.length >= 32);
    assert.equal(preview.teaser.sectionsGenerated, 15);
    assert.equal(preview.teaser.frameworksCount, 7);
    assert.ok(preview.teaser.tamLabel.length > 0);
    assert.ok(!('marketOverview' in (preview as unknown as Record<string, unknown>)));

    // Reject invalid claim token
    await assert.rejects(
      () =>
        publicValidationService.claimPublicPreview({
          workspaceId: 'ws_claim_unit_test',
          userId: 'usr_claim_unit_test',
          previewId: preview.previewId,
          claimToken: 'invalid-token-value',
        }),
      /INVALID_CLAIM_TOKEN/
    );

    // Succeed with valid claim token
    const claimed = await publicValidationService.claimPublicPreview({
      workspaceId: 'ws_claim_unit_test',
      userId: 'usr_claim_unit_test',
      previewId: preview.previewId,
      claimToken: preview.claimToken,
    });

    assert.equal(claimed.source, 'SERVER_PREVIEW');
    assert.ok(claimed.report.id.startsWith('rep_'));
    assert.ok(claimed.report.executiveSummary.length > 30);
    assert.ok(claimed.report.tamSamSom.tamLabel.length > 0);
    assert.ok(claimed.report.validationExperiments.length >= 2);

    // Replay of consumed token fails
    await assert.rejects(
      () =>
        publicValidationService.claimPublicPreview({
          workspaceId: 'ws_claim_unit_test',
          userId: 'usr_claim_unit_test',
          previewId: preview.previewId,
          claimToken: preview.claimToken,
        }),
      /PREVIEW_NOT_FOUND/
    );
  });

  it('HTTP E2E: public-validate works unauthenticated, claim-preview requires auth, and unlocks full report into workspace', async () => {
    const app = createApp();
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    const authHeaders = {
      Authorization: 'Bearer test-token-public-claim-user',
      'Content-Type': 'application/json',
    };

    try {
      // 1. Unauthenticated visitor runs public validation
      const pubRes = await fetch(`${baseUrl}/api/v1/research/public-validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ideaSummary: 'WhatsApp-first quoting and invoicing CRM for HVAC contractors',
          geography: 'India (Tier-1 Metros)',
          targetAudience: 'Local HVAC & home service contractors',
          budgetConstraint: 'Bootstrapped',
        }),
      });
      assert.equal(pubRes.status, 201);
      const pubBody = (await pubRes.json()) as StandardApiResponse<PublicValidationPreviewResponse>;
      assert.equal(pubBody.success, true);
      assert.ok(pubBody.data.previewId.startsWith('prev_'));
      assert.ok(pubBody.data.teaser.viabilityScore >= 35);

      // 2. Unauthenticated caller cannot claim preview into workspace
      const unauthClaimRes = await fetch(
        `${baseUrl}/api/v1/workspaces/ws_any/research/claim-preview`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            previewId: pubBody.data.previewId,
            claimToken: pubBody.data.claimToken,
          }),
        }
      );
      assert.equal(unauthClaimRes.status, 401);

      // 3. Authenticated user creates workspace and claims the preview
      const wsRes = await fetch(`${baseUrl}/api/v1/workspaces`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          workspaceName: 'Contractor CRM Venture',
          industry: 'B2B Software',
          country: 'IN',
        }),
      });
      assert.equal(wsRes.status, 201);
      const wsBody = (await wsRes.json()) as StandardApiResponse<{
        workspace: { workspaceId: string };
      }>;
      const wsId = wsBody.data.workspace.workspaceId;

      const claimRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/research/claim-preview`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          previewId: pubBody.data.previewId,
          claimToken: pubBody.data.claimToken,
        }),
      });
      assert.equal(claimRes.status, 201);
      const claimBody = (await claimRes.json()) as StandardApiResponse<ResearchReport>;
      assert.equal(claimBody.success, true);
      assert.ok(claimBody.data.id.startsWith('rep_'));
      assert.ok(claimBody.data.tamSamSom.tamLabel.length > 0);

      // 4. Verify report is persisted in workspace research list
      const listRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/research`, {
        headers: authHeaders,
      });
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as StandardApiResponse<
        Array<{ reportId: string; dossierData?: ResearchReport }>
      >;
      assert.ok(listBody.data.some((r) => r.reportId === claimBody.data.id));
    } finally {
      server.close();
    }
  });
});
