/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { db } from '../db/firestore';
import { aiJobRepository } from '../repositories/aiJobRepository';
import { aiOrchestrationService } from './aiOrchestrationService';
import type { AiJobEntity } from '../types/api';

export class BackgroundJobService {
  /**
   * Creates a durable background job persisted in Firestore.
   * Dispatches via Cloud Tasks HTTP target when CLOUD_TASKS_HANDLER_URL is configured,
   * or falls back to durable in-process execution + startup recovery for local/dev.
   */
  public async createJob(params: {
    workspaceId: string;
    userId: string;
    jobType: AiJobEntity['jobType'];
    inputPayload: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<AiJobEntity> {
    const { workspaceId, userId, jobType, inputPayload, idempotencyKey } = params;

    if (idempotencyKey) {
      const existing = await aiJobRepository.listByWorkspace(workspaceId);
      const match = existing.find((j) => (j as any).idempotencyKey === idempotencyKey);
      if (match) return match;
    }

    const jobId = `job_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const now = new Date().toISOString();

    const job: AiJobEntity = {
      jobId,
      workspaceId,
      userId,
      jobType,
      status: 'queued',
      creditsConsumed: 0,
      inputPayload: idempotencyKey ? { ...inputPayload, idempotencyKey } : inputPayload,
      createdAt: now,
    };

    await aiJobRepository.create(job);

    // Durable execution: prefer Google Cloud Tasks queue in production, else authenticated HTTP/local worker
    const cloudTasksHandlerUrl = process.env.CLOUD_TASKS_HANDLER_URL?.trim();
    const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.K_SERVICE);
    if (cloudTasksHandlerUrl) {
      try {
        await this.enqueueCloudTask(cloudTasksHandlerUrl, job);
      } catch (err) {
        if (isProd) {
          console.error(`[CLOUD_TASKS_ENQUEUE_ERROR] Job ${jobId}:`, err);
          await aiJobRepository.updateStatus(workspaceId, jobId, {
            status: 'failed',
            errorMessage: `Failed to enqueue Cloud Task: ${err instanceof Error ? err.message : String(err)}`,
            completedAt: new Date().toISOString(),
          });
          throw err;
        }
        console.warn(
          `[CLOUD_TASKS_DISPATCH_FALLBACK] Falling back to local execution for ${jobId}:`,
          err
        );
        queueMicrotask(() => {
          this.processJobWithLease(job).catch((e) =>
            console.error(`[BACKGROUND_JOB_ERROR] Job ${job.jobId}:`, e)
          );
        });
      }
    } else {
      if (isProd) {
        const message = 'CLOUD_TASKS_HANDLER_URL is required for durable production job execution.';
        await aiJobRepository.updateStatus(workspaceId, jobId, {
          status: 'failed',
          errorMessage: message,
          completedAt: new Date().toISOString(),
        });
        throw new Error(message);
      }
      queueMicrotask(() => {
        this.processJobWithLease(job).catch((err) => {
          console.error(`[BACKGROUND_JOB_ERROR] Job ${job.jobId} failed:`, err);
        });
      });
    }

    return job;
  }

  private async enqueueCloudTask(handlerUrl: string, job: AiJobEntity): Promise<void> {
    const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT;
    const location = process.env.CLOUD_TASKS_LOCATION || 'asia-south1';
    const queue = process.env.CLOUD_TASKS_QUEUE || 'brainwise-ai-jobs';
    const workerSecret = process.env.INTERNAL_WORKER_SECRET?.trim();
    const useCloudTasksApi =
      Boolean(process.env.CLOUD_TASKS_QUEUE_PATH) || Boolean(process.env.K_SERVICE && projectId);

    const payloadBody = JSON.stringify({ workspaceId: job.workspaceId, jobId: job.jobId });

    if (useCloudTasksApi && projectId) {
      const queuePath =
        process.env.CLOUD_TASKS_QUEUE_PATH ||
        `projects/${projectId}/locations/${location}/queues/${queue}`;
      const { GoogleAuth } = await import('google-auth-library');
      const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
      const client = await auth.getClient();
      const tokenRes = await client.getAccessToken();
      const accessToken = typeof tokenRes === 'string' ? tokenRes : tokenRes?.token;
      if (!accessToken) {
        throw new Error('Failed to acquire Google Cloud access token for Cloud Tasks API.');
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-BrainWise-Job-Id': job.jobId,
        'X-BrainWise-Workspace-Id': job.workspaceId,
      };
      if (workerSecret) headers['x-brainwise-worker-secret'] = workerSecret;

      const taskRes = await fetch(`https://cloudtasks.googleapis.com/v2/${queuePath}/tasks`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          task: {
            httpRequest: {
              httpMethod: 'POST',
              url: handlerUrl,
              headers,
              body: Buffer.from(payloadBody).toString('base64'),
            },
          },
        }),
      });
      if (!taskRes.ok) {
        const errText = await taskRes.text().catch(() => '');
        throw new Error(`Cloud Tasks API responded with ${taskRes.status}: ${errText}`);
      }
      return;
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-BrainWise-Job-Id': job.jobId,
      'X-BrainWise-Workspace-Id': job.workspaceId,
    };
    if (workerSecret) {
      headers['x-brainwise-worker-secret'] = workerSecret;
    }

    const res = await fetch(handlerUrl, {
      method: 'POST',
      headers,
      body: payloadBody,
    });
    if (!res.ok) {
      throw new Error(`Cloud Tasks handler responded with ${res.status}`);
    }
  }

  /**
   * Processes a job by ID (invoked by Cloud Tasks HTTP worker or recovery).
   */
  public async processJobById(
    workspaceId: string,
    jobId: string
  ): Promise<{ executed: boolean; status: string; reason?: string }> {
    const job = await aiJobRepository.findById(workspaceId, jobId);
    if (!job) {
      throw new Error(`Job '${jobId}' not found in workspace '${workspaceId}'`);
    }
    return await this.processJobWithLease(job);
  }

  /**
   * Recovers queued or stale `processing` jobs across workspaces after instance restarts.
   * Respects lease expiration (`leaseExpiresAt`) so active workers on other instances are not stolen.
   */
  public async recoverStaleJobs(staleThresholdMs = 5 * 60 * 1000): Promise<number> {
    let recovered = 0;
    const nowMs = Date.now();
    try {
      const wsSnap = await db.collection('workspaces').get();
      for (const wsDoc of wsSnap.docs) {
        const jobs = await aiJobRepository.listByWorkspace(wsDoc.id);
        for (const job of jobs) {
          const leaseExpiresMs = Number((job as any).leaseExpiresAt || 0);
          if (leaseExpiresMs > nowMs) {
            continue; // Active lease held by another worker instance
          }
          const createdMs = new Date(job.createdAt).getTime();
          const isStaleProcessing =
            job.status === 'processing' &&
            Number.isFinite(createdMs) &&
            nowMs - createdMs > staleThresholdMs;
          if (job.status === 'queued' || isStaleProcessing) {
            const res = await this.processJobWithLease(job).catch((err) => {
              console.error(`[JOB_RECOVERY_ERROR] Job ${job.jobId}:`, err);
              return { executed: false, status: job.status };
            });
            if (res.executed) recovered += 1;
          }
        }
      }
    } catch (err) {
      console.warn('[JOB_RECOVERY_SCAN_ERROR]', err);
    }
    return recovered;
  }

  public async getJob(workspaceId: string, jobId: string): Promise<AiJobEntity | null> {
    return await aiJobRepository.findById(workspaceId, jobId);
  }

  public async listJobs(workspaceId: string): Promise<AiJobEntity[]> {
    return await aiJobRepository.listByWorkspace(workspaceId);
  }

  public async cancelJob(workspaceId: string, jobId: string): Promise<AiJobEntity> {
    const job = await this.getJob(workspaceId, jobId);
    if (!job) throw new Error(`Job '${jobId}' not found in workspace '${workspaceId}'`);

    if (job.status === 'completed') {
      throw new Error(`Cannot cancel job '${jobId}' because it has already completed.`);
    }

    const jobRef = db.doc<AiJobEntity>(`workspaces/${workspaceId}/aiJobs/${jobId}`);
    const updated = await db.runTransaction(async (tx) => {
      const snap = await tx.get(jobRef);
      const current = snap.data();
      if (!snap.exists || !current)
        throw new Error(`Job '${jobId}' not found in workspace '${workspaceId}'`);
      if (current.status === 'completed') {
        throw new Error(`Cannot cancel job '${jobId}' because it has already completed.`);
      }
      const cancelled: AiJobEntity = {
        ...current,
        status: 'cancelled',
        completedAt: new Date().toISOString(),
      };
      tx.set(jobRef, cancelled);
      return cancelled;
    });
    return updated;
  }

  private async processJobWithLease(
    job: AiJobEntity,
    leaseDurationMs = 120_000
  ): Promise<{ executed: boolean; status: string; reason?: string }> {
    const { workspaceId, jobId } = job;
    const jobRef = db.doc<
      AiJobEntity & { leaseOwner?: string; leaseExpiresAt?: number; attemptCount?: number }
    >(`workspaces/${workspaceId}/aiJobs/${jobId}`);
    const leaseOwner = `worker_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
    const nowMs = Date.now();

    const claimed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(jobRef);
      const current = snap.data();
      if (!snap.exists || !current) return { ok: false, reason: 'NOT_FOUND', status: 'missing' };
      if (current.status === 'completed' || current.status === 'cancelled') {
        return { ok: false, reason: 'TERMINAL_STATE', status: current.status };
      }
      if (current.status === 'processing' && Number(current.leaseExpiresAt || 0) > nowMs) {
        return { ok: false, reason: 'ACTIVE_LEASE_HELD', status: current.status };
      }
      const attempts = Number(current.attemptCount || 0) + 1;
      if (attempts > 3) {
        tx.set(jobRef, {
          ...current,
          status: 'failed',
          errorMessage: 'Max retry attempts (3) exceeded (dead-lettered)',
          completedAt: new Date().toISOString(),
        });
        return { ok: false, reason: 'MAX_RETRIES_EXCEEDED', status: 'failed' };
      }
      tx.set(jobRef, {
        ...current,
        status: 'processing',
        leaseOwner,
        leaseExpiresAt: nowMs + leaseDurationMs,
        attemptCount: attempts,
      });
      return { ok: true, status: 'processing' };
    });

    if (!claimed.ok) {
      return { executed: false, status: claimed.status, reason: claimed.reason };
    }

    await this.processJob(job, leaseOwner);
    return { executed: true, status: 'completed' };
  }

  /**
   * Lease-fenced job commit: verifies the caller still owns `leaseOwner` before writing
   * terminal state so expired workers cannot overwrite newer workers' results.
   */
  public async commitJobWithLeaseFence(
    workspaceId: string,
    jobId: string,
    leaseOwner: string | undefined,
    patch: Partial<AiJobEntity> & { status: AiJobEntity['status'] }
  ): Promise<boolean> {
    const jobRef = db.doc<AiJobEntity & { leaseOwner?: string }>(
      `workspaces/${workspaceId}/aiJobs/${jobId}`
    );

    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(jobRef);
      const current = snap.data();
      if (!snap.exists || !current) return false;
      if (current.status === 'cancelled') return false;
      if (!leaseOwner) return false;
      if (current.leaseOwner && current.leaseOwner !== leaseOwner) {
        console.warn(
          `[LEASE_FENCE_REJECTED] Stale worker '${leaseOwner}' blocked from overwriting job '${jobId}' owned by '${current.leaseOwner}'.`
        );
        return false;
      }
      const leaseExpiresAt = Number(
        (current as AiJobEntity & { leaseExpiresAt?: number }).leaseExpiresAt || 0
      );
      if (leaseExpiresAt > 0 && leaseExpiresAt <= Date.now()) {
        console.warn(
          `[LEASE_FENCE_REJECTED] Expired worker '${leaseOwner}' blocked from overwriting job '${jobId}'.`
        );
        return false;
      }
      tx.set(jobRef, { ...current, ...patch });
      return true;
    });
  }

  private async processJob(job: AiJobEntity, leaseOwner?: string): Promise<void> {
    const { workspaceId, jobId, jobType, inputPayload, userId } = job;

    try {
      if (jobType === 'dossier') {
        const result = await aiOrchestrationService.generateDossier({
          workspaceId,
          userId,
          ideaSummary: String(inputPayload.ideaSummary || 'Market Research'),
          industry: String(inputPayload.industry || 'Technology'),
          targetMarket: String(inputPayload.targetMarket || 'Consumer'),
          geography: String(inputPayload.geography || 'Global'),
          depth: inputPayload.depth as any,
        });

        await this.commitJobWithLeaseFence(workspaceId, jobId, leaseOwner, {
          status: 'completed',
          resultPayload: { reportId: result.report.reportId, title: result.report.title },
          creditsConsumed: result.creditsDeducted,
          modelUsed: result.modelUsed,
          completedAt: new Date().toISOString(),
        });
      } else if (jobType === 'brand-asset') {
        const result = await aiOrchestrationService.generateBrandAssetSvg({
          workspaceId,
          userId,
          name: String(inputPayload.name || 'Brand Identity'),
          category: (inputPayload.category as any) || 'Logos',
          conceptPrompt: String(inputPayload.conceptPrompt || 'Modern premium logo'),
        });

        await this.commitJobWithLeaseFence(workspaceId, jobId, leaseOwner, {
          status: 'completed',
          resultPayload: { assetId: result.asset.assetId, name: result.asset.name },
          creditsConsumed: result.creditsDeducted,
          modelUsed: result.modelUsed,
          completedAt: new Date().toISOString(),
        });
      } else {
        await this.commitJobWithLeaseFence(workspaceId, jobId, leaseOwner, {
          status: 'completed',
          resultPayload: { message: `Completed processing for ${jobType}` },
          completedAt: new Date().toISOString(),
        });
      }
    } catch (err) {
      const attempts = Number((job as AiJobEntity & { attemptCount?: number }).attemptCount || 0);
      if (attempts < 3) {
        await this.commitJobWithLeaseFence(workspaceId, jobId, leaseOwner, {
          status: 'queued',
          errorMessage: err instanceof Error ? err.message : 'Unknown background processing error',
          completedAt: undefined,
          ...({ leaseOwner: undefined, leaseExpiresAt: undefined } as any),
        });
        throw err instanceof Error ? err : new Error('Unknown background processing error');
      }
      await this.commitJobWithLeaseFence(workspaceId, jobId, leaseOwner, {
        status: 'failed',
        errorMessage: 'Max retry attempts (3) exceeded (dead-lettered)',
        completedAt: new Date().toISOString(),
        ...({ leaseOwner: undefined, leaseExpiresAt: undefined } as any),
      });
    }
  }
}

export const backgroundJobService = new BackgroundJobService();
