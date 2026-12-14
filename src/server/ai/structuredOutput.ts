/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';

export type StructuredParseStage = 'EMPTY' | 'JSON_PARSE' | 'SCHEMA_VALIDATION';

export type StructuredParseResult<T> =
  | { ok: true; data: T }
  | { ok: false; stage: StructuredParseStage; error: string };

/**
 * Strips leading/trailing Markdown code fences (```json ... ``` or ``` ... ```)
 * commonly emitted by LLMs around JSON payloads.
 */
export function stripMarkdownCodeFences(rawText: string): string {
  return rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
}

/**
 * Safely parses an LLM text response into JSON and validates it against a strict Zod schema.
 * Rejects empty, truncated, malformed, or schema-invalid outputs without throwing.
 */
export function parseAndValidateAiJson<T>(
  rawText: string | null | undefined,
  schema: z.ZodType<T>
): StructuredParseResult<T> {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, stage: 'EMPTY', error: 'AI response text is empty.' };
  }

  const cleaned = stripMarkdownCodeFences(rawText);
  if (!cleaned) {
    return { ok: false, stage: 'EMPTY', error: 'AI response text is empty after fence stripping.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return {
      ok: false,
      stage: 'JSON_PARSE',
      error: err instanceof Error ? err.message : 'Malformed JSON payload',
    };
  }

  const validation = schema.safeParse(parsed);
  if (!validation.success) {
    const issueSummary = validation.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('; ');
    return {
      ok: false,
      stage: 'SCHEMA_VALIDATION',
      error: issueSummary || 'Schema validation failed',
    };
  }

  return { ok: true, data: validation.data };
}

export const IdeaCoreScorecardSchema = z
  .object({
    title: z.string().min(1).optional(),
    viabilityScore: z.number().finite().min(0).max(100).optional(),
    viabilitySignal: z
      .enum(['Strong Fit', 'Promising with Niche Focus', 'Needs Pivot'])
      .optional(),
    verdictLabel: z.string().optional(),
    summaryContext: z.string().optional(),
    goodNews: z.string().optional(),
    strategicWedge: z.string().optional(),
    badNews: z.string().optional(),
    theCatch: z.string().optional(),
    estimatedPriceRange: z.string().optional(),
    paymentModel: z.string().optional(),
    bottomLine: z.string().optional(),
    executiveSummary: z.string().optional(),
    marketOverviewText: z.string().optional(),
    marketDemandSummary: z.string().optional(),
    competitorLandscapeSummary: z.string().optional(),
  })
  .passthrough();

export const IdeaSectionsEnrichmentSchema = z
  .object({
    customerSegments: z
      .array(
        z.object({
          name: z.string().min(1),
          share: z.string(),
          need: z.string(),
          urgency: z.string(),
        })
      )
      .optional(),
    customerPainPoints: z
      .array(
        z.object({
          title: z.string().min(1),
          severity: z.enum(['high', 'medium', 'low']).optional(),
          evidence: z.string(),
        })
      )
      .optional(),
    pricingAnalysis: z
      .object({
        tiers: z
          .array(
            z.object({
              tier: z.string().min(1),
              range: z.string(),
              positioning: z.string(),
            })
          )
          .optional(),
        recommendation: z.string().optional(),
      })
      .optional(),
    marketOpportunities: z.array(z.string()).optional(),
    risksAndChallenges: z
      .array(
        z.object({
          risk: z.string().min(1),
          severity: z.enum(['high', 'medium', 'low']).optional(),
          mitigation: z.string(),
        })
      )
      .optional(),
    validationExperiments: z
      .array(
        z.object({
          title: z.string().min(1),
          metric: z.string(),
          timeframe: z.string(),
        })
      )
      .optional(),
    emergingPlayers: z
      .array(
        z.object({
          name: z.string().min(1),
          geography: z.string().optional(),
          product: z.string().optional(),
          positioning: z.string().optional(),
          pricing: z.string().optional(),
          differentiation: z.string().optional(),
        })
      )
      .optional(),
  })
  .passthrough();
