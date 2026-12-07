/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { userRepository } from '../repositories/userRepository';
import { serverConfig } from '../config/index';
import type { AuthenticatedUser, StandardApiError, WorkspaceMemberEntity } from '../types/api';

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
const PLACEHOLDER_SECRET_REGEX = /^(MY_|YOUR_|NOT_CONFIGURED|PLACEHOLDER|CHANGEME)/i;

export function validateSecurityConfig(): void {
  if (serverConfig.isProduction && !serverConfig.isTest) {
    const secret = process.env.SESSION_SIGNING_SECRET?.trim() || process.env.JWT_SECRET?.trim() || '';
    if (!secret || secret.length < 32 || PLACEHOLDER_SECRET_REGEX.test(secret)) {
      throw new Error(
        '[FATAL SECURITY CONFIGURATION ERROR] SESSION_SIGNING_SECRET must be set in production with at least 32 characters.'
      );
    }
  }
}

function getSessionSigningSecret(): string {
  const configured =
    process.env.SESSION_SIGNING_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim();
  if (configured && configured.length >= 16 && !PLACEHOLDER_SECRET_REGEX.test(configured)) {
    return crypto.createHash('sha256').update(`brainwise-session:${configured}`).digest('hex');
  }
  if (serverConfig.isProduction && !serverConfig.isTest) {
    throw new Error(
      '[FATAL SECURITY CONFIGURATION ERROR] SESSION_SIGNING_SECRET is missing or invalid in production.'
    );
  }
  return EPHEMERAL_FALLBACK_SECRET;
}

export function signBwSessionToken(uid: string, ttlMs = 7 * 24 * 60 * 60 * 1000): string {
  const expMs = Date.now() + ttlMs;
  const payload = `${uid}.${expMs}`;
  const sig = crypto.createHmac('sha256', getSessionSigningSecret()).update(payload).digest('hex');
  return `bw-token-${payload}.${sig}`;
}

export function verifyBwSessionToken(token: string): string | null {
  if (!token.startsWith('bw-token-')) return null;
  const body = token.slice('bw-token-'.length);
  const parts = body.split('.');
  if (parts.length !== 3) return null;
  const [uid, expStr, sig] = parts;
  if (!uid || !expStr || !sig) return null;
  const expMs = Number(expStr);
  if (!Number.isFinite(expMs) || Date.now() > expMs) return null;
  const expected = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`${uid}.${expStr}`)
    .digest('hex');
  try {
    const a = Buffer.from(sig, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length === 0 || a.length !== b.length) return null;
    return crypto.timingSafeEqual(a, b) ? uid : null;
  } catch {
    return null;
  }
}

/* eslint-disable @typescript-eslint/no-namespace */
declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      workspaceMember?: WorkspaceMemberEntity;
    }
  }
}
/* eslint-enable @typescript-eslint/no-namespace */

/**
 * Authentication Middleware
 * Enforces Firebase ID Token authentication on protected routes.
 * Supports deterministic dev/test tokens in non-production environments.
 */
export async function authenticateToken(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization?.trim();
  if (!authHeader) {
    const errorEnvelope: StandardApiError = {
      success: false,
      error: {
        code: 'UNAUTHENTICATED',
        message: 'Missing Authorization header. Expected Bearer token.',
        category: 'AUTHENTICATION_ERROR',
        retryable: false,
      },
    };
    res.status(401).json(errorEnvelope);
    return;
  }

  if (!authHeader.startsWith('Bearer')) {
    const errorEnvelope: StandardApiError = {
      success: false,
      error: {
        code: 'UNAUTHENTICATED',
        message: 'Invalid Authorization scheme. Expected Bearer token.',
        category: 'AUTHENTICATION_ERROR',
        retryable: false,
      },
    };
    res.status(401).json(errorEnvelope);
    return;
  }

  const token = authHeader.replace(/^Bearer\s*/, '').trim();
  if (!token) {
    const errorEnvelope: StandardApiError = {
      success: false,
      error: {
        code: 'INVALID_TOKEN',
        message: 'Bearer token string is empty.',
        category: 'AUTHENTICATION_ERROR',
        retryable: false,
      },
    };
    res.status(401).json(errorEnvelope);
    return;
  }

  // 1. Cryptographically Signed First-Party Session Token Verification (all environments)
  if (token.startsWith('bw-token-')) {
    const verifiedUid = verifyBwSessionToken(token);
    if (verifiedUid) {
      let existingUser = null;
      try {
        existingUser = await userRepository.findById(verifiedUid);
      } catch {
        // ignore
      }
      req.user = {
        uid: verifiedUid,
        userId: verifiedUid,
        email: existingUser ? existingUser.email : `${verifiedUid}@brain-wise.com`,
        displayName: existingUser
          ? existingUser.displayName
          : verifiedUid.charAt(0).toUpperCase() + verifiedUid.slice(1),
        isSuperAdmin: Boolean(existingUser?.isSuperAdmin),
      };
      next();
      return;
    }
  }

  // 2. Development and Test Session Token Verification (STRICTLY blocked in production)
  const allowSyntheticTokens = !serverConfig.isProduction && (serverConfig.isDevelopment || serverConfig.isTest);
  if (
    allowSyntheticTokens &&
    (token.startsWith('test-token-') ||
      token.startsWith('mock-token-') ||
      token.startsWith('bw-token-') ||
      token.startsWith('session-') ||
      token === 'demo-token')
  ) {
    const uid =
      token.replace(/^(test-token-|mock-token-|bw-token-|session-)/, '') || 'demo_test_uid';
    let existingUser = null;
    try {
      existingUser = await userRepository.findById(uid);
    } catch {
      // ignore
    }
    req.user = {
      uid: uid || 'demo_test_uid',
      userId: uid || 'demo_test_uid',
      email: existingUser ? existingUser.email : `${uid || 'demo'}@brain-wise.com`,
      displayName: existingUser
        ? existingUser.displayName
        : (uid.charAt(0).toUpperCase() + uid.slice(1)) || 'Demo Founder',
      isSuperAdmin: Boolean(existingUser?.isSuperAdmin),
    };
    next();
    return;
  }

  // 2. Production Firebase Admin Token Verification
  try {
    if (getApps().length > 0) {
      const decoded = await getAuth().verifyIdToken(token);
      req.user = {
        uid: decoded.uid,
        userId: decoded.uid,
        email: decoded.email || `${decoded.uid}@user.brain-wise.com`,
        displayName: decoded.name || decoded.email?.split('@')[0],
        isSuperAdmin: Boolean(decoded.admin || decoded.isSuperAdmin),
      };
      next();
      return;
    }
  } catch (err) {
    const isExpired = err instanceof Error && err.message.toLowerCase().includes('expired');
    const errorEnvelope: StandardApiError = {
      success: false,
      error: {
        code: isExpired ? 'TOKEN_EXPIRED' : 'INVALID_CREDENTIALS',
        message: isExpired
          ? 'Firebase ID token has expired. Please refresh credentials.'
          : 'Failed to verify authentication token.',
        category: 'AUTHENTICATION_ERROR',
        details: err instanceof Error ? err.message : undefined,
        retryable: isExpired,
      },
    };
    res.status(401).json(errorEnvelope);
    return;
  }

  // Reject unverified tokens even when Firebase Admin is not initialized
  const errorEnvelope: StandardApiError = {
    success: false,
    error: {
      code: 'INVALID_CREDENTIALS',
      message: 'Authentication token could not be verified.',
      category: 'AUTHENTICATION_ERROR',
      retryable: false,
    },
  };
  res.status(401).json(errorEnvelope);
}
