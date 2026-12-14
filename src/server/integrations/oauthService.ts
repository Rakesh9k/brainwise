/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import { db } from '../db/firestore';

export interface OAuthStateRecord {
  state: string;
  workspaceId: string;
  providerId: string;
  redirectUri: string;
  createdAt: number;
  expiresAt?: number;
  codeVerifier?: string;
  reservationId?: string;
  actorId?: string;
}

/**
 * Enterprise OAuth 2.0 State and Lifecycle Service
 * Provides CSRF protection, PKCE challenge generation, state validation, and token exchange.
 * Persists OAuth state records to Firestore (`system_oauth_states`) for multi-instance Cloud Run safety.
 */
export class OAuthService {
  private stateCache = new Map<string, OAuthStateRecord>();
  private readonly STATE_TTL_MS = 15 * 60 * 1000; // 15 minutes

  /**
   * Generates a cryptographically random state parameter and binds it to workspace & provider.
   */
  public generateState(
    workspaceId: string,
    providerId: string,
    redirectUri: string,
    reservationId?: string,
    actorId?: string
  ): { state: string; codeVerifier?: string } {
    this.cleanExpiredStates();

    const state = `bw_oauth_${crypto.randomBytes(24).toString('hex')}`;
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const record: OAuthStateRecord = {
      state,
      workspaceId,
      providerId,
      redirectUri,
      createdAt: now,
      expiresAt: now + this.STATE_TTL_MS,
      codeVerifier,
      ...(reservationId ? { reservationId } : {}),
      ...(actorId ? { actorId } : {}),
    };

    this.stateCache.set(state, record);
    // Write-through to Firestore for multi-instance Cloud Run durability
    db.doc<OAuthStateRecord>(`system_oauth_states/${state}`)
      .set(record)
      .catch((err) => {
        console.warn('[OAUTH_STATE_PERSIST_WARN]', err instanceof Error ? err.message : err);
      });

    return { state, codeVerifier };
  }

  /**
   * Synchronous single-instance validation (preserved for unit test compatibility).
   */
  public validateState(state: string): OAuthStateRecord | null {
    this.cleanExpiredStates();
    const record = this.stateCache.get(state);
    if (!record) {
      return null;
    }
    this.stateCache.delete(state);
    db.doc(`system_oauth_states/${state}`)
      .delete()
      .catch(() => {});
    return record;
  }

  /**
   * Distributed single-use state validation backed by Firestore for multi-instance Cloud Run.
   */
  public async validateStateAsync(state: string): Promise<OAuthStateRecord | null> {
    if (!state || typeof state !== 'string') return null;
    const local = this.validateState(state);
    if (local) return local;

    try {
      const ref = db.doc<OAuthStateRecord>(`system_oauth_states/${state}`);
      const snap = await ref.get();
      if (!snap.exists || !snap.data()) return null;
      const record = snap.data()!;
      await ref.delete().catch(() => {});
      const expiresAt = record.expiresAt ?? record.createdAt + this.STATE_TTL_MS;
      if (Date.now() > expiresAt) return null;
      return record;
    } catch {
      return null;
    }
  }

  /**
   * Generates code challenge for PKCE (S256).
   */
  public generateCodeChallenge(verifier: string): string {
    return crypto.createHash('sha256').update(verifier).digest('base64url');
  }

  /**
   * Cleans up expired states from memory.
   */
  private cleanExpiredStates(): void {
    const now = Date.now();
    for (const [key, val] of this.stateCache.entries()) {
      if (now - val.createdAt > this.STATE_TTL_MS) {
        this.stateCache.delete(key);
      }
    }
  }
}

export const oauthService = new OAuthService();
