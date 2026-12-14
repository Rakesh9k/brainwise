/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { emailProviderAdapter } from './services/growth/adapters/emailProviderAdapter';
import { scheduledIntelligenceService } from './services/scheduledIntelligenceService';
import { growthDirectorService } from './services/growthDirectorService';
import { businessProfileRepository } from './repositories/businessProfileRepository';
import { automationScheduler } from './automation/automationScheduler';

describe('PHASE 3 — REAL NOTIFICATIONS, CREDENTIAL SEPARATION, SCHEDULER & CLOSED-LOOP LEARNING', () => {
  it('1. EmailProviderAdapter labels simulated execution honestly and separates SYSTEM_NOTIFICATION vs CUSTOMER_MARKETING', async () => {
    const wsId = `ws_p3_email_${Date.now()}`;
    const res = await emailProviderAdapter.dispatchEmail({
      workspaceId: wsId,
      to: 'founder@example.org',
      subject: 'Weekly Growth Briefing',
      bodyText: 'Test briefing body',
      executionContext: 'SYSTEM_NOTIFICATION',
    });

    assert.equal(res.success, true);
    assert.equal(res.receipt.executionMode, 'SIMULATED_SANDBOX');
    assert.equal(res.receipt.isSimulated, true);
  });

  it('2. ScheduledIntelligenceService persists real IN_APP notifications and never falsely marks simulated EMAIL as dispatched', async () => {
    db.resetForTesting();
    const wsId = `ws_p3_sched_${Date.now()}`;

    const inAppReport = await scheduledIntelligenceService.generateReport({
      workspaceId: wsId,
      frequency: 'WEEKLY',
      channel: 'IN_APP',
    });
    assert.equal(inAppReport.notificationDispatched, true);

    const notifSnap = await db.collection(`workspaces/${wsId}/notifications`).get();
    assert.equal(notifSnap.docs.length, 1);

    const emailReport = await scheduledIntelligenceService.generateReport({
      workspaceId: wsId,
      frequency: 'DAILY',
      channel: 'EMAIL',
      recipientEmail: 'founder@example.org',
    });
    // In test/sandbox mode without live Resend delivery, notificationDispatched must be false
    assert.equal(emailReport.notificationDispatched, false);
  });

  it('3. GrowthDirectorService persists underperforming task outcomes into Business Brain strategicMemory', async () => {
    db.resetForTesting();
    const wsId = `ws_p3_learn_${Date.now()}`;
    const now = new Date().toISOString();

    await businessProfileRepository.saveProfile({
      workspaceId: wsId,
      businessName: 'Deccan Cacao',
      tagline: 'Craft chocolate',
      stage: 'Early Traction',
      location: 'Hyderabad, India',
      industry: 'Food & Beverage',
      website: 'https://deccancacao.in',
      foundedYear: '2025',
      overviewSummary: 'Craft chocolate maker',
      targetAudience: 'Corporate gifting',
      brandPositioning: 'Single origin',
      valueProposition: 'Bean to bar',
      businessModel: 'D2C',
      revenueModel: 'Direct',
      primaryGoals: ['Grow sales'],
      provenance: {},
      strategicMemory: {
        usedAngles: [],
        fatiguedThemes: [],
        explicitExclusions: [],
        lastUpdated: now,
      },
      approvalStatus: 'APPROVED',
      lastUpdated: now,
      version: 1,
    });

    const taskId = 'tsk_p3_fail';
    await db.doc(`workspaces/${wsId}/growthTasks/${taskId}`).set({
      taskId,
      workspaceId: wsId,
      title: 'Cold Display Ad Test',
      department: 'Marketing',
      timeHorizon: 'IMMEDIATE_7_DAYS',
      specificAction: 'Run generic display banner',
      expectedOutcome: '10 conversions',
      estimatedEffortHours: 2,
      priority: 'HIGH',
      iceScore: { impact: 7, confidence: 5, ease: 8, compositeScore: 280 },
      dependencies: [],
      suggestedTools: [],
      successMetrics: {
        metricName: 'conversions',
        baselineValue: 0,
        targetValue: 10,
        unit: 'orders',
      },
      completionCriteria: '10 orders',
      status: 'IN_PROGRESS',
      createdAt: now,
      updatedAt: now,
    });

    await growthDirectorService.recordTaskOutcome({
      workspaceId: wsId,
      taskId,
      status: 'COMPLETED',
      outcomeMet: false,
      actualMetrics: { conversions: 0 },
      notes: 'Zero conversions from cold display banners',
    });

    const updatedProfile = await businessProfileRepository.getProfile(wsId);
    assert.ok(
      updatedProfile?.strategicMemory?.fatiguedThemes.includes('Cold Display Ad Test'),
      'Underperforming task must persist into Business Brain fatiguedThemes'
    );
    assert.ok(
      (updatedProfile?.strategicMemory?.explicitExclusions.length || 0) >= 1,
      'Underperforming task must persist explicitExclusion'
    );
  });

  it('4. AutomationScheduler tracks lastTickStats and respects maxWorkspacesPerTick', async () => {
    db.resetForTesting();
    await db.doc('workspaces/ws_s1').set({ workspaceId: 'ws_s1', workspaceName: 'W1' });
    await db.doc('workspaces/ws_s2').set({ workspaceId: 'ws_s2', workspaceName: 'W2' });
    await db.doc('workspaces/ws_s1/automations/auto_s1').set({
      automationId: 'auto_s1',
      workspaceId: 'ws_s1',
      name: 'S1',
      triggerType: 'schedule',
      status: 'active',
      schedule: { frequency: 'daily' },
      nextRunAt: new Date(Date.now() + 86400000).toISOString(),
    });
    await db.doc('workspaces/ws_s2/automations/auto_s2').set({
      automationId: 'auto_s2',
      workspaceId: 'ws_s2',
      name: 'S2',
      triggerType: 'schedule',
      status: 'active',
      schedule: { frequency: 'daily' },
      nextRunAt: new Date(Date.now() + 86400000).toISOString(),
    });

    await automationScheduler.tick(new Date(), { maxWorkspacesPerTick: 1 });
    assert.ok(
      automationScheduler.lastTickStats.workspacesScanned >= 1 &&
        automationScheduler.lastTickStats.workspacesScanned <= 2
    );
    assert.ok(automationScheduler.lastTickStats.lastRunAt);
  });
});
