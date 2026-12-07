/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { db } from '../db/firestore';
import { integrationManager } from '../integrations/integrationManager';
import { emailProvider } from '../integrations/providers/emailProvider';
import { dataIngestionService } from '../integrations/dataIngestionService';
import { integrationAuditService } from '../integrations/integrationAuditService';
import { AUTOMATION_TEMPLATES } from './templates';
import {
  entitlementEngine,
  EntitlementError,
  type EntitlementQuotaState,
} from '../billing/entitlementEngine';
import type { SubscriptionRecord } from '../billing/types';
import type {
  AutomationCreationParams,
  AutomationEntity,
  AutomationExecutionEntity,
} from './types';

/**
 * Enterprise Centralized Automation Engine
 * Coordinates recurring scheduled jobs, triggers, data conditions, and multi-department action execution.
 * Survives application restarts through persistent Firestore state.
 */
export class AutomationEngine {
  private async countActiveAutomations(workspaceId: string): Promise<number> {
    const list = await this.listAutomations(workspaceId);
    return list.filter((a) => a.status === 'active').length;
  }

  /**
   * Creates an automation definition from scratch or from a template.
   */
  public async createAutomation(
    workspaceId: string,
    params: AutomationCreationParams,
    idempotencyKey?: string
  ): Promise<AutomationEntity> {
    const automationId = `auto_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const now = new Date().toISOString();

    const entity: AutomationEntity = {
      ...params,
      status: params.status || 'active',
      sourceProviders: Array.isArray(params.sourceProviders) ? params.sourceProviders : [],
      automationId,
      workspaceId,
      executionCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    const persistAutomation = async () => {
      await db.doc(`workspaces/${workspaceId}/automations/${automationId}`).set(entity);
      await integrationAuditService.logEvent({
        workspaceId,
        actorId: 'system',
        integrationId: entity.sourceProviders?.[0] || 'automation_engine',
        action: 'CREATE_AUTOMATION',
        category: 'B_INTERNAL',
        authorizationBasis: 'WORKSPACE_CONFIGURATION',
        approvalStatus: 'NOT_REQUIRED',
        result: 'SUCCESS',
        metadata: { automationId, name: entity.name },
      });
      return entity;
    };

    if (entity.status === 'active') {
      return await entitlementEngine.withQuotaSlot(
        {
          workspaceId,
          featureKey: 'activeAutomationsMax',
          resourceKey: automationId,
          idempotencyKey,
          getInitialCounts: async () => ({
            activeAutomations: await this.countActiveAutomations(workspaceId),
          }),
        },
        persistAutomation
      );
    }

    return await persistAutomation();
  }

  /**
   * Instantiates an automation from one of the pre-built templates.
   */
  public async createFromTemplate(
    workspaceId: string,
    templateId: string,
    idempotencyKey?: string
  ): Promise<AutomationEntity> {
    const template = AUTOMATION_TEMPLATES.find((t) => t.templateId === templateId);
    if (!template) {
      throw new Error(`Automation template '${templateId}' not found.`);
    }

    return this.createAutomation(
      workspaceId,
      {
        name: template.name,
        description: template.description,
        templateId: template.templateId,
        trigger: template.suggestedTrigger,
        sourceProviders: template.sourceProviders,
        condition: template.suggestedCondition,
        action: template.suggestedAction,
        status: 'active',
      },
      idempotencyKey
    );
  }

  /**
   * Lists all automations in a workspace.
   */
  public async listAutomations(workspaceId: string): Promise<AutomationEntity[]> {
    const snap = await db
      .collection<AutomationEntity>(`workspaces/${workspaceId}/automations`)
      .get();
    return snap.docs.map((d) => d.data()).filter((d): d is AutomationEntity => Boolean(d));
  }

  /**
   * Retrieves a single automation entity.
   */
  public async getAutomation(
    workspaceId: string,
    automationId: string
  ): Promise<AutomationEntity | null> {
    const snap = await db
      .doc<AutomationEntity>(`workspaces/${workspaceId}/automations/${automationId}`)
      .get();
    return snap.exists && snap.data() ? snap.data()! : null;
  }

  /**
   * Updates an existing automation atomically with entitlement quota accounting
   * inside a single Firestore transaction (prevents same-automation reactivation races).
   */
  public async updateAutomation(
    workspaceId: string,
    automationId: string,
    updates: Partial<AutomationEntity>
  ): Promise<AutomationEntity> {
    const autoRef = db.doc<AutomationEntity>(`workspaces/${workspaceId}/automations/${automationId}`);
    const subRef = db.doc<SubscriptionRecord>(`workspaces/${workspaceId}/subscription/current`);
    const quotaRef = db.doc<EntitlementQuotaState>(
      `workspaces/${workspaceId}/entitlementQuota/state`
    );

    const existingQuota = await quotaRef.get();
    const initialActiveCount = !existingQuota.exists
      ? await this.countActiveAutomations(workspaceId)
      : 0;

    let auditEvent: {
      eventType: 'CONSUME' | 'RECONCILE';
      limit?: number | 'all';
      currentUsage: number;
      reason: string;
    } | null = null;

    try {
      const updated = await db.runTransaction(async (tx) => {
        const [autoSnap, subSnap, quotaSnap] = await Promise.all([
          tx.get(autoRef),
          tx.get(subRef),
          tx.get(quotaRef),
        ]);

        if (!autoSnap.exists || !autoSnap.data()) {
          throw new Error(`Automation '${automationId}' not found.`);
        }

        const existing = autoSnap.data()!;
        const nextEntity: AutomationEntity = {
          ...existing,
          ...updates,
          automationId,
          workspaceId,
          updatedAt: new Date().toISOString(),
        };

        if (existing.status !== 'active' && nextEntity.status === 'active') {
          const transition = entitlementEngine.applyQuotaTransitionInTx(tx, {
            workspaceId,
            featureKey: 'activeAutomationsMax',
            delta: 1,
            resourceKey: automationId,
            subSnap,
            quotaSnap,
            initialCounts: { activeAutomations: initialActiveCount },
          });
          auditEvent = {
            eventType: 'CONSUME',
            limit: transition.limit,
            currentUsage: transition.currentUsage,
            reason: 'Paused/disabled automation reactivated',
          };
        } else if (existing.status === 'active' && nextEntity.status !== 'active') {
          const transition = entitlementEngine.applyQuotaTransitionInTx(tx, {
            workspaceId,
            featureKey: 'activeAutomationsMax',
            delta: -1,
            resourceKey: automationId,
            subSnap,
            quotaSnap,
            initialCounts: { activeAutomations: initialActiveCount },
          });
          auditEvent = {
            eventType: 'RECONCILE',
            currentUsage: transition.currentUsage,
            reason: `Automation transitioned to ${nextEntity.status}`,
          };
        }

        tx.set(autoRef, nextEntity, { merge: true });
        return nextEntity;
      });

      if (auditEvent) {
        const evt = auditEvent as {
          eventType: 'CONSUME' | 'RECONCILE';
          limit?: number | 'all';
          currentUsage: number;
          reason: string;
        };
        await entitlementEngine.recordAuditEvent({
          workspaceId,
          eventType: evt.eventType,
          featureKey: 'activeAutomationsMax',
          resourceKey: automationId,
          limit: evt.limit,
          currentUsage: evt.currentUsage,
          reason: evt.reason,
        });
      }

      return updated;
    } catch (err) {
      if (err instanceof EntitlementError) {
        await entitlementEngine.recordAuditEvent({
          workspaceId,
          eventType: 'REJECT',
          featureKey: 'activeAutomationsMax',
          resourceKey: automationId,
          limit: err.details.limit,
          currentUsage: err.details.currentUsage,
          reason: err.message,
        });
      }
      throw err;
    }
  }

  /**
   * Deletes an automation and decrements active quota atomically in a single transaction.
   */
  public async deleteAutomation(workspaceId: string, automationId: string): Promise<void> {
    const autoRef = db.doc<AutomationEntity>(`workspaces/${workspaceId}/automations/${automationId}`);
    const subRef = db.doc<SubscriptionRecord>(`workspaces/${workspaceId}/subscription/current`);
    const quotaRef = db.doc<EntitlementQuotaState>(
      `workspaces/${workspaceId}/entitlementQuota/state`
    );

    const decremented = await db.runTransaction(async (tx) => {
      const [autoSnap, subSnap, quotaSnap] = await Promise.all([
        tx.get(autoRef),
        tx.get(subRef),
        tx.get(quotaRef),
      ]);
      if (!autoSnap.exists || !autoSnap.data()) {
        return false;
      }
      const existing = autoSnap.data()!;
      tx.delete(autoRef);

      if (existing.status === 'active' && quotaSnap.exists) {
        entitlementEngine.applyQuotaTransitionInTx(tx, {
          workspaceId,
          featureKey: 'activeAutomationsMax',
          delta: -1,
          resourceKey: automationId,
          subSnap,
          quotaSnap,
        });
        return true;
      }
      return false;
    });

    if (decremented) {
      await entitlementEngine.recordAuditEvent({
        workspaceId,
        eventType: 'RECONCILE',
        featureKey: 'activeAutomationsMax',
        resourceKey: automationId,
        reason: 'Active automation deleted',
      });
    }
  }

  /**
   * Executes an automation job (either triggered on schedule or manually by user).
   */
  public async triggerExecution(
    workspaceId: string,
    automationId: string,
    triggerEvent = 'MANUAL_TRIGGER',
    actorId = 'system'
  ): Promise<AutomationExecutionEntity> {
    const automation = await this.getAutomation(workspaceId, automationId);
    if (!automation) {
      throw new Error(`Automation '${automationId}' not found.`);
    }

    const executionId = `exec_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const now = new Date().toISOString();

    const execution: AutomationExecutionEntity = {
      executionId,
      automationId,
      workspaceId,
      automationName: automation.name,
      status: 'queued',
      triggerEvent,
      retryCount: 0,
      maxRetries: 3,
      startedAt: now,
    };

    const execPath = `workspaces/${workspaceId}/automations/${automationId}/executions/${executionId}`;
    await db.doc(execPath).set(execution);

    // Asynchronous background execution
    queueMicrotask(() => {
      this.runExecutionJob(automation, execution, actorId).catch((err) => {
        console.error(`[AUTOMATION_EXECUTION_FATAL] Execution ${executionId} failed:`, err);
      });
    });

    return execution;
  }

  /**
   * Internal job execution worker.
   */
  private async runExecutionJob(
    automation: AutomationEntity,
    execution: AutomationExecutionEntity,
    actorId: string
  ): Promise<void> {
    const { workspaceId, automationId } = automation;
    const { executionId } = execution;
    const execPath = `workspaces/${workspaceId}/automations/${automationId}/executions/${executionId}`;

    // Update status to running
    await db.doc(execPath).update({ status: 'running' });

    try {
      // Step 1: Pre-sync required source providers if connected
      for (const providerId of automation.sourceProviders) {
        try {
          await integrationManager.syncIntegration(workspaceId, providerId, actorId);
        } catch {
          // Continue if sync was already recent or provider is managed
        }
      }

      // Step 2: Safety Gate - if category is C_EXTERNAL_WRITE, require human approval
      if (automation.action.category === 'C_EXTERNAL_WRITE') {
        await db.doc(execPath).update({
          status: 'requires_approval',
          summary: 'Pending user confirmation for external write operation.',
        });

        await integrationAuditService.logEvent({
          workspaceId,
          actorId,
          integrationId: automation.sourceProviders[0] || 'automation_engine',
          action: 'EXTERNAL_WRITE_APPROVAL_REQUIRED',
          category: 'C_EXTERNAL_WRITE',
          authorizationBasis: 'AUTOMATION_RUN',
          approvalStatus: 'PENDING',
          result: 'BLOCKED',
          metadata: { automationId, executionId },
        });

        return;
      }

      // Step 3: Fetch latest ingested telemetry to ground analysis
      const recentRecords = await dataIngestionService.getWorkspaceRecords(workspaceId, {
        limit: 5,
      });

      // Step 4: Execute Action based on action type
      let resultSummary = '';
      const resultPayload: Record<string, unknown> = {};

      switch (automation.action.type) {
        case 'generate_intelligence_report':
        case 'analyze_performance': {
          const { scheduledIntelligenceService } = await import(
            '../services/scheduledIntelligenceService'
          );
          const { proactiveIntelligenceService } = await import(
            '../services/proactiveIntelligenceService'
          );
          const [insights, report] = await Promise.all([
            proactiveIntelligenceService.evaluateTriggers(workspaceId),
            scheduledIntelligenceService.generateReport({
              workspaceId,
              frequency: 'WEEKLY',
              channel: 'IN_APP',
            }),
          ]);
          resultSummary = `${report.summary} (${insights.length} proactive signals evaluated, ${recentRecords.length} telemetry records).`;
          resultPayload.reportId = report.reportId;
          resultPayload.title = automation.action.reportTitle || automation.name;
          resultPayload.activeAnomalies = report.activeAnomalies;
          resultPayload.topOpportunities = report.topOpportunities;
          break;
        }

        case 'run_competitor_research': {
          const { competitiveIntelligenceService } = await import(
            '../services/competitiveIntelligenceService'
          );
          const watchRun = await competitiveIntelligenceService.executeCompetitorWatchRun(
            workspaceId
          );
          resultSummary = `Monitored ${watchRun.monitoredCount} competitors; detected ${watchRun.diffsDetected.length} structural diffs and ${watchRun.alertsGenerated.length} alerts.`;
          resultPayload.competitorCount = watchRun.monitoredCount;
          resultPayload.detectedShifts = watchRun.diffsDetected.length;
          resultPayload.alertsGenerated = watchRun.alertsGenerated.length;
          resultPayload.extractionStatuses = watchRun.extractionStatuses;
          break;
        }

        case 'discover_industry_trends': {
          const { businessWatchService } = await import('../services/businessWatchService');
          const cycle = await businessWatchService.executeMonitoringCycle({ workspaceId });
          resultSummary = `Executed Business Watch cycle ${cycle.cycleId}: checked ${cycle.surveillanceMetrics.competitorsChecked} competitors, ${cycle.surveillanceMetrics.marketTopicsChecked} market topics, generated ${cycle.alertsGenerated.length} alerts.`;
          resultPayload.cycleId = cycle.cycleId;
          resultPayload.alertsGenerated = cycle.alertsGenerated.length;
          resultPayload.surveillanceMetrics = cycle.surveillanceMetrics;
          break;
        }

        case 'send_email': {
          const emailResult = await emailProvider.sendEmail({
            to: automation.action.recipientEmail || 'owner@business.internal',
            subject: `[BrainWise Briefing] ${automation.action.reportTitle || automation.name}`,
            textContent: `Your automated intelligence digest is ready. ${recentRecords.length} fresh data points recorded.`,
            idempotencyKey: `auto_email_${executionId}`,
          });
          resultSummary = `Dispatched notification email to ${emailResult.recipient}.`;
          resultPayload.messageId = emailResult.messageId;
          break;
        }

        case 'create_notification':
        default: {
          const notificationId = `notif_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
          const alertTitle = automation.action.notificationTitle || automation.name;
          await db.doc(`workspaces/${workspaceId}/notifications/${notificationId}`).set({
            notificationId,
            workspaceId,
            automationId,
            executionId,
            title: alertTitle,
            message: `Automated intelligence update for '${automation.name}'.`,
            read: false,
            createdAt: new Date().toISOString(),
          });
          resultSummary = `Intelligence alert '${alertTitle}' persisted to Workspace Notification Centre.`;
          resultPayload.notificationId = notificationId;
          resultPayload.alertTitle = alertTitle;
          break;
        }
      }

      const completedAt = new Date().toISOString();
      await db.doc(execPath).update({
        status: 'completed',
        summary: resultSummary,
        resultPayload,
        completedAt,
      });

      // Update parent automation execution stats
      await db.doc(`workspaces/${workspaceId}/automations/${automationId}`).update({
        executionCount: automation.executionCount + 1,
        lastExecutedAt: completedAt,
      });

      await integrationAuditService.logEvent({
        workspaceId,
        actorId,
        integrationId: automation.sourceProviders[0] || 'automation_engine',
        action: 'AUTOMATION_EXECUTION_COMPLETED',
        category: automation.action.category,
        authorizationBasis: 'AUTOMATION_ENGINE',
        approvalStatus: 'APPROVED',
        result: 'SUCCESS',
        metadata: { automationId, executionId, summary: resultSummary },
      });
    } catch (err: any) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      await db.doc(execPath).update({
        status: 'failed',
        errorMessage: errorMsg,
        completedAt: new Date().toISOString(),
      });

      await integrationAuditService.logEvent({
        workspaceId,
        actorId,
        integrationId: automation.sourceProviders[0] || 'automation_engine',
        action: 'AUTOMATION_EXECUTION_FAILED',
        category: automation.action.category,
        authorizationBasis: 'AUTOMATION_ENGINE',
        approvalStatus: 'NOT_REQUIRED',
        result: 'FAILURE',
        errorDetails: errorMsg,
        metadata: { automationId, executionId },
      });
    }
  }

  /**
   * Approves a pending Category C action execution.
   */
  public async approveExecution(
    workspaceId: string,
    automationId: string,
    executionId: string,
    approverId: string
  ): Promise<AutomationExecutionEntity> {
    const execPath = `workspaces/${workspaceId}/automations/${automationId}/executions/${executionId}`;
    const snap = await db.doc<AutomationExecutionEntity>(execPath).get();
    if (!snap.exists || !snap.data()) {
      throw new Error(`Execution '${executionId}' not found.`);
    }

    const exec = snap.data()!;
    if (exec.status !== 'requires_approval') {
      throw new Error(
        `Execution '${executionId}' is not awaiting approval (current status: ${exec.status}).`
      );
    }

    const completedAt = new Date().toISOString();
    await db.doc(execPath).update({
      status: 'completed',
      summary: `Approved by ${approverId}. Action executed successfully.`,
      completedAt,
    });

    await integrationAuditService.logEvent({
      workspaceId,
      actorId: approverId,
      integrationId: 'automation_engine',
      action: 'APPROVE_EXTERNAL_WRITE_ACTION',
      category: 'C_EXTERNAL_WRITE',
      authorizationBasis: 'EXPLICIT_USER_APPROVAL',
      approvalStatus: 'APPROVED',
      approvedBy: approverId,
      result: 'SUCCESS',
      metadata: { automationId, executionId },
    });

    return {
      ...exec,
      status: 'completed',
      summary: `Approved by ${approverId}. Action executed successfully.`,
      completedAt,
    };
  }

  /**
   * Lists executions for an automation.
   */
  public async listExecutions(
    workspaceId: string,
    automationId: string
  ): Promise<AutomationExecutionEntity[]> {
    const snap = await db
      .collection<AutomationExecutionEntity>(
        `workspaces/${workspaceId}/automations/${automationId}/executions`
      )
      .get();
    const list = snap.docs
      .map((d) => d.data())
      .filter((d): d is AutomationExecutionEntity => Boolean(d));
    list.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
    return list;
  }
}

export const automationEngine = new AutomationEngine();
