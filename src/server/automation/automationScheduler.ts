import { db } from '../db/firestore';
import { automationEngine } from './automationEngine';
import type { AutomationEntity } from './types';

function getScheduleIntervalMs(frequency?: string): number {
  switch ((frequency || '').toLowerCase()) {
    case 'hourly':
      return 60 * 60 * 1000;
    case 'weekly':
      return 7 * 24 * 60 * 60 * 1000;
    case 'monthly':
      return 30 * 24 * 60 * 60 * 1000;
    case 'daily':
    default:
      return 24 * 60 * 60 * 1000;
  }
}

/**
 * Persistent Background Scheduler
 * Evaluates scheduled workspace automations with atomic Firestore transaction locks
 * to prevent duplicate triggers across multi-instance Cloud Run deployments.
 */
export class AutomationScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  public lastTickStats: {
    lastRunAt?: string;
    workspacesScanned: number;
    triggeredCount: number;
    durationMs: number;
  } = { workspacesScanned: 0, triggeredCount: 0, durationMs: 0 };

  public start(pollIntervalMs = 60000): void {
    if (this.isRunning) return;
    this.isRunning = true;

    // Run immediately on start to recover any pending items
    this.tick().catch((err) => {
      console.error('[SCHEDULER_TICK_ERROR]', err);
    });

    this.timer = setInterval(() => {
      this.tick().catch((err) => {
        console.error('[SCHEDULER_TICK_ERROR]', err);
      });
    }, pollIntervalMs);

    // Unref so process can cleanly exit during tests
    if (this.timer.unref) {
      this.timer.unref();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.isRunning = false;
  }

  /**
   * Evaluates scheduled automations across active workspaces using an indexed collectionGroup query
   * and atomic Firestore transaction locks (eliminating O(W) full-workspace scans).
   */
  public async tick(
    nowDate: Date = new Date(),
    options: { maxWorkspacesPerTick?: number } = {}
  ): Promise<number> {
    const startMs = Date.now();
    let triggeredCount = 0;
    const scannedWorkspaces = new Set<string>();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const batchLimit = (options.maxWorkspacesPerTick ?? 100) * 2;

    try {
      const autoSnap = await db
        .collectionGroup<AutomationEntity & { nextRunAt?: string }>('automations')
        .where('status', '==', 'active')
        .limit(batchLimit)
        .get();

      for (const autoDoc of autoSnap.docs) {
        const auto = autoDoc.data();
        if (!auto || auto.triggerType !== 'schedule' || !auto.workspaceId) continue;
        const workspaceId = auto.workspaceId;
        scannedWorkspaces.add(workspaceId);

        const intervalMs = getScheduleIntervalMs(
          (auto.schedule as { frequency?: string } | undefined)?.frequency
        );
        const nextRunMs = auto.nextRunAt
          ? new Date(auto.nextRunAt).getTime()
          : auto.lastExecutedAt
            ? new Date(auto.lastExecutedAt).getTime() + intervalMs
            : 0;

        if (nowMs < nextRunMs) continue;

        // Atomic lock via Firestore transaction to prevent multi-instance duplicate execution
        const autoRef = db.doc<AutomationEntity & { nextRunAt?: string }>(
          `workspaces/${workspaceId}/automations/${auto.automationId}`
        );
        const claimed = await db.runTransaction(async (tx) => {
          const fresh = await tx.get(autoRef);
          const current = fresh.data();
          if (!fresh.exists || !current || current.status !== 'active') return false;
          const currentNextMs = current.nextRunAt
            ? new Date(current.nextRunAt).getTime()
            : current.lastExecutedAt
              ? new Date(current.lastExecutedAt).getTime() + intervalMs
              : 0;
          if (nowMs < currentNextMs) return false;

          tx.update(autoRef, {
            lastExecutedAt: nowIso,
            nextRunAt: new Date(nowMs + intervalMs).toISOString(),
            updatedAt: nowIso,
          });
          return true;
        });

        if (claimed) {
          try {
            await automationEngine.triggerExecution(workspaceId, auto.automationId, 'scheduler');
            triggeredCount += 1;
          } catch (err) {
            console.warn(
              `[SCHEDULER_EXECUTION_ERROR] workspace=${workspaceId} automation=${auto.automationId}:`,
              err instanceof Error ? err.message : err
            );
          }
        }
      }
    } catch (err) {
      console.error('[SCHEDULER_SCAN_ERROR]', err);
    }

    this.lastTickStats = {
      lastRunAt: nowIso,
      workspacesScanned: scannedWorkspaces.size,
      triggeredCount,
      durationMs: Date.now() - startMs,
    };

    return triggeredCount;
  }
}

export const automationScheduler = new AutomationScheduler();
