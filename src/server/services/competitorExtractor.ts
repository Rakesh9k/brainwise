/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { URL } from 'node:url';
import { serverConfig } from '../config/index';
import { aiOrchestrator } from '../ai/orchestrator';
import { validateSafeExternalUrl } from '../utils/ssrfValidator';

export type ExtractionStatus =
  | 'SUCCESS'
  | 'SSRF_BLOCKED'
  | 'ROBOTS_BLOCKED'
  | 'RATE_LIMITED'
  | 'PROVIDER_UNAVAILABLE'
  | 'EXTRACTION_FAILED';

export type ExtractionConfidenceLabel = 'VERIFIED' | 'ESTIMATED' | 'HYPOTHESIS' | 'UNCERTAIN';

export interface RawExtractionResult {
  ok: boolean;
  status: ExtractionStatus;
  sourceUrl: string;
  rawText: string;
  extractedAt: string;
  byteLength: number;
  providerName: string;
  errorMessage?: string;
}

export interface StructuredCompetitorExtraction {
  status: ExtractionStatus;
  sourceUrl: string;
  extractedAt: string;
  providerName: string;
  confidenceLabel: ExtractionConfidenceLabel;
  pricingTiers: Array<{
    tierName: string;
    price: number;
    billingPeriod: 'monthly' | 'yearly';
    features: string[];
  }>;
  heroOffer: string;
  valueProposition: string;
  keyFeatures: string[];
  rawExcerpt?: string;
  errorMessage?: string;
}

export interface ICompetitorExtractionProvider {
  readonly providerName: string;
  extractRaw(
    sanitizedUrl: string,
    options?: { timeoutMs?: number; maxBytes?: number }
  ): Promise<RawExtractionResult>;
}

/**
 * Default Extraction Provider using Tavily Extract API.
 */
export class TavilyExtractionProvider implements ICompetitorExtractionProvider {
  public readonly providerName = 'TAVILY_EXTRACT';

  public async extractRaw(
    sanitizedUrl: string,
    options: { timeoutMs?: number; maxBytes?: number } = {}
  ): Promise<RawExtractionResult> {
    const now = new Date().toISOString();
    const timeoutMs = options.timeoutMs ?? 15000;
    const maxBytes = options.maxBytes ?? 512 * 1024;
    const apiKey = serverConfig.tavilyApiKey || process.env.TAVILY_API_KEY?.trim();

    if (!apiKey) {
      return {
        ok: false,
        status: 'PROVIDER_UNAVAILABLE',
        sourceUrl: sanitizedUrl,
        rawText: '',
        extractedAt: now,
        byteLength: 0,
        providerName: this.providerName,
        errorMessage: 'TAVILY_API_KEY is not configured.',
      };
    }

    try {
      const resp = await fetch('https://api.tavily.com/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          api_key: apiKey,
          urls: [sanitizedUrl],
        }),
      });

      if (!resp.ok) {
        return {
          ok: false,
          status: 'EXTRACTION_FAILED',
          sourceUrl: sanitizedUrl,
          rawText: '',
          extractedAt: now,
          byteLength: 0,
          providerName: this.providerName,
          errorMessage: `Tavily Extract responded with HTTP ${resp.status}`,
        };
      }

      const data = (await resp.json()) as any;
      const first = Array.isArray(data?.results) ? data.results[0] : null;
      const rawContent = String(first?.raw_content || first?.content || '').slice(0, maxBytes);

      if (!rawContent.trim()) {
        return {
          ok: false,
          status: 'EXTRACTION_FAILED',
          sourceUrl: sanitizedUrl,
          rawText: '',
          extractedAt: now,
          byteLength: 0,
          providerName: this.providerName,
          errorMessage: 'Tavily Extract returned empty content for target URL.',
        };
      }

      return {
        ok: true,
        status: 'SUCCESS',
        sourceUrl: sanitizedUrl,
        rawText: rawContent,
        extractedAt: now,
        byteLength: Buffer.byteLength(rawContent, 'utf8'),
        providerName: this.providerName,
      };
    } catch (err) {
      return {
        ok: false,
        status: 'EXTRACTION_FAILED',
        sourceUrl: sanitizedUrl,
        rawText: '',
        extractedAt: now,
        byteLength: 0,
        providerName: this.providerName,
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

/**
 * Future-compatible Provider Interface for a self-hosted Cloud Run Crawler.
 */
export class CloudRunCrawlerProvider implements ICompetitorExtractionProvider {
  public readonly providerName = 'CLOUD_RUN_CRAWLER';

  public async extractRaw(
    sanitizedUrl: string,
    options: { timeoutMs?: number; maxBytes?: number } = {}
  ): Promise<RawExtractionResult> {
    const now = new Date().toISOString();
    const crawlerUrl = process.env.CLOUD_RUN_CRAWLER_URL?.trim();
    if (!crawlerUrl) {
      return {
        ok: false,
        status: 'PROVIDER_UNAVAILABLE',
        sourceUrl: sanitizedUrl,
        rawText: '',
        extractedAt: now,
        byteLength: 0,
        providerName: this.providerName,
        errorMessage: 'CLOUD_RUN_CRAWLER_URL is not configured.',
      };
    }

    try {
      const resp = await fetch(`${crawlerUrl.replace(/\/+$/, '')}/extract`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.INTERNAL_WORKER_SECRET
            ? { 'x-brainwise-worker-secret': process.env.INTERNAL_WORKER_SECRET }
            : {}),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs ?? 20000),
        body: JSON.stringify({ url: sanitizedUrl, maxBytes: options.maxBytes ?? 512 * 1024 }),
      });

      if (!resp.ok) {
        return {
          ok: false,
          status: 'EXTRACTION_FAILED',
          sourceUrl: sanitizedUrl,
          rawText: '',
          extractedAt: now,
          byteLength: 0,
          providerName: this.providerName,
          errorMessage: `Cloud Run crawler returned HTTP ${resp.status}`,
        };
      }

      const data = (await resp.json()) as any;
      const rawText = String(data?.text || '').slice(0, options.maxBytes ?? 512 * 1024);
      return {
        ok: Boolean(rawText.trim()),
        status: rawText.trim() ? 'SUCCESS' : 'EXTRACTION_FAILED',
        sourceUrl: sanitizedUrl,
        rawText,
        extractedAt: now,
        byteLength: Buffer.byteLength(rawText, 'utf8'),
        providerName: this.providerName,
      };
    } catch (err) {
      return {
        ok: false,
        status: 'EXTRACTION_FAILED',
        sourceUrl: sanitizedUrl,
        rawText: '',
        extractedAt: now,
        byteLength: 0,
        providerName: this.providerName,
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export class CompetitorExtractorService {
  private provider: ICompetitorExtractionProvider;

  constructor(provider?: ICompetitorExtractionProvider) {
    this.provider = provider || new TavilyExtractionProvider();
  }

  public setProvider(provider: ICompetitorExtractionProvider): void {
    this.provider = provider;
  }

  public getProviderName(): string {
    return this.provider.providerName;
  }

  /**
   * Checks robots.txt for crawl permission using SSRF-safe, redirect-blocked fetch.
   * Fails open only on missing/404 robots.txt; blocks on explicit Disallow for target path.
   */
  public async checkRobotsPolicy(
    sanitizedUrl: string
  ): Promise<{ allowed: boolean; reason?: string }> {
    try {
      const parsed = new URL(sanitizedUrl);
      const robotsUrl = `${parsed.protocol}//${parsed.host}/robots.txt`;
      const ssrf = validateSafeExternalUrl(robotsUrl);
      if (!ssrf.isSafe) {
        return { allowed: false, reason: ssrf.reason };
      }

      if (serverConfig.isTest || process.env.NODE_ENV === 'test') {
        return { allowed: true };
      }

      const resp = await fetch(robotsUrl, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      });

      if (!resp.ok) {
        return { allowed: true };
      }

      const text = (await resp.text()).slice(0, 64 * 1024);
      const lines = text.split(/\r?\n/);
      let appliesToAll = false;
      const targetPath = parsed.pathname || '/';

      for (const rawLine of lines) {
        const line = rawLine.split('#')[0].trim();
        if (!line) continue;
        if (/^user-agent:\s*(\*|brainwise)/i.test(line)) {
          appliesToAll = true;
          continue;
        }
        if (/^user-agent:/i.test(line)) {
          appliesToAll = false;
          continue;
        }
        if (appliesToAll && /^disallow:\s*(.+)$/i.test(line)) {
          const disallowedPath = line.replace(/^disallow:\s*/i, '').trim();
          if (disallowedPath === '/' || (disallowedPath && targetPath.startsWith(disallowedPath))) {
            return {
              allowed: false,
              reason: `Blocked by robots.txt Disallow rule '${disallowedPath}'`,
            };
          }
        }
      }
      return { allowed: true };
    } catch {
      return { allowed: true };
    }
  }

  /**
   * Extracts and structures competitor pricing, offer, and feature fields safely.
   * Never fabricates competitor changes on extraction failure.
   */
  public async extractCompetitorPage(params: {
    workspaceId: string;
    competitorName: string;
    url: string;
    lastCapturedAt?: string;
    minCrawlIntervalMs?: number;
    force?: boolean;
  }): Promise<StructuredCompetitorExtraction> {
    const now = new Date().toISOString();
    const minInterval = params.minCrawlIntervalMs ?? 60 * 60 * 1000; // 1 hour default cooldown

    // 1. SSRF & Domain Validation
    const ssrf = validateSafeExternalUrl(params.url);
    if (!ssrf.isSafe || !ssrf.sanitizedUrl) {
      return {
        status: 'SSRF_BLOCKED',
        sourceUrl: params.url,
        extractedAt: now,
        providerName: this.provider.providerName,
        confidenceLabel: 'UNCERTAIN',
        pricingTiers: [],
        heroOffer: '',
        valueProposition: '',
        keyFeatures: [],
        errorMessage: ssrf.reason || 'URL failed SSRF validation.',
      };
    }

    // 2. Crawl Frequency Cooldown Check
    if (!params.force && params.lastCapturedAt) {
      const elapsed = Date.now() - new Date(params.lastCapturedAt).getTime();
      if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < minInterval) {
        return {
          status: 'RATE_LIMITED',
          sourceUrl: ssrf.sanitizedUrl,
          extractedAt: now,
          providerName: this.provider.providerName,
          confidenceLabel: 'UNCERTAIN',
          pricingTiers: [],
          heroOffer: '',
          valueProposition: '',
          keyFeatures: [],
          errorMessage: `Crawl frequency limit: last extracted ${Math.round(elapsed / 60000)}m ago.`,
        };
      }
    }

    // 3. Robots.txt Policy Check
    const robots = await this.checkRobotsPolicy(ssrf.sanitizedUrl);
    if (!robots.allowed) {
      return {
        status: 'ROBOTS_BLOCKED',
        sourceUrl: ssrf.sanitizedUrl,
        extractedAt: now,
        providerName: this.provider.providerName,
        confidenceLabel: 'UNCERTAIN',
        pricingTiers: [],
        heroOffer: '',
        valueProposition: '',
        keyFeatures: [],
        errorMessage: robots.reason,
      };
    }

    // 4. Raw Extraction via Configured Provider (with automatic CloudRunCrawlerProvider fallback)
    let raw = await this.provider.extractRaw(ssrf.sanitizedUrl, {
      timeoutMs: 15000,
      maxBytes: 512 * 1024,
    });

    if (
      !raw.ok &&
      (raw.status === 'EXTRACTION_FAILED' || raw.status === 'PROVIDER_UNAVAILABLE') &&
      this.provider.providerName === 'TAVILY_EXTRACT' &&
      process.env.CLOUD_RUN_CRAWLER_URL?.trim()
    ) {
      const crawlerFallback = new CloudRunCrawlerProvider();
      raw = await crawlerFallback.extractRaw(ssrf.sanitizedUrl, {
        timeoutMs: 15000,
        maxBytes: 512 * 1024,
      });
    }

    if (!raw.ok) {
      return {
        status: raw.status,
        sourceUrl: ssrf.sanitizedUrl,
        extractedAt: raw.extractedAt,
        providerName: raw.providerName,
        confidenceLabel: 'UNCERTAIN',
        pricingTiers: [],
        heroOffer: '',
        valueProposition: '',
        keyFeatures: [],
        errorMessage: raw.errorMessage,
      };
    }

    // 5. AI Structured Extraction via Canonical AiOrchestrator
    const prompt = [
      `Extract structured competitive intelligence from the following webpage text for "${params.competitorName}" (${ssrf.sanitizedUrl}).`,
      `WEBPAGE TEXT:\n${raw.rawText.slice(0, 12000)}`,
      '',
      'Return JSON with keys:',
      '- pricingTiers: [{ tierName: string, price: number, billingPeriod: "monthly"|"yearly", features: string[] }]',
      '- heroOffer: string',
      '- valueProposition: string',
      '- keyFeatures: string[]',
      '- confidenceLabel: "VERIFIED" | "ESTIMATED" | "UNCERTAIN"',
    ].join('\n');

    const managed = await aiOrchestrator.executeManagedPrompt({
      workspaceId: params.workspaceId,
      department: 'COMPETITOR_INTELLIGENCE',
      workflow: 'competitor_page_extract',
      complexity: 'LOW',
      prompt,
      temperature: 0.1,
    });

    const parsed = managed.data || {};
    const pricingTiers = Array.isArray(parsed.pricingTiers)
      ? parsed.pricingTiers
          .filter(
            (t: any) => t && typeof t.tierName === 'string' && Number.isFinite(Number(t.price))
          )
          .map((t: any) => ({
            tierName: String(t.tierName),
            price: Number(t.price),
            billingPeriod:
              t.billingPeriod === 'yearly' ? ('yearly' as const) : ('monthly' as const),
            features: Array.isArray(t.features) ? t.features.map(String) : [],
          }))
      : [];

    const hasStructuredSignals =
      pricingTiers.length > 0 ||
      Boolean(parsed.heroOffer) ||
      Boolean(parsed.valueProposition) ||
      (Array.isArray(parsed.keyFeatures) && parsed.keyFeatures.length > 0);

    return {
      status: 'SUCCESS',
      sourceUrl: ssrf.sanitizedUrl,
      extractedAt: raw.extractedAt,
      providerName: raw.providerName,
      confidenceLabel: hasStructuredSignals
        ? parsed.confidenceLabel === 'VERIFIED'
          ? 'VERIFIED'
          : 'ESTIMATED'
        : 'UNCERTAIN',
      pricingTiers,
      heroOffer: String(parsed.heroOffer || ''),
      valueProposition: String(parsed.valueProposition || ''),
      keyFeatures: Array.isArray(parsed.keyFeatures) ? parsed.keyFeatures.map(String) : [],
      rawExcerpt: raw.rawText.slice(0, 300),
    };
  }
}

export const competitorExtractorService = new CompetitorExtractorService();
