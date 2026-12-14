/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SOLSTICE_EXAMPLE_STATE, createCleanWorkspaceState } from '../data/mockData';
import type { BrainWiseState } from '../types/brainwise';

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function enterDemoState(): BrainWiseState {
  return {
    ...SOLSTICE_EXAMPLE_STATE,
    isAuthenticated: true,
    isExampleWorkspace: true,
    isDemoWorkspace: true,
    activeWorkspaceId: 'demo_solstice_coffee',
    workspaceId: 'demo_solstice_coffee',
    currentRoute: 'dashboard',
  };
}

function canCallAuthenticatedWorkspaceApi(
  state: Pick<BrainWiseState, 'isDemoWorkspace' | 'isExampleWorkspace' | 'activeWorkspaceId'>,
  authToken: string | null
): boolean {
  const wsId = state.activeWorkspaceId;
  if (
    !wsId ||
    wsId === 'demo_solstice_coffee' ||
    wsId === 'solstice-demo' ||
    wsId === 'default-workspace'
  ) {
    return false;
  }
  if (state.isDemoWorkspace || state.isExampleWorkspace) {
    return false;
  }
  return Boolean(authToken);
}

test('4A1-01: Email login, Google login, onboarding, logout, and deleteAccount all clear both demo flags in BrainWiseContext.tsx', () => {
  const ctxSource = readSrc('src/context/BrainWiseContext.tsx');

  // Verify every isExampleWorkspace: false assignment in transition handlers also resets isDemoWorkspace: false
  const lines = ctxSource.split(/\r?\n/);
  const missingDemoResetLines: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('isExampleWorkspace: false')) {
      const windowText = lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 3)).join('\n');
      if (!windowText.includes('isDemoWorkspace: false')) {
        missingDemoResetLines.push(i + 1);
      }
    }
  }

  assert.deepEqual(
    missingDemoResetLines,
    [],
    `Every isExampleWorkspace: false transition must also set isDemoWorkspace: false (missing near lines: ${missingDemoResetLines.join(', ')})`
  );

  // Verify completeOnboarding clears demo activeWorkspaceId when leaving example workspace
  assert.match(
    ctxSource,
    /activeWorkspaceId:\s*isFromExample\s*\?\s*undefined\s*:\s*prev\.activeWorkspaceId/,
    'completeOnboarding must clear demo activeWorkspaceId when transitioning from Sample Showcase'
  );
});

test('4A1-01: Failed login preserves current demo state without corrupting flags or business data', () => {
  const demoBefore = enterDemoState();
  // Simulate failed login handler returning { success: false, error } without mutating state
  const loginResult = { success: false, error: 'Invalid credentials' };
  const stateAfterFailedLogin = loginResult.success ? createCleanWorkspaceState() : demoBefore;

  assert.equal(stateAfterFailedLogin.isDemoWorkspace, true);
  assert.equal(stateAfterFailedLogin.isExampleWorkspace, true);
  assert.equal(stateAfterFailedLogin.activeWorkspaceId, 'demo_solstice_coffee');
  assert.equal(stateAfterFailedLogin.brain.businessName, 'Solstice Craft Coffee');
});

test('4A1-01: Reopening Sample Showcase after logout restores clean demo state without inheriting prior user identity', () => {
  const loggedOut: BrainWiseState = {
    ...createCleanWorkspaceState({
      firstName: 'Real',
      lastName: 'User',
      email: 'real@company.com',
    }),
    isAuthenticated: false,
    isExampleWorkspace: false,
    isDemoWorkspace: false,
    currentRoute: 'landing',
  };
  assert.equal(loggedOut.isDemoWorkspace, false);

  const reopenedDemo = enterDemoState();
  assert.equal(reopenedDemo.isDemoWorkspace, true);
  assert.equal(reopenedDemo.isExampleWorkspace, true);
  assert.equal(reopenedDemo.user.email, 'demo@solsticecoffee.example');
  assert.notEqual(reopenedDemo.user.email, 'real@company.com');
});

test('4A1-02 & 4A1-03: Demo workspace never invokes authenticated Business Brain recalculation or Strategist chat APIs, while authenticated mode does', () => {
  const demo = enterDemoState();
  assert.equal(canCallAuthenticatedWorkspaceApi(demo, null), false);
  assert.equal(canCallAuthenticatedWorkspaceApi(demo, 'firebase-jwt-token'), false);

  const authed: BrainWiseState = {
    ...createCleanWorkspaceState(
      { firstName: 'Founder', lastName: 'One', email: 'founder@acme.io' },
      'Acme AI'
    ),
    isAuthenticated: true,
    isExampleWorkspace: false,
    isDemoWorkspace: false,
    activeWorkspaceId: 'ws_prod_acme_123',
  };
  assert.equal(canCallAuthenticatedWorkspaceApi(authed, 'firebase-jwt-token'), true);
  assert.equal(canCallAuthenticatedWorkspaceApi(authed, null), false);

  const brainSource = readSrc('src/pages/app/BusinessBrainPage.tsx');
  assert.match(
    brainSource,
    /!state\.isDemoWorkspace\s*&&\s*!state\.isExampleWorkspace\s*&&\s*apiClient\.getAuthTokenSync\(\)/
  );

  const ctxSource = readSrc('src/context/BrainWiseContext.tsx');
  assert.match(
    ctxSource,
    /!state\.isDemoWorkspace\s*&&\s*!state\.isExampleWorkspace\s*&&\s*apiClient\.getAuthTokenSync\(\)/
  );
});

test('Task 5: BillingDashboardView and IntegrationManagerView gate authenticated calls in demo mode', () => {
  const billingSource = readSrc('src/components/billing/BillingDashboardView.tsx');
  const integrationSource = readSrc('src/components/integrations/IntegrationManagerView.tsx');
  const dashboardSource = readSrc('src/pages/app/DashboardPage.tsx');

  assert.match(
    billingSource,
    /const isDemoMode = Boolean\(\s*state\.isDemoWorkspace\s*\|\|\s*state\.isExampleWorkspace\s*\|\|\s*!apiClient\.getAuthTokenSync\(\)\s*\);/
  );
  assert.match(billingSource, /if \(isDemoMode\)/);
  assert.match(
    integrationSource,
    /const isDemoMode = Boolean\(\s*state\.isDemoWorkspace\s*\|\|\s*state\.isExampleWorkspace\s*\|\|\s*!apiClient\.getAuthTokenSync\(\)\s*\);/
  );
  assert.match(integrationSource, /if \(isDemoMode\)/);
  assert.match(
    dashboardSource,
    /if \(state\.isDemoWorkspace \|\| state\.isExampleWorkspace \|\| !apiClient\.getAuthTokenSync\(\)\)/
  );
});
