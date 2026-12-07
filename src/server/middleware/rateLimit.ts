/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { db } from '../db/firestore';
import type { StandardApiError } from '../types/api';

export interface RateLimitRecord {
  count: number;
  resetAt: number;
}

export interface RateLimitStore {
  increment(key: string, windowMs: number): Promise<RateLimitRecord>;
}

const MAX_LOCAL_RATE_LIMIT_KEYS = 10000;

export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly store = new Map<string, RateLimitRecord>();

  public async increment(key: string, windowMs: number): Promise<RateLimitRecord> {
    const now = Date.now();
    this.prune(now);
    const existing = this.store.get(key);
    if (!existing || now > existing.resetAt) {
      const fresh: RateLimitRecord = { count: 1, resetAt: now + windowMs };
      this.store.set(key, fresh);
      return fresh;
    }
    const updated: RateLimitRecord = { count: existing.count + 1, resetAt: existing.resetAt };
    this.store.set(key, updated);
    return updated;
  }

  private prune(now: number): void {
    if (this.store.size < MAX_LOCAL_RATE_LIMIT_KEYS) return;
    for (const [k, v] of this.store.entries()) {
      if (now > v.resetAt) this.store.delete(k);
    }
    if (this.store.size >= MAX_LOCAL_RATE_LIMIT_KEYS) {
      const firstKey = this.store.keys().next().value;
      if (firstKey) this.store.delete(firstKey);
    }
  }
}

/**
 * Firestore-backed distributed rate-limit store using atomic transactions.
 * Shares rate-limit state across multiple Cloud Run / App Hosting instances.
 */
export class FirestoreRateLimitStore implements RateLimitStore {
  public async increment(key: string, windowMs: number): Promise<RateLimitRecord> {
    const safeDocId = crypto.createHash('sha256').update(key).digest('hex').slice(0, 48);
    const docRef = db.doc<RateLimitRecord>(`system_rate_limits/${safeDocId}`);
    const now = Date.now();

    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      const existing = snap.data();

      if (!snap.exists || !existing || now > existing.resetAt) {
        const fresh: RateLimitRecord = { count: 1, resetAt: now + windowMs };
        tx.set(docRef, fresh);
        return fresh;
      }

      const updated: RateLimitRecord = {
        count: existing.count + 1,
        resetAt: existing.resetAt,
      };
      tx.set(docRef, updated);
      return updated;
    });
  }
}

const defaultLocalStore = new InMemoryRateLimitStore();
const defaultDistributedStore = new FirestoreRateLimitStore();

export interface RateLimiterOptions {
  windowMs?: number;
  max?: number;
  prefix?: string;
  distributed?: boolean;
  failClosed?: boolean;
  store?: RateLimitStore;
  keyGenerator?: (req: Request) => string;
}

/**
 * Rate limiter supporting both local in-memory and Firestore-backed distributed state.
 * Defaults to distributed Firestore state in production for multi-instance consistency.
 */
export function rateLimiter(options: RateLimiterOptions = {}) {
  const windowMs = options.windowMs ?? 60 * 1000;
  const max = options.max ?? 120;
  const prefix = options.prefix ?? 'global';
  const useDistributed =
    options.distributed ?? (process.env.NODE_ENV === 'production' || Boolean(process.env.K_SERVICE));
  const productionMode =
    process.env.NODE_ENV === 'production' || Boolean(process.env.K_SERVICE);
  const failClosed = options.failClosed ?? productionMode;
  const store: RateLimitStore =
    options.store ?? (useDistributed ? defaultDistributedStore : defaultLocalStore);

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawKey = options.keyGenerator
        ? options.keyGenerator(req)
        : req.user?.uid || req.ip || 'anonymous_client';
      const namespacedKey = `${prefix}:${rawKey}`;
      const record = await store.increment(namespacedKey, windowMs);
      const now = Date.now();

      if (record.count > max) {
        const retryAfterSec = Math.max(1, Math.ceil((record.resetAt - now) / 1000));
        res.setHeader('Retry-After', retryAfterSec);
        res.setHeader('X-RateLimit-Limit', max);
        res.setHeader('X-RateLimit-Remaining', 0);
        res.setHeader('X-RateLimit-Reset', Math.ceil(record.resetAt / 1000));

        const errorEnvelope: StandardApiError = {
          success: false,
          error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: `Too many requests. Please retry in ${retryAfterSec} seconds.`,
            category: 'RATE_LIMIT_ERROR',
            retryable: true,
          },
        };
        res.status(429).json(errorEnvelope);
        return;
      }

      res.setHeader('X-RateLimit-Limit', max);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, max - record.count));
      res.setHeader('X-RateLimit-Reset', Math.ceil(record.resetAt / 1000));
      next();
    } catch (err) {
      console.error('[RATE_LIMIT_ERROR]', err);
      if (failClosed) {
        res.status(503).json({
          success: false,
          error: {
            code: 'RATE_LIMIT_STORE_UNAVAILABLE',
            message: 'Rate-limiting store temporarily unavailable. Please retry shortly.',
            category: 'INTERNAL_ERROR',
            retryable: true,
          },
        });
        return;
      }
      next();
    }
  };
}
