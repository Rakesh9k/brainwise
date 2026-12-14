/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { TrendingIdeasService } from './services/trendingIdeasService';
import { createApp } from './app';
import type { StandardApiResponse } from './types/api';
import type { TrendingStartupIdeasResponse } from '../types/brainwise';

describe('TRENDING STARTUP IDEAS FROM FORUMS (REDDIT / QUORA / HN)', () => {
  let service: TrendingIdeasService;

  beforeEach(async () => {
    service = new TrendingIdeasService();
    await service.clearCache();
  });

  it('aggregates live Reddit, Quora, and Hacker News discussions, verifies URL provenance, and filters video ideas', async () => {
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('api.tavily.com/search')) {
        const body = JSON.parse(String(init?.body || '{}'));
        const isReddit =
          Array.isArray(body.include_domains) && body.include_domains.includes('reddit.com');
        return new Response(
          JSON.stringify({
            results: isReddit
              ? [
                  {
                    url: 'https://www.reddit.com/r/SaaS/comments/abc123/b2b_vendor_compliance/',
                    title: 'Founders complaining about manual SOC2 & DPDP vendor audits',
                    content: 'Looking for an automated B2B compliance copilot under $99/mo.',
                    score: 0.92,
                  },
                ]
              : [
                  {
                    url: 'https://www.quora.com/What-are-the-best-B2B-startup-ideas-in-2026',
                    title: 'What are the best B2B startup ideas getting traction in 2026?',
                    content: 'Cold-chain monitoring and automated clinic triage for Tier-2 cities.',
                    score: 0.89,
                  },
                  {
                    url: 'https://www.quora.com/Should-I-build-an-AI-video-generator',
                    title: 'Should I build an AI video generation wrapper?',
                    content: 'AI video generation and reel generator ideas.',
                    score: 0.95,
                  },
                ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('reddit.com/r/')) {
        return new Response(
          JSON.stringify({
            data: {
              children: [
                {
                  data: {
                    title: 'What pain point in HVAC contracting would you pay $100/mo to fix?',
                    selftext: 'Scheduling and WhatsApp invoice reminders are broken.',
                    permalink: '/r/Entrepreneur/comments/xyz789/hvac_pain_point/',
                    score: 185,
                    num_comments: 94,
                    stickied: false,
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('hn.algolia.com')) {
        return new Response(
          JSON.stringify({
            hits: [
              {
                objectID: '44001122',
                title: 'Ask HN: Underserved workflow software for freight brokers?',
                story_text: 'Freight brokers still reconcile bills of lading in spreadsheets.',
                points: 72,
                num_comments: 41,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const result = await service.getTrendingStartupIdeas({
      deps: {
        allowLiveInTest: true,
        tavilyApiKey: 'tvly-test-key',
        fetchFn: mockFetch,
        nowFn: () => 1_700_000_000_000,
        synthesizeWithAiFn: async (candidates) => {
          // Ensure video topic from Quora was filtered BEFORE synthesis
          assert.ok(
            !candidates.some((c) => c.title.toLowerCase().includes('video generation')),
            'Video generation discussions must be excluded before AI synthesis'
          );
          return [
            {
              id: '1',
              label: 'DPDP compliance copilot',
              prompt:
                'Automated vendor compliance and DPDP audit-readiness copilot for SMB SaaS teams',
              sourcePlatform: 'Reddit',
              sourceCommunity: 'r/SaaS',
              sourceUrl: 'https://www.reddit.com/r/SaaS/comments/abc123/b2b_vendor_compliance/',
              trendSignal: 'Active B2B pain point on r/SaaS',
            },
            {
              id: '2',
              label: 'Tier-2 cold-chain monitor',
              prompt:
                'IoT-assisted cold-chain and clinic triage logistics platform for Tier-2 pharmacies',
              sourcePlatform: 'Quora',
              sourceCommunity: 'Quora Startups',
              sourceUrl: 'https://www.quora.com/What-are-the-best-B2B-startup-ideas-in-2026',
              trendSignal: 'Discussed on Quora',
            },
            {
              id: '3',
              label: 'HVAC WhatsApp CRM',
              prompt:
                'WhatsApp-first quoting and invoice collection CRM for local HVAC contractors',
              sourcePlatform: 'Reddit',
              sourceCommunity: 'r/Entrepreneur',
              sourceUrl: 'https://www.reddit.com/r/Entrepreneur/comments/xyz789/hvac_pain_point/',
              trendSignal: '279+ combined engagement on r/Entrepreneur',
            },
            {
              id: '4',
              label: 'AI video reel studio',
              prompt: 'AI video generation tool for short social reels',
              sourcePlatform: 'Reddit',
              sourceUrl: 'https://invented-url.example.com/fake',
            },
          ];
        },
      },
    });

    assert.equal(result.sourceMode, 'LIVE_FORUMS');
    assert.equal(result.cached, false);
    assert.equal(result.ideas.length, 3);
    assert.ok(result.ideas.some((i) => i.sourcePlatform === 'Reddit'));
    assert.ok(result.ideas.some((i) => i.sourcePlatform === 'Quora'));
    assert.ok(!result.ideas.some((i) => i.label.toLowerCase().includes('video')));
  });

  it('enforces TTL cache and refresh cooldown', async () => {
    let fetchCalls = 0;
    let fakeNow = 1_700_000_000_000;

    const mockFetch = (async () => {
      fetchCalls += 1;
      return new Response(
        JSON.stringify({
          data: {
            children: [
              {
                data: {
                  title: 'Startup idea: automated GST reconciliation for D2C brands',
                  selftext: 'Pain point discussed across Indian founders.',
                  permalink: '/r/startups/comments/111/gst_recon/',
                  score: 90,
                  num_comments: 30,
                },
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const first = await service.getTrendingStartupIdeas({
      deps: {
        allowLiveInTest: true,
        tavilyApiKey: null,
        fetchFn: mockFetch,
        nowFn: () => fakeNow,
      },
    });
    assert.equal(first.cached, false);
    const initialFetchCalls = fetchCalls;
    assert.ok(initialFetchCalls > 0);

    // Second call within TTL returns cached without new fetch
    fakeNow += 5000;
    const second = await service.getTrendingStartupIdeas({
      deps: {
        allowLiveInTest: true,
        tavilyApiKey: null,
        fetchFn: mockFetch,
        nowFn: () => fakeNow,
      },
    });
    assert.equal(second.cached, true);
    assert.equal(fetchCalls, initialFetchCalls);

    // forceRefresh within 30s cooldown respects cooldown
    fakeNow += 5000;
    const withinCooldown = await service.getTrendingStartupIdeas({
      forceRefresh: true,
      deps: {
        allowLiveInTest: true,
        tavilyApiKey: null,
        fetchFn: mockFetch,
        nowFn: () => fakeNow,
      },
    });
    assert.equal(withinCooldown.cached, true);
    assert.equal(fetchCalls, initialFetchCalls);

    // forceRefresh after 30s cooldown triggers fresh fetch
    fakeNow += 35_000;
    const afterCooldown = await service.getTrendingStartupIdeas({
      forceRefresh: true,
      deps: {
        allowLiveInTest: true,
        tavilyApiKey: null,
        fetchFn: mockFetch,
        nowFn: () => fakeNow,
      },
    });
    assert.equal(afterCooldown.cached, false);
    assert.ok(fetchCalls > initialFetchCalls);
  });

  it('serves trending ideas on both public and workspace-scoped API routes without auth', async () => {
    const app = createApp();
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const publicRes = await fetch(`${baseUrl}/api/v1/research/trending-ideas`);
      assert.equal(publicRes.status, 200);
      const publicBody =
        (await publicRes.json()) as StandardApiResponse<TrendingStartupIdeasResponse>;
      assert.equal(publicBody.success, true);
      assert.ok(Array.isArray(publicBody.data.ideas));
      assert.ok(publicBody.data.ideas.length >= 4);

      const wsRes = await fetch(
        `${baseUrl}/api/v1/workspaces/ws_demo_test/research/trending-ideas`
      );
      assert.equal(wsRes.status, 200);
      const wsBody = (await wsRes.json()) as StandardApiResponse<TrendingStartupIdeasResponse>;
      assert.equal(wsBody.success, true);
      assert.ok(wsBody.data.ideas.length >= 4);
    } finally {
      server.close();
    }
  });
});
