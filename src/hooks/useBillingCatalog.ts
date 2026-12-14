/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../services/apiClient';

export interface CatalogCurrencyPricing {
  monthly: number;
  annualMonthly: number;
  annualTotal: number;
  currency: 'INR' | 'USD';
  savingsPct: number;
}

export interface CatalogPlan {
  planId: string;
  name: string;
  tagline?: string;
  description?: string;
  isPopular?: boolean;
  displayOrder?: number;
  pricing: {
    INR: CatalogCurrencyPricing;
    USD?: CatalogCurrencyPricing;
  };
  limits: {
    workspacesMax: number;
    teamSeatsMax: number;
    monthlyCredits: number;
    competitorsMax: number;
    brandAssetsMonthlyMax: number;
    activeAutomationsMax: number;
    ideaDossiersMonthlyMax: number | 'unlimited';
    integrationsMax: number | 'all';
    scheduledReports: boolean;
    priorityAiModels: boolean;
    exportPdfWhiteLabel: boolean;
  };
  featuresList: string[];
  departmentAccess?: string[];
  isActive?: boolean;
}

export interface CatalogCreditPack {
  packId: string;
  name: string;
  tagline?: string;
  creditQuantity: number;
  price: number;
  currency: 'INR' | 'USD';
  isPopular?: boolean;
  displayOrder?: number;
  isActive?: boolean;
}

export function getPaidCatalogPlans(plans: CatalogPlan[]): CatalogPlan[] {
  return plans
    .filter((p) => p.planId !== 'free' && p.isActive !== false)
    .sort((a, b) => (a.displayOrder ?? 99) - (b.displayOrder ?? 99));
}

export function formatAnnualBillingLabel(
  plan: CatalogPlan,
  currency: 'INR' | 'USD' = 'INR'
): string {
  const tier = plan.pricing?.[currency] || plan.pricing?.INR;
  if (!tier) return 'Billed annually';
  const symbol = currency === 'USD' ? '$' : '₹';
  return `Billed annually (${symbol}${tier.annualTotal.toLocaleString()}/yr + 18% GST)`;
}

export function isSubscriptionCancelEligible(
  subscription:
    | {
        planId?: string;
        status?: string;
        cancelAtPeriodEnd?: boolean;
      }
    | null
    | undefined
): boolean {
  if (!subscription) return false;
  if (!subscription.planId || subscription.planId === 'free') return false;
  if (subscription.cancelAtPeriodEnd) return false;
  return subscription.status === 'active';
}

export function useBillingCatalog() {
  const [plans, setPlans] = useState<CatalogPlan[]>([]);
  const [creditPacks, setCreditPacks] = useState<CatalogCreditPack[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadCatalog = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [plansRes, packsRes] = await Promise.all([
        apiClient.getBillingPlans(),
        apiClient.getCreditPacks(),
      ]);
      const fetchedPlans = Array.isArray(plansRes?.plans) ? plansRes.plans : [];
      const fetchedPacks = Array.isArray(packsRes?.packs) ? packsRes.packs : [];
      if (fetchedPlans.length === 0) {
        throw new Error('Unable to load subscription plans from billing catalog.');
      }
      setPlans(fetchedPlans);
      setCreditPacks(fetchedPacks);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to load pricing catalog.';
      setError(msg);
      setPlans([]);
      setCreditPacks([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  return {
    plans,
    paidPlans: getPaidCatalogPlans(plans),
    creditPacks,
    loading,
    error,
    reload: loadCatalog,
  };
}
