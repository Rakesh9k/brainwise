/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { serverConfig } from '../config/index';
import type { OAuthTokenResult } from './types';

function isAutomatedTestRuntime(): boolean {
  if (process.env.NODE_ENV === 'production') {
    return false;
  }
  return (
    process.env.NODE_ENV === 'test' ||
    process.env.TEST_MODE === 'true' ||
    serverConfig.isTest
  );
}

/**
 * Shared fail-closed OAuth 2.0 authorization code exchange helper.
 * Never returns mock tokens outside explicit automated test runtimes.
 */
export async function exchangeOAuthCode(params: {
  providerId: string;
  tokenUrl: string;
  code: string;
  redirectUri: string;
  clientId?: string;
  clientSecret?: string;
  defaultScopes: string[];
  extra?: Record<string, unknown>;
  method?: 'POST' | 'GET';
}): Promise<OAuthTokenResult> {
  const {
    providerId,
    tokenUrl,
    code,
    redirectUri,
    clientId,
    clientSecret,
    defaultScopes,
    extra,
  } = params;

  if (!code || !code.trim()) {
    throw new Error(`OAUTH_INVALID_CODE: Authorization code is required for ${providerId}.`);
  }

  if (!clientId || !clientSecret) {
    if (isAutomatedTestRuntime()) {
      return {
        accessToken: `test_tok_${providerId}_${Date.now()}`,
        refreshToken: `test_ref_${providerId}_${Date.now()}`,
        expiresIn: 3600,
        tokenType: 'Bearer',
        scopes: defaultScopes,
        extra,
      };
    }
    throw new Error(
      `OAUTH_CONFIG_MISSING: OAuth client credentials are not configured for ${providerId}.`
    );
  }

  if (isAutomatedTestRuntime() && code.startsWith('test_code')) {
    return {
      accessToken: `test_tok_${providerId}_${Date.now()}`,
      refreshToken: `test_ref_${providerId}_${Date.now()}`,
      expiresIn: 3600,
      tokenType: 'Bearer',
      scopes: defaultScopes,
      extra,
    };
  }

  const resp = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(
      `OAUTH_TOKEN_EXCHANGE_FAILED: ${providerId} returned HTTP ${resp.status}${errText ? ` (${errText.slice(0, 180)})` : ''}.`
    );
  }

  const data = (await resp.json()) as Record<string, any>;
  if (!data?.access_token) {
    throw new Error(
      `OAUTH_TOKEN_EXCHANGE_FAILED: ${providerId} token response omitted access_token.`
    );
  }

  return {
    accessToken: String(data.access_token),
    refreshToken: data.refresh_token ? String(data.refresh_token) : undefined,
    expiresIn: typeof data.expires_in === 'number' ? data.expires_in : 3600,
    tokenType: String(data.token_type || 'Bearer'),
    scopes: typeof data.scope === 'string' ? data.scope.split(/[\s,]+/) : defaultScopes,
    extra,
  };
}

/**
 * Shared fail-closed OAuth 2.0 refresh token helper.
 */
export async function refreshOAuthToken(params: {
  providerId: string;
  tokenUrl: string;
  refreshToken: string;
  clientId?: string;
  clientSecret?: string;
  defaultScopes: string[];
}): Promise<OAuthTokenResult> {
  const { providerId, tokenUrl, refreshToken, clientId, clientSecret, defaultScopes } = params;

  if (!refreshToken || !refreshToken.trim()) {
    throw new Error(`OAUTH_REFRESH_INVALID: Missing refresh token for ${providerId}.`);
  }

  if (!clientId || !clientSecret) {
    if (isAutomatedTestRuntime()) {
      return {
        accessToken: `test_refreshed_${providerId}_${Date.now()}`,
        refreshToken,
        expiresIn: 3600,
        tokenType: 'Bearer',
        scopes: defaultScopes,
      };
    }
    throw new Error(
      `OAUTH_CONFIG_MISSING: OAuth client credentials are not configured for ${providerId} token refresh.`
    );
  }

  const resp = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
    }),
  });

  if (!resp.ok) {
    throw new Error(
      `OAUTH_REFRESH_FAILED: ${providerId} token refresh returned HTTP ${resp.status}.`
    );
  }

  const data = (await resp.json()) as Record<string, any>;
  if (!data?.access_token) {
    throw new Error(
      `OAUTH_REFRESH_FAILED: ${providerId} refresh response omitted access_token.`
    );
  }

  return {
    accessToken: String(data.access_token),
    refreshToken: data.refresh_token ? String(data.refresh_token) : refreshToken,
    expiresIn: typeof data.expires_in === 'number' ? data.expires_in : 3600,
    tokenType: String(data.token_type || 'Bearer'),
    scopes: defaultScopes,
  };
}
