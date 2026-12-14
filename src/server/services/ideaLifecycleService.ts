/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import { db } from '../db/firestore';
import { businessProfileRepository } from '../repositories/businessProfileRepository';
import { researchRepository } from '../repositories/researchRepository';
import { competitorRepository, goalRepository } from '../repositories/goalRepository';
import { taskRepository, experimentRepository } from '../repositories/experimentRepository';
import { marketWatchRepository } from '../repositories/marketWatchRepository';
import { auditService } from './auditService';
import { departmentEventBus } from '../events/eventBus';
import { ideaIntelligenceService } from './ideaIntelligenceService';
import { entitlementEngine } from '../billing/entitlementEngine';
import type { BusinessProfileEntity, CompetitorEntity, ResearchReportEntity } from '../types/api';
import type { ResearchReport } from '../../types/brainwise';

export interface ApproveIdeaResult {
  profile: BusinessProfileEntity;
  report: ResearchReportEntity;
  competitors: CompetitorEntity[];
}

export interface AbandonIdeaResult {
  profile: BusinessProfileEntity;
  abandonedReportIds: string[];
  abandonedAt: string;
  archiveId: string;
}

async function deleteCollectionDocs(collectionPath: string): Promise<void> {
  try {
    const snap = await db.collection(collectionPath).get();
    await Promise.all(
      snap.docs.map((d) =>
        db
          .doc(`${collectionPath}/${d.id}`)
          .delete()
          .catch(() => {})
      )
    );
  } catch {
    // Non-fatal if collection does not exist
  }
}

export class IdeaLifecycleService {
  /**
   * Approves and locks ONE validated idea report into the workspace's Business Brain.
   * Rejects with ACTIVE_IDEA_EXISTS if another idea is already active unless forceAbandonPrevious is true.
   */
  public async approveIdeaForBusinessBrain(params: {
    workspaceId: string;
    reportId: string;
    userId: string;
    forceAbandonPrevious?: boolean;
    abandonReason?: string;
  }): Promise<ApproveIdeaResult> {
    const { workspaceId, reportId, userId, forceAbandonPrevious = false, abandonReason } = params;

    const targetReport = await researchRepository.findById(workspaceId, reportId);
    if (!targetReport) {
      throw new Error(`REPORT_NOT_FOUND: Research report '${reportId}' not found.`);
    }

    const existingProfile = await businessProfileRepository.getProfile(workspaceId);
    const allReports = await researchRepository.listByWorkspace(workspaceId);
    const activeReport = allReports.find((r) => r.ideaStatus === 'APPROVED_ACTIVE');

    const activeIdeaId =
      activeReport?.reportId ||
      (existingProfile?.activationState === 'ACTIVE_ESTABLISHED'
        ? existingProfile.graduatedFromReportId
        : undefined);

    if (activeIdeaId && activeIdeaId !== reportId) {
      const activeTitle =
        activeReport?.title || existingProfile?.businessName || 'your active idea';
      if (!forceAbandonPrevious) {
        throw new Error(
          `ACTIVE_IDEA_EXISTS: Business Brain is already committed to "${activeTitle}". Abandon the current idea before approving a new one.`
        );
      }
      await this.abandonActiveIdea({
        workspaceId,
        userId,
        reason: abandonReason || `Switched focus to "${targetReport.title}"`,
      });
    }

    const now = new Date().toISOString();
    const dossier =
      (targetReport.dossierData as unknown as ResearchReport) || ({} as ResearchReport);
    const latestProfile = await businessProfileRepository.getProfile(workspaceId);

    const industry =
      dossier.industry ||
      targetReport.subtitle?.split('·')?.[0]?.trim() ||
      latestProfile?.industry ||
      'Commercial Venture';
    const geography =
      dossier.geography ||
      targetReport.subtitle?.split('·')?.[1]?.trim() ||
      latestProfile?.location ||
      'India';
    const targetAudience =
      dossier.targetMarket || latestProfile?.targetAudience || 'Core Target Customers';
    const strategicWedge =
      dossier.validationScorecard?.strategicWedge || targetReport.executiveSummary.slice(0, 140);

    const productsAndServices = (dossier.pricingAnalysis?.tiers || []).map((t, idx) => ({
      id: `prod_grad_${Date.now()}_${idx}`,
      name: t.tier,
      category: industry,
      priceRange: t.range,
      description: t.positioning,
      marginEstimate: '65% - 80%',
    }));

    const customerPersonas = (dossier.customerSegments || []).map((seg, idx) => ({
      id: `pers_grad_${Date.now()}_${idx}`,
      name: seg.name,
      segment: seg.name,
      ageOrFirmographics: `${geography} (${seg.share})`,
      painPoints: [seg.need],
      buyingTriggers: [`Urgency: ${seg.urgency}`],
      willingnessToPay: dossier.pricingAnalysis?.tiers?.[0]?.range || 'Market standard',
    }));

    const updatedProfile: BusinessProfileEntity = {
      workspaceId,
      businessName: dossier.title || targetReport.title,
      displayName: dossier.title || targetReport.title,
      industry,
      country: geography,
      tagline: strategicWedge.slice(0, 110),
      stage: 'Pre-Launch',
      location: geography,
      website: latestProfile?.website || '',
      foundedYear: latestProfile?.foundedYear || new Date().getFullYear().toString(),
      overviewSummary: dossier.executiveSummary || targetReport.executiveSummary,
      targetAudience,
      brandPositioning: strategicWedge,
      valueProposition:
        dossier.validationScorecard?.bottomLine ||
        dossier.marketDemand?.summary ||
        targetReport.executiveSummary,
      businessModel:
        dossier.businessModelOptions?.[0]?.model ||
        latestProfile?.businessModel ||
        'Direct Commercial & Subscription',
      revenueModel:
        dossier.pricingAnalysis?.recommendation ||
        latestProfile?.revenueModel ||
        'Tiered Commercial Pricing',
      productsAndServices:
        productsAndServices.length > 0
          ? productsAndServices
          : latestProfile?.productsAndServices || [],
      customerPersonas:
        customerPersonas.length > 0 ? customerPersonas : latestProfile?.customerPersonas || [],
      primaryGoals: [`Validate and launch ${dossier.title || targetReport.title}`],
      provenance: latestProfile?.provenance || {},
      strategicMemory: latestProfile?.strategicMemory || {
        usedAngles: [],
        fatiguedThemes: [],
        explicitExclusions: ['guaranteed revenue', '100% risk free', 'overnight scale'],
        lastUpdated: now,
      },
      approvalStatus: 'APPROVED',
      approvedAt: now,
      activationState: 'ACTIVE_ESTABLISHED',
      graduatedFromReportId: reportId,
      graduatedAt: now,
      lastUpdated: now,
      version: (latestProfile?.version || 0) + 1,
    };

    const savedProfile = await businessProfileRepository.saveProfile(updatedProfile);

    // Ensure blueprint is initialized for the approved idea if missing
    let blueprint = targetReport.finalizationBlueprint;
    if (!blueprint) {
      try {
        blueprint = await ideaIntelligenceService.finalizeIdea({
          workspaceId,
          reportId,
          approvedBy: userId,
        });
      } catch {
        // Non-fatal
      }
    }

    const updatedReport = await researchRepository.update(workspaceId, reportId, {
      ideaStatus: 'APPROVED_ACTIVE',
      isSavedToBrain: true,
      abandonedAt: undefined,
      ...(blueprint ? { finalizationBlueprint: blueprint } : {}),
    });

    // Seed initial competitors from emerging players / understanding if none exist yet
    const existingCompetitors = await competitorRepository.listByWorkspace(workspaceId);
    let competitors = existingCompetitors;
    if (existingCompetitors.length === 0) {
      const seedNames = Array.from(
        new Set([
          ...(dossier.emergingPlayers || []).map((p) => p.name),
          ...(dossier.ideaUnderstanding?.relevantCompetitors || []),
        ])
      ).slice(0, 4);

      const createdComps: CompetitorEntity[] = [];
      for (const [idx, name] of seedNames.entries()) {
        const comp: CompetitorEntity = {
          competitorId: `comp_grad_${Date.now()}_${idx}`,
          workspaceId,
          name,
          website: `https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.com`,
          category: industry,
          industry,
          location: geography,
          positioning: `Identified peer in ${industry} (${geography})`,
          marketShare: 'Benchmarking',
          pricingRange: 'Market benchmark pending audit',
          strengths: ['Established category awareness'],
          weaknesses: ['Differentiation opportunity identified in Idea Validation'],
          threatLevel: idx === 0 ? 'HIGH' : 'MEDIUM',
          isMonitored: true,
          monitoringFrequency: 'Weekly',
          lastResearched: now,
          createdAt: now,
          updatedAt: now,
        };
        await entitlementEngine.withQuotaSlot(
          {
            workspaceId,
            featureKey: 'competitorsMax',
            resourceKey: comp.competitorId,
            getInitialCounts: async () => ({
              competitors: (await competitorRepository.listByWorkspace(workspaceId)).length,
            }),
          },
          async () => {
            await competitorRepository.create(comp);
          }
        );
        createdComps.push(comp);
      }
      competitors = createdComps;
    }

    await departmentEventBus.emit({
      workspaceId,
      userId,
      eventType: 'IDEA_GRADUATED_TO_BRAIN',
      resourceId: reportId,
      metadata: {
        title: updatedReport.title,
        businessName: savedProfile.businessName,
      },
    });

    await auditService.log({
      workspaceId,
      actorUserId: userId,
      action: 'IDEA_APPROVED_AND_LOCKED',
      resourceType: 'researchReport',
      resourceId: reportId,
      metadata: { businessName: savedProfile.businessName },
    });

    return {
      profile: savedProfile,
      report: updatedReport,
      competitors,
    };
  }

  /**
   * Abandons the current active idea in the workspace:
   * 1. Archives a snapshot of the abandoned venture for auditability.
   * 2. Marks currently active report(s) as ABANDONED.
   * 3. Clears active competitors, goals, tasks, experiments, market watch alerts, brand identities & assets.
   * 4. Resets the workspace's Business Brain back to DORMANT_SANDBOX so the user can pick a new idea cleanly.
   */
  public async abandonActiveIdea(params: {
    workspaceId: string;
    userId: string;
    reason?: string;
  }): Promise<AbandonIdeaResult> {
    const { workspaceId, userId, reason } = params;
    const now = new Date().toISOString();
    const archiveId = `arch_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    const existingProfile = await businessProfileRepository.getProfile(workspaceId);
    const reports = await researchRepository.listByWorkspace(workspaceId);

    const activeReports = reports.filter(
      (r) =>
        r.ideaStatus === 'APPROVED_ACTIVE' ||
        (existingProfile?.graduatedFromReportId &&
          r.reportId === existingProfile.graduatedFromReportId)
    );

    const abandonedReportIds: string[] = [];
    for (const rep of activeReports) {
      await researchRepository.update(workspaceId, rep.reportId, {
        ideaStatus: 'ABANDONED',
        isSavedToBrain: false,
        abandonedAt: now,
      });
      abandonedReportIds.push(rep.reportId);
    }

    // Archive snapshot before resetting dependent workspace state
    await db.doc(`workspaces/${workspaceId}/abandonedVentures/${archiveId}`).set({
      archiveId,
      workspaceId,
      abandonedBy: userId,
      reason: reason || 'Founder pivoted to explore a new business idea',
      abandonedReportIds,
      previousBusinessName: existingProfile?.businessName || 'Unnamed Venture',
      previousIndustry: existingProfile?.industry || '',
      previousGraduatedFromReportId: existingProfile?.graduatedFromReportId || null,
      abandonedAt: now,
    });

    // Clear active dependent collections so no stale data leaks into the next idea
    const [competitors, goals, tasks, experiments, topics, findings] = await Promise.all([
      competitorRepository.listByWorkspace(workspaceId),
      goalRepository.listByWorkspace(workspaceId),
      taskRepository.listByWorkspace(workspaceId),
      experimentRepository.listByWorkspace(workspaceId),
      marketWatchRepository.listTopics(workspaceId),
      marketWatchRepository.listFindings(workspaceId, { limit: 200 }),
    ]);

    await Promise.all([
      ...competitors.map((c) => competitorRepository.delete(workspaceId, c.competitorId)),
      ...goals.map((g) => goalRepository.delete(workspaceId, g.goalId)),
      ...tasks.map((t) => taskRepository.delete(workspaceId, t.taskId)),
      ...experiments.map((e) => experimentRepository.delete(workspaceId, e.experimentId)),
      ...topics.map((t) => marketWatchRepository.deleteTopic(workspaceId, t.topicId)),
      ...findings.map((f) =>
        db
          .doc(`workspaces/${workspaceId}/marketFindings/${f.findingId}`)
          .delete()
          .catch(() => {})
      ),
      deleteCollectionDocs(`workspaces/${workspaceId}/brandIdentities`),
      deleteCollectionDocs(`workspaces/${workspaceId}/brandAssets`),
    ]);

    const resetProfile: BusinessProfileEntity = {
      workspaceId,
      businessName: 'Idea Exploration Workspace',
      displayName: 'Idea Exploration Workspace',
      industry: 'Idea Sandbox & Research',
      country: existingProfile?.country || 'India',
      tagline: 'Idea Sandbox — Validate and approve one idea to activate your Business Brain',
      stage: 'Idea Stage',
      location: existingProfile?.location || 'India',
      website: '',
      foundedYear: new Date().getFullYear().toString(),
      overviewSummary: '',
      targetAudience: '',
      brandPositioning: '',
      valueProposition: '',
      businessModel: '',
      revenueModel: '',
      productsAndServices: [],
      customerPersonas: [],
      primaryGoals: [],
      provenance: {},
      strategicMemory: {
        usedAngles: [],
        fatiguedThemes: [],
        explicitExclusions: existingProfile?.strategicMemory?.explicitExclusions || [
          'guaranteed revenue',
          '100% risk free',
          'overnight scale',
        ],
        lastUpdated: now,
      },
      approvalStatus: 'DRAFT',
      activationState: 'DORMANT_SANDBOX',
      graduatedFromReportId: undefined,
      graduatedAt: undefined,
      lastUpdated: now,
      version: (existingProfile?.version || 0) + 1,
    };

    const savedResetProfile = await businessProfileRepository.saveProfile(resetProfile);

    await departmentEventBus.emit({
      workspaceId,
      userId,
      eventType: 'IDEA_ABANDONED',
      resourceId: archiveId,
      metadata: {
        abandonedReportIds,
        reason: reason || 'Founder abandoned active idea',
      },
    });

    await auditService.log({
      workspaceId,
      actorUserId: userId,
      action: 'ACTIVE_IDEA_ABANDONED',
      resourceType: 'businessProfile',
      resourceId: workspaceId,
      metadata: { abandonedReportIds, archiveId },
    });

    return {
      profile: savedResetProfile,
      abandonedReportIds,
      abandonedAt: now,
      archiveId,
    };
  }
}

export const ideaLifecycleService = new IdeaLifecycleService();
