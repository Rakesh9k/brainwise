/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import cors from 'cors';
import { serverConfig } from '../config/index';

const PRODUCTION_EXACT_ORIGINS = new Set<string>([
  'https://brain-wise.com',
  'https://www.brain-wise.com',
  'https://the-brainwise-app.web.app',
  'https://the-brainwise-app.firebaseapp.com',
]);

const STAGING_EXACT_ORIGINS = new Set<string>([
  'https://brainwise-ai-marketing-engine.web.app',
  'https://brainwise-ai-marketing-engine.firebaseapp.com',
]);

export function isOriginAllowed(origin: string): boolean {
  if (serverConfig.corsOrigins.includes(origin)) {
    return true;
  }
  if (PRODUCTION_EXACT_ORIGINS.has(origin)) {
    return true;
  }
  if (!serverConfig.isProduction && STAGING_EXACT_ORIGINS.has(origin)) {
    return true;
  }
  return false;
}

export const configureCors = () =>
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, or same-origin SSR)
      if (!origin) return callback(null, true);

      if (isOriginAllowed(origin)) {
        return callback(null, true);
      }

      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Workspace-Id',
      'X-Idempotency-Key',
      'X-Requested-With',
    ],
    exposedHeaders: ['X-RateLimit-Limit', 'X-RateLimit-Remaining', 'Retry-After'],
    maxAge: 86400,
  });
