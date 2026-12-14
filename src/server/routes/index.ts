/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Router, type Request, type Response } from 'express';
import { authRoutes } from './v1/authRoutes';
import { workspaceRoutes } from './v1/workspaceRoutes';
import { businessProfileRoutes } from './v1/businessProfileRoutes';
import { productRoutes } from './v1/productRoutes';
import { goalRoutes } from './v1/goalRoutes';
import { competitorRoutes } from './v1/competitorRoutes';
import { researchRoutes } from './v1/researchRoutes';
import { recommendationRoutes } from './v1/recommendationRoutes';
import { experimentRoutes } from './v1/experimentRoutes';
import { taskRoutes } from './v1/taskRoutes';
import { assetRoutes } from './v1/assetRoutes';
import { integrationRoutes } from './v1/integrationRoutes';
import { billingRoutes, billingCatalogRouter, adminBillingRouter } from './v1/billingRoutes';
import { billingWebhookRouter } from './v1/billingWebhookRoutes';
import { internalWorkerRouter } from './v1/internalWorkerRoutes';
import { supportRoutes } from './v1/supportRoutes';
import { jobRoutes } from './v1/jobRoutes';
import { aiRoutes } from './v1/aiRoutes';
import { onboardingRoutes } from './v1/onboardingRoutes';
import { marketWatchRoutes } from './v1/marketWatchRoutes';
import { executiveReportRoutes } from './v1/executiveReportRoutes';
import { businessReasoningRoutes } from './v1/businessReasoningRoutes';
import { departmentRoutes } from './v1/departmentRoutes';
import { learningRoutes } from './v1/learningRoutes';
import { orchestrationRoutes } from './v1/orchestrationRoutes';
import { growthRadarRoutes } from './v1/growthRadarRoutes';
import { growthAgencyRoutes } from './v1/growthAgencyRoutes';
import { askYourBusinessRoutes } from './v1/askYourBusinessRoutes';
import { evidenceRoutes } from './v1/evidenceRoutes';
import { analyticsRoutes } from './v1/analyticsRoutes';
import { serverConfig } from '../config/index';
import { db } from '../db/firestore';
import { rateLimiter } from '../middleware/rateLimit';

export function createApiRouter(): Router {
  const router = Router();

  // Root Health Check with Database Status
  router.get('/health', async (_req, res) => {
    let dbStatus = 'healthy';
    try {
      // Light connectivity verification
      await db.doc('system_metadata/runtime_info').get();
    } catch {
      dbStatus = 'degraded';
    }

    res.json({
      ok: dbStatus === 'healthy',
      service: 'brainwise-backend',
      version: '1.0.0',
      nodeEnv: serverConfig.nodeEnv,
      database: {
        provider: db.providerName,
        persistent: db.isPersistent,
        status: dbStatus,
      },
      aiConfigured: Boolean(serverConfig.geminiApiKey),
      model: serverConfig.geminiModel,
      timestamp: new Date().toISOString(),
    });
  });

  // V1 API Sub-routers
  const v1 = Router();

  v1.use('/auth', authRoutes);
  v1.use('/users', authRoutes);
  v1.use('/onboarding', onboardingRoutes);

  const publicAiLimiter = rateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 15,
    prefix: 'public_ai',
    failClosed: process.env.NODE_ENV === 'production',
  });
  const publicReadLimiter = rateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    prefix: 'public_read',
    failClosed: process.env.NODE_ENV === 'production',
  });

  // Top-level public idea understanding route (rate-limited, input-bounded, zero mutations/credits)
  v1.post(
    '/research/understand-idea',
    publicAiLimiter,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const { ideaPrompt, targetGeography, geography } = req.body || {};
        if (!ideaPrompt || typeof ideaPrompt !== 'string' || !ideaPrompt.trim()) {
          res.status(400).json({
            success: false,
            error: { code: 'MISSING_PROMPT', message: 'ideaPrompt is required.' },
          });
          return;
        }
        if (ideaPrompt.trim().length > 1000) {
          res.status(400).json({
            success: false,
            error: {
              code: 'PROMPT_TOO_LONG',
              message: 'ideaPrompt must be 1000 characters or fewer.',
            },
          });
          return;
        }
        const { ideaIntelligenceService } = await import('../services/ideaIntelligenceService');
        const resolvedTargetGeo =
          typeof targetGeography === 'string' && targetGeography.trim()
            ? targetGeography.trim()
            : typeof geography === 'string' && geography.trim()
              ? geography.trim()
              : undefined;
        const understanding = await ideaIntelligenceService.understandIdea(
          ideaPrompt.trim(),
          undefined,
          resolvedTargetGeo
        );
        res.json({
          success: true,
          data: understanding,
        });
      } catch (err: any) {
        res.status(500).json({
          success: false,
          error: { code: 'IDEA_UNDERSTANDING_FAILED', message: err.message },
        });
      }
    }
  );

  // Top-level public trending startup ideas from forums (rate-limited, zero mutations/credits)
  v1.get(
    '/research/trending-ideas',
    publicReadLimiter,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const isAuthenticatedCaller = Boolean(req.headers.authorization?.startsWith('Bearer '));
        const forceRefresh =
          isAuthenticatedCaller && (req.query.refresh === 'true' || req.query.refresh === '1');
        const { trendingIdeasService } = await import('../services/trendingIdeasService');
        const result = await trendingIdeasService.getTrendingStartupIdeas({ forceRefresh });
        res.json({
          success: true,
          data: result,
        });
      } catch (err: any) {
        res.status(500).json({
          success: false,
          error: { code: 'TRENDING_IDEAS_FETCH_FAILED', message: err.message },
        });
      }
    }
  );

  // Top-level public pre-login idea validation generator (returns gated teaser + claimToken; full report unlocks on login)
  v1.post(
    '/research/public-validate',
    publicAiLimiter,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const { ideaSummary, geography, targetAudience, budgetConstraint } = req.body || {};
        if (!ideaSummary || typeof ideaSummary !== 'string' || !ideaSummary.trim()) {
          res.status(400).json({
            success: false,
            error: { code: 'MISSING_IDEA_SUMMARY', message: 'ideaSummary is required.' },
          });
          return;
        }
        if (ideaSummary.trim().length > 1000) {
          res.status(400).json({
            success: false,
            error: {
              code: 'IDEA_TOO_LONG',
              message: 'ideaSummary must be 1000 characters or fewer.',
            },
          });
          return;
        }

        const { publicValidationService } = await import('../services/publicValidationService');
        const preview = await publicValidationService.generatePublicPreview({
          ideaSummary: ideaSummary.trim(),
          geography: typeof geography === 'string' ? geography : undefined,
          targetAudience: typeof targetAudience === 'string' ? targetAudience : undefined,
          budgetConstraint: typeof budgetConstraint === 'string' ? budgetConstraint : undefined,
        });

        res.status(201).json({
          success: true,
          data: preview,
        });
      } catch (err: any) {
        res.status(500).json({
          success: false,
          error: { code: 'PUBLIC_VALIDATION_FAILED', message: err.message },
        });
      }
    }
  );

  // Top-level demo/ephemeral full-dossier AI research route (rate-limited, zero DB/credit mutations)
  v1.post(
    '/research/demo-validate',
    publicAiLimiter,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const { ideaSummary, industry, targetMarket, geography, depth, budgetConstraint } =
          req.body || {};
        if (!ideaSummary || typeof ideaSummary !== 'string' || !ideaSummary.trim()) {
          res.status(400).json({
            success: false,
            error: { code: 'MISSING_IDEA_SUMMARY', message: 'ideaSummary is required.' },
          });
          return;
        }

        const { ideaIntelligenceService } = await import('../services/ideaIntelligenceService');
        const result = await ideaIntelligenceService.orchestrateDemoResearch({
          ideaSummary: ideaSummary.trim().slice(0, 1000),
          industry: typeof industry === 'string' ? industry : undefined,
          targetMarket: typeof targetMarket === 'string' ? targetMarket : undefined,
          geography: typeof geography === 'string' ? geography : undefined,
          depth:
            depth === 'Rapid Pulse' ||
            depth === 'Standard Validation' ||
            depth === 'Deep Market Dossier'
              ? depth
              : 'Deep Market Dossier',
          budgetConstraint: typeof budgetConstraint === 'string' ? budgetConstraint : undefined,
        });

        res.json({
          success: true,
          data: result.report,
          meta: {
            modelUsed: result.modelUsed,
            truthScore: result.truthScore,
            liveSourcesCount: result.liveSourcesCount,
          },
        });
      } catch (err: any) {
        res.status(500).json({
          success: false,
          error: { code: 'DEMO_VALIDATION_FAILED', message: err.message },
        });
      }
    }
  );

  v1.use('/billing/webhook', billingWebhookRouter);
  v1.use('/billing', billingCatalogRouter);
  v1.use('/admin/billing', adminBillingRouter);
  v1.use('/internal', internalWorkerRouter);

  // Public OAuth 2.0 callback for external integration redirects (CSRF/state-validated, single-use)
  v1.get('/integrations/oauth/callback', async (req: Request, res: Response): Promise<void> => {
    const rawAppUrl = (process.env.VITE_APP_URL || 'http://localhost:5173').trim();
    const safeAppBase = /^https?:\/\/[a-zA-Z0-9.-]+(:\d+)?$/.test(rawAppUrl)
      ? rawAppUrl.replace(/\/+$/, '')
      : 'http://localhost:5173';

    const stateParam = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const codeParam = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const errorParam = typeof req.query.error === 'string' ? req.query.error.trim() : '';

    if (!stateParam) {
      res.redirect(302, `${safeAppBase}/?oauth_status=error&reason=missing_state`);
      return;
    }

    try {
      const { oauthService } = await import('../integrations/oauthService');
      const { integrationManager } = await import('../integrations/integrationManager');
      const { entitlementEngine } = await import('../billing/entitlementEngine');

      const stateRecord = await oauthService.validateStateAsync(stateParam);
      if (!stateRecord) {
        res.redirect(302, `${safeAppBase}/?oauth_status=error&reason=invalid_or_expired_state`);
        return;
      }

      if (errorParam || !codeParam) {
        if (stateRecord.reservationId) {
          await entitlementEngine
            .releaseQuotaSlot({
              workspaceId: stateRecord.workspaceId,
              featureKey: 'integrationsMax',
              reservationId: stateRecord.reservationId,
              reason: errorParam || 'missing_authorization_code',
            })
            .catch(() => {});
        }
        res.redirect(
          302,
          `${safeAppBase}/?oauth_status=error&provider=${encodeURIComponent(stateRecord.providerId)}&reason=${encodeURIComponent(errorParam || 'missing_code')}`
        );
        return;
      }

      // Verify workspace exists and initiating actor is still an active member
      const wsSnap = await db
        .doc<{ ownerUserId?: string; workspaceStatus?: string }>(
          `workspaces/${stateRecord.workspaceId}`
        )
        .get();
      if (!wsSnap.exists || !wsSnap.data() || wsSnap.data()?.workspaceStatus === 'archived') {
        res.redirect(302, `${safeAppBase}/?oauth_status=error&reason=workspace_unavailable`);
        return;
      }
      if (stateRecord.actorId && stateRecord.actorId !== 'system') {
        const isOwner = wsSnap.data()?.ownerUserId === stateRecord.actorId;
        if (!isOwner) {
          const memberSnap = await db
            .doc<{ membershipStatus?: string }>(
              `workspaces/${stateRecord.workspaceId}/members/${stateRecord.actorId}`
            )
            .get();
          const rootMemberSnap = await db
            .collection<{ membershipStatus?: string }>('workspaceMembers')
            .where('workspaceId', '==', stateRecord.workspaceId)
            .where('userId', '==', stateRecord.actorId)
            .where('membershipStatus', '==', 'active')
            .limit(1)
            .get();
          const isMember =
            (memberSnap.exists && memberSnap.data()?.membershipStatus === 'active') ||
            !rootMemberSnap.empty;
          if (!isMember) {
            res.redirect(
              302,
              `${safeAppBase}/?oauth_status=error&reason=unauthorized_workspace_actor`
            );
            return;
          }
        }
      }

      await integrationManager.completeOAuthConnection({
        workspaceId: stateRecord.workspaceId,
        providerId: stateRecord.providerId,
        code: codeParam,
        state: stateParam,
        redirectUri: stateRecord.redirectUri,
        actorId: stateRecord.actorId || 'system',
        preValidatedState: stateRecord,
      });

      res.redirect(
        302,
        `${safeAppBase}/?oauth_status=connected&provider=${encodeURIComponent(stateRecord.providerId)}&workspaceId=${encodeURIComponent(stateRecord.workspaceId)}`
      );
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : 'oauth_callback_failed';
      res.redirect(
        302,
        `${safeAppBase}/?oauth_status=error&reason=${encodeURIComponent(reason.slice(0, 120))}`
      );
    }
  });

  // Specific workspace sub-resources MUST be mounted BEFORE generic /workspaces router
  v1.use('/workspaces/:workspaceId/research', researchRoutes);
  v1.use('/workspaces/:workspaceId/business-profile', businessProfileRoutes);
  v1.use('/workspaces/:workspaceId/business-brain', businessProfileRoutes);
  v1.use('/workspaces/:workspaceId/products', productRoutes);
  v1.use('/workspaces/:workspaceId/documents', businessProfileRoutes);
  v1.use('/workspaces/:workspaceId/reasoning', businessReasoningRoutes);
  v1.use('/workspaces/:workspaceId/business-profile/reasoning', businessReasoningRoutes);
  v1.use('/workspaces/:workspaceId/departments', departmentRoutes);
  v1.use('/workspaces/:workspaceId/learning', learningRoutes);
  v1.use('/workspaces/:workspaceId/orchestration', orchestrationRoutes);
  v1.use('/workspaces/:workspaceId/growth-radar', growthRadarRoutes);
  v1.use('/workspaces/:workspaceId/growth-agency', growthAgencyRoutes);
  v1.use('/workspaces/:workspaceId/ask-business', askYourBusinessRoutes);
  v1.use('/workspaces/:workspaceId/evidence', evidenceRoutes);
  v1.use('/workspaces/:workspaceId/goals', goalRoutes);
  v1.use('/workspaces/:workspaceId/competitors', competitorRoutes);
  v1.use('/workspaces/:workspaceId/market-watch', marketWatchRoutes);
  v1.use('/workspaces/:workspaceId/reports', executiveReportRoutes);
  v1.use('/workspaces/:workspaceId/analytics', analyticsRoutes);
  v1.use('/workspaces/:workspaceId/recommendations', recommendationRoutes);
  v1.use('/workspaces/:workspaceId/experiments', experimentRoutes);
  v1.use('/workspaces/:workspaceId/tasks', taskRoutes);
  v1.use('/workspaces/:workspaceId/assets', assetRoutes);
  v1.use('/workspaces/:workspaceId/integrations', integrationRoutes);
  v1.use('/workspaces/:workspaceId/billing', billingRoutes);
  v1.use('/workspaces/:workspaceId/support', supportRoutes);
  v1.use('/workspaces/:workspaceId/jobs', jobRoutes);
  v1.use('/workspaces', workspaceRoutes);
  v1.use('/workspaces/:workspaceId/ai', aiRoutes);
  v1.use('/ai', aiRoutes);

  // Mount V1
  router.use('/v1', v1);

  // Backward compatibility aliases for existing AI routes
  router.use('/ai', aiRoutes);

  // Explicit 404 JSON handler for any unmatched /api/* route (prevents SPA HTML fallback)
  router.use((req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      error: {
        code: 'API_ENDPOINT_NOT_FOUND',
        message: `API route not found: ${req.method} /api${req.path}`,
        category: 'NOT_FOUND_ERROR',
        retryable: false,
      },
    });
  });

  return router;
}
