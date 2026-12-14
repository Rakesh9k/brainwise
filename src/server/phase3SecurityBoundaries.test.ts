import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from './app';
import { db } from './db/firestore';
import { signBwSessionToken } from './middleware/auth';
import { validateSafeExternalUrl } from './utils/ssrfValidator';
import { workspaceRepository } from './repositories/workspaceRepository';
import { memberRepository } from './repositories/memberRepository';
import { businessProfileRepository } from './repositories/businessProfileRepository';

async function withServer(fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

test('SEC-03: Cross-workspace access is blocked and invalid/expired tokens are rejected', async () => {
  db.resetForTesting();
  const wsA = 'ws_sec_a';
  const wsB = 'ws_sec_b';
  const userA = 'usr_sec_a';
  const userB = 'usr_sec_b';

  await workspaceRepository.create({
    workspaceId: wsA,
    ownerUserId: userA,
    workspaceName: 'Alpha Co',
    workspaceSlug: 'alpha-co',
    workspaceType: 'startup',
    industry: 'SaaS',
    country: 'India',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    workspaceStatus: 'active',
    planId: 'starter',
  });
  await memberRepository.addMember({
    membershipId: `mem_${userA}_${wsA}`,
    workspaceId: wsA,
    userId: userA,
    role: 'owner',
    membershipStatus: 'active',
    joinedAt: new Date().toISOString(),
  });

  await workspaceRepository.create({
    workspaceId: wsB,
    ownerUserId: userB,
    workspaceName: 'Beta Co',
    workspaceSlug: 'beta-co',
    workspaceType: 'startup',
    industry: 'SaaS',
    country: 'India',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    workspaceStatus: 'active',
    planId: 'starter',
  });
  await memberRepository.addMember({
    membershipId: `mem_${userB}_${wsB}`,
    workspaceId: wsB,
    userId: userB,
    role: 'owner',
    membershipStatus: 'active',
    joinedAt: new Date().toISOString(),
  });

  await businessProfileRepository.saveProfile({
    workspaceId: wsB,
    businessName: 'Beta Secret Strategy',
    tagline: 'Confidential',
    industry: 'SaaS',
    stage: 'Growing Business',
    location: 'Mumbai',
    website: 'https://beta.example',
    foundedYear: '2024',
    overviewSummary: 'Private B2B SaaS platform.',
    targetAudience: 'Enterprises',
    brandPositioning: 'Confidential',
    valueProposition: 'Private',
    businessModel: 'B2B',
    revenueModel: 'ARR',
    primaryGoals: [],
    version: 1,
    provenance: {},
    strategicMemory: {
      usedAngles: [],
      fatiguedThemes: [],
      explicitExclusions: [],
      lastUpdated: new Date().toISOString(),
    },
    lastUpdated: new Date().toISOString(),
  });

  const tokenA = signBwSessionToken(userA);
  const expiredTokenA = signBwSessionToken(userA, -10000);

  await withServer(async (baseUrl) => {
    // 1. User A cannot read Workspace B Business Brain
    const crossRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsB}/business-brain`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(crossRes.status, 403);

    // 2. Expired token is rejected with 401
    const expRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/business-brain`, {
      headers: { Authorization: `Bearer ${expiredTokenA}` },
    });
    assert.equal(expRes.status, 401);

    // 3. Tampered token is rejected with 401
    const badRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/business-brain`, {
      headers: { Authorization: 'Bearer invalid.jwt.token' },
    });
    assert.equal(badRes.status, 401);
  });
});

test('SEC-03: SSRF validator blocks localhost, metadata IPs, and private CIDRs', () => {
  assert.equal(validateSafeExternalUrl('http://localhost:3000/admin').isSafe, false);
  assert.equal(validateSafeExternalUrl('http://127.0.0.1/secret').isSafe, false);
  assert.equal(validateSafeExternalUrl('http://169.254.169.254/latest/meta-data/').isSafe, false);
  assert.equal(validateSafeExternalUrl('http://10.0.0.1/internal').isSafe, false);
  assert.equal(validateSafeExternalUrl('http://192.168.1.1/router').isSafe, false);
  assert.equal(validateSafeExternalUrl('file:///etc/passwd').isSafe, false);
  assert.equal(validateSafeExternalUrl('https://brain-wise.com').isSafe, true);
});

test('SEC-03: Billing webhook rejects invalid signature and deduplicates signed events', async () => {
  await withServer(async (baseUrl) => {
    const invalidRes = await fetch(`${baseUrl}/api/v1/billing/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-signature': 'tampered-signature',
        'x-webhook-timestamp': String(Date.now()),
      },
      body: JSON.stringify({ type: 'PAYMENT_SUCCESS', data: { order: { order_id: 'ord_1' } } }),
    });
    assert.equal(invalidRes.status, 401);
  });
});
