/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getAllPlans, getAllCreditPacks } from '../server/billing/pricingConfig';
import {
  formatAnnualBillingLabel,
  getPaidCatalogPlans,
  isSubscriptionCancelEligible,
  type CatalogPlan,
} from '../hooks/useBillingCatalog';
import { INITIAL_BRAINWISE_STATE, SOLSTICE_EXAMPLE_STATE } from '../data/mockData';

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

test('4B2A: Canonical catalog plans match LandingPage & BillingDashboardView without stale fallback prices or Growth Pro', () => {
  const canonicalPlans = getAllPlans() as unknown as CatalogPlan[];
  const paidPlans = getPaidCatalogPlans(canonicalPlans);

  assert.deepEqual(
    paidPlans.map((p) => p.planId),
    ['starter', 'professional', 'business']
  );
  assert.deepEqual(
    paidPlans.map((p) => p.name),
    ['Launchpad', 'Growth OS', 'Scale / Agency']
  );

  const landingSrc = readSrc('src/pages/public/LandingPage.tsx');
  const billingSrc = readSrc('src/components/billing/BillingDashboardView.tsx');
  const settingsSrc = readSrc('src/pages/app/SettingsHelpPages.tsx');
  const ctxSrc = readSrc('src/context/BrainWiseContext.tsx');

  assert.match(landingSrc, /useBillingCatalog/);
  assert.match(billingSrc, /useBillingCatalog/);

  // No stale fallback prices or non-existent Growth Pro in active billing/UI
  for (const src of [landingSrc, billingSrc, settingsSrc, ctxSrc]) {
    assert.equal(src.includes('2763'), false, 'Stale 2763 price must be removed');
    assert.equal(src.includes('16499'), false, 'Stale 16499 price must be removed');
    assert.equal(
      src.includes('Business Enterprise'),
      false,
      'Stale Business Enterprise name must be removed'
    );
    assert.equal(src.includes('Growth Pro'), false, 'Non-existent Growth Pro plan must be removed');
  }

  // No fabricated 800 / 650 credit fallbacks in BillingDashboardView
  assert.equal(billingSrc.includes('?? 800'), false);
  assert.equal(billingSrc.includes('?? 650'), false);

  // Mock states no longer use Growth Pro
  assert.notEqual(INITIAL_BRAINWISE_STATE.subscription?.plan, 'Growth Pro');
  assert.notEqual(SOLSTICE_EXAMPLE_STATE.subscription?.plan, 'Growth Pro');
  assert.ok(getAllCreditPacks().length === 4);
});

test('4B2A: Annual pricing label clearly indicates annual billing and GST', () => {
  const paid = getPaidCatalogPlans(getAllPlans() as unknown as CatalogPlan[]);
  const label = formatAnnualBillingLabel(paid[0], 'INR');
  assert.match(label, /Billed annually/i);
  assert.match(label, /12,468\/yr/);
  assert.match(label, /18% GST/);
});

test('4B2A: Subscription Cancel eligibility rejects null, free, inactive, expired, cancelled, and scheduled-cancel states', () => {
  assert.equal(isSubscriptionCancelEligible(null), false);
  assert.equal(isSubscriptionCancelEligible(undefined), false);
  assert.equal(isSubscriptionCancelEligible({ planId: 'free', status: 'active' }), false);
  assert.equal(isSubscriptionCancelEligible({ planId: 'starter', status: 'inactive' }), false);
  assert.equal(isSubscriptionCancelEligible({ planId: 'starter', status: 'expired' }), false);
  assert.equal(isSubscriptionCancelEligible({ planId: 'starter', status: 'cancelled' }), false);
  assert.equal(
    isSubscriptionCancelEligible({
      planId: 'professional',
      status: 'active',
      cancelAtPeriodEnd: true,
    }),
    false
  );
  assert.equal(
    isSubscriptionCancelEligible({ planId: 'professional', status: 'cancellation_scheduled' }),
    false
  );
  assert.equal(
    isSubscriptionCancelEligible({
      planId: 'professional',
      status: 'active',
      cancelAtPeriodEnd: false,
    }),
    true
  );
});

test('4B2A: Demo mode gates billing endpoints and SettingsHelpPages does not show fabricated 0 credits in demo mode', () => {
  const billingSrc = readSrc('src/components/billing/BillingDashboardView.tsx');
  const settingsSrc = readSrc('src/pages/app/SettingsHelpPages.tsx');
  assert.match(billingSrc, /if \(isDemoMode \|\| !workspaceId\)/);
  assert.match(settingsSrc, /Demo Preview \(Read-Only\)/);
});
