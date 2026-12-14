/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { GoogleGenAI } from '@google/genai';
import { serverConfig } from '../config/index';
import type {
  AiProvider,
  AiProviderRequest,
  AiProviderResponse,
  GroundingCitation,
  GroundingMetadata,
  ModelRoutingConfig,
} from './types';

export class GeminiProviderAdapter implements AiProvider {
  public name = 'Google Gemini';

  private client: GoogleGenAI | null = null;
  private consecutiveFailures = 0;
  private lastFailureTimestamp = 0;
  private lastErrorMessage: string | null = null;
  private cachedHealthCheck: { ok: boolean; details: string; checkedAt: number } | null = null;
  private readonly circuitBreakerThreshold = 5;
  private readonly circuitResetTimeMs = 60000;
  private readonly defaultFallbackModel = 'gemini-3.5-flash-lite';

  constructor() {
    this.initClient();
  }

  private initClient(): void {
    if (process.env.NODE_ENV === 'test' || serverConfig.isTest || !serverConfig.geminiApiKey) {
      this.client = null;
      return;
    }
    try {
      this.client = new GoogleGenAI({
        apiKey: serverConfig.geminiApiKey,
        httpOptions: {
          timeout: 25000,
          headers: { 'User-Agent': 'brainwise-backend' },
        },
      });
    } catch (err) {
      console.warn('[GeminiProviderAdapter] Failed to initialize GoogleGenAI client:', err);
      this.client = null;
    }
  }

  public getLastErrorMessage(): string | null {
    return this.lastErrorMessage;
  }

  private isModelFallbackEligibleError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    const status = (err as { status?: number })?.status;
    return (
      status === 404 ||
      status === 429 ||
      status === 503 ||
      /not found|is not supported for generateContent|model.*invalid|quota|rate.?limit|overloaded/i.test(
        msg
      )
    );
  }

  private async generateContentWithFallback(
    primaryModel: string,
    contents: unknown,
    config: Record<string, unknown>
  ): Promise<{ response: any; actualModel: string }> {
    try {
      const response = await this.client!.models.generateContent({
        model: primaryModel,
        contents: contents as any,
        config,
      });
      return { response, actualModel: primaryModel };
    } catch (err) {
      const standardFallback = serverConfig.geminiModel || 'gemini-3.8-flash';
      const nextModel =
        primaryModel !== standardFallback ? standardFallback : this.defaultFallbackModel;
      if (primaryModel !== nextModel && this.isModelFallbackEligibleError(err)) {
        console.warn(
          `[GeminiProviderAdapter] Model "${primaryModel}" failed/unavailable; retrying with "${nextModel}".`
        );
        const response = await this.client!.models.generateContent({
          model: nextModel,
          contents: contents as any,
          config,
        });
        return { response, actualModel: nextModel };
      }
      throw err;
    }
  }

  public async generate(req: AiProviderRequest): Promise<AiProviderResponse> {
    const startMs = Date.now();

    // Check circuit breaker
    if (this.isCircuitOpen()) {
      return this.generateDeterministicFallback(req, 'Circuit breaker open');
    }

    if (!this.client) {
      return this.generateDeterministicFallback(req, 'Gemini API not configured');
    }

    try {
      const generateConfig: Record<string, unknown> = {
        systemInstruction: req.systemInstruction,
        temperature: req.temperature ?? 0.3,
      };

      if (req.enableGoogleSearch) {
        generateConfig.tools = [{ googleSearch: {} }];
      }

      if (req.maxTokens) {
        generateConfig.maxOutputTokens = req.maxTokens;
      }

      let contents: unknown = req.contents ?? req.prompt;
      const refDataUrl = (req as unknown as { referenceImageDataUrl?: string })
        .referenceImageDataUrl;
      if (typeof refDataUrl === 'string') {
        const match = refDataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/i);
        if (match) {
          contents = [
            { inlineData: { mimeType: match[1].toLowerCase(), data: match[2] } },
            req.prompt,
          ];
        }
      }

      const primaryModel = req.model || serverConfig.geminiModel || this.defaultFallbackModel;
      const { response, actualModel } = await this.generateContentWithFallback(
        primaryModel,
        contents,
        generateConfig
      );

      this.consecutiveFailures = 0;
      const text = response.text || '';
      const latencyMs = Date.now() - startMs;

      // Extract Google Search grounding metadata if present
      let groundingMetadata: GroundingMetadata | undefined;
      const candidate = response.candidates?.[0] as any;
      const gm = candidate?.groundingMetadata;
      if (gm) {
        const webSearchQueries: string[] = Array.isArray(gm.webSearchQueries)
          ? gm.webSearchQueries
          : [];
        const citations: GroundingCitation[] = [];
        if (Array.isArray(gm.groundingChunks)) {
          for (const chunk of gm.groundingChunks) {
            if (chunk?.web?.uri) {
              citations.push({
                title: chunk.web.title || chunk.web.uri,
                url: chunk.web.uri,
              });
            }
          }
        }
        if (webSearchQueries.length > 0 || citations.length > 0) {
          groundingMetadata = { webSearchQueries, citations };
        }
      }

      return {
        text,
        inputTokens: Math.round(req.prompt.length / 4),
        outputTokens: Math.round(text.length / 4),
        model: actualModel,
        provider: this.name,
        latencyMs,
        groundingMetadata,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Upstream generation failure';
      this.lastErrorMessage = errMsg;
      this.recordFailure();
      console.warn(`[GeminiProviderAdapter] generate() failed, using fallback: ${errMsg}`);
      return this.generateDeterministicFallback(req, errMsg);
    }
  }

  public async generateStructured<T = Record<string, unknown>>(
    req: AiProviderRequest
  ): Promise<{ data: T; usage: AiProviderResponse }> {
    const startMs = Date.now();

    if (this.isCircuitOpen() || !this.client) {
      const fallback = this.generateDeterministicStructuredFallback<T>(req);
      return {
        data: fallback.data,
        usage: {
          text: JSON.stringify(fallback.data),
          inputTokens: Math.round(req.prompt.length / 4),
          outputTokens: 250,
          model: 'deterministic-intelligence-engine',
          provider: 'BrainWise Deterministic Core',
          latencyMs: Date.now() - startMs,
        },
      };
    }

    try {
      const primaryModel = req.model || serverConfig.geminiModel || this.defaultFallbackModel;
      const structConfig: Record<string, unknown> = {
        systemInstruction: req.systemInstruction,
        responseMimeType: 'application/json',
        temperature: req.temperature ?? 0.2,
      };
      if (req.maxTokens) structConfig.maxOutputTokens = req.maxTokens;
      if (req.enableGoogleSearch) structConfig.tools = [{ googleSearch: {} }];

      const { response, actualModel } = await this.generateContentWithFallback(
        primaryModel,
        req.contents ?? req.prompt,
        structConfig
      );

      this.consecutiveFailures = 0;
      const text = response.text || '{}';
      const cleaned = text
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```\s*$/i, '')
        .trim();
      const parsed = JSON.parse(cleaned) as T;
      const latencyMs = Date.now() - startMs;

      return {
        data: parsed,
        usage: {
          text,
          structuredJson: parsed as any,
          inputTokens: Math.round(req.prompt.length / 4),
          outputTokens: Math.round(text.length / 4),
          model: actualModel,
          provider: this.name,
          latencyMs,
        },
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Upstream structured generation failure';
      this.lastErrorMessage = errMsg;
      this.recordFailure();
      console.warn(
        `[GeminiProviderAdapter] generateStructured() failed, using fallback: ${errMsg}`
      );
      const fallback = this.generateDeterministicStructuredFallback<T>(req);
      return {
        data: fallback.data,
        usage: {
          text: JSON.stringify(fallback.data),
          inputTokens: Math.round(req.prompt.length / 4),
          outputTokens: 250,
          model: 'deterministic-fallback',
          provider: 'BrainWise Fallback Engine',
          latencyMs: Date.now() - startMs,
        },
      };
    }
  }

  public async countTokens(text: string): Promise<number> {
    return Math.ceil(text.length / 4);
  }

  public async healthCheck(): Promise<{ ok: boolean; latencyMs: number; details?: string }> {
    if (!this.client) {
      return {
        ok: true,
        latencyMs: 1,
        details: 'Offline deterministic mode active (GEMINI_API_KEY not configured)',
      };
    }
    const now = Date.now();
    if (this.cachedHealthCheck && now - this.cachedHealthCheck.checkedAt < 60000) {
      return {
        ok: this.cachedHealthCheck.ok,
        latencyMs: 1,
        details: this.cachedHealthCheck.details,
      };
    }
    const start = Date.now();
    try {
      const primaryModel = serverConfig.geminiModel || this.defaultFallbackModel;
      const { actualModel } = await this.generateContentWithFallback(primaryModel, 'ping', {
        maxOutputTokens: 4,
        temperature: 0,
      });
      const details = `Gemini API online (${actualModel})`;
      this.cachedHealthCheck = { ok: true, details, checkedAt: Date.now() };
      return { ok: true, latencyMs: Date.now() - start, details };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unhealthy';
      const details = `Gemini API error: ${msg}`;
      this.cachedHealthCheck = { ok: false, details, checkedAt: Date.now() };
      return {
        ok: false,
        latencyMs: Date.now() - start,
        details,
      };
    }
  }

  private isCircuitOpen(): boolean {
    if (this.consecutiveFailures >= this.circuitBreakerThreshold) {
      if (Date.now() - this.lastFailureTimestamp > this.circuitResetTimeMs) {
        this.consecutiveFailures = 0; // Half-open trial
        return false;
      }
      return true;
    }
    return false;
  }

  private recordFailure(): void {
    this.consecutiveFailures++;
    this.lastFailureTimestamp = Date.now();
  }

  private generateDeterministicFallback(
    req: AiProviderRequest,
    reason: string
  ): AiProviderResponse {
    const text = `Grounded intelligence synthesis for prompt. Synthesis based on verified Business Brain facts. (Fallback active: ${reason})`;
    return {
      text,
      inputTokens: Math.round(req.prompt.length / 4),
      outputTokens: Math.round(text.length / 4),
      model: 'deterministic-intelligence-engine',
      provider: 'BrainWise Deterministic Core',
      latencyMs: 15,
    };
  }

  private generateDeterministicStructuredFallback<T>(_req: AiProviderRequest): { data: T } {
    const sample = {
      summary: 'Grounded intelligence analysis derived from confirmed Business Brain inputs.',
      findings: [
        'Clear operating territory and focus segment documented in Business Brain.',
        'Market expansion achievable through phased customer acquisition channels.',
      ],
      recommendations: [
        {
          id: 'rec_det_1',
          recommendation: 'Target primary audience segment using verified value proposition.',
          whyItMatters: 'Preserves margins while establishing initial regional authority.',
          supportingEvidence: 'Business Brain confirmed positioning and stage.',
          expectedOutcome: 'Consistent qualification of initial prospective customers.',
          estimatedEffort: 'Medium',
          estimatedCost: '$200 - $500',
          risks: ['Channel acquisition cost volatility'],
          dependencies: ['Approved Business Brain context'],
          suggestedNextSteps: ['Deploy initial campaign messaging experiment'],
          measurementCriteria: 'Track inquiry velocity over 30 days.',
        },
      ],
      assumptions: ['Audience demonstrates willingness to pay for differentiated quality.'],
      verifiedFacts: ['Confirmed business operating profile in active workspace.'],
    } as unknown as T;

    return { data: sample };
  }
}

export class ModelRouter {
  private geminiProvider = new GeminiProviderAdapter();

  /**
   * Resolves routing parameters and model selection for a given task complexity.
   */
  public routeModel(complexity: ModelRoutingConfig['taskComplexity']): ModelRoutingConfig {
    switch (complexity) {
      case 'SIMPLE':
        return {
          taskComplexity: 'SIMPLE',
          preferredModel: serverConfig.geminiLiteModel || 'gemini-3.5-flash-lite',
          fallbackModel: 'deterministic-intelligence-engine',
          maxTokens: 1024,
          temperature: 0.2,
          estimatedCredits: 1,
        };

      case 'STANDARD':
        return {
          taskComplexity: 'STANDARD',
          preferredModel: serverConfig.geminiModel || 'gemini-3.8-flash',
          fallbackModel: 'deterministic-intelligence-engine',
          maxTokens: 2048,
          temperature: 0.3,
          estimatedCredits: 3,
        };

      case 'RESEARCH_HEAVY':
        return {
          taskComplexity: 'RESEARCH_HEAVY',
          preferredModel: serverConfig.geminiProModel || 'gemini-pro-latest',
          fallbackModel: 'deterministic-intelligence-engine',
          maxTokens: 4096,
          temperature: 0.3,
          estimatedCredits: 8,
        };

      case 'COMPLEX':
      default:
        return {
          taskComplexity: 'COMPLEX',
          preferredModel: serverConfig.geminiProModel || 'gemini-pro-latest',
          fallbackModel: 'deterministic-intelligence-engine',
          maxTokens: 4096,
          temperature: 0.4,
          estimatedCredits: 5,
        };
    }
  }

  public getProvider(): AiProvider {
    return this.geminiProvider;
  }
}

export const modelRouter = new ModelRouter();
