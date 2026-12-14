/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_BRAINWISE_STATE,
  SOLSTICE_EXAMPLE_STATE,
  createCleanWorkspaceState,
} from '../data/mockData';

test('REM-P0-01: Sample Showcase contains zero personal developer PII and uses .example demo identity', () => {
  const serializedInitial = JSON.stringify(INITIAL_BRAINWISE_STATE);
  const serializedSolstice = JSON.stringify(SOLSTICE_EXAMPLE_STATE);

  assert.equal(
    /vishesh/i.test(serializedInitial),
    false,
    'INITIAL_BRAINWISE_STATE must not contain personal PII'
  );
  assert.equal(
    /vishesh/i.test(serializedSolstice),
    false,
    'SOLSTICE_EXAMPLE_STATE must not contain personal PII'
  );
  assert.equal(
    /@gmail\.com/i.test(serializedSolstice),
    false,
    'SOLSTICE_EXAMPLE_STATE must not contain personal gmail addresses'
  );

  assert.equal(SOLSTICE_EXAMPLE_STATE.user.firstName, 'Alex');
  assert.equal(SOLSTICE_EXAMPLE_STATE.user.lastName, 'Rivera');
  assert.equal(SOLSTICE_EXAMPLE_STATE.user.email, 'demo@solsticecoffee.example');
  assert.equal(SOLSTICE_EXAMPLE_STATE.user.avatarInitials, 'AR');
  assert.equal(
    SOLSTICE_EXAMPLE_STATE.scheduledReports?.deliveryEmail,
    'demo@solsticecoffee.example'
  );

  const businessCard = SOLSTICE_EXAMPLE_STATE.assets.find((a) => a.id === 'asset-5');
  assert.ok(businessCard);
  assert.equal(businessCard.title, 'Founder Business Card — Alex Rivera');
  assert.match(businessCard.subtext || '', /demo@solsticecoffee\.example/);
});

test('REM-P0-01: createCleanWorkspaceState enforces non-demo isolation and never inherits demo identity', () => {
  const clean = createCleanWorkspaceState();
  assert.equal(clean.isExampleWorkspace, false);
  assert.equal(clean.isDemoWorkspace ?? false, false);
  assert.notEqual(clean.brain.businessName, 'Solstice Craft Coffee');
  assert.notEqual(clean.user.email, 'demo@solsticecoffee.example');
  assert.equal(/vishesh/i.test(JSON.stringify(clean)), false);
});
