/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import { db, type DbDocumentSnapshot, type DbTransaction } from '../db/firestore';
import { subscriptionEngine } from './subscriptionEngine';
import { getPlan } from './pricingConfig';
import type { EntitlementCheckResult, PlanFeatureLimits, SubscriptionRecord } from './types';

export type QuotaFeatureKey = 'competitorsMax' | 'integrationsMax' | 'activeAutomationsMax';

export interface QuotaReservationEntry {
  reservationId: string;
  featureKey: QuotaFeatureKey;
  resourceKey?: string;
  idempotencyKey?: string;
  expiresAtMs: number;
  createdAt: string;
}

export interface ConsumedQuotaEntry {
  featureKey: QuotaFeatureKey;
  resourceKey: string;
  consumedAt: string;
}

export interface EntitlementQuotaState {
  [key: string]: unknown;
  workspaceId: string;
  counts: {
    competitors: number;
    integrations: number;
    activeAutomations: number;
  };
  reservations: Record<string, QuotaReservationEntry>;
  consumedKeys: Record<string, ConsumedQuotaEntry>;
  initialized: boolean;
  updatedAt: string;
}

export type EntitlementEventType = 'RESERVE' | 'CONSUME' | 'RELEASE' | 'REJECT' | 'RECONCILE';

export interface EntitlementEventRecord {
  [key: string]: unknown;
  eventId: string;
  workspaceId: string;
  eventType: EntitlementEventType;
  featureKey: string;
  reservationId?: string;
  resourceKey?: string;
  idempotencyKey?: string;
  limit?: number | 'unlimited' | 'all';
  currentUsage?: number;
  reason?: string;
  createdAt: string;
}

export class EntitlementError extends Error {
  public readonly statusCode = 403;
  public readonly code = 'ENTITLEMENT_RESTRICTED';
  public readonly details: {
    featureKey: string;
    limit?: number | 'unlimited' | 'all';
    currentUsage?: number;
    upgradeRequired: boolean;
    recommendedPlan?: string;
  };

  constructor(
    message: string,
    details: {
      featureKey: string;
      limit?: number | 'unlimited' | 'all';
      currentUsage?: number;
      upgradeRequired?: boolean;
      recommendedPlan?: string;
    }
  ) {
    super(message);
    this.name = 'EntitlementError';
    this.details = {
      featureKey: details.featureKey,
      limit: details.limit,
      currentUsage: details.currentUsage,
      upgradeRequired: details.upgradeRequired ?? true,
      recommendedPlan: details.recommendedPlan,
    };
  }
}

function featureToCounterField(featureKey: QuotaFeatureKey): keyof EntitlementQuotaState['counts'] {
  if (featureKey === 'competitorsMax') return 'competitors';
  if (featureKey === 'integrationsMax') return 'integrations';
  return 'activeAutomations';
}

export class EntitlementEngine {
  public async checkEntitlement(
    workspaceId: string,
    featureKey: keyof PlanFeatureLimits | string,
    currentUsage = 0
  ): Promise<EntitlementCheckResult> {
    const subscription = await subscriptionEngine.getSubscription(workspaceId);

    // If subscription is expired or cancelled, fall back to free plan limits
    const planId =
      subscription.status === 'active' || subscription.status === 'cancellation_scheduled'
        ? subscription.planId
        : 'free';

    const plan = getPlan(planId);

    // 1. Check Department Access
    if (plan.departmentAccess.includes(featureKey)) {
      return {
        allowed: true,
        limit: 'unlimited',
      };
    }

    // 2. Check boolean features
    if (featureKey in plan.limits) {
      const limitVal = plan.limits[featureKey as keyof PlanFeatureLimits];

      if (typeof limitVal === 'boolean') {
        if (limitVal) {
          return { allowed: true };
        }
        return {
          allowed: false,
          reason: `Feature '${featureKey}' is not included in the ${plan.name} plan. Upgrade required.`,
          upgradeRequired: true,
          recommendedPlan: 'professional',
        };
      }

      // 3. Check numerical/unlimited limits
      if (limitVal === 'unlimited' || limitVal === 'all') {
        return {
          allowed: true,
          limit: 'unlimited',
          currentUsage,
        };
      }

      if (typeof limitVal === 'number') {
        if (currentUsage < limitVal) {
          return {
            allowed: true,
            limit: limitVal,
            currentUsage,
          };
        }
        return {
          allowed: false,
          reason: `Plan limit reached for '${featureKey}'. Current: ${currentUsage}, Limit: ${limitVal} in ${plan.name} plan.`,
          limit: limitVal,
          currentUsage,
          upgradeRequired: true,
          recommendedPlan: planId === 'starter' ? 'professional' : 'business',
        };
      }
    }

    // Default allow for unrecognized non-restricted keys
    return {
      allowed: true,
    };
  }

  public createMiddleware(
    featureKey: keyof PlanFeatureLimits | string,
    getCurrentUsage?: (req: Request, workspaceId: string) => Promise<number> | number
  ) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const workspaceId =
          req.workspace?.workspaceId ||
          req.params.workspaceId ||
          (req.body && req.body.workspaceId) ||
          (req.query && (req.query.workspaceId as string));

        if (!workspaceId) {
          res.status(400).json({
            status: 'error',
            error: {
              code: 'MISSING_WORKSPACE_ID',
              message: 'Workspace ID required for entitlement check',
            },
          });
          return;
        }

        const currentUsage = getCurrentUsage ? await getCurrentUsage(req, workspaceId) : 0;
        const result = await this.checkEntitlement(workspaceId, featureKey, currentUsage);
        if (!result.allowed) {
          res.status(403).json({
            status: 'error',
            error: {
              code: 'ENTITLEMENT_RESTRICTED',
              message: result.reason,
              details: {
                featureKey,
                limit: result.limit,
                currentUsage: result.currentUsage,
                upgradeRequired: result.upgradeRequired,
                recommendedPlan: result.recommendedPlan,
              },
            },
          });
          return;
        }

        next();
      } catch (err: unknown) {
        next(err);
      }
    };
  }

  private async recordEvent(event: {
    workspaceId: string;
    eventType: EntitlementEventType;
    featureKey: string;
    reservationId?: string;
    resourceKey?: string;
    idempotencyKey?: string;
    limit?: number | 'unlimited' | 'all';
    currentUsage?: number;
    reason?: string;
  }): Promise<void> {
    const eventId = `entevt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const record: EntitlementEventRecord = {
      ...event,
      eventId,
      createdAt: new Date().toISOString(),
    };
    await db
      .doc<EntitlementEventRecord>(`workspaces/${event.workspaceId}/entitlementEvents/${eventId}`)
      .set(record)
      .catch(() => {});
  }

  public async listEvents(workspaceId: string): Promise<EntitlementEventRecord[]> {
    const snap = await db
      .collection<EntitlementEventRecord>(`workspaces/${workspaceId}/entitlementEvents`)
      .get();
    return snap.docs.map((d) => d.data()!).filter(Boolean);
  }

  public async getQuotaState(workspaceId: string): Promise<EntitlementQuotaState | null> {
    const snap = await db
      .doc<EntitlementQuotaState>(`workspaces/${workspaceId}/entitlementQuota/state`)
      .get();
    return snap.exists && snap.data() ? snap.data()! : null;
  }

  /**
   * Fails closed if subscription lookup fails or feature is not permitted on current plan.
   */
  public async assertFeatureEntitlement(
    workspaceId: string,
    featureKey: keyof PlanFeatureLimits | string
  ): Promise<void> {
    const result = await this.checkEntitlement(workspaceId, featureKey);
    if (!result.allowed) {
      await this.recordEvent({
        workspaceId,
        eventType: 'REJECT',
        featureKey: String(featureKey),
        limit: result.limit,
        currentUsage: result.currentUsage,
        reason: result.reason,
      });
      throw new EntitlementError(
        result.reason || `Feature '${String(featureKey)}' requires a plan upgrade.`,
        {
          featureKey: String(featureKey),
          limit: result.limit,
          currentUsage: result.currentUsage,
          upgradeRequired: true,
          recommendedPlan: result.recommendedPlan,
        }
      );
    }
  }

  /**
   * Atomically reserves a quota slot inside a Firestore transaction.
   * Supports idempotency keys, resource-level deduplication, expired reservation recovery,
   * lazy initial reconciliation, and fail-closed subscription lookup.
   */
  public async reserveQuotaSlot(params: {
    workspaceId: string;
    featureKey: QuotaFeatureKey;
    resourceKey?: string;
    idempotencyKey?: string;
    ttlMs?: number;
    getInitialCounts?: () => Promise<Partial<EntitlementQuotaState['counts']>>;
  }): Promise<{
    reservationId: string;
    alreadyReservedOrConsumed: boolean;
    limit: number | 'unlimited' | 'all';
  }> {
    const {
      workspaceId,
      featureKey,
      resourceKey,
      idempotencyKey,
      ttlMs = 15 * 60 * 1000,
      getInitialCounts,
    } = params;

    if (!workspaceId) {
      throw new Error('MISSING_WORKSPACE_ID: Workspace ID is required for quota reservation');
    }

    const existingQuotaSnap = await db
      .doc<EntitlementQuotaState>(`workspaces/${workspaceId}/entitlementQuota/state`)
      .get();
    const initialCounts =
      !existingQuotaSnap.exists && getInitialCounts ? await getInitialCounts() : {};

    const quotaRef = db.doc<EntitlementQuotaState>(
      `workspaces/${workspaceId}/entitlementQuota/state`
    );
    const subRef = db.doc<SubscriptionRecord>(`workspaces/${workspaceId}/subscription/current`);

    try {
      const outcome = await db.runTransaction(async (tx) => {
        const [subSnap, quotaSnap] = await Promise.all([tx.get(subRef), tx.get(quotaRef)]);

        const subscription = subSnap.exists && subSnap.data() ? subSnap.data()! : null;
        const planId =
          subscription &&
          (subscription.status === 'active' || subscription.status === 'cancellation_scheduled')
            ? subscription.planId
            : 'free';
        const plan = getPlan(planId);
        const limitVal = plan.limits[featureKey];

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();

        const currentState: EntitlementQuotaState =
          quotaSnap.exists && quotaSnap.data()
            ? {
                workspaceId,
                counts: {
                  competitors: quotaSnap.data()!.counts?.competitors ?? 0,
                  integrations: quotaSnap.data()!.counts?.integrations ?? 0,
                  activeAutomations: quotaSnap.data()!.counts?.activeAutomations ?? 0,
                },
                reservations: { ...(quotaSnap.data()!.reservations || {}) },
                consumedKeys: { ...(quotaSnap.data()!.consumedKeys || {}) },
                initialized: true,
                updatedAt: nowIso,
              }
            : {
                workspaceId,
                counts: {
                  competitors: initialCounts.competitors ?? 0,
                  integrations: initialCounts.integrations ?? 0,
                  activeAutomations: initialCounts.activeAutomations ?? 0,
                },
                reservations: {},
                consumedKeys: {},
                initialized: true,
                updatedAt: nowIso,
              };

        // Purge expired reservations (expiry recovery)
        for (const [resId, entry] of Object.entries(currentState.reservations)) {
          if (entry.expiresAtMs <= nowMs) {
            delete currentState.reservations[resId];
          }
        }

        // Idempotency & existing resource deduplication (do not double-charge retries/updates)
        const dedupeKey = resourceKey ? `${featureKey}:${resourceKey}` : undefined;
        if (dedupeKey && currentState.consumedKeys[dedupeKey]) {
          tx.set(quotaRef, currentState);
          return {
            reservationId: `idem_${dedupeKey}`,
            alreadyReservedOrConsumed: true,
            limit: limitVal,
            currentUsage: currentState.counts[featureToCounterField(featureKey)],
          };
        }

        if (idempotencyKey) {
          const idempConsumedKey = `idem:${featureKey}:${idempotencyKey}`;
          if (currentState.consumedKeys[idempConsumedKey]) {
            tx.set(quotaRef, currentState);
            return {
              reservationId: `idem_${idempotencyKey}`,
              alreadyReservedOrConsumed: true,
              limit: limitVal,
              currentUsage: currentState.counts[featureToCounterField(featureKey)],
            };
          }
          const activeIdemp = Object.values(currentState.reservations).find(
            (r) => r.featureKey === featureKey && r.idempotencyKey === idempotencyKey
          );
          if (activeIdemp) {
            tx.set(quotaRef, currentState);
            return {
              reservationId: activeIdemp.reservationId,
              alreadyReservedOrConsumed: true,
              limit: limitVal,
              currentUsage: currentState.counts[featureToCounterField(featureKey)],
            };
          }
        }

        const counterField = featureToCounterField(featureKey);
        const activeReserved = Object.values(currentState.reservations).filter(
          (r) => r.featureKey === featureKey
        ).length;
        const currentUsage = currentState.counts[counterField] + activeReserved;

        if (limitVal !== 'all' && typeof limitVal === 'number') {
          if (currentUsage >= limitVal) {
            throw new EntitlementError(
              `Plan limit reached for '${featureKey}'. Current: ${currentUsage}, Limit: ${limitVal} in ${plan.name} plan.`,
              {
                featureKey,
                limit: limitVal,
                currentUsage,
                upgradeRequired: true,
                recommendedPlan:
                  planId === 'starter'
                    ? 'professional'
                    : planId === 'free'
                      ? 'starter'
                      : 'business',
              }
            );
          }
        }

        const reservationId = `qres_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        currentState.reservations[reservationId] = {
          reservationId,
          featureKey,
          resourceKey,
          idempotencyKey,
          expiresAtMs: nowMs + ttlMs,
          createdAt: nowIso,
        };
        tx.set(quotaRef, currentState);

        return {
          reservationId,
          alreadyReservedOrConsumed: false,
          limit: limitVal,
          currentUsage: currentUsage + 1,
        };
      });

      await this.recordEvent({
        workspaceId,
        eventType: 'RESERVE',
        featureKey,
        reservationId: outcome.reservationId,
        resourceKey,
        idempotencyKey,
        limit: outcome.limit,
        currentUsage: outcome.currentUsage,
      });

      return {
        reservationId: outcome.reservationId,
        alreadyReservedOrConsumed: outcome.alreadyReservedOrConsumed,
        limit: outcome.limit,
      };
    } catch (err: unknown) {
      if (err instanceof EntitlementError) {
        await this.recordEvent({
          workspaceId,
          eventType: 'REJECT',
          featureKey,
          resourceKey,
          idempotencyKey,
          limit: err.details.limit,
          currentUsage: err.details.currentUsage,
          reason: err.message,
        });
      }
      throw err;
    }
  }

  public async consumeQuotaSlot(params: {
    workspaceId: string;
    featureKey: QuotaFeatureKey;
    reservationId: string;
    resourceKey?: string;
    idempotencyKey?: string;
  }): Promise<void> {
    const { workspaceId, featureKey, reservationId, resourceKey, idempotencyKey } = params;
    const quotaRef = db.doc<EntitlementQuotaState>(
      `workspaces/${workspaceId}/entitlementQuota/state`
    );

    const consumed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(quotaRef);
      if (!snap.exists || !snap.data()) return false;
      const state = snap.data()!;
      const reservations = { ...(state.reservations || {}) };
      const consumedKeys = { ...(state.consumedKeys || {}) };
      const counts = {
        competitors: state.counts?.competitors ?? 0,
        integrations: state.counts?.integrations ?? 0,
        activeAutomations: state.counts?.activeAutomations ?? 0,
      };

      const dedupeKey = resourceKey ? `${featureKey}:${resourceKey}` : undefined;
      const idempKey = idempotencyKey ? `idem:${featureKey}:${idempotencyKey}` : undefined;
      if ((dedupeKey && consumedKeys[dedupeKey]) || (idempKey && consumedKeys[idempKey])) {
        if (reservations[reservationId]) {
          delete reservations[reservationId];
          tx.set(quotaRef, {
            ...state,
            counts,
            reservations,
            consumedKeys,
            updatedAt: new Date().toISOString(),
          });
        }
        return false;
      }

      const existed = Boolean(reservations[reservationId]);
      if (existed) {
        delete reservations[reservationId];
      }

      const counterField = featureToCounterField(featureKey);
      counts[counterField] = counts[counterField] + 1;
      const nowIso = new Date().toISOString();
      if (dedupeKey) {
        consumedKeys[dedupeKey] = { featureKey, resourceKey: resourceKey!, consumedAt: nowIso };
      }
      if (idempKey) {
        consumedKeys[idempKey] = { featureKey, resourceKey: idempotencyKey!, consumedAt: nowIso };
      }

      tx.set(quotaRef, { ...state, counts, reservations, consumedKeys, updatedAt: nowIso });
      return true;
    });

    if (consumed) {
      await this.recordEvent({
        workspaceId,
        eventType: 'CONSUME',
        featureKey,
        reservationId,
        resourceKey,
        idempotencyKey,
      });
    }
  }

  public async releaseQuotaSlot(params: {
    workspaceId: string;
    featureKey: QuotaFeatureKey;
    reservationId: string;
    reason?: string;
  }): Promise<void> {
    const { workspaceId, featureKey, reservationId, reason } = params;
    const quotaRef = db.doc<EntitlementQuotaState>(
      `workspaces/${workspaceId}/entitlementQuota/state`
    );

    const released = await db.runTransaction(async (tx) => {
      const snap = await tx.get(quotaRef);
      if (!snap.exists || !snap.data()) return false;
      const state = snap.data()!;
      const reservations = { ...(state.reservations || {}) };
      if (!reservations[reservationId]) return false;
      delete reservations[reservationId];
      tx.set(quotaRef, {
        ...state,
        reservations,
        updatedAt: new Date().toISOString(),
      });
      return true;
    });

    if (released) {
      await this.recordEvent({
        workspaceId,
        eventType: 'RELEASE',
        featureKey,
        reservationId,
        reason,
      });
    }
  }

  public async decrementQuotaCount(params: {
    workspaceId: string;
    featureKey: QuotaFeatureKey;
    resourceKey?: string;
    reason?: string;
  }): Promise<void> {
    const { workspaceId, featureKey, resourceKey, reason } = params;
    const quotaRef = db.doc<EntitlementQuotaState>(
      `workspaces/${workspaceId}/entitlementQuota/state`
    );

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(quotaRef);
      if (!snap.exists || !snap.data()) return;
      const state = snap.data()!;
      const counts = {
        competitors: state.counts?.competitors ?? 0,
        integrations: state.counts?.integrations ?? 0,
        activeAutomations: state.counts?.activeAutomations ?? 0,
      };
      const consumedKeys = { ...(state.consumedKeys || {}) };
      const counterField = featureToCounterField(featureKey);
      counts[counterField] = Math.max(0, counts[counterField] - 1);
      if (resourceKey) {
        delete consumedKeys[`${featureKey}:${resourceKey}`];
      }
      tx.set(quotaRef, {
        ...state,
        counts,
        consumedKeys,
        updatedAt: new Date().toISOString(),
      });
    });

    await this.recordEvent({
      workspaceId,
      eventType: 'RECONCILE',
      featureKey,
      resourceKey,
      reason: reason || 'Resource removed or paused',
    });
  }

  public async reconcileQuotaState(
    workspaceId: string,
    counts: Partial<EntitlementQuotaState['counts']>
  ): Promise<EntitlementQuotaState> {
    const quotaRef = db.doc<EntitlementQuotaState>(
      `workspaces/${workspaceId}/entitlementQuota/state`
    );
    const nowIso = new Date().toISOString();
    const nextState = await db.runTransaction(async (tx) => {
      const snap = await tx.get(quotaRef);
      const prev = snap.exists && snap.data() ? snap.data()! : null;
      const merged: EntitlementQuotaState = {
        workspaceId,
        counts: {
          competitors: counts.competitors ?? prev?.counts?.competitors ?? 0,
          integrations: counts.integrations ?? prev?.counts?.integrations ?? 0,
          activeAutomations: counts.activeAutomations ?? prev?.counts?.activeAutomations ?? 0,
        },
        reservations: prev?.reservations || {},
        consumedKeys: prev?.consumedKeys || {},
        initialized: true,
        updatedAt: nowIso,
      };
      tx.set(quotaRef, merged);
      return merged;
    });

    await this.recordEvent({
      workspaceId,
      eventType: 'RECONCILE',
      featureKey: 'ALL',
      reason: 'Explicit workspace quota reconciliation',
    });
    return nextState;
  }

  public async withQuotaSlot<T>(
    params: {
      workspaceId: string;
      featureKey: QuotaFeatureKey;
      resourceKey?: string;
      idempotencyKey?: string;
      getInitialCounts?: () => Promise<Partial<EntitlementQuotaState['counts']>>;
    },
    operation: (reservationId: string) => Promise<T>
  ): Promise<T> {
    const reservation = await this.reserveQuotaSlot(params);
    try {
      const result = await operation(reservation.reservationId);
      await this.consumeQuotaSlot({
        workspaceId: params.workspaceId,
        featureKey: params.featureKey,
        reservationId: reservation.reservationId,
        resourceKey: params.resourceKey,
        idempotencyKey: params.idempotencyKey,
      });
      return result;
    } catch (err) {
      await this.releaseQuotaSlot({
        workspaceId: params.workspaceId,
        featureKey: params.featureKey,
        reservationId: reservation.reservationId,
        reason: err instanceof Error ? err.message : 'Operation failed',
      }).catch(() => {});
      throw err;
    }
  }

  /**
   * Atomically deletes a workspace-owned resource and decrements its quota counter
   * inside a single Firestore transaction. Guarantees idempotent delete and zero crash drift.
   */
  public async deleteQuotaResourceAtomic(params: {
    workspaceId: string;
    featureKey: QuotaFeatureKey;
    resourceKey: string;
    resourcePath: string;
    verifyOwnership?: (data: Record<string, unknown>) => boolean;
    reason?: string;
  }): Promise<{ deleted: boolean; decremented: boolean }> {
    const { workspaceId, featureKey, resourceKey, resourcePath, verifyOwnership, reason } = params;
    const resourceRef = db.doc<Record<string, unknown>>(resourcePath);
    const quotaRef = db.doc<EntitlementQuotaState>(
      `workspaces/${workspaceId}/entitlementQuota/state`
    );

    const outcome = await db.runTransaction(async (tx) => {
      const [resSnap, quotaSnap] = await Promise.all([tx.get(resourceRef), tx.get(quotaRef)]);
      if (!resSnap.exists || !resSnap.data()) {
        return { deleted: false, decremented: false };
      }
      if (verifyOwnership && !verifyOwnership(resSnap.data()!)) {
        throw new Error('FORBIDDEN_RESOURCE_OWNERSHIP: Resource does not belong to workspace.');
      }

      tx.delete(resourceRef);

      if (quotaSnap.exists && quotaSnap.data()) {
        const state = quotaSnap.data()!;
        const counts = {
          competitors: state.counts?.competitors ?? 0,
          integrations: state.counts?.integrations ?? 0,
          activeAutomations: state.counts?.activeAutomations ?? 0,
        };
        const consumedKeys = { ...(state.consumedKeys || {}) };
        const counterField = featureToCounterField(featureKey);
        counts[counterField] = Math.max(0, counts[counterField] - 1);
        delete consumedKeys[`${featureKey}:${resourceKey}`];
        tx.set(quotaRef, {
          ...state,
          counts,
          consumedKeys,
          updatedAt: new Date().toISOString(),
        });
        return { deleted: true, decremented: true };
      }

      return { deleted: true, decremented: false };
    });

    if (outcome.deleted) {
      await this.recordEvent({
        workspaceId,
        eventType: 'RECONCILE',
        featureKey,
        resourceKey,
        reason: reason || 'Resource atomically deleted',
      });
    }

    return outcome;
  }

  /**
   * Applies a +1 or -1 quota transition inside an existing Firestore transaction
   * (used to combine resource state transitions and quota updates atomically without nested transactions).
   */
  public applyQuotaTransitionInTx(
    tx: DbTransaction,
    params: {
      workspaceId: string;
      featureKey: QuotaFeatureKey;
      delta: 1 | -1;
      resourceKey: string;
      subSnap: DbDocumentSnapshot<SubscriptionRecord>;
      quotaSnap: DbDocumentSnapshot<EntitlementQuotaState>;
      initialCounts?: Partial<EntitlementQuotaState['counts']>;
    }
  ): { eventType: EntitlementEventType; limit?: number | 'all'; currentUsage: number } {
    const { workspaceId, featureKey, delta, resourceKey, subSnap, quotaSnap, initialCounts } =
      params;
    const quotaRef = db.doc<EntitlementQuotaState>(
      `workspaces/${workspaceId}/entitlementQuota/state`
    );

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const currentState: EntitlementQuotaState =
      quotaSnap.exists && quotaSnap.data()
        ? {
            workspaceId,
            counts: {
              competitors: quotaSnap.data()!.counts?.competitors ?? 0,
              integrations: quotaSnap.data()!.counts?.integrations ?? 0,
              activeAutomations: quotaSnap.data()!.counts?.activeAutomations ?? 0,
            },
            reservations: { ...(quotaSnap.data()!.reservations || {}) },
            consumedKeys: { ...(quotaSnap.data()!.consumedKeys || {}) },
            initialized: true,
            updatedAt: nowIso,
          }
        : {
            workspaceId,
            counts: {
              competitors: initialCounts?.competitors ?? 0,
              integrations: initialCounts?.integrations ?? 0,
              activeAutomations: initialCounts?.activeAutomations ?? 0,
            },
            reservations: {},
            consumedKeys: {},
            initialized: true,
            updatedAt: nowIso,
          };

    for (const [resId, entry] of Object.entries(currentState.reservations)) {
      if (entry.expiresAtMs <= nowMs) {
        delete currentState.reservations[resId];
      }
    }

    const counterField = featureToCounterField(featureKey);
    const dedupeKey = `${featureKey}:${resourceKey}`;

    if (delta === 1) {
      const subscription = subSnap.exists && subSnap.data() ? subSnap.data()! : null;
      const planId =
        subscription &&
        (subscription.status === 'active' || subscription.status === 'cancellation_scheduled')
          ? subscription.planId
          : 'free';
      const plan = getPlan(planId);
      const limitVal = plan.limits[featureKey];

      const activeReserved = Object.values(currentState.reservations).filter(
        (r) => r.featureKey === featureKey
      ).length;
      const currentUsage = currentState.counts[counterField] + activeReserved;

      if (limitVal !== 'all' && typeof limitVal === 'number' && currentUsage >= limitVal) {
        throw new EntitlementError(
          `Plan limit reached for '${featureKey}'. Current: ${currentUsage}, Limit: ${limitVal} in ${plan.name} plan.`,
          {
            featureKey,
            limit: limitVal,
            currentUsage,
            upgradeRequired: true,
            recommendedPlan:
              planId === 'starter' ? 'professional' : planId === 'free' ? 'starter' : 'business',
          }
        );
      }

      if (!currentState.consumedKeys[dedupeKey]) {
        currentState.counts[counterField] = currentState.counts[counterField] + 1;
        currentState.consumedKeys[dedupeKey] = {
          featureKey,
          resourceKey,
          consumedAt: nowIso,
        };
      }
      tx.set(quotaRef, currentState);
      return {
        eventType: 'CONSUME',
        limit: limitVal,
        currentUsage: currentState.counts[counterField],
      };
    }

    // delta === -1
    currentState.counts[counterField] = Math.max(0, currentState.counts[counterField] - 1);
    delete currentState.consumedKeys[dedupeKey];
    tx.set(quotaRef, currentState);
    return {
      eventType: 'RECONCILE',
      currentUsage: currentState.counts[counterField],
    };
  }

  public async recordAuditEvent(
    event: Parameters<EntitlementEngine['recordEvent']>[0]
  ): Promise<void> {
    await this.recordEvent(event);
  }
}

export function sendEntitlementErrorResponse(res: Response, err: unknown): boolean {
  if (err instanceof EntitlementError) {
    res.status(403).json({
      status: 'error',
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
      },
    });
    return true;
  }
  return false;
}

export const entitlementEngine = new EntitlementEngine();
