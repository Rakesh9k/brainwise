/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { GoogleGenAI } from '@google/genai';
import { serverConfig } from '../config/index';

const DETERMINISTIC_DIMS = 128;

export class EmbeddingService {
  private client: GoogleGenAI | null = null;

  private getClient(): GoogleGenAI | null {
    if (
      !serverConfig.geminiApiKey ||
      serverConfig.isTest ||
      process.env.NODE_ENV === 'test' ||
      process.env.TEST_MODE === 'true'
    ) {
      return null;
    }
    if (!this.client) {
      this.client = new GoogleGenAI({ apiKey: serverConfig.geminiApiKey });
    }
    return this.client;
  }

  /**
   * Generates an L2-normalized embedding vector for text.
   * Uses Gemini text-embedding-004 in live production; deterministic 128-dim trigram+token hash in offline/test mode.
   */
  public async embedText(text: string): Promise<number[]> {
    const clean = (text || '').trim();
    if (!clean) {
      return new Array(DETERMINISTIC_DIMS).fill(0);
    }

    const client = this.getClient();
    if (client) {
      try {
        const res = await client.models.embedContent({
          model: 'text-embedding-004',
          contents: clean.slice(0, 4000),
        });
        const values = res?.embeddings?.[0]?.values;
        if (Array.isArray(values) && values.length > 0) {
          return this.l2Normalize(values);
        }
      } catch (err) {
        console.warn(
          '[EMBEDDING_FALLBACK_WARN]',
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    return this.deterministicEmbed(clean);
  }

  /**
   * Deterministic L2-normalized semantic-hash vector using word tokens + character trigrams.
   */
  public deterministicEmbed(text: string): number[] {
    const vec = new Array<number>(DETERMINISTIC_DIMS).fill(0);
    const normalized = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim();
    const tokens = normalized.split(/\s+/).filter((t) => t.length >= 2);

    for (const tok of tokens) {
      const idx = this.fnv1a(tok) % DETERMINISTIC_DIMS;
      vec[idx] += 2.0;

      // Character trigrams capture morphological similarity (e.g. price/pricing, compete/competitor)
      if (tok.length >= 3) {
        for (let i = 0; i <= tok.length - 3; i++) {
          const tri = tok.slice(i, i + 3);
          const triIdx = this.fnv1a(tri) % DETERMINISTIC_DIMS;
          vec[triIdx] += 0.5;
        }
      }
    }

    return this.l2Normalize(vec);
  }

  public cosineSimilarity(a: number[], b: number[]): number {
    if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    if (denom === 0) return 0;
    return Math.max(0, Math.min(1, dot / denom));
  }

  private l2Normalize(vec: number[]): number[] {
    let sumSq = 0;
    for (const v of vec) sumSq += v * v;
    const norm = Math.sqrt(sumSq);
    if (norm === 0) return vec;
    return vec.map((v) => Number((v / norm).toFixed(6)));
  }

  private fnv1a(str: string): number {
    let hash = 2166136261;
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }
}

export const embeddingService = new EmbeddingService();
