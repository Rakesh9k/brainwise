/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../../middleware/auth';
import { rateLimiter } from '../../middleware/rateLimit';
import { db } from '../../db/firestore';
import { authService } from '../../services/authService';
import { serverConfig } from '../../config/index';
import { userRepository } from '../../repositories/userRepository';
import { workspaceRepository } from '../../repositories/workspaceRepository';
import type { StandardApiResponse, UserEntity, WorkspaceMemberEntity } from '../../types/api';

const router = Router();

const authRateLimiter = serverConfig.isTest
  ? (_req: Request, _res: Response, next: () => void) => next()
  : rateLimiter({
      windowMs: 15 * 60 * 1000,
      max: 25,
      prefix: 'auth_public',
      failClosed: serverConfig.isProduction,
    });

function sanitizeUserForApi(
  user: UserEntity
): Omit<
  UserEntity,
  | 'passwordHash'
  | 'emailVerificationToken'
  | 'emailVerificationTokenExpiresAt'
  | 'passwordResetToken'
  | 'passwordResetTokenExpiresAt'
> {
  const {
    passwordHash: _ph,
    emailVerificationToken: _evt,
    emailVerificationTokenExpiresAt: _evte,
    passwordResetToken: _prt,
    passwordResetTokenExpiresAt: _prte,
    ...safeUser
  } = user;
  return safeUser;
}

// ==========================================
// Public Authentication Routes (No Token)
// ==========================================

/**
 * POST /register
 * Registers a new user account with email and password
 */
router.post('/register', authRateLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const { fullName, email, password } = req.body;
    const result = await authService.register({ fullName, email, password });
    const sanitizedData: {
      user: ReturnType<typeof sanitizeUserForApi>;
      token: string;
      verificationCode?: string;
    } = {
      user: sanitizeUserForApi(result.user),
      token: result.token,
      ...(serverConfig.isTest ? { verificationCode: result.verificationCode } : {}),
    };
    const response: StandardApiResponse<typeof sanitizedData> = {
      success: true,
      data: sanitizedData,
    };
    res.status(201).json(response);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Registration failed';
    const code = message.split(':')[0].trim() || 'REGISTRATION_FAILED';
    const cleanMsg = message.includes(':') ? message.split(':')[1].trim() : message;

    res.status(400).json({
      success: false,
      error: {
        code,
        message: cleanMsg,
        category: 'AUTHENTICATION_ERROR',
        retryable: false,
      },
    });
  }
});

/**
 * POST /login
 * Authenticates user credentials and returns session token and next route
 */
router.post('/login', authRateLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password } = req.body;
    const result = await authService.login({ email, password });
    const sanitizedData = {
      ...result,
      user: sanitizeUserForApi(result.user),
    };
    const response: StandardApiResponse<typeof sanitizedData> = {
      success: true,
      data: sanitizedData,
    };
    res.json(response);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Login failed';
    const code = message.split(':')[0].trim() || 'INVALID_CREDENTIALS';
    const cleanMsg = message.includes(':') ? message.split(':')[1].trim() : message;
    const status = code === 'ACCOUNT_SUSPENDED' ? 403 : 401;

    res.status(status).json({
      success: false,
      error: {
        code,
        message: cleanMsg,
        category: 'AUTHENTICATION_ERROR',
        retryable: false,
      },
    });
  }
});

/**
 * POST /verify-email
 * Verifies 6-digit code or email verification token
 */
router.post(
  '/verify-email',
  authRateLimiter,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, code, token } = req.body;
      const codeOrToken = code || token;
      const result = await authService.verifyEmail({ email, codeOrToken });
      const sanitizedData = {
        user: sanitizeUserForApi(result.user),
        token: result.token,
      };
      const response: StandardApiResponse<typeof sanitizedData> = {
        success: true,
        data: sanitizedData,
      };
      res.json(response);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Verification failed';
      const code = message.split(':')[0].trim() || 'VERIFICATION_FAILED';
      const cleanMsg = message.includes(':') ? message.split(':')[1].trim() : message;

      res.status(400).json({
        success: false,
        error: {
          code,
          message: cleanMsg,
          category: 'AUTHENTICATION_ERROR',
          retryable: false,
        },
      });
    }
  }
);

/**
 * POST /resend-verification
 * Resends verification code with rate-limit cooldown
 */
router.post(
  '/resend-verification',
  authRateLimiter,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email } = req.body;
      const result = await authService.resendVerification(email);
      res.json({
        success: true,
        data: result,
      });
    } catch (err) {
      res.status(400).json({
        success: false,
        error: {
          code: 'RESEND_FAILED',
          message: err instanceof Error ? err.message : 'Failed to resend verification',
          category: 'AUTHENTICATION_ERROR',
          retryable: true,
        },
      });
    }
  }
);

/**
 * POST /forgot-password
 * Triggers password reset email and token
 */
router.post(
  '/forgot-password',
  authRateLimiter,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email } = req.body;
      const result = await authService.forgotPassword(email);
      const sanitizedData: { sent: boolean; message: string; resetToken?: string } = {
        sent: result.sent,
        message: result.message,
        ...(serverConfig.isTest && result.resetToken ? { resetToken: result.resetToken } : {}),
      };
      res.json({
        success: true,
        data: sanitizedData,
      });
    } catch (err) {
      res.status(400).json({
        success: false,
        error: {
          code: 'FORGOT_PASSWORD_FAILED',
          message: err instanceof Error ? err.message : 'Failed to process request',
          category: 'AUTHENTICATION_ERROR',
          retryable: false,
        },
      });
    }
  }
);

/**
 * POST /reset-password
 * Verifies reset token and updates password
 */
router.post(
  '/reset-password',
  authRateLimiter,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { token, newPassword } = req.body;
      const result = await authService.resetPassword({ token, newPassword });
      res.json({
        success: true,
        data: result,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Password reset failed';
      const code = message.split(':')[0].trim() || 'RESET_FAILED';
      const cleanMsg = message.includes(':') ? message.split(':')[1].trim() : message;

      res.status(400).json({
        success: false,
        error: {
          code,
          message: cleanMsg,
          category: 'AUTHENTICATION_ERROR',
          retryable: false,
        },
      });
    }
  }
);

// ==========================================
// Protected Routes (Require Bearer Token)
// ==========================================

/**
 * GET /me
 * Retrieves authenticated user profile, active workspace, and workspace memberships
 */
router.get('/me', authenticateToken, async (req: Request, res: Response, next): Promise<void> => {
  try {
    const result = await authService.getOrCreateUser(req.user!);
    const sanitizedData = {
      ...result,
      user: sanitizeUserForApi(result.user),
    };
    const response: StandardApiResponse<typeof sanitizedData> = {
      success: true,
      data: sanitizedData,
    };
    res.json(response);
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /me
 * Updates personal user profile preferences
 */
const patchMeSchema = z
  .object({
    displayName: z.string().trim().min(1).max(120).optional(),
    preferences: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

router.patch('/me', authenticateToken, async (req: Request, res: Response): Promise<void> => {
  const parsed = patchMeSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid profile update payload.',
        category: 'VALIDATION_ERROR',
        details: parsed.error.flatten(),
        retryable: false,
      },
    });
    return;
  }

  const uid = req.user!.uid;
  const { displayName, preferences } = parsed.data;

  let user = await userRepository.findById(uid);
  if (!user) {
    user = (await authService.getOrCreateUser(req.user!)).user;
  }

  const updated = await userRepository.upsert({
    ...user,
    displayName: displayName || user.displayName,
    preferences: preferences ? { ...(user.preferences || {}), ...preferences } : user.preferences,
    updatedAt: new Date().toISOString(),
  });

  const sanitizedUser = sanitizeUserForApi(updated);
  const response: StandardApiResponse<typeof sanitizedUser> = {
    success: true,
    data: sanitizedUser,
  };
  res.json(response);
});

/**
 * GET /me/workspaces
 * Lists all workspaces the authenticated user belongs to
 */
router.get(
  '/me/workspaces',
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    const { workspaces, activeWorkspace } = await authService.getOrCreateUser(req.user!);
    const response: StandardApiResponse<{
      workspaces: typeof workspaces;
      activeWorkspace: typeof activeWorkspace;
    }> = {
      success: true,
      data: { workspaces, activeWorkspace },
    };
    res.json(response);
  }
);

/**
 * POST /me/switch-workspace
 * Switches active workspace for the authenticated user
 */
router.post(
  '/me/switch-workspace',
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    const { workspaceId } = req.body;
    if (!workspaceId) {
      res.status(400).json({
        success: false,
        error: {
          code: 'MISSING_WORKSPACE_ID',
          message: 'workspaceId is required',
          category: 'VALIDATION_ERROR',
          retryable: false,
        },
      });
      return;
    }

    const ws = await workspaceRepository.findById(workspaceId);
    if (!ws) {
      res.status(404).json({
        success: false,
        error: {
          code: 'WORKSPACE_NOT_FOUND',
          message: `Workspace '${workspaceId}' not found.`,
          category: 'NOT_FOUND',
          retryable: false,
        },
      });
      return;
    }

    // Enforce workspace membership before switching active workspace or returning workspace metadata
    const uid = req.user!.uid;
    let isAuthorizedMember = ws.ownerUserId === uid || Boolean(req.user!.isSuperAdmin);
    if (!isAuthorizedMember) {
      const subMember = await db
        .doc<WorkspaceMemberEntity>(`workspaces/${workspaceId}/members/${uid}`)
        .get();
      if (subMember.exists && subMember.data()?.membershipStatus === 'active') {
        isAuthorizedMember = true;
      } else {
        const rootMemberSnap = await db
          .collection<WorkspaceMemberEntity>('workspaceMembers')
          .where('workspaceId', '==', workspaceId)
          .where('userId', '==', uid)
          .where('membershipStatus', '==', 'active')
          .limit(1)
          .get();
        if (!rootMemberSnap.empty) {
          isAuthorizedMember = true;
        }
      }
    }

    if (!isAuthorizedMember) {
      res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_WORKSPACE_ACCESS',
          message: 'You do not have active membership in this workspace.',
          category: 'AUTHORIZATION_ERROR',
          retryable: false,
        },
      });
      return;
    }

    await userRepository.setActiveWorkspace(uid, workspaceId);

    res.json({
      success: true,
      data: { activeWorkspaceId: workspaceId, workspace: ws },
    });
  }
);

/**
 * DELETE /me/account
 * Cascading account deletion
 */
router.delete(
  '/me/account',
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      await authService.deleteAccount(req.user!.uid);
      res.json({
        success: true,
        data: { message: 'Account and associated resources successfully deleted.' },
      });
    } catch (err) {
      res.status(500).json({
        success: false,
        error: {
          code: 'ACCOUNT_DELETION_FAILED',
          message: err instanceof Error ? err.message : 'Failed to delete account',
          category: 'INTERNAL_ERROR',
          retryable: false,
        },
      });
    }
  }
);

export const authRoutes = router;
