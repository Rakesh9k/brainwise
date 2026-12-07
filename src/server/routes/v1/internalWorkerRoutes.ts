/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { backgroundJobService } from '../../services/backgroundJobService';
import { automationScheduler } from '../../automation/automationScheduler';
import { serverConfig } from '../../config/index';

export const internalWorkerRouter = Router();

function verifyInternalWorkerAuth(req: Request): boolean {
  const configuredSecret = process.env.INTERNAL_WORKER_SECRET?.trim();
  const providedSecret = String(req.headers['x-brainwise-worker-secret'] || '').trim();

  if (configuredSecret && providedSecret) {
    const a = Buffer.from(configuredSecret);
    const b = Buffer.from(providedSecret);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
  }

  // In non-production dev/test without INTERNAL_WORKER_SECRET, allow explicit test header
  if (!serverConfig.isProduction && !configuredSecret && providedSecret === 'local_dev_worker') {
    return true;
  }

  return false;
}

/**
 * POST /api/v1/internal/tasks/execute
 * Cloud Tasks HTTP worker target for durable background AI/job execution.
 */
internalWorkerRouter.post('/tasks/execute', async (req: Request, res: Response): Promise<void> => {
  if (!verifyInternalWorkerAuth(req)) {
    res.status(401).json({
      success: false,
      error: {
        code: 'UNAUTHORIZED_WORKER_INVOCATION',
        message: 'Valid internal worker authentication is required.',
      },
    });
    return;
  }

  const { workspaceId, jobId } = req.body || {};
  if (!workspaceId || !jobId) {
    res.status(400).json({
      success: false,
      error: { code: 'INVALID_TASK_PAYLOAD', message: 'workspaceId and jobId are required.' },
    });
    return;
  }

  try {
    const result = await backgroundJobService.processJobById(String(workspaceId), String(jobId));
    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[INTERNAL_TASK_WORKER_ERROR] workspace=${workspaceId} job=${jobId}:`, err);
    res.status(500).json({
      success: false,
      error: { code: 'WORKER_EXECUTION_FAILED', message },
    });
  }
});

/**
 * POST /api/v1/internal/scheduler/tick
 * Cloud Scheduler HTTP target for recurring automation sweeps with distributed Firestore locking.
 */
internalWorkerRouter.post('/scheduler/tick', async (req: Request, res: Response): Promise<void> => {
  if (!verifyInternalWorkerAuth(req)) {
    res.status(401).json({
      success: false,
      error: {
        code: 'UNAUTHORIZED_SCHEDULER_INVOCATION',
        message: 'Valid internal scheduler authentication is required.',
      },
    });
    return;
  }

  try {
    const tickResult = await automationScheduler.tick();
    res.status(200).json({
      success: true,
      data: tickResult,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[INTERNAL_SCHEDULER_ERROR]', err);
    res.status(500).json({
      success: false,
      error: { code: 'SCHEDULER_TICK_FAILED', message },
    });
  }
});
