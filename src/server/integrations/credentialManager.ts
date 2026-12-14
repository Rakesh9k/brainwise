/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import { db } from '../db/firestore';
import { serverConfig } from '../config/index';
import type { EncryptedPayload, IntegrationCredentials } from './types';

const PLACEHOLDER_KEY_REGEX =
  /^(MY_|YOUR_|NOT_CONFIGURED|PLACEHOLDER|CHANGEME|brainwise_enterprise_secure_credential_master_key)/i;
const MIN_KEY_LENGTH = 32;

/**
 * Enterprise Credential Security Manager
 * Implements AES-256-GCM Authenticated Encryption for OAuth tokens and API secrets.
 * Supports key versioning (`keyId`) and controlled key rotation via `CREDENTIAL_PREVIOUS_KEYS`.
 * Strictly requires `CREDENTIAL_MASTER_KEY` in production (fails fast if missing or weak).
 */
export class CredentialManager {
  private readonly keyring: Map<string, Buffer> = new Map();
  private readonly activeKeyId: string;

  constructor(options?: {
    masterKey?: string;
    keyId?: string;
    previousKeys?: Record<string, string>;
  }) {
    const isProd = serverConfig.isProduction && !serverConfig.isTest;
    const rawPrimary = (options?.masterKey ?? process.env.CREDENTIAL_MASTER_KEY ?? '').trim();
    this.activeKeyId =
      (options?.keyId ?? process.env.CREDENTIAL_KEY_ID ?? 'v2_master').trim() || 'v2_master';

    if (isProd) {
      if (
        !rawPrimary ||
        rawPrimary.length < MIN_KEY_LENGTH ||
        PLACEHOLDER_KEY_REGEX.test(rawPrimary)
      ) {
        throw new Error(
          `[FATAL SECURITY CONFIGURATION ERROR] CREDENTIAL_MASTER_KEY must be configured in production with at least ${MIN_KEY_LENGTH} characters and must not be a placeholder.`
        );
      }
    }

    const effectivePrimary =
      rawPrimary && rawPrimary.length >= 16 && !PLACEHOLDER_KEY_REGEX.test(rawPrimary)
        ? rawPrimary
        : crypto.randomBytes(32).toString('hex');

    if (!rawPrimary && !serverConfig.isTest) {
      console.warn(
        '[CREDENTIAL_MANAGER] CREDENTIAL_MASTER_KEY not set in non-production environment; using ephemeral per-process key.'
      );
    }

    this.keyring.set(
      this.activeKeyId,
      crypto.scryptSync(effectivePrimary, `brainwise_credential_salt_${this.activeKeyId}`, 32)
    );

    // Optional previous keys for zero-downtime key rotation (format: "v1_master:secret1,v0_master:secret0")
    const prevEnv = process.env.CREDENTIAL_PREVIOUS_KEYS?.trim();
    if (prevEnv) {
      for (const entry of prevEnv.split(',')) {
        const idx = entry.indexOf(':');
        if (idx > 0) {
          const prevId = entry.slice(0, idx).trim();
          const prevSecret = entry.slice(idx + 1).trim();
          if (prevId && prevSecret && !PLACEHOLDER_KEY_REGEX.test(prevSecret)) {
            this.keyring.set(
              prevId,
              crypto.scryptSync(prevSecret, `brainwise_credential_salt_${prevId}`, 32)
            );
          }
        }
      }
    }

    if (options?.previousKeys) {
      for (const [prevId, prevSecret] of Object.entries(options.previousKeys)) {
        if (prevId && prevSecret) {
          this.keyring.set(
            prevId,
            crypto.scryptSync(prevSecret, `brainwise_credential_salt_${prevId}`, 32)
          );
        }
      }
    }
  }

  public getActiveKeyId(): string {
    return this.activeKeyId;
  }

  /**
   * Encrypts credentials payload using AES-256-GCM with the active primary key.
   */
  public encrypt(credentials: IntegrationCredentials): EncryptedPayload {
    const key = this.keyring.get(this.activeKeyId);
    if (!key) {
      throw new Error('Active encryption key is unavailable.');
    }

    const iv = crypto.randomBytes(12); // Standard 96-bit IV for GCM
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

    const plaintext = JSON.stringify(credentials);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag(); // 128-bit auth tag for integrity

    return {
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      ciphertext: encrypted.toString('hex'),
      keyId: this.activeKeyId,
      algorithm: 'aes-256-gcm',
    };
  }

  /**
   * Decrypts credentials payload using the key matching `payload.keyId` and verifies GCM tag.
   */
  public decrypt(payload: EncryptedPayload): IntegrationCredentials {
    if (payload.algorithm !== 'aes-256-gcm') {
      throw new Error(`Unsupported encryption algorithm: ${payload.algorithm}`);
    }

    const key = this.keyring.get(payload.keyId) ?? this.keyring.get(this.activeKeyId);
    if (!key) {
      throw new Error(`Encryption key '${payload.keyId}' is not available in keyring.`);
    }

    const iv = Buffer.from(payload.iv, 'hex');
    const tag = Buffer.from(payload.tag, 'hex');
    const ciphertext = Buffer.from(payload.ciphertext, 'hex');

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);

    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8')) as IntegrationCredentials;
  }

  /**
   * Re-encrypts a payload encrypted with a previous key using the current active key.
   */
  public rotatePayload(payload: EncryptedPayload): EncryptedPayload {
    const decrypted = this.decrypt(payload);
    return this.encrypt(decrypted);
  }

  /**
   * Stores encrypted credentials in a dedicated secure Firestore subcollection.
   */
  public async storeCredentials(
    workspaceId: string,
    integrationId: string,
    credentials: IntegrationCredentials
  ): Promise<void> {
    const encrypted = this.encrypt(credentials);
    const docPath = `workspaces/${workspaceId}/integrations/${integrationId}/secure/credentials`;
    await db.doc(docPath).set({
      ...encrypted,
      updatedAt: db.serverTimestamp(),
    });
  }

  /**
   * Loads and decrypts credentials for an integration.
   */
  public async loadCredentials(
    workspaceId: string,
    integrationId: string
  ): Promise<IntegrationCredentials | null> {
    const docPath = `workspaces/${workspaceId}/integrations/${integrationId}/secure/credentials`;
    const snap = await db.doc<EncryptedPayload & { updatedAt: string }>(docPath).get();
    if (!snap.exists || !snap.data()) {
      return null;
    }
    const data = snap.data()!;
    try {
      return this.decrypt({
        iv: data.iv,
        tag: data.tag,
        ciphertext: data.ciphertext,
        keyId: data.keyId,
        algorithm: data.algorithm,
      });
    } catch (err) {
      console.error(`[CREDENTIAL_SECURITY_ERROR] Decryption failed for ${integrationId}:`, err);
      return null;
    }
  }

  /**
   * Securely deletes credentials upon disconnection.
   */
  public async deleteCredentials(workspaceId: string, integrationId: string): Promise<void> {
    const docPath = `workspaces/${workspaceId}/integrations/${integrationId}/secure/credentials`;
    await db.doc(docPath).delete();
  }
}

export const credentialManager = new CredentialManager();
