/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { aiOrchestrator } from './ai/orchestrator';
import { promptRegistry } from './ai/promptRegistry';
import { aiOrchestrationService } from './services/aiOrchestrationService';
import { creditWalletRepository } from './repositories/creditWalletRepository';
import { centralOrchestrationService } from './services/centralOrchestrationService';

describe('PHASE 3 AI CONSOLIDATION — CANONICAL ORCHESTRATOR, PROMPT REGISTRY & TELEMETRY', () => {
  it('1. AiOrchestrator.executeManagedPrompt enforces PromptRegistry, ModelRouter, and centralized AiExecution telemetry', async () => {
    db.resetForTesting();
    const wsId = `ws_ai_con_${Date.now()}`;

    const promptDef = promptRegistry.getActivePrompt('MARKET_INTELLIGENCE', 'market_dossier');
    assert.equal(promptDef.promptId, 'market_intelligence.market_dossier.v1');

    const res = await aiOrchestrator.executeManagedPrompt({
      workspaceId: wsId,
      userId: 'usr_ai_test',
      department: 'MARKET_INTELLIGENCE',
      workflow: 'market_dossier',
      complexity: 'HIGH',
      prompt: 'Evaluate specialty coffee subscription market in Bengaluru',
    });

    assert.ok(res.executionId.startsWith('exe_mgr_'));
    assert.ok(res.modelUsed.length > 0);
    assert.equal(res.promptVersion, '1.0.0');

    const execSnap = await db.collection(`workspaces/${wsId}/aiExecutions`).get();
    assert.equal(execSnap.docs.length, 1);
    assert.equal(execSnap.docs[0].data()?.status, 'FALLBACK');
  });

  it('2. AiOrchestrationService delegates dossier & SVG generation without bypassing credit & truth guardrails', async () => {
    const wsId = `ws_ai_svc_${Date.now()}`;
    await creditWalletRepository.initializeWallet(wsId, 100);

    const dossier = await aiOrchestrationService.generateDossier({
      workspaceId: wsId,
      userId: 'usr_ai_test',
      ideaSummary: 'Cold-pressed organic spice blends',
      industry: 'Food & Beverage',
      targetMarket: 'Urban home cooks',
      geography: 'India',
    });
    assert.ok(dossier.report.reportId);
    assert.equal(dossier.creditsDeducted, 8);
    assert.ok(dossier.truthScore >= 70);

    const asset = await aiOrchestrationService.generateBrandAssetSvg({
      workspaceId: wsId,
      userId: 'usr_ai_test',
      name: 'Spice Craft Emblem',
      category: 'Logos',
      conceptPrompt: 'Minimalist geometric emblem',
    });
    assert.ok(asset.asset.svgContent?.includes('<svg'));
    assert.equal(asset.creditsDeducted, 5);
  });

  it('3. CentralOrchestrationService emits centralized AiExecution telemetry for executed workflow DAG steps', async () => {
    const wsId = `ws_dag_tel_${Date.now()}`;
    const wf = await centralOrchestrationService.initiateWorkflow({
      workspaceId: wsId,
      userRole: 'owner',
      objective: 'Research our competitors pricing and positioning',
    });
    assert.ok(wf.workflowId);

    const execSnap = await db.collection(`workspaces/${wsId}/aiExecutions`).get();
    assert.ok(
      execSnap.docs.length >= 1,
      'Expected workflow execution telemetry in workspaces/{wsId}/aiExecutions'
    );
  });
});
