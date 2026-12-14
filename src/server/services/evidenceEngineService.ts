/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import { db } from '../db/firestore';
import { evidenceLakeRepository } from '../repositories/evidenceLakeRepository';
import { contradictionDetectionEngine } from './contradictionService';
import { knowledgeGraphService } from './knowledgeGraphService';
import type {
  EvidenceClassification,
  EvidenceDepartment,
  EvidenceFinding,
  EvidenceGraphEdge,
  ContradictionReport,
  TransparentConfidenceScore,
} from '../types/evidence';

export class EvidenceEngineService {
  private static readonly SOURCE_AUTHORITY_SCORES: Record<string, number> = {
    GOVERNMENT_PUBLICATION: 95,
    REGULATORY_SOURCE: 95,
    OFFICIAL_WEBSITE: 90,
    INDUSTRY_REPORT: 85,
    PUBLIC_MARKET_DATA: 80,
    PRODUCT_DOCUMENTATION: 80,
    NEWS_PUBLICATION: 70,
    PUBLIC_DIRECTORY: 60,
    CUSTOMER_REVIEWS: 55,
    COMMUNITY_DISCUSSION: 50,
    SEARCH_RESULTS: 50,
  };

  /**
   * Extracts structured numerical values, currencies, dates, and geographic scope from raw evidence text.
   */
  public extractStructuredClaims(
    text: string,
    geographicRelevance = 'GLOBAL'
  ): {
    numericValues: number[];
    currencies: string[];
    dates: string[];
    geographicScope: string;
  } {
    const clean = (text || '').replace(/,/g, '');
    const numericValues: number[] = [];
    const currencies = new Set<string>();
    const dates = new Set<string>();

    const currencyMatches = clean.match(/\b(INR|USD|EUR|GBP)\b|[₹$€£]/gi) || [];
    for (const c of currencyMatches) {
      if (c === '₹' || c.toUpperCase() === 'INR') currencies.add('INR');
      else if (c === '$' || c.toUpperCase() === 'USD') currencies.add('USD');
      else if (c === '€' || c.toUpperCase() === 'EUR') currencies.add('EUR');
      else if (c === '£' || c.toUpperCase() === 'GBP') currencies.add('GBP');
    }

    const numMatches = clean.match(/\d+(?:\.\d+)?/g) || [];
    for (const n of numMatches.slice(0, 20)) {
      const val = parseFloat(n);
      if (Number.isFinite(val)) numericValues.push(val);
    }

    const dateMatches =
      clean.match(/\b(?:20\d{2}(?:-\d{2}-\d{2})?|Q[1-4]\s*20\d{2}|FY\d{2,4})\b/gi) || [];
    for (const d of dateMatches) dates.add(d.toUpperCase());

    return {
      numericValues,
      currencies: Array.from(currencies),
      dates: Array.from(dates),
      geographicScope: geographicRelevance,
    };
  }

  /**
   * Transparent multi-factor confidence methodology (never arbitrary AI percentages).
   */
  public computeTransparentConfidence(
    finding: Omit<EvidenceFinding, 'classification'>,
    classification: EvidenceClassification,
    corroboratingSourcesCount = 1
  ): TransparentConfidenceScore {
    const sourceQualityScore =
      EvidenceEngineService.SOURCE_AUTHORITY_SCORES[finding.sourceType] ?? 55;
    const corroborationScore = Math.min(100, 40 + corroboratingSourcesCount * 20);
    const refDate = finding.publicationDate || finding.retrievalDate;
    const ageDays = Math.max(0, (Date.now() - new Date(refDate).getTime()) / (1000 * 60 * 60 * 24));
    const freshnessScore = Math.max(20, Math.round(100 - (ageDays / 365) * 60));
    const geographicRelevanceScore =
      finding.geographicRelevance && finding.geographicRelevance !== 'GLOBAL' ? 90 : 75;

    const score = Number(
      (
        (sourceQualityScore * 0.4 +
          corroborationScore * 0.25 +
          freshnessScore * 0.2 +
          geographicRelevanceScore * 0.15) /
        100
      ).toFixed(2)
    );

    const limitations: string[] = [];
    if (corroboratingSourcesCount < 2) {
      limitations.push('Single-source claim; independent corroboration recommended.');
    }
    if (ageDays > 180) {
      limitations.push(`Source age is ${Math.round(ageDays)} days; revalidation recommended.`);
    }

    return {
      score,
      classification,
      methodology:
        'Weighted Confidence = 40% Source Authority + 25% Corroboration + 20% Freshness + 15% Geo Relevance',
      factors: {
        sourceQualityScore,
        corroborationScore,
        freshnessScore,
        geographicRelevanceScore,
      },
      limitations,
    };
  }

  /**
   * Evaluates raw findings and applies the strict 4-Tier classification:
   * 1. VERIFIED: Primary authoritative source (Gov, Reg, Official) with confidence >= 0.85
   * 2. CORROBORATED: 2+ independent credible sources with matching claims
   * 3. ESTIMATED: Explicitly computed model or formula with stated assumptions
   * 4. UNVERIFIED: Insufficient or unconfirmed single-source claim
   */
  public classifyFinding(
    finding: Omit<EvidenceFinding, 'classification'>,
    corroboratingSourcesCount = 1
  ): EvidenceClassification {
    const isPrimary =
      finding.sourceType === 'OFFICIAL_WEBSITE' ||
      finding.sourceType === 'GOVERNMENT_PUBLICATION' ||
      finding.sourceType === 'REGULATORY_SOURCE';

    const isCalculated =
      finding.topic.toLowerCase().includes('tam') ||
      finding.topic.toLowerCase().includes('sizing') ||
      finding.topic.toLowerCase().includes('forecast') ||
      finding.topic.toLowerCase().includes('projection');

    if (isPrimary && finding.evidenceConfidence >= 0.85) {
      return 'VERIFIED';
    }

    if (corroboratingSourcesCount >= 2 && finding.evidenceConfidence >= 0.7) {
      return 'CORROBORATED';
    }

    if (
      isCalculated ||
      finding.extractedEvidence.toLowerCase().includes('estimated') ||
      finding.extractedEvidence.toLowerCase().includes('assumed')
    ) {
      return 'ESTIMATED';
    }

    return 'UNVERIFIED';
  }

  /**
   * Ingests, classifies, and saves a research finding into the Evidence Lake
   */
  public async ingestFinding(params: {
    workspaceId: string;
    topic: string;
    sourceTitle: string;
    sourceUrl: string;
    sourceType: EvidenceFinding['sourceType'];
    publicationDate?: string;
    extractedEvidence: string;
    quoteOrSummary: string;
    geographicRelevance?: string;
    evidenceConfidence?: number;
    relatedDepartment: EvidenceDepartment;
    extractedMetrics?: Record<string, string | number>;
    relatedEntityIds?: string[];
    corroboratingSourcesCount?: number;
  }): Promise<EvidenceFinding> {
    const {
      workspaceId,
      topic,
      sourceTitle,
      sourceUrl,
      sourceType,
      publicationDate,
      extractedEvidence,
      quoteOrSummary,
      geographicRelevance = 'GLOBAL',
      evidenceConfidence = 0.8,
      relatedDepartment,
      extractedMetrics,
      relatedEntityIds = [],
      corroboratingSourcesCount = 1,
    } = params;

    const findingId = `ev_find_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const retrievalDate = new Date().toISOString();

    const partialFinding: Omit<EvidenceFinding, 'classification'> = {
      findingId,
      workspaceId,
      topic,
      sourceTitle,
      sourceUrl,
      sourceType,
      publicationDate,
      retrievalDate,
      extractedEvidence,
      quoteOrSummary,
      geographicRelevance,
      evidenceConfidence,
      relatedDepartment,
      relatedEntityIds,
      extractedMetrics,
    };

    const classification = this.classifyFinding(partialFinding, corroboratingSourcesCount);
    const contentHash = crypto
      .createHash('sha256')
      .update(`${sourceUrl}|${extractedEvidence}|${quoteOrSummary}`)
      .digest('hex')
      .slice(0, 24);
    const ttlDays =
      relatedDepartment === 'COMPETITIVE' ||
      relatedDepartment === 'WATCH' ||
      relatedDepartment === 'FINANCIAL'
        ? 90
        : 180;
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
    const structuredClaims = this.extractStructuredClaims(
      `${extractedEvidence} ${quoteOrSummary}`,
      geographicRelevance
    );
    const transparentConfidence = this.computeTransparentConfidence(
      partialFinding,
      classification,
      corroboratingSourcesCount
    );

    const completeFinding: EvidenceFinding = {
      ...partialFinding,
      classification,
      contentHash,
      version: 1,
      expiresAt,
      revalidationStatus: 'FRESH',
      structuredClaims,
      transparentConfidence,
    };

    // Store in Firestore under workspace evidence findings subcollection
    const docRef = db.doc<EvidenceFinding>(
      `workspaces/${workspaceId}/evidence_findings/${findingId}`
    );
    await docRef.set(completeFinding);

    // Also mirror to core Evidence Lake repository for global deduplication
    const fingerprint = evidenceLakeRepository.generateFingerprint(
      workspaceId,
      relatedDepartment,
      sourceUrl || topic
    );
    await evidenceLakeRepository.saveEvidence({
      evidenceId: findingId,
      workspaceId,
      capability: 'MARKET_DISCOVERY',
      sourceType: 'EXTERNAL_WEB',
      title: sourceTitle,
      domainOrPlatform: new URL(sourceUrl.startsWith('http') ? sourceUrl : `https://${sourceUrl}`)
        .hostname,
      sourceUrl,
      rawExcerpt: quoteOrSummary,
      extractedMetrics,
      provenance: classification === 'VERIFIED' ? 'USER_CONFIRMED' : 'AI_INFERRED',
      confidence: evidenceConfidence,
      detectedAt: retrievalDate,
      fingerprint,
      tags: [relatedDepartment.toLowerCase(), classification.toLowerCase()],
    });

    return completeFinding;
  }

  /**
   * Retrieves findings for a workspace, supporting filtering by department, classification, and topic.
   */
  public async getFindings(
    workspaceId: string,
    filters?: {
      department?: EvidenceDepartment;
      classification?: EvidenceClassification;
      topic?: string;
      limit?: number;
    }
  ): Promise<EvidenceFinding[]> {
    const coll = db.collection<EvidenceFinding>(`workspaces/${workspaceId}/evidence_findings`);
    let query = coll as any;

    if (filters?.department) {
      query = query.where('relatedDepartment', '==', filters.department);
    }
    if (filters?.classification) {
      query = query.where('classification', '==', filters.classification);
    }

    const snap = await query.get();
    let findings = snap.docs.map((d: any) => d.data() as EvidenceFinding);

    if (filters?.topic) {
      const t = filters.topic.toLowerCase();
      findings = findings.filter((f: EvidenceFinding) => f.topic.toLowerCase().includes(t));
    }

    if (filters?.limit && filters.limit > 0) {
      findings = findings.slice(0, filters.limit);
    }

    return findings;
  }

  /**
   * Detects and explains contradictions among findings for a given topic/claim
   */
  public reconcileTopicContradictions(
    topic: string,
    claim: string,
    findings: EvidenceFinding[]
  ): ContradictionReport {
    return contradictionDetectionEngine.analyzeDiscrepancies({
      topic,
      metricOrClaim: claim,
      findings,
    });
  }

  /**
   * Connects two entities in the Evidence Graph (e.g. FINDING impacts PRICING, or COMPETITOR solves PROBLEM)
   */
  public async linkEvidenceGraphEdge(params: {
    workspaceId: string;
    sourceNodeId: string;
    sourceNodeType: EvidenceGraphEdge['sourceNodeType'];
    targetNodeId: string;
    targetNodeType: EvidenceGraphEdge['targetNodeType'];
    relationshipType: EvidenceGraphEdge['relationshipType'];
    confidence?: number;
    description: string;
  }): Promise<EvidenceGraphEdge> {
    const {
      workspaceId,
      sourceNodeId,
      sourceNodeType,
      targetNodeId,
      targetNodeType,
      relationshipType,
      confidence = 0.9,
      description,
    } = params;

    const edgeId = `edge_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const edge: EvidenceGraphEdge = {
      edgeId,
      workspaceId,
      sourceNodeId,
      sourceNodeType,
      targetNodeId,
      targetNodeType,
      relationshipType,
      confidence,
      description,
      createdAt: new Date().toISOString(),
    };

    const docRef = db.doc<EvidenceGraphEdge>(
      `workspaces/${workspaceId}/evidence_graph_edges/${edgeId}`
    );
    await docRef.set(edge);

    // Consolidate into canonical Knowledge Graph so unified retrieval traverses evidence edges
    await knowledgeGraphService
      .createRelationship({
        workspaceId,
        source: { id: sourceNodeId, type: sourceNodeType, name: description.slice(0, 80) },
        target: { id: targetNodeId, type: targetNodeType, name: targetNodeId },
        relationshipType,
        confidence,
        provenance: 'AI_INFERRED',
        verificationStatus: 'INFERRED',
        properties: { legacyEdgeId: edgeId, description },
      })
      .catch(() => {});

    return edge;
  }

  /**
   * Scans workspace evidence findings and flags expired or expiring-soon records.
   */
  public async flagExpiredEvidence(workspaceId: string): Promise<{
    checked: number;
    expiredCount: number;
    expiringSoonCount: number;
  }> {
    const findings = await this.getFindings(workspaceId);
    const nowMs = Date.now();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    let expiredCount = 0;
    let expiringSoonCount = 0;

    for (const f of findings) {
      if (!f.expiresAt) continue;
      const expMs = new Date(f.expiresAt).getTime();
      let nextStatus: EvidenceFinding['revalidationStatus'] = 'FRESH';
      if (nowMs >= expMs) {
        nextStatus = 'EXPIRED';
        expiredCount++;
      } else if (expMs - nowMs <= sevenDaysMs) {
        nextStatus = 'EXPIRING_SOON';
        expiringSoonCount++;
      }
      if (nextStatus !== f.revalidationStatus) {
        await db
          .doc<EvidenceFinding>(`workspaces/${workspaceId}/evidence_findings/${f.findingId}`)
          .update({ revalidationStatus: nextStatus });
      }
    }

    return { checked: findings.length, expiredCount, expiringSoonCount };
  }

  /**
   * Retrieves all evidence graph edges for a workspace
   */
  public async getEvidenceGraphEdges(
    workspaceId: string,
    nodeId?: string
  ): Promise<EvidenceGraphEdge[]> {
    const coll = db.collection<EvidenceGraphEdge>(`workspaces/${workspaceId}/evidence_graph_edges`);
    const snap = await coll.get();
    const edges = snap.docs.map((d: any) => d.data() as EvidenceGraphEdge);

    if (!nodeId) return edges;
    return edges.filter((e) => e.sourceNodeId === nodeId || e.targetNodeId === nodeId);
  }
}

export const evidenceEngineService = new EvidenceEngineService();
