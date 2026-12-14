/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import { db } from '../db/firestore';
import { businessBrainService } from './businessBrainService';
import { knowledgeGraphService } from './knowledgeGraphService';
import { evidenceEngineService } from './evidenceEngineService';
import { memoryService } from './memoryService';
import { integrationManager } from '../integrations/integrationManager';
import { workspaceService } from './workspaceService';

export type ConsentPurpose =
  | 'DATA_PROCESSING'
  | 'AI_ANALYSIS'
  | 'EXTERNAL_INTEGRATION_SYNC'
  | 'CROSS_CUSTOMER_ANONYMIZED_BENCHMARKING';

export interface ConsentRecordEntity {
  consentId: string;
  workspaceId: string;
  userId: string;
  purpose: ConsentPurpose;
  granted: boolean;
  legalBasis: 'DPDPA_2023_SEC_6' | 'GDPR_ART_6_1_A' | 'CONTRACTUAL_NECESSITY';
  policyVersion: string;
  grantedAt: string;
  revokedAt?: string;
  updatedAt: string;
}

export interface DataAccessAuditEntity {
  auditId: string;
  workspaceId: string;
  actorUserId: string;
  action:
    | 'WORKSPACE_DATA_EXPORTED'
    | 'CASCADING_ERASURE_EXECUTED'
    | 'CONSENT_UPDATED'
    | 'CONSENT_REVOKED'
    | 'SENSITIVE_BRAIN_ACCESSED';
  resource: string;
  metadata?: Record<string, unknown>;
  timestamp: string;
}

const ERASABLE_SUBCOLLECTIONS = [
  'businessFacts',
  'businessFactHistory',
  'knowledgeGraphEdges',
  'knowledgeIndex', // Embeddings treated as sensitive business information
  'evidence_findings',
  'evidence_graph_edges',
  'evidenceLake',
  'outcomeEvents',
  'imported_data',
  'aiRequests',
  'aiExecutions',
  'aiResults',
  'researchReports',
  'experiments',
  'episodicMemory',
  'strategicMemory',
  'workingMemory',
  'proactiveInsights',
  'marketWatchAlerts',
  'webhookEvents',
];

export class WorkspacePrivacyService {
  public async recordConsent(params: {
    workspaceId: string;
    userId: string;
    purpose: ConsentPurpose;
    granted: boolean;
    legalBasis?: ConsentRecordEntity['legalBasis'];
    policyVersion?: string;
  }): Promise<ConsentRecordEntity> {
    const {
      workspaceId,
      userId,
      purpose,
      granted,
      legalBasis = 'DPDPA_2023_SEC_6',
      policyVersion = '2026.1',
    } = params;
    const now = new Date().toISOString();
    const consentId = `cons_${purpose.toLowerCase()}`;

    const record: ConsentRecordEntity = {
      consentId,
      workspaceId,
      userId,
      purpose,
      granted,
      legalBasis,
      policyVersion,
      grantedAt: now,
      revokedAt: granted ? undefined : now,
      updatedAt: now,
    };

    await db
      .doc<ConsentRecordEntity>(`workspaces/${workspaceId}/consentRecords/${consentId}`)
      .set(record);

    await this.recordDataAccessAudit({
      workspaceId,
      actorUserId: userId,
      action: granted ? 'CONSENT_UPDATED' : 'CONSENT_REVOKED',
      resource: `consentRecords/${consentId}`,
      metadata: { purpose, granted, policyVersion },
    });

    return record;
  }

  public async getConsentRecords(workspaceId: string): Promise<ConsentRecordEntity[]> {
    const snap = await db
      .collection<ConsentRecordEntity>(`workspaces/${workspaceId}/consentRecords`)
      .get();
    return snap.docs.map((d) => d.data()).filter((d): d is ConsentRecordEntity => Boolean(d));
  }

  public async hasCrossCustomerLearningConsent(workspaceId: string): Promise<boolean> {
    const snap = await db
      .doc<ConsentRecordEntity>(
        `workspaces/${workspaceId}/consentRecords/cons_cross_customer_anonymized_benchmarking`
      )
      .get();
    return Boolean(snap.exists && snap.data()?.granted === true);
  }

  public async recordDataAccessAudit(params: {
    workspaceId: string;
    actorUserId: string;
    action: DataAccessAuditEntity['action'];
    resource: string;
    metadata?: Record<string, unknown>;
  }): Promise<DataAccessAuditEntity> {
    const now = new Date().toISOString();
    const auditId = `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const entry: DataAccessAuditEntity = {
      auditId,
      ...params,
      timestamp: now,
    };
    await db
      .doc<DataAccessAuditEntity>(`workspaces/${params.workspaceId}/dataAccessAudits/${auditId}`)
      .set(entry);
    return entry;
  }

  public async listDataAccessAudits(
    workspaceId: string,
    limit = 50
  ): Promise<DataAccessAuditEntity[]> {
    const snap = await db
      .collection<DataAccessAuditEntity>(`workspaces/${workspaceId}/dataAccessAudits`)
      .orderBy('timestamp', 'desc')
      .limit(limit)
      .get();
    return snap.docs.map((d) => d.data()).filter((d): d is DataAccessAuditEntity => Boolean(d));
  }

  /**
   * Full workspace portability export (DPDPA / GDPR Art. 20).
   * Strictly excludes encrypted OAuth secrets and raw vector embedding arrays.
   */
  public async exportWorkspaceData(
    workspaceId: string,
    actorUserId: string
  ): Promise<{
    exportedAt: string;
    workspaceId: string;
    profile: unknown;
    facts: { current: unknown[]; historical: unknown[] };
    knowledgeGraphEdges: unknown[];
    evidenceFindings: unknown[];
    episodicMemory: unknown[];
    strategicMemory: unknown[];
    outcomeEvents: unknown[];
    consentRecords: ConsentRecordEntity[];
  }> {
    const [
      profile,
      facts,
      edges,
      evidenceFindings,
      episodicMemory,
      strategicMemory,
      consentRecords,
      outcomeSnap,
    ] = await Promise.all([
      businessBrainService.getProfile(workspaceId),
      businessBrainService.listFacts(workspaceId, { includeHistorical: true }),
      knowledgeGraphService.listAllEdges(workspaceId),
      evidenceEngineService.getFindings(workspaceId),
      memoryService.listEpisodes(workspaceId, { limit: 100 }),
      memoryService.listStrategicItems(workspaceId),
      this.getConsentRecords(workspaceId),
      db.collection(`workspaces/${workspaceId}/outcomeEvents`).get(),
    ]);

    await this.recordDataAccessAudit({
      workspaceId,
      actorUserId,
      action: 'WORKSPACE_DATA_EXPORTED',
      resource: `workspaces/${workspaceId}`,
      metadata: {
        factsCount: facts.current.length + facts.historical.length,
        edgesCount: edges.length,
        evidenceCount: evidenceFindings.length,
      },
    });

    return {
      exportedAt: new Date().toISOString(),
      workspaceId,
      profile,
      facts,
      knowledgeGraphEdges: edges,
      evidenceFindings,
      episodicMemory,
      strategicMemory,
      outcomeEvents: outcomeSnap.docs.map((d) => d.data()),
      consentRecords,
    };
  }

  /**
   * Executes full cascading erasure across integrations, embeddings, knowledge graph,
   * evidence, memory, and core Business Brain while preserving statutory tax/audit receipts.
   */
  public async executeCascadingErasure(
    workspaceId: string,
    actorUserId: string
  ): Promise<{
    workspaceId: string;
    erasedAt: string;
    purgedCollections: string[];
    deletedDocumentsCount: number;
    integrationsDisconnected: number;
    deletionReceiptId: string;
  }> {
    const now = new Date().toISOString();
    const deletionReceiptId = `del_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    // 1. Disconnect and revoke all external integrations & encrypted OAuth credentials
    const connections = await integrationManager.listConnections(workspaceId);
    let integrationsDisconnected = 0;
    for (const conn of connections) {
      await integrationManager
        .disconnectIntegration(workspaceId, conn.integrationId, actorUserId)
        .catch(() => {});
      integrationsDisconnected++;
    }

    // 2. Purge all intelligence, graph, embedding, evidence, and learning subcollections
    let deletedDocumentsCount = 0;
    const purgedCollections: string[] = [];

    for (const subCol of ERASABLE_SUBCOLLECTIONS) {
      const snap = await db.collection(`workspaces/${workspaceId}/${subCol}`).get();
      if (!snap.empty) {
        for (const doc of snap.docs) {
          await db
            .doc(`workspaces/${workspaceId}/${subCol}/${doc.id}`)
            .delete()
            .catch(() => {});
          deletedDocumentsCount++;
        }
        purgedCollections.push(subCol);
      }
    }

    // 3. Execute core DPDPA erasure (profile, competitors, goals, workspace archive)
    const coreErasure = await workspaceService
      .executeDpdpaDataErasure(workspaceId, actorUserId)
      .catch(() => null);

    // 4. Record immutable deletion receipt in dataAccessAudits
    await this.recordDataAccessAudit({
      workspaceId,
      actorUserId,
      action: 'CASCADING_ERASURE_EXECUTED',
      resource: `workspaces/${workspaceId}`,
      metadata: {
        deletionReceiptId,
        purgedCollections,
        deletedDocumentsCount,
        integrationsDisconnected,
      },
    });

    return {
      ...(coreErasure || {}),
      workspaceId,
      erasedAt: now,
      purgedCollections,
      deletedDocumentsCount,
      integrationsDisconnected,
      deletionReceiptId,
    };
  }
}

export const workspacePrivacyService = new WorkspacePrivacyService();
