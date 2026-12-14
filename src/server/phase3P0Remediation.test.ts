import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from './app';
import { db } from './db/firestore';
import { aiOrchestrator } from './ai/orchestrator';
import { creditService } from './services/creditService';
import { businessProfileRepository } from './repositories/businessProfileRepository';
import { growthDirectorService } from './services/growthDirectorService';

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

test('P0-01: API routes return JSON and unknown /api/* routes return 404 JSON (never HTML)', async () => {
  await withServer(async (baseUrl) => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.match(healthRes.headers.get('content-type') || '', /application\/json/i);
    const healthJson = (await healthRes.json()) as any;
    assert.equal(healthJson.service, 'brainwise-backend');

    const plansRes = await fetch(`${baseUrl}/api/v1/billing/plans`);
    assert.equal(plansRes.status, 200);
    assert.match(plansRes.headers.get('content-type') || '', /application\/json/i);
    const plansJson = (await plansRes.json()) as any;
    assert.ok(Array.isArray(plansJson.data?.plans));
    assert.ok(plansJson.data.plans.length >= 4);

    const packsRes = await fetch(`${baseUrl}/api/v1/billing/credit-packs`);
    assert.equal(packsRes.status, 200);
    assert.match(packsRes.headers.get('content-type') || '', /application\/json/i);
    const packsJson = (await packsRes.json()) as any;
    assert.ok(Array.isArray(packsJson.data?.packs));

    const trendingRes = await fetch(`${baseUrl}/api/v1/research/trending-ideas`);
    assert.equal(trendingRes.status, 200);
    assert.match(trendingRes.headers.get('content-type') || '', /application\/json/i);

    const unauthRes = await fetch(`${baseUrl}/api/v1/auth/me`);
    assert.equal(unauthRes.status, 401);
    assert.match(unauthRes.headers.get('content-type') || '', /application\/json/i);

    const unknownRes = await fetch(`${baseUrl}/api/v1/does-not-exist-anywhere`);
    assert.equal(unknownRes.status, 404);
    assert.match(unknownRes.headers.get('content-type') || '', /application\/json/i);
    const unknownJson = (await unknownRes.json()) as any;
    assert.equal(unknownJson.success, false);
    assert.equal(unknownJson.error?.code, 'API_ENDPOINT_NOT_FOUND');
  });
});

test('P0-02: CORS allowlist permits official origins and rejects arbitrary *.web.app / *.run.app', async () => {
  await withServer(async (baseUrl) => {
    const allowedRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://brain-wise.com' },
    });
    assert.equal(allowedRes.headers.get('access-control-allow-origin'), 'https://brain-wise.com');
    assert.equal(allowedRes.headers.get('access-control-allow-credentials'), 'true');

    const prodFirebaseRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://the-brainwise-app.web.app' },
    });
    assert.equal(
      prodFirebaseRes.headers.get('access-control-allow-origin'),
      'https://the-brainwise-app.web.app'
    );

    const evilWebAppRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil-phish.web.app' },
    });
    assert.equal(evilWebAppRes.headers.get('access-control-allow-origin'), null);

    const evilRunAppRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://attacker-svc.run.app' },
    });
    assert.equal(evilRunAppRes.headers.get('access-control-allow-origin'), null);

    const preflightRes = await fetch(`${baseUrl}/api/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://brain-wise.com',
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert.ok(preflightRes.status === 200 || preflightRes.status === 204);
    assert.equal(preflightRes.headers.get('access-control-allow-origin'), 'https://brain-wise.com');
  });
});

test('P0-03 & AI-02: Deterministic fallback charges 0 credits and reports UNCERTAIN confidence', async () => {
  db.resetForTesting();
  const workspaceId = 'ws_p0_03_test';
  const userId = 'usr_p0_03_test';

  await businessProfileRepository.saveProfile({
    workspaceId,
    businessName: 'CacaoCraft India',
    tagline: 'Single-origin bean-to-bar chocolate',
    industry: 'Specialty Food & Confectionery',
    stage: 'Early Traction',
    location: 'Bengaluru, India',
    website: 'https://cacaocraft.example',
    foundedYear: '2025',
    overviewSummary: 'Artisanal Indian bean-to-bar chocolate maker.',
    targetAudience: 'Urban gifting buyers',
    brandPositioning: 'Single-origin bean-to-bar chocolate',
    valueProposition: 'Ethically sourced Indian cacao',
    businessModel: 'D2C',
    revenueModel: 'Direct Sales',
    primaryGoals: ['Grow direct online orders'],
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

  const walletBefore = await creditService.getWallet(workspaceId);
  const initialAvailable = walletBefore.balance - walletBefore.reserved;

  const output = await aiOrchestrator.executeWorkflow({
    workspaceId,
    userId,
    department: 'GROWTH_INTELLIGENCE',
    workflow: 'growth_roadmap',
    userPrompt: 'Create a 30-day growth plan for CacaoCraft India',
    idempotencyKey: 'idem_p0_03_fallback_test',
  });

  const walletAfter = await creditService.getWallet(workspaceId);
  const finalAvailable = walletAfter.balance - walletAfter.reserved;

  assert.equal(output.metadata.fallbackUsed, true);
  assert.equal(output.metadata.executionOutcome, 'DETERMINISTIC_FALLBACK');
  assert.equal(output.metadata.creditsDeducted, 0);
  assert.equal(finalAvailable, initialAvailable);
  assert.equal(output.confidence.level, 'LOW');
  assert.equal(output.confidence.qualitativeLabel, 'UNCERTAIN');
  assert.equal(output.confidence.score, null);
});

test('P0-04: GrowthDirector reads canonical businessBrain/rootDoc and enforces <10k budget filter', async () => {
  db.resetForTesting();
  const workspaceId = 'ws_p0_04_budget_test';

  await businessProfileRepository.saveProfile({
    workspaceId,
    businessName: 'Kochi Spice Kitchen',
    industry: 'Food & Beverage',
    stage: 'Early Traction',
    location: 'Kochi, India',
    targetAudience: 'Home cooks',
    brandPositioning: 'Authentic Kerala spice blends',
    valueProposition: 'Freshly ground single-estate spices',
    businessModel: 'D2C',
    revenueModel: 'Retail & Online',
    primaryGoals: ['Get first 100 repeat customers'],
    monthlyMarketingBudget: 'Under ₹10,000/month',
    version: 1,
    provenance: {},
    lastUpdated: new Date().toISOString(),
  } as any);

  const roadmap = await growthDirectorService.generateOperationalRoadmap({ workspaceId });
  assert.ok(roadmap.tasks.length > 0);
  for (const t of roadmap.tasks) {
    const text = `${t.title} ${t.specificAction}`.toLowerCase();
    assert.equal(
      /\b(meta\s*ads?|facebook\s*ads?|instagram\s*ads?|google\s*ads?|paid\s*ads?)\b/i.test(text),
      false,
      `Expected paid ads to be blocked by Budget Reality Filter in task: ${t.title}`
    );
  }
});
