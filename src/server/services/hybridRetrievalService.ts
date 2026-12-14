/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { db } from '../db/firestore';
import { embeddingService } from '../ai/embeddingService';
import { businessProfileRepository } from '../repositories/businessProfileRepository';
import { productRepository } from '../repositories/productRepository';
import { brandIdentityRepository } from '../repositories/brandIdentityRepository';
import { documentRepository } from '../repositories/documentRepository';
import { experimentRepository } from '../repositories/experimentRepository';
import { campaignPerformanceRepository } from '../repositories/campaignPerformanceRepository';
import { decisionRepository } from '../repositories/decisionRepository';
import { researchRepository, recommendationRepository } from '../repositories/researchRepository';
import { knowledgeGraphService } from './knowledgeGraphService';
import { memoryService } from './memoryService';
import type { GraphNodeType, KnowledgeSourceCitation, RetrievedKnowledgeItem } from '../types/api';

export interface HybridRetrievalQuery {
  workspaceId: string;
  query: string;
  taskType?: 'MARKETING' | 'GROWTH' | 'STRATEGY' | 'BRANDING' | 'FINANCIAL' | 'GENERAL';
  department?: string;
  filters?: {
    entityTypes?: GraphNodeType[];
    verificationStatus?: 'VERIFIED' | 'INFERRED' | 'UNKNOWN';
    tags?: string[];
  };
  maxResults?: number;
  tokenBudget?: number;
  includeRelationships?: boolean;
  includeDocuments?: boolean;
}

export interface IndexedKnowledgeDoc {
  id: string;
  workspaceId: string;
  type: string;
  title: string;
  content: string;
  sourceType: KnowledgeSourceCitation['sourceType'];
  sourceTitle: string;
  documentId?: string;
  excerpt?: string;
  confidence: number;
  verificationStatus: 'VERIFIED' | 'INFERRED' | 'UNKNOWN';
  timestamp: string;
  embedding: number[];
}

export class HybridRetrievalService {
  /**
   * Upserts a single knowledge item with its vector embedding into the tenant's knowledgeIndex.
   */
  public async indexKnowledgeItem(
    workspaceId: string,
    item: Omit<IndexedKnowledgeDoc, 'workspaceId' | 'embedding'>
  ): Promise<IndexedKnowledgeDoc> {
    const embedding = await embeddingService.embedText(`${item.title} ${item.content}`);
    const doc: IndexedKnowledgeDoc = {
      ...item,
      workspaceId,
      embedding,
    };
    await db
      .doc<IndexedKnowledgeDoc>(`workspaces/${workspaceId}/knowledgeIndex/${item.id}`)
      .set(doc);
    return doc;
  }

  public async removeKnowledgeItem(workspaceId: string, itemId: string): Promise<void> {
    await db
      .doc(`workspaces/${workspaceId}/knowledgeIndex/${itemId}`)
      .delete()
      .catch(() => {});
  }

  /**
   * Primary entry point for hybrid knowledge search (Vector + Lexical + Graph + Recency + Quality)
   */
  public async search(query: HybridRetrievalQuery): Promise<{
    items: RetrievedKnowledgeItem[];
    citations: KnowledgeSourceCitation[];
    totalResults: number;
    tokenCount: number;
    tokenBudget: number;
  }> {
    const {
      workspaceId,
      query: queryString,
      taskType = 'GENERAL',
      filters,
      maxResults = 10,
      tokenBudget = 2500,
      includeRelationships = true,
      includeDocuments = true,
    } = query;

    // 1. Indexed Tenant-Safe Query (avoid loading unbounded collections on every query)
    let indexQuery = db.collection<IndexedKnowledgeDoc>(
      `workspaces/${workspaceId}/knowledgeIndex`
    ) as any;
    if (filters?.verificationStatus) {
      indexQuery = indexQuery.where('verificationStatus', '==', filters.verificationStatus);
    }
    const indexSnap = await indexQuery.limit(60).get();

    const candidates: Array<
      RetrievedKnowledgeItem & { embedding?: number[]; confidenceValue?: number }
    > = [];

    if (!indexSnap.empty) {
      for (const docSnap of indexSnap.docs) {
        const idxDoc = docSnap.data() as IndexedKnowledgeDoc;
        if (!idxDoc) continue;
        if (!includeDocuments && idxDoc.type === 'document') continue;
        const candidate = this.buildCandidate({
          id: idxDoc.id,
          type: idxDoc.type,
          title: idxDoc.title,
          content: idxDoc.content,
          sourceType: idxDoc.sourceType,
          sourceTitle: idxDoc.sourceTitle,
          documentId: idxDoc.documentId,
          excerpt: idxDoc.excerpt,
          confidence: idxDoc.confidence,
          verificationStatus: idxDoc.verificationStatus,
          timestamp: idxDoc.timestamp,
        });
        candidates.push({
          ...candidate,
          embedding: idxDoc.embedding,
          confidenceValue: idxDoc.confidence,
        });
      }
      if (includeDocuments) {
        const seenIds = new Set(candidates.map((c) => c.id));
        const docs = await documentRepository.listDocuments(workspaceId).catch(() => []);
        for (const doc of docs.slice(0, 15)) {
          if (seenIds.has(doc.documentId)) continue;
          const docSummary =
            doc.extractedSummary || (doc as any).extractedData
              ? JSON.stringify(doc.extractedSummary || (doc as any).extractedData).slice(0, 500)
              : doc.name;
          const bDoc: Omit<IndexedKnowledgeDoc, 'workspaceId' | 'embedding'> = {
            id: doc.documentId,
            type: 'document',
            title: doc.name,
            content: `Document: ${doc.name} (${doc.type}). Extracted Insights: ${docSummary}`,
            sourceType: 'DOCUMENT',
            sourceTitle: doc.name,
            documentId: doc.documentId,
            excerpt: docSummary,
            confidence: (doc.confidenceScore || 80) / 100,
            verificationStatus: 'INFERRED',
            timestamp: doc.uploadedAt,
          };
          const indexed = await this.indexKnowledgeItem(workspaceId, bDoc);
          const candidate = this.buildCandidate(bDoc);
          candidates.push({
            ...candidate,
            embedding: indexed.embedding,
            confidenceValue: bDoc.confidence,
          });
        }
      }
    } else {
      // Bounded bootstrap for legacy workspaces without pre-built knowledgeIndex
      const [profile, products, services, brand, episodes, strategicItems] = await Promise.all([
        businessProfileRepository.getProfile(workspaceId),
        productRepository.listProducts(workspaceId),
        productRepository.listServices(workspaceId),
        brandIdentityRepository.getLatest(workspaceId),
        memoryService.listEpisodes(workspaceId, { limit: 10 }),
        memoryService.listStrategicItems(workspaceId, { status: 'active' }),
      ]);

      const bootstrapDocs: Array<Omit<IndexedKnowledgeDoc, 'workspaceId' | 'embedding'>> = [];

      if (profile && profile.businessName) {
        bootstrapDocs.push({
          id: `biz_${workspaceId}`,
          type: 'business',
          title: profile.businessName,
          content: `${profile.businessName} - ${profile.tagline || ''}. Industry: ${profile.industry || 'General'}. Location: ${profile.location || 'Global'}. Stage: ${profile.stage || 'Growing'}. Target: ${profile.targetAudience || ''}. Value Proposition: ${profile.valueProposition || ''}`,
          sourceType: 'USER_CONFIRMED_FACT',
          sourceTitle: 'Business Identity Profile',
          confidence: 1.0,
          verificationStatus: 'VERIFIED',
          timestamp: profile.lastUpdated || new Date().toISOString(),
        });
      }

      for (const prod of products.slice(0, 15)) {
        bootstrapDocs.push({
          id: prod.productId,
          type: 'product',
          title: prod.name,
          content: `Product: ${prod.name} | Category: ${prod.category} | Price: $${prod.price} | Pricing: ${prod.pricingStructure || 'one-time'} | Description: ${prod.description || ''} | Features: ${(prod.features || []).join(', ')} | Benefits: ${(prod.benefits || []).join(', ')} | SKU: ${prod.sku || ''}`,
          sourceType: prod.source === 'USER_CONFIRMED' ? 'USER_CONFIRMED_FACT' : 'DOCUMENT',
          sourceTitle: `Product: ${prod.name}`,
          confidence: prod.source === 'USER_CONFIRMED' ? 1.0 : 0.85,
          verificationStatus: prod.source === 'USER_CONFIRMED' ? 'VERIFIED' : 'INFERRED',
          timestamp: prod.updatedAt || prod.createdAt,
        });
      }

      for (const srv of services.slice(0, 10)) {
        bootstrapDocs.push({
          id: srv.serviceId,
          type: 'service',
          title: srv.name,
          content: `Service: ${srv.name} | Category: ${srv.category} | Price: $${srv.price} | Duration: ${srv.duration || 'N/A'} | Target: ${srv.targetCustomer || ''} | Description: ${srv.description || ''}`,
          sourceType: srv.source === 'USER_CONFIRMED' ? 'USER_CONFIRMED_FACT' : 'DOCUMENT',
          sourceTitle: `Service: ${srv.name}`,
          confidence: srv.source === 'USER_CONFIRMED' ? 1.0 : 0.85,
          verificationStatus: srv.source === 'USER_CONFIRMED' ? 'VERIFIED' : 'INFERRED',
          timestamp: srv.updatedAt || srv.createdAt,
        });
      }

      if (brand) {
        bootstrapDocs.push({
          id: brand.brandIdentityId,
          type: 'brand_guideline',
          title: `${brand.brandName} Brand Guidelines`,
          content: `Voice: ${(brand.voice || []).join(', ')} | Tone: ${brand.tone || ''} | Words to Use: ${(brand.wordsToUse || []).join(', ')} | Words to Avoid: ${(brand.wordsToAvoid || []).join(', ')} | Approved Claims: ${(brand.approvedClaims || []).join('; ')} | Restricted Claims: ${(brand.restrictedClaims || []).join('; ')} | USP: ${brand.uniqueSellingProposition || ''}`,
          sourceType: 'USER_CONFIRMED_FACT',
          sourceTitle: 'Brand Identity Guidelines',
          confidence: 1.0,
          verificationStatus: 'VERIFIED',
          timestamp: brand.updatedAt || brand.createdAt || new Date().toISOString(),
        });
      }

      for (const ep of episodes) {
        bootstrapDocs.push({
          id: ep.episodeId,
          type: 'decision',
          title: ep.title,
          content: `Historical Activity (${ep.department}): ${ep.title}. Summary: ${ep.summary}. Learnings: ${ep.learnings.join('; ')}. Outcomes: ${JSON.stringify(ep.outcomes || {})}`,
          sourceType: 'EPISODE',
          sourceTitle: `Episodic Record: ${ep.title}`,
          confidence: 0.95,
          verificationStatus: 'VERIFIED',
          timestamp: ep.createdAt,
        });
      }

      for (const strat of strategicItems.slice(0, 15)) {
        bootstrapDocs.push({
          id: strat.itemId,
          type: 'business_goal',
          title: strat.title || strat.description || 'Strategic Goal',
          content: `Strategy (${strat.type}): ${strat.title}. Description: ${strat.description}. Rationale: ${strat.rationale || ''}`,
          sourceType: 'USER_CONFIRMED_FACT',
          sourceTitle: `Strategic Priority: ${strat.title}`,
          confidence: strat.confidence,
          verificationStatus: strat.verificationStatus,
          timestamp: strat.updatedAt || strat.createdAt || new Date().toISOString(),
        });
      }

      if (includeDocuments) {
        const docs = await documentRepository.listDocuments(workspaceId);
        for (const doc of docs.slice(0, 10)) {
          const docSummary =
            doc.extractedSummary || (doc as any).extractedData
              ? JSON.stringify(doc.extractedSummary || (doc as any).extractedData).slice(0, 500)
              : doc.name;
          bootstrapDocs.push({
            id: doc.documentId,
            type: 'document',
            title: doc.name,
            content: `Document: ${doc.name} (${doc.type}). Extracted Insights: ${docSummary}`,
            sourceType: 'DOCUMENT',
            sourceTitle: doc.name,
            documentId: doc.documentId,
            excerpt: docSummary,
            confidence: (doc.confidenceScore || 80) / 100,
            verificationStatus: 'INFERRED',
            timestamp: doc.uploadedAt,
          });
        }
      }

      const [pastExperiments, pastDecisions, pastReports, campaignPerf, pastRecs] =
        await Promise.all([
          experimentRepository.listByWorkspace(workspaceId).catch(() => []),
          decisionRepository.listDecisions(workspaceId).catch(() => []),
          researchRepository.listByWorkspace(workspaceId).catch(() => []),
          campaignPerformanceRepository.listByWorkspace(workspaceId).catch(() => []),
          recommendationRepository.listByWorkspace(workspaceId).catch(() => []),
        ]);

      for (const exp of pastExperiments.slice(0, 10)) {
        const anyExp = exp as any;
        bootstrapDocs.push({
          id: exp.experimentId,
          type: 'decision',
          title: `Experiment: ${exp.title || anyExp.campaignName || exp.experimentId}`,
          content: `Experiment (${exp.status}): ${exp.title}. Hypothesis: ${exp.hypothesis || ''}. Channel: ${anyExp.channel || 'N/A'}. Outcome: ${anyExp.outcome || exp.status}. Metrics: ${JSON.stringify(anyExp.results || anyExp.conversionMetrics || {})}`,
          sourceType: 'EPISODE',
          sourceTitle: `Experiment: ${exp.title || exp.experimentId}`,
          confidence: exp.status === 'completed' ? 0.95 : 0.8,
          verificationStatus: exp.status === 'completed' ? 'VERIFIED' : 'INFERRED',
          timestamp: exp.updatedAt || exp.createdAt,
        });
      }

      for (const dec of pastDecisions.slice(0, 10)) {
        const anyDec = dec as any;
        bootstrapDocs.push({
          id: dec.decisionId,
          type: 'decision',
          title: `Decision (${dec.responsibleDepartment}): ${dec.title || dec.decisionId}`,
          content: `Strategic Decision: ${dec.title || ''}. Rationale: ${anyDec.rationale || anyDec.description || ''}. Status: ${dec.userApproval?.status || 'pending'}. Outcome: ${anyDec.outcomeSummary || ''}`,
          sourceType: 'USER_CONFIRMED_FACT',
          sourceTitle: `Decision: ${dec.title || dec.decisionId}`,
          confidence: dec.userApproval?.status === 'approved' ? 1.0 : 0.75,
          verificationStatus: dec.userApproval?.status === 'approved' ? 'VERIFIED' : 'INFERRED',
          timestamp: dec.updatedAt || dec.decisionDate || dec.createdAt,
        });
      }

      for (const rep of pastReports.slice(0, 8)) {
        bootstrapDocs.push({
          id: rep.reportId,
          type: 'research_report' as GraphNodeType,
          title: `Research: ${rep.title || rep.reportId}`,
          content: `Research Dossier: ${rep.title}. Summary: ${(rep.executiveSummary || '').slice(0, 400)}`,
          sourceType: 'DOCUMENT',
          sourceTitle: rep.title || 'Research Dossier',
          confidence: 0.85,
          verificationStatus: 'INFERRED',
          timestamp: rep.createdAt,
        });
      }

      for (const perf of campaignPerf.slice(0, 10)) {
        bootstrapDocs.push({
          id: perf.experimentId,
          type: 'decision',
          title: `Campaign: ${perf.campaignName}`,
          content: `Campaign '${perf.campaignName}' on ${perf.channel}: Outcome ${perf.outcome}, Spend $${perf.cost || perf.budget}, Conversions ${perf.conversions}. Hypothesis: ${perf.hypothesis || ''}`,
          sourceType: 'EPISODE',
          sourceTitle: `Campaign Performance: ${perf.campaignName}`,
          confidence: 0.95,
          verificationStatus: 'VERIFIED',
          timestamp:
            perf.updatedAt || perf.executionDate || perf.createdAt || new Date().toISOString(),
        });
      }

      for (const rec of pastRecs.slice(0, 10)) {
        const anyRec = rec as any;
        const recTitle = anyRec.whatToDo || anyRec.title || rec.recommendationId;
        const recWhy = anyRec.whyToDoIt || anyRec.description || '';
        const recBenefit = anyRec.expectedBenefit || anyRec.impact || '';
        bootstrapDocs.push({
          id: rec.recommendationId,
          type: 'decision',
          title: `Recommendation (${rec.status}): ${recTitle}`,
          content: `Recommendation: ${recTitle}. Why: ${recWhy}. Expected Benefit: ${recBenefit}. Status: ${rec.status}.`,
          sourceType: 'USER_CONFIRMED_FACT',
          sourceTitle: `Recommendation: ${recTitle}`,
          confidence: rec.status === 'accepted' ? 0.95 : 0.75,
          verificationStatus: rec.status === 'accepted' ? 'VERIFIED' : 'INFERRED',
          timestamp: rec.updatedAt || rec.createdAt || new Date().toISOString(),
        });
      }

      for (const bDoc of bootstrapDocs) {
        const indexed = await this.indexKnowledgeItem(workspaceId, bDoc);
        const candidate = this.buildCandidate(bDoc);
        candidates.push({
          ...candidate,
          embedding: indexed.embedding,
          confidenceValue: bDoc.confidence,
        });
      }
    }

    // 2. Score Candidates with Hybrid Vector + Lexical + Task Affinity + Freshness + Evidence Quality:
    const scoredCandidates: RetrievedKnowledgeItem[] = [];
    const queryTokens = this.tokenize(queryString);
    const queryEmbedding = queryString.trim()
      ? await embeddingService.embedText(queryString)
      : null;

    for (const item of candidates) {
      if (filters?.verificationStatus && item.verificationStatus !== filters.verificationStatus) {
        continue;
      }
      if (filters?.entityTypes && filters.entityTypes.length > 0) {
        if (!filters.entityTypes.includes(item.type as GraphNodeType)) {
          continue;
        }
      }

      const textTokens = this.tokenize(`${item.title} ${item.content}`);
      const lexicalScore = this.computeOverlapScore(queryTokens, textTokens);
      const vectorScore =
        queryEmbedding && item.embedding
          ? embeddingService.cosineSimilarity(queryEmbedding, item.embedding)
          : lexicalScore;
      const affinityScore = this.computeTaskAffinity(item.type, taskType);
      const freshnessScore = item.freshnessScore;
      const qualityScore = item.confidenceValue ?? item.sourceCitation.confidence ?? 0.75;

      const combinedScore =
        vectorScore * 0.35 +
        lexicalScore * 0.2 +
        affinityScore * 0.2 +
        freshnessScore * 0.15 +
        qualityScore * 0.1;

      if (combinedScore > 0.05 || queryTokens.length === 0) {
        scoredCandidates.push({
          ...item,
          relevanceScore: Math.round(Math.max(vectorScore, lexicalScore) * 100) / 100,
          combinedScore: Math.round(combinedScore * 100) / 100,
        });
      }
    }

    // Sort by combined score descending
    scoredCandidates.sort((a, b) => b.combinedScore - a.combinedScore);

    // 3. Relationship Expansion (Graph Traversal)
    if (includeRelationships) {
      for (const topItem of scoredCandidates.slice(0, 5)) {
        const relations = await knowledgeGraphService.getRelationships(workspaceId, topItem.id);
        if (relations.length > 0) {
          topItem.relationships = relations.map((rel) => ({
            relation: rel.relationshipType,
            targetName: rel.target.name || '',
            targetType: rel.target.type,
          }));
        }
      }
    }

    // 4. Token Budget Clamping & Duplicate Suppression
    const finalItems: RetrievedKnowledgeItem[] = [];
    const citations: KnowledgeSourceCitation[] = [];
    const seenTitles = new Set<string>();
    let currentTokens = 0;

    for (const candidate of scoredCandidates) {
      if (seenTitles.has(candidate.title.toLowerCase())) continue;
      seenTitles.add(candidate.title.toLowerCase());

      const itemTokens = Math.ceil(candidate.content.length / 4);
      if (currentTokens + itemTokens > tokenBudget && finalItems.length >= 1) {
        break;
      }

      finalItems.push(candidate);
      citations.push(candidate.sourceCitation);
      currentTokens += itemTokens;

      if (finalItems.length >= maxResults) break;
    }

    return {
      items: finalItems,
      citations,
      totalResults: finalItems.length,
      tokenCount: currentTokens,
      tokenBudget,
    };
  }

  private buildCandidate(params: {
    id: string;
    type: string;
    title: string;
    content: string;
    sourceType: KnowledgeSourceCitation['sourceType'];
    sourceTitle: string;
    documentId?: string;
    excerpt?: string;
    confidence: number;
    verificationStatus: 'VERIFIED' | 'INFERRED' | 'UNKNOWN';
    timestamp: string;
  }): RetrievedKnowledgeItem {
    const ageDays = Math.max(
      0,
      (Date.now() - new Date(params.timestamp).getTime()) / (1000 * 60 * 60 * 24)
    );
    const freshnessScore = Math.max(0.2, 1.0 - (ageDays / 90) * 0.8);

    return {
      id: params.id,
      type: params.type,
      title: params.title,
      content: params.content,
      relevanceScore: 0,
      freshnessScore: Math.round(freshnessScore * 100) / 100,
      combinedScore: 0,
      sourceCitation: {
        sourceId: `src_${params.id}`,
        sourceType: params.sourceType,
        title: params.sourceTitle,
        documentId: params.documentId,
        excerpt: params.excerpt || params.content.slice(0, 150),
        confidence: params.confidence,
        verifiedAt: params.timestamp,
      },
      verificationStatus: params.verificationStatus,
    };
  }

  private tokenize(text: string): string[] {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2);
  }

  private computeOverlapScore(queryTokens: string[], textTokens: string[]): number {
    if (queryTokens.length === 0) return 0.5; // baseline neutral
    let matches = 0;
    const textSet = new Set(textTokens);

    for (const q of queryTokens) {
      if (textSet.has(q)) {
        matches++;
      } else {
        // Partial substring match
        for (const t of textTokens) {
          if (t.includes(q) || q.includes(t)) {
            matches += 0.5;
            break;
          }
        }
      }
    }

    return Math.min(1.0, matches / queryTokens.length);
  }

  private computeTaskAffinity(
    entityType: string,
    taskType: HybridRetrievalQuery['taskType'] = 'GENERAL'
  ): number {
    switch (taskType) {
      case 'MARKETING':
      case 'BRANDING':
        if (
          entityType === 'brand_guideline' ||
          entityType === 'product' ||
          entityType === 'customer_segment'
        ) {
          return 1.0;
        }
        if (entityType === 'business' || entityType === 'campaign') return 0.8;
        return 0.3;

      case 'FINANCIAL':
        if (
          entityType === 'product' ||
          entityType === 'service' ||
          entityType === 'business_goal'
        ) {
          return 1.0;
        }
        if (entityType === 'business') return 0.7;
        return 0.2;

      case 'STRATEGY':
      case 'GROWTH':
        if (
          entityType === 'business_goal' ||
          entityType === 'decision' ||
          entityType === 'business'
        ) {
          return 1.0;
        }
        if (
          entityType === 'product' ||
          entityType === 'customer_segment' ||
          entityType === 'competitor'
        ) {
          return 0.85;
        }
        return 0.5;

      case 'GENERAL':
      default:
        return 0.6;
    }
  }
}

export const hybridRetrievalService = new HybridRetrievalService();
