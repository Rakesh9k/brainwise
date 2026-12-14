/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { serverConfig } from '../config/index';
import { db } from '../db/firestore';
import { aiOrchestrator } from '../ai/orchestrator';
import type {
  TrendingForumSource,
  TrendingStartupIdea,
  TrendingStartupIdeasResponse,
} from '../../types/brainwise';

export interface ForumDiscussionCandidate {
  platform: TrendingForumSource;
  community: string;
  title: string;
  snippet: string;
  url: string;
  engagementScore: number;
  publishedAt?: string;
}

export interface TrendingIdeasDependencies {
  fetchFn?: typeof fetch;
  synthesizeWithAiFn?: (candidates: ForumDiscussionCandidate[]) => Promise<TrendingStartupIdea[]>;
  groundedAiFn?: () => Promise<TrendingStartupIdea[]>;
  nowFn?: () => number;
  allowLiveInTest?: boolean;
  tavilyApiKey?: string | null;
}

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const REFRESH_COOLDOWN_MS = 30 * 1000; // 30 seconds
const DB_CACHE_DOC_PATH = 'system_metadata/trending_startup_ideas';
const MAX_IDEAS_RETURNED = 5;

const VIDEO_EXCLUSION_REGEX =
  /\b(ai video|video generation|video generator|video editing|reel generator|reels generator|sora|runway|pika|veo|kling|ffmpeg|remotion|text-to-video)\b/i;

const CURATED_FALLBACK_IDEAS: TrendingStartupIdea[] = [
  {
    id: 'fallback-ai-compliance',
    label: 'AI compliance copilot',
    prompt:
      'Automated regulatory compliance and audit-readiness copilot for healthcare and fintech SMBs',
    sourcePlatform: 'Reddit',
    sourceCommunity: 'r/SaaS',
    discussionTitle: 'B2B compliance automation pain points discussed by SaaS founders',
    trendSignal: 'Recurring B2B pain point on r/SaaS',
  },
  {
    id: 'fallback-vertical-crm',
    label: 'Trade contractor CRM',
    prompt:
      'WhatsApp-first quoting, scheduling, and invoice collection CRM for local HVAC and home service contractors',
    sourcePlatform: 'Reddit',
    sourceCommunity: 'r/Entrepreneur',
    discussionTitle: 'Underserved boring local service software opportunities',
    trendSignal: 'High willingness-to-pay thread on r/Entrepreneur',
  },
  {
    id: 'fallback-rural-telehealth',
    label: 'Offline-first clinic triage',
    prompt:
      'Telemedicine triage and diagnostic booking platform for semi-urban clinics with offline sync',
    sourcePlatform: 'Quora',
    sourceCommunity: 'Quora Startups',
    discussionTitle: 'Scalable healthcare startup ideas solving Tier-2/3 access gaps',
    trendSignal: 'Popular healthcare gap on Quora',
  },
  {
    id: 'fallback-smb-bookkeeping',
    label: 'AI bookkeeping for agencies',
    prompt:
      'Automated invoice reconciliation, GST/tax categorization, and cashflow forecasting for boutique agencies',
    sourcePlatform: 'IndieHackers',
    sourceCommunity: 'IndieHackers',
    discussionTitle: 'Micro-SaaS ideas founders would pay $49/mo for today',
    trendSignal: 'Active micro-SaaS thread on IndieHackers',
  },
  {
    id: 'fallback-supply-waste',
    label: 'B2B surplus inventory exchange',
    prompt:
      'AI-matched B2B marketplace turning perishable food and packaging overstock into discounted wholesale lots',
    sourcePlatform: 'Quora',
    sourceCommunity: 'Quora Business',
    discussionTitle: 'High-margin sustainability startup ideas gaining traction',
    trendSignal: 'Trending sustainability discussion on Quora',
  },
];

const isOfflineOrTest = (): boolean => {
  const apiKey = (serverConfig.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
  return (
    !apiKey ||
    apiKey === 'MY_GEMINI_API_KEY' ||
    process.env.NODE_ENV === 'test' ||
    process.env.TEST_MODE === 'true' ||
    serverConfig.isTest
  );
};

function classifyPlatformFromUrl(url: string): TrendingForumSource {
  const lower = url.toLowerCase();
  if (lower.includes('reddit.com')) return 'Reddit';
  if (lower.includes('quora.com')) return 'Quora';
  if (lower.includes('news.ycombinator.com')) return 'HackerNews';
  if (lower.includes('indiehackers.com')) return 'IndieHackers';
  return 'Forums';
}

function extractRedditCommunity(url: string): string {
  const match = url.match(/reddit\.com\/r\/([a-zA-Z0-9_]+)/i);
  return match ? `r/${match[1]}` : 'Reddit Startups';
}

function isSafeStartupIdea(idea: Partial<TrendingStartupIdea>): boolean {
  const combined = `${idea.label || ''} ${idea.prompt || ''} ${idea.discussionTitle || ''}`;
  if (!idea.label?.trim() || !idea.prompt?.trim()) return false;
  if (VIDEO_EXCLUSION_REGEX.test(combined)) return false;
  return true;
}

function normalizeIdeaLabel(raw: string): string {
  const cleaned = raw.replace(/[→"'`]+/g, '').trim();
  if (cleaned.length <= 36) return cleaned;
  return `${cleaned.slice(0, 33).trim()}...`;
}

function sanitizeJsonText(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export class TrendingIdeasService {
  private memoryCache: {
    payload: TrendingStartupIdeasResponse;
    expiresAt: number;
    lastRefreshedMs: number;
  } | null = null;

  private inFlightPromise: Promise<TrendingStartupIdeasResponse> | null = null;

  public async clearCache(): Promise<void> {
    this.memoryCache = null;
    this.inFlightPromise = null;
    try {
      await db.doc(DB_CACHE_DOC_PATH).delete();
    } catch {
      // ignore if doc does not exist
    }
  }

  public async getTrendingStartupIdeas(
    options: { forceRefresh?: boolean; deps?: TrendingIdeasDependencies } = {}
  ): Promise<TrendingStartupIdeasResponse> {
    const { forceRefresh = false, deps = {} } = options;
    const nowMs = deps.nowFn ? deps.nowFn() : Date.now();

    // 1. Check in-memory TTL cache (and cooldown on forceRefresh)
    if (this.memoryCache) {
      const withinCooldown = nowMs - this.memoryCache.lastRefreshedMs < REFRESH_COOLDOWN_MS;
      if (
        (!forceRefresh && nowMs < this.memoryCache.expiresAt) ||
        (forceRefresh && withinCooldown)
      ) {
        return {
          ...this.memoryCache.payload,
          cached: true,
        };
      }
    }

    // 2. Check persisted DB cache when not forcing refresh
    if (!forceRefresh && !deps.allowLiveInTest) {
      const persisted = await this.readPersistedCache(nowMs);
      if (persisted) {
        this.memoryCache = {
          payload: persisted,
          expiresAt: nowMs + CACHE_TTL_MS,
          lastRefreshedMs: new Date(persisted.refreshedAt).getTime() || nowMs,
        };
        return {
          ...persisted,
          cached: true,
        };
      }
    }

    // 3. Deduplicate concurrent refreshes
    if (this.inFlightPromise) {
      return this.inFlightPromise;
    }

    this.inFlightPromise = this.computeTrendingIdeas(nowMs, deps)
      .then(async (result) => {
        this.memoryCache = {
          payload: result,
          expiresAt: nowMs + CACHE_TTL_MS,
          lastRefreshedMs: nowMs,
        };
        await this.writePersistedCache(result);
        return result;
      })
      .finally(() => {
        this.inFlightPromise = null;
      });

    return this.inFlightPromise;
  }

  private async readPersistedCache(nowMs: number): Promise<TrendingStartupIdeasResponse | null> {
    try {
      const snap = await db
        .doc<TrendingStartupIdeasResponse & { expiresAtMs?: number }>(DB_CACHE_DOC_PATH)
        .get();
      if (!snap.exists) return null;
      const data = snap.data();
      if (!data || !Array.isArray(data.ideas) || data.ideas.length === 0) return null;
      if (typeof data.expiresAtMs === 'number' && nowMs >= data.expiresAtMs) return null;
      return {
        ideas: data.ideas.filter(isSafeStartupIdea),
        sourceMode: data.sourceMode || 'CURATED_FALLBACK',
        platformsQueried: Array.isArray(data.platformsQueried) ? data.platformsQueried : [],
        cached: true,
        refreshedAt: data.refreshedAt || new Date(nowMs).toISOString(),
      };
    } catch {
      return null;
    }
  }

  private async writePersistedCache(payload: TrendingStartupIdeasResponse): Promise<void> {
    try {
      await db.doc(DB_CACHE_DOC_PATH).set({
        ...payload,
        expiresAtMs: Date.now() + CACHE_TTL_MS,
      });
    } catch {
      // Non-fatal: in-memory cache remains active
    }
  }

  private async computeTrendingIdeas(
    nowMs: number,
    deps: TrendingIdeasDependencies
  ): Promise<TrendingStartupIdeasResponse> {
    const isTestEnv =
      (serverConfig.isTest ||
        process.env.NODE_ENV === 'test' ||
        process.env.TEST_MODE === 'true') &&
      !deps.allowLiveInTest;

    const refreshedAt = new Date(nowMs).toISOString();

    if (isTestEnv) {
      return {
        ideas: CURATED_FALLBACK_IDEAS.slice(0, MAX_IDEAS_RETURNED),
        sourceMode: 'CURATED_FALLBACK',
        platformsQueried: ['Reddit', 'Quora', 'IndieHackers'],
        cached: false,
        refreshedAt,
      };
    }

    const fetchImpl = deps.fetchFn || globalThis.fetch;

    // Gather live forum discussions across Reddit, Quora, IndieHackers, and Hacker News
    const { candidates, platformsQueried } = await this.collectLiveForumDiscussions(
      fetchImpl,
      deps
    );

    if (candidates.length > 0) {
      // Synthesize crisp startup ideas from live forum discussions
      const synthesized = deps.synthesizeWithAiFn
        ? await deps.synthesizeWithAiFn(candidates)
        : await this.synthesizeIdeasWithGemini(candidates);

      const validAiIdeas = this.verifyAndNormalizeIdeas(synthesized, candidates);
      if (validAiIdeas.length >= 3) {
        return {
          ideas: validAiIdeas.slice(0, MAX_IDEAS_RETURNED),
          sourceMode: 'LIVE_FORUMS',
          platformsQueried,
          cached: false,
          refreshedAt,
        };
      }

      // Deterministic fallback extraction directly from live forum titles
      const deterministicIdeas = this.extractIdeasDeterministically(candidates);
      if (deterministicIdeas.length > 0) {
        return {
          ideas: deterministicIdeas.slice(0, MAX_IDEAS_RETURNED),
          sourceMode: 'LIVE_FORUMS',
          platformsQueried,
          cached: false,
          refreshedAt,
        };
      }
    }

    // Secondary fallback: Gemini with Google Search grounding targeting Reddit & Quora
    try {
      const grounded = deps.groundedAiFn
        ? await deps.groundedAiFn()
        : await this.fetchWithGeminiGrounding();
      const validGrounded = grounded.filter(isSafeStartupIdea).map((item, idx) => ({
        ...item,
        id: item.id || `grounded-${idx}-${nowMs}`,
        label: normalizeIdeaLabel(item.label),
      }));
      if (validGrounded.length >= 3) {
        return {
          ideas: validGrounded.slice(0, MAX_IDEAS_RETURNED),
          sourceMode: 'AI_GROUNDED',
          platformsQueried: ['Reddit', 'Quora'],
          cached: false,
          refreshedAt,
        };
      }
    } catch (err) {
      console.warn('[TrendingIdeasService] Gemini Google Search grounding failed:', err);
    }

    return {
      ideas: CURATED_FALLBACK_IDEAS.slice(0, MAX_IDEAS_RETURNED),
      sourceMode: 'CURATED_FALLBACK',
      platformsQueried: ['Reddit', 'Quora', 'IndieHackers'],
      cached: false,
      refreshedAt,
    };
  }

  public async collectLiveForumDiscussions(
    fetchImpl: typeof fetch,
    deps: TrendingIdeasDependencies = {}
  ): Promise<{
    candidates: ForumDiscussionCandidate[];
    platformsQueried: string[];
  }> {
    const tasks: Array<Promise<{ platform: string; items: ForumDiscussionCandidate[] }>> = [];
    const tavilyKey =
      deps.tavilyApiKey !== undefined ? deps.tavilyApiKey : serverConfig.tavilyApiKey;

    if (tavilyKey) {
      tasks.push(this.fetchTavilyForumThreads(fetchImpl, ['reddit.com'], 'Reddit', tavilyKey));
      tasks.push(
        this.fetchTavilyForumThreads(
          fetchImpl,
          ['quora.com', 'indiehackers.com', 'news.ycombinator.com'],
          'Quora & Founder Forums',
          tavilyKey
        )
      );
    }

    // Direct Reddit & Hacker News public feeds complement Tavily and also work when Tavily is unset
    tasks.push(this.fetchRedditSubredditHot(fetchImpl, 'startups'));
    tasks.push(this.fetchRedditSubredditHot(fetchImpl, 'SaaS'));
    tasks.push(this.fetchRedditSubredditHot(fetchImpl, 'Entrepreneur'));
    tasks.push(this.fetchHackerNewsStartupThreads(fetchImpl));

    const settled = await Promise.allSettled(tasks);
    const allItems: ForumDiscussionCandidate[] = [];
    const platformsSet = new Set<string>();

    for (const result of settled) {
      if (result.status === 'fulfilled') {
        if (result.value.items.length > 0) {
          platformsSet.add(result.value.platform);
          allItems.push(...result.value.items);
        }
      }
    }

    // Deduplicate by normalized URL and exclude video-generation topics
    const seenUrls = new Set<string>();
    const deduped: ForumDiscussionCandidate[] = [];
    for (const item of allItems) {
      const normUrl = item.url.split('?')[0].replace(/\/$/, '').toLowerCase();
      if (!normUrl || seenUrls.has(normUrl)) continue;
      if (VIDEO_EXCLUSION_REGEX.test(`${item.title} ${item.snippet}`)) continue;
      seenUrls.add(normUrl);
      deduped.push(item);
    }

    // Sort by engagementScore descending while preserving platform diversity
    deduped.sort((a, b) => b.engagementScore - a.engagementScore);

    return {
      candidates: deduped.slice(0, 18),
      platformsQueried: Array.from(platformsSet),
    };
  }

  private async fetchTavilyForumThreads(
    fetchImpl: typeof fetch,
    includeDomains: string[],
    platformLabel: string,
    apiKey: string
  ): Promise<{ platform: string; items: ForumDiscussionCandidate[] }> {
    const isRedditOnly = includeDomains.length === 1 && includeDomains[0] === 'reddit.com';
    const query = isRedditOnly
      ? 'trending startup ideas "someone should build" OR "pain point" OR "willing to pay" OR "SaaS idea" startups Entrepreneur'
      : 'most discussed trending startup business ideas opportunities problems worth solving';

    const resp = await fetchImpl('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(7000),
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: 'basic',
        topic: 'general',
        days: 30,
        max_results: 7,
        include_domains: includeDomains,
      }),
    });

    if (!resp.ok) {
      return { platform: platformLabel, items: [] };
    }

    const data = (await resp.json()) as {
      results?: Array<{
        url?: string;
        title?: string;
        content?: string;
        score?: number;
        published_date?: string;
      }>;
    };

    const items: ForumDiscussionCandidate[] = [];
    for (const row of data.results || []) {
      if (!row.url || !row.title) continue;
      const platform = classifyPlatformFromUrl(row.url);
      const community =
        platform === 'Reddit'
          ? extractRedditCommunity(row.url)
          : platform === 'Quora'
            ? 'Quora Startups'
            : platform;

      items.push({
        platform,
        community,
        title: row.title.trim(),
        snippet: (row.content || '').trim().slice(0, 320),
        url: row.url.trim(),
        engagementScore: Math.round((Number(row.score) || 0.75) * 100),
        publishedAt: row.published_date,
      });
    }

    return { platform: platformLabel, items };
  }

  private async fetchRedditSubredditHot(
    fetchImpl: typeof fetch,
    subreddit: string
  ): Promise<{ platform: string; items: ForumDiscussionCandidate[] }> {
    const resp = await fetchImpl(`https://www.reddit.com/r/${subreddit}/hot.json?limit=10`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'BrainWiseTrendDiscovery/1.0 (+https://brain-wise.com)',
      },
      signal: AbortSignal.timeout(4500),
    });

    if (!resp.ok) {
      return { platform: 'Reddit', items: [] };
    }

    const json = (await resp.json()) as {
      data?: {
        children?: Array<{
          data?: {
            title?: string;
            selftext?: string;
            permalink?: string;
            score?: number;
            num_comments?: number;
            stickied?: boolean;
          };
        }>;
      };
    };

    const items: ForumDiscussionCandidate[] = [];
    for (const child of json.data?.children || []) {
      const post = child.data;
      if (!post || post.stickied || !post.title || !post.permalink) continue;
      const titleLower = post.title.toLowerCase();
      // Prioritize idea / problem / opportunity / validation discussions
      const isIdeaDiscussion =
        /\b(idea|ideas|build|building|saas|problem|pain|opportunity|niche|validate|startup|business|tool|platform|app|market)\b/i.test(
          titleLower
        );
      if (!isIdeaDiscussion && (post.num_comments || 0) < 10) continue;

      items.push({
        platform: 'Reddit',
        community: `r/${subreddit}`,
        title: post.title.trim(),
        snippet: (post.selftext || '').replace(/\s+/g, ' ').trim().slice(0, 320),
        url: `https://www.reddit.com${post.permalink}`,
        engagementScore: (post.score || 0) + (post.num_comments || 0) * 2,
      });
    }

    return { platform: 'Reddit', items };
  }

  private async fetchHackerNewsStartupThreads(
    fetchImpl: typeof fetch
  ): Promise<{ platform: string; items: ForumDiscussionCandidate[] }> {
    const resp = await fetchImpl(
      'https://hn.algolia.com/api/v1/search_by_date?query=Ask%20HN%20startup%20idea%20OR%20build&tags=ask_hn&hitsPerPage=6',
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(4500),
      }
    );

    if (!resp.ok) {
      return { platform: 'HackerNews', items: [] };
    }

    const json = (await resp.json()) as {
      hits?: Array<{
        objectID?: string;
        title?: string;
        story_text?: string;
        points?: number;
        num_comments?: number;
      }>;
    };

    const items: ForumDiscussionCandidate[] = [];
    for (const hit of json.hits || []) {
      if (!hit.objectID || !hit.title) continue;
      items.push({
        platform: 'HackerNews',
        community: 'Ask HN',
        title: hit.title.trim(),
        snippet: (hit.story_text || '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 320),
        url: `https://news.ycombinator.com/item?id=${hit.objectID}`,
        engagementScore: (hit.points || 0) + (hit.num_comments || 0) * 2,
      });
    }

    return { platform: 'HackerNews', items };
  }

  private async synthesizeIdeasWithGemini(
    candidates: ForumDiscussionCandidate[]
  ): Promise<TrendingStartupIdea[]> {
    if (isOfflineOrTest()) return [];

    const candidateDigest = candidates
      .slice(0, 14)
      .map(
        (c, i) =>
          `[${i + 1}] Platform: ${c.platform} (${c.community})\nTitle: ${c.title}\nSnippet: ${c.snippet || 'N/A'}\nURL: ${c.url}\nEngagementScore: ${c.engagementScore}`
      )
      .join('\n\n');

    const prompt = `You are BrainWise's Live Forum Trend Synthesizer.
Below are real, currently discussed threads from startup and business forums (Reddit, Quora, IndieHackers, Hacker News).
Distill them into ${MAX_IDEAS_RETURNED} concrete, high-potential, diverse startup ideas that a founder can immediately validate.

STRICT RULES:
1. Every idea MUST be grounded in one of the forum discussions below. Prioritize diversity across platforms (include Reddit and Quora where present in the candidates).
2. NEVER generate any AI video generation, video editing, reel, or video rendering startup ideas.
3. "label" must be a crisp 2-5 word chip title (e.g. "AI compliance copilot", "B2B cold-chain logistics").
4. "prompt" must be a clear, specific 1-sentence business idea description (12-22 words) ready for market validation.
5. "sourceUrl" MUST be copied verbatim from one of the URLs listed below. Never invent URLs.
6. "trendSignal" must be a short 3-7 word phrase describing why it is trending (e.g. "Hot pain-point thread on r/SaaS").

FORUM THREADS:
${candidateDigest}

Respond with strict JSON array of ${MAX_IDEAS_RETURNED} objects:
[
  {
    "label": "2-5 word chip label",
    "prompt": "Specific 1-sentence startup idea to validate",
    "sourcePlatform": "Reddit" | "Quora" | "HackerNews" | "IndieHackers" | "Forums",
    "sourceCommunity": "e.g. r/SaaS or Quora Startups",
    "discussionTitle": "Brief original thread topic",
    "sourceUrl": "exact URL from input",
    "trendSignal": "short trend signal"
  }
]`;

    try {
      const managed = await aiOrchestrator.executeManagedPrompt({
        workspaceId: 'public_trending_ideas',
        department: 'MARKET_INTELLIGENCE',
        workflow: 'market_overview',
        complexity: 'MEDIUM',
        prompt,
        temperature: 0.35,
      });

      if (managed.fallbackUsed) return [];
      const parsed = Array.isArray(managed.data)
        ? managed.data
        : managed.rawText
          ? JSON.parse(sanitizeJsonText(managed.rawText))
          : null;
      if (!Array.isArray(parsed)) return [];
      return parsed as TrendingStartupIdea[];
    } catch (err) {
      console.warn('[TrendingIdeasService] Managed AI synthesis failed:', err);
      return [];
    }
  }

  private async fetchWithGeminiGrounding(): Promise<TrendingStartupIdea[]> {
    if (isOfflineOrTest()) return [];

    const prompt = `Search Reddit (r/startups, r/SaaS, r/Entrepreneur) and Quora for the most actively discussed startup ideas, B2B pain points, and consumer business opportunities right now.
Return a JSON array of ${MAX_IDEAS_RETURNED} diverse, concrete startup ideas (excluding any video-generation or video-editing ideas):
[
  {
    "label": "2-5 word chip label",
    "prompt": "Clear 1-sentence startup idea description ready for validation",
    "sourcePlatform": "Reddit" | "Quora" | "HackerNews" | "IndieHackers" | "Forums",
    "sourceCommunity": "e.g. r/startups or Quora Startups",
    "discussionTitle": "Topic being discussed on the forum",
    "trendSignal": "Short 3-6 word trend signal"
  }
]`;

    const managed = await aiOrchestrator.executeManagedPrompt({
      workspaceId: 'public_trending_ideas',
      department: 'MARKET_INTELLIGENCE',
      workflow: 'market_overview',
      complexity: 'MEDIUM',
      prompt,
      temperature: 0.3,
      enableGoogleSearch: true,
    });

    if (managed.fallbackUsed) return [];
    const parsed = Array.isArray(managed.data)
      ? managed.data
      : managed.rawText
        ? JSON.parse(sanitizeJsonText(managed.rawText))
        : null;
    return Array.isArray(parsed) ? (parsed as TrendingStartupIdea[]) : [];
  }

  private verifyAndNormalizeIdeas(
    ideas: TrendingStartupIdea[],
    candidates: ForumDiscussionCandidate[]
  ): TrendingStartupIdea[] {
    const validUrls = new Set(candidates.map((c) => c.url.trim()));
    const seenLabels = new Set<string>();
    const results: TrendingStartupIdea[] = [];

    for (const [idx, idea] of ideas.entries()) {
      if (!isSafeStartupIdea(idea)) continue;
      const label = normalizeIdeaLabel(idea.label);
      const labelKey = label.toLowerCase();
      if (seenLabels.has(labelKey)) continue;
      seenLabels.add(labelKey);

      const matchedUrl =
        idea.sourceUrl && validUrls.has(idea.sourceUrl.trim()) ? idea.sourceUrl.trim() : undefined;
      const matchedCandidate = matchedUrl
        ? candidates.find((c) => c.url.trim() === matchedUrl)
        : undefined;

      results.push({
        id: `trend-${idx}-${Date.now()}`,
        label,
        prompt: idea.prompt.trim(),
        sourcePlatform: matchedCandidate?.platform || idea.sourcePlatform || 'Forums',
        sourceCommunity: matchedCandidate?.community || idea.sourceCommunity,
        discussionTitle: idea.discussionTitle?.trim() || matchedCandidate?.title,
        sourceUrl: matchedUrl,
        trendSignal:
          idea.trendSignal?.trim() ||
          (matchedCandidate ? `Active on ${matchedCandidate.community}` : undefined),
      });
    }

    return results;
  }

  private extractIdeasDeterministically(
    candidates: ForumDiscussionCandidate[]
  ): TrendingStartupIdea[] {
    const selected: TrendingStartupIdea[] = [];
    const seenCommunities = new Set<string>();

    for (const [idx, cand] of candidates.entries()) {
      if (selected.length >= MAX_IDEAS_RETURNED) break;
      // Encourage forum diversity on first pass
      if (seenCommunities.has(cand.community) && candidates.length > MAX_IDEAS_RETURNED) continue;
      seenCommunities.add(cand.community);

      const cleanTitle = cand.title
        .replace(/\[[^\]]*\]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const shortWords = cleanTitle.split(' ').slice(0, 5).join(' ');
      const label = normalizeIdeaLabel(shortWords);
      const prompt = cand.snippet ? `${cleanTitle} — ${cand.snippet.slice(0, 120)}` : cleanTitle;

      const idea: TrendingStartupIdea = {
        id: `live-${idx}-${Date.now()}`,
        label,
        prompt,
        sourcePlatform: cand.platform,
        sourceCommunity: cand.community,
        discussionTitle: cand.title,
        sourceUrl: cand.url,
        trendSignal: `Trending on ${cand.community}`,
      };

      if (isSafeStartupIdea(idea)) {
        selected.push(idea);
      }
    }

    return selected;
  }
}

export const trendingIdeasService = new TrendingIdeasService();
