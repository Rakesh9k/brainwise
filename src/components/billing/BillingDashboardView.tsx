/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { CheckCircle2, CreditCard, Download, Gauge, Plus, RefreshCw, Zap } from 'lucide-react';
import { useBrainWise } from '../../context/BrainWiseContext';
import { apiClient } from '../../services/apiClient';
import {
  formatAnnualBillingLabel,
  isSubscriptionCancelEligible,
  useBillingCatalog,
} from '../../hooks/useBillingCatalog';
import { openCashfreeCheckout } from '../../utils/cashfreeClient';
import { Button, IntelligenceOrb, StatusBadge } from '../ui/DesignSystem';
import { ConfirmationDialog, Modal } from '../ui/Overlay';

export const BillingDashboardView: React.FC = () => {
  const { state, showToast } = useBrainWise();
  const {
    paidPlans,
    creditPacks,
    loading: catalogLoading,
    error: catalogError,
    reload: reloadCatalog,
  } = useBillingCatalog();
  const workspaceId =
    state.activeWorkspaceId || state.workspaceId || apiClient.getActiveWorkspaceId() || '';
  const resolveWorkspaceId = async (): Promise<string> => {
    if (workspaceId) return workspaceId;
    if (isDemoMode) return '';
    try {
      const me = await apiClient.getCurrentUser();
      let resolved = me?.activeWorkspace?.workspaceId || me?.workspaces?.[0]?.workspaceId || '';
      if (!resolved && me?.user) {
        const created = await apiClient.createWorkspace({
          workspaceName: `${me.user.displayName || me.user.email?.split('@')[0] || 'My'}'s Venture`,
          industry: 'Technology & Consumer Goods',
          country: 'Global',
        });
        resolved = created?.workspace?.workspaceId || '';
      }
      if (resolved) {
        apiClient.setActiveWorkspaceId(resolved);
      }
      return resolved;
    } catch {
      return '';
    }
  };
  const customerName = state.user?.firstName
    ? `${state.user.firstName} ${state.user.lastName || ''}`.trim()
    : 'Founder';

  const [loading, setLoading] = useState(true);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [subscription, setSubscription] = useState<any>(null);
  const [creditAccount, setCreditAccount] = useState<any>(null);
  const [ledger, setLedger] = useState<any[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);

  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  const [selectedPackModal, setSelectedPackModal] = useState<any | null>(null);
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);

  const isDemoMode = Boolean(
    state.isDemoWorkspace || state.isExampleWorkspace || !apiClient.getAuthTokenSync()
  );

  // Load billing data
  const loadBillingData = async () => {
    try {
      setLoading(true);
      setBillingError(null);
      if (isDemoMode || !workspaceId) {
        setSubscription(null);
        setCreditAccount(null);
        setLedger([]);
        setInvoices([]);
        return;
      }

      const [subRes, creditsRes, ledgerRes, invRes] = await Promise.all([
        apiClient.getSubscription(workspaceId),
        apiClient.getCreditAccount(workspaceId),
        apiClient.getCreditLedger(workspaceId, 10).catch(() => ({ ledger: [] })),
        apiClient.getInvoices(workspaceId).catch(() => ({ invoices: [] })),
      ]);

      setSubscription(subRes?.subscription ?? null);
      setCreditAccount(creditsRes ?? null);
      setLedger(Array.isArray(ledgerRes?.ledger) ? ledgerRes.ledger : []);
      setInvoices(Array.isArray(invRes?.invoices) ? invRes.invoices : []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to load workspace billing details.';
      setBillingError(msg);
      setSubscription(null);
      setCreditAccount(null);
      setLedger([]);
      setInvoices([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBillingData();

    // Check for return from Cashfree checkout with order_id in query parameters
    const params = new URLSearchParams(window.location.search);
    const orderIdParam = params.get('order_id') || params.get('orderId');
    if (orderIdParam) {
      (async () => {
        try {
          setActionLoading(true);
          const verifyResult = await apiClient.verifyPayment(workspaceId, orderIdParam);
          if (verifyResult?.status === 'pending') {
            showToast(
              'Payment is pending confirmation from Cashfree. It will reflect once settled.'
            );
          } else {
            showToast('Payment verified successfully! Your subscription/credits are now active.');
          }
          await loadBillingData();
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          showToast(`Payment verification status: ${msg}`);
        } finally {
          setActionLoading(false);
          const url = new URL(window.location.href);
          url.searchParams.delete('order_id');
          url.searchParams.delete('orderId');
          window.history.replaceState({}, document.title, url.toString());
        }
      })();
    }
  }, [workspaceId]);

  // Handle plan upgrade or change
  const handleSelectPlan = async (plan: any) => {
    if (isDemoMode) {
      showToast('Sample Showcase is read-only. Sign in to manage subscriptions or billing.', {
        tone: 'info',
      });
      return;
    }
    if (subscription?.planId === plan.planId) return;

    try {
      setActionLoading(true);
      const activeWsId = await resolveWorkspaceId();
      if (!activeWsId) {
        throw new Error('No active workspace found. Please refresh or complete onboarding.');
      }
      const checkoutRes = await apiClient.createCheckoutSession(activeWsId, {
        type: 'subscription',
        planId: plan.planId,
        billingCycle,
        currency: 'INR',
        customerEmail: state.user?.email || 'founder@workspace.com',
        customerName,
        returnUrl: `${window.location.origin}/settings?tab=subscription-billing&order_id={order_id}`,
      });

      const outcome = await openCashfreeCheckout({
        paymentSessionId: checkoutRes.paymentSessionId,
        checkoutUrl: checkoutRes.checkoutUrl,
        mode: checkoutRes.environment === 'production' ? 'production' : 'sandbox',
      });

      if (outcome.status === 'dismissed') {
        showToast(outcome.message || 'Payment window closed. No charges were made.', {
          tone: 'info',
        });
        return;
      }
      if (outcome.status === 'redirected') {
        return;
      }

      // Verify payment with backend gateway reconciliation (backend GET /pg/orders/{id} is source of truth)
      const verifyRes = await apiClient.verifyPayment(activeWsId, checkoutRes.orderId);
      if (verifyRes?.status === 'pending') {
        showToast('Cashfree checkout order created. Awaiting payment completion.');
      } else {
        showToast(`Successfully upgraded to ${plan.name} (${billingCycle})!`);
      }
      await loadBillingData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Error changing plan: ${msg}`);
    } finally {
      setActionLoading(false);
    }
  };

  // Handle credit pack purchase
  const handleBuyCreditPack = async (pack: any) => {
    if (isDemoMode) {
      showToast('Sample Showcase is read-only. Sign in to purchase credits.', { tone: 'info' });
      return;
    }
    try {
      setActionLoading(true);
      const activeWsId = await resolveWorkspaceId();
      if (!activeWsId) {
        throw new Error('No active workspace found. Please refresh or complete onboarding.');
      }
      const checkoutRes = await apiClient.createCheckoutSession(activeWsId, {
        type: 'credit_pack',
        packId: pack.packId,
        currency: 'INR',
        customerEmail: state.user?.email || 'founder@workspace.com',
        customerName,
        returnUrl: `${window.location.origin}/settings?tab=subscription-billing&order_id={order_id}`,
      });

      const outcome = await openCashfreeCheckout({
        paymentSessionId: checkoutRes.paymentSessionId,
        checkoutUrl: checkoutRes.checkoutUrl,
        mode: checkoutRes.environment === 'production' ? 'production' : 'sandbox',
      });

      if (outcome.status === 'dismissed') {
        showToast(outcome.message || 'Payment window closed. No charges were made.', {
          tone: 'info',
        });
        return;
      }
      if (outcome.status === 'redirected') {
        return;
      }

      // Complete pack purchase with backend gateway reconciliation
      const verifyRes = await apiClient.verifyPayment(activeWsId, checkoutRes.orderId);
      if (verifyRes?.status === 'pending') {
        showToast('Cashfree checkout order created. Awaiting payment completion.');
      } else {
        showToast(`Purchased ${pack.name} (+${pack.creditQuantity} credits)!`);
      }
      setSelectedPackModal(null);
      await loadBillingData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Purchase failed: ${msg}`);
    } finally {
      setActionLoading(false);
    }
  };

  // Handle cancellation
  const handleCancelSubscription = async () => {
    if (isDemoMode) {
      showToast('Sample Showcase is read-only. Sign in to manage subscriptions.', { tone: 'info' });
      return;
    }
    try {
      setActionLoading(true);
      await apiClient.cancelSubscription(workspaceId, false, 'User requested cancellation');
      showToast('Subscription scheduled for cancellation at period end');
      setCancelModalOpen(false);
      await loadBillingData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Cancellation error: ${msg}`);
    } finally {
      setActionLoading(false);
    }
  };

  // Handle reactivation
  const handleReactivate = async () => {
    if (isDemoMode) {
      showToast('Sample Showcase is read-only. Sign in to manage subscriptions.', { tone: 'info' });
      return;
    }
    try {
      setActionLoading(true);
      await apiClient.reactivateSubscription(workspaceId);
      showToast('Subscription successfully reactivated!');
      await loadBillingData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Reactivation error: ${msg}`);
    } finally {
      setActionLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* 1. Subscription & Account Overview Bar */}
      <div className="p-5 rounded-[14px] border border-[#E6E6E2] bg-[#FFFFFF] bw-surface-raised flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-lg font-heading font-bold text-[#171717]">
              {isDemoMode
                ? 'Sample Showcase (Read-Only Demo)'
                : loading
                  ? 'Loading Subscription...'
                  : billingError
                    ? 'Subscription Unavailable'
                    : subscription?.planName
                      ? `${subscription.planName} Plan`
                      : 'Free Starter Plan'}
            </h2>
            <StatusBadge
              status={
                isDemoMode
                  ? 'Demo Preview'
                  : loading
                    ? 'Loading'
                    : billingError
                      ? 'Error'
                      : subscription?.status === 'active'
                        ? 'Active Subscription'
                        : subscription?.status === 'cancellation_scheduled'
                          ? 'Cancelling at Period End'
                          : subscription?.status === 'past_due'
                            ? 'Past Due'
                            : subscription?.status === 'expired'
                              ? 'Expired'
                              : subscription?.status === 'cancelled'
                                ? 'Cancelled'
                                : 'No Active Paid Plan'
              }
              tone={
                subscription?.status === 'active' && !isDemoMode && !billingError
                  ? 'success'
                  : billingError
                    ? 'warning'
                    : 'neutral'
              }
            />
          </div>
          <p className="text-xs text-[#686864] mt-1">
            {isDemoMode ? (
              'Sign in with a verified account to view live workspace billing, credits, and invoices.'
            ) : billingError ? (
              billingError
            ) : (
              <>
                Current billing cycle:{' '}
                <span className="font-semibold capitalize text-[#242424]">
                  {subscription?.billingCycle || 'monthly'}
                </span>{' '}
                · Renews on{' '}
                <span className="font-semibold text-[#242424]">
                  {subscription?.currentPeriodEnd
                    ? new Date(subscription.currentPeriodEnd).toLocaleDateString()
                    : '—'}
                </span>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {subscription?.status === 'cancellation_scheduled' && !isDemoMode ? (
            <Button variant="primary" size="sm" onClick={handleReactivate} disabled={actionLoading}>
              <RefreshCw className="w-3.5 h-3.5" />
              Reactivate Subscription
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCancelModalOpen(true)}
              disabled={actionLoading || isDemoMode || !isSubscriptionCancelEligible(subscription)}
            >
              Cancel Subscription
            </Button>
          )}

          <Button
            variant="secondary"
            size="sm"
            onClick={loadBillingData}
            disabled={loading || actionLoading}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </div>

      {/* 2. Interactive Plans Selector */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-heading font-bold text-[#171717]">
              Available Subscription Plans
            </h3>
            <p className="text-xs text-[#686864] mt-0.5">
              Choose the right business intelligence tier for your growth goals.
            </p>
          </div>

          <div className="inline-flex p-1 bg-[#ECECE9] rounded-[8px] border border-[#E6E6E2] self-start sm:self-auto">
            {(['monthly', 'annual'] as const).map((cycle) => (
              <button
                key={cycle}
                type="button"
                onClick={() => setBillingCycle(cycle)}
                className={`px-3 py-1 text-xs font-medium rounded-[6px] capitalize cursor-pointer transition-colors ${
                  billingCycle === cycle
                    ? 'bg-white text-[#242424] shadow-xs'
                    : 'text-[#686864] hover:text-[#242424]'
                }`}
              >
                {cycle === 'annual' ? 'Annual (Save 20%)' : 'Monthly'}
              </button>
            ))}
          </div>
        </div>

        {/* 3-Card Responsive Grid */}
        {catalogLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="rounded-[14px] p-6 border border-[#E6E6E2] bg-[#FFFFFF] h-[360px] animate-pulse"
              />
            ))}
          </div>
        ) : catalogError || paidPlans.length === 0 ? (
          <div className="rounded-[14px] p-6 border border-[#E6E6E2] bg-[#FFFFFF] text-center space-y-3">
            <p className="text-sm font-medium text-[#242424]">
              {catalogError || 'Unable to load subscription plans from the billing catalog.'}
            </p>
            <Button variant="secondary" size="sm" onClick={() => void reloadCatalog()}>
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Catalog Load
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {paidPlans.map((plan) => {
              const isCurrent = !isDemoMode && subscription?.planId === plan.planId;
              const price =
                billingCycle === 'annual'
                  ? (plan.pricing?.INR?.annualMonthly ?? 0)
                  : (plan.pricing?.INR?.monthly ?? 0);
              const isHero = plan.isPopular || plan.planId === 'professional';

              return (
                <div
                  key={plan.planId}
                  className={`rounded-[14px] p-6 border flex flex-col justify-between transition-all relative ${
                    isHero
                      ? 'bg-[#171717] text-white border-[#2A2A2A] bw-dark-ambient-glow'
                      : 'bg-[#FFFFFF] text-[#242424] border-[#E6E6E2] bw-surface-raised'
                  }`}
                >
                  {isHero && (
                    <div className="absolute -top-3 right-5 px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wider uppercase bg-[#FF7417] text-white shadow-xs">
                      Most Popular
                    </div>
                  )}

                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-heading text-lg font-bold ${
                          isHero ? 'text-white' : 'text-[#242424]'
                        }`}
                      >
                        {plan.name}
                      </span>
                      {isCurrent && (
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[6px] text-[11px] font-semibold bg-[#242424] border border-[#343434] text-[#FF8A36]">
                          <IntelligenceOrb size="xs" state="active" />
                          Current Plan
                        </span>
                      )}
                    </div>

                    <div className="mt-4 flex items-baseline gap-1.5">
                      <span
                        className={`font-heading text-3xl font-extrabold tabular-nums ${
                          isHero ? 'text-white' : 'text-[#171717]'
                        }`}
                      >
                        ₹{price.toLocaleString()}
                      </span>
                      <span className={`text-xs ${isHero ? 'text-[#A8A8A2]' : 'text-[#686864]'}`}>
                        / month
                      </span>
                    </div>
                    <div
                      className={`text-[11px] mt-1 ${isHero ? 'text-[#A8A8A2]' : 'text-[#686864]'}`}
                    >
                      {billingCycle === 'annual'
                        ? formatAnnualBillingLabel(plan, 'INR')
                        : 'Billed monthly (+ 18% GST)'}
                    </div>

                    <div
                      className={`text-xs mt-1.5 font-medium ${
                        isHero ? 'text-[#FF8A36]' : 'text-[#C44D00]'
                      }`}
                    >
                      Includes {plan.limits?.monthlyCredits?.toLocaleString() ?? 0} credits / month
                    </div>

                    <ul
                      className={`mt-6 space-y-2 text-xs leading-relaxed ${
                        isHero ? 'text-[#E5E5E0]' : 'text-[#444440]'
                      }`}
                    >
                      {plan.featuresList?.map((feature: string) => (
                        <li key={feature} className="flex items-start gap-2">
                          <CheckCircle2
                            className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                              isHero ? 'text-[#FF8A36]' : 'text-[#FF7417]'
                            }`}
                          />
                          <span>{feature}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-6 pt-4 border-t border-dashed border-[#E6E6E2]/20">
                    {isCurrent ? (
                      <button
                        type="button"
                        disabled
                        className="w-full py-2.5 px-4 text-xs font-semibold rounded-[8px] bg-[#2E2E2E] text-white border border-[#444444] opacity-90 cursor-default"
                      >
                        Active Tier
                      </button>
                    ) : (
                      <Button
                        variant={isHero ? 'primary' : 'dark'}
                        size="md"
                        className="w-full"
                        onClick={() => handleSelectPlan(plan)}
                        disabled={actionLoading}
                      >
                        {actionLoading ? 'Processing...' : `Switch to ${plan.name}`}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Multi-Pool Credit Economy & Wallet */}
      <div className="p-6 rounded-[14px] border border-[#E6E6E2] bg-[#FFFFFF] bw-surface-raised space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Gauge className="w-5 h-5 text-[#FF7417]" />
              <h3 className="text-base font-heading font-bold text-[#171717]">
                AI Credit Economy &amp; Multi-Pool Wallet
              </h3>
            </div>
            <p className="text-xs text-[#686864] mt-0.5">
              Credits power market dossiers, competitor teardowns, SVG collateral, and automated
              intelligence.
            </p>
          </div>

          <Button
            variant="primary"
            size="sm"
            onClick={() => setSelectedPackModal(creditPacks[1] || creditPacks[0] || true)}
          >
            <Plus className="w-3.5 h-3.5" />
            Buy Credit Packs
          </Button>
        </div>

        {/* Balance Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
          <div className="p-4 rounded-[10px] bg-[#F9F9F8] border border-[#E6E6E2]">
            <div className="text-[11px] font-semibold text-[#8E8E88] uppercase tracking-wider">
              Total Available
            </div>
            <div className="text-2xl font-bold font-heading text-[#171717] mt-1 tabular-nums">
              {typeof creditAccount?.balance === 'number'
                ? creditAccount.balance.toLocaleString()
                : '—'}
            </div>
            <div className="text-[11px] text-[#24724E] mt-0.5">
              {isDemoMode ? 'Sign in for live balance' : 'Available for deduction'}
            </div>
          </div>

          <div className="p-4 rounded-[10px] bg-[#F9F9F8] border border-[#E6E6E2]">
            <div className="text-[11px] font-semibold text-[#8E8E88] uppercase tracking-wider">
              Subscription Pool
            </div>
            <div className="text-xl font-bold font-heading text-[#171717] mt-1 tabular-nums">
              {typeof creditAccount?.pools?.subscription === 'number'
                ? creditAccount.pools.subscription.toLocaleString()
                : '—'}
            </div>
            <div className="text-[11px] text-[#686864] mt-0.5">Refreshes monthly</div>
          </div>

          <div className="p-4 rounded-[10px] bg-[#F9F9F8] border border-[#E6E6E2]">
            <div className="text-[11px] font-semibold text-[#8E8E88] uppercase tracking-wider">
              Purchased Pool
            </div>
            <div className="text-xl font-bold font-heading text-[#171717] mt-1 tabular-nums">
              {typeof creditAccount?.pools?.purchased === 'number'
                ? creditAccount.pools.purchased.toLocaleString()
                : '—'}
            </div>
            <div className="text-[11px] text-[#C44D00] mt-0.5 font-medium">Never expires</div>
          </div>

          <div className="p-4 rounded-[10px] bg-[#F9F9F8] border border-[#E6E6E2]">
            <div className="text-[11px] font-semibold text-[#8E8E88] uppercase tracking-wider">
              Welcome Pool
            </div>
            <div className="text-xl font-bold font-heading text-[#171717] mt-1 tabular-nums">
              {typeof creditAccount?.pools?.welcome === 'number'
                ? creditAccount.pools.welcome.toLocaleString()
                : '—'}
            </div>
            <div className="text-[11px] text-[#686864] mt-0.5">Onboarding allowance</div>
          </div>
        </div>

        {/* Priority deduction ordering callout */}
        <div className="p-3.5 rounded-[8px] bg-[#FFF8F2] border border-[#FFE0CC] text-xs text-[#8E3B00] flex items-center gap-2">
          <Zap className="w-4 h-4 text-[#FF7417] shrink-0" />
          <span>
            <strong>Priority Consumption Protocol:</strong> BrainWise automatically consumes
            Promotional &amp; Subscription credits first. Purchased credits carry over forever and
            are only deducted when subscription allowances are exhausted.
          </span>
        </div>
      </div>

      {/* 4. Credit Ledger Table */}
      <div className="p-6 rounded-[14px] border border-[#E6E6E2] bg-[#FFFFFF] bw-surface-raised space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-heading font-bold text-[#171717]">
            Recent Credit Transactions
          </h3>
          <span className="text-xs text-[#686864]">{ledger.length} recorded events</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#E6E6E2] text-[#8E8E88] uppercase tracking-wider font-semibold">
                <th className="py-2.5 px-3">Date</th>
                <th className="py-2.5 px-3">Event</th>
                <th className="py-2.5 px-3">Pool</th>
                <th className="py-2.5 px-3 text-right">Credits</th>
                <th className="py-2.5 px-3 text-right">Balance After</th>
                <th className="py-2.5 px-3">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F1EF]">
              {ledger.length > 0 ? (
                ledger.map((entry) => (
                  <tr key={entry.txId} className="hover:bg-[#FAFAF9]">
                    <td className="py-2.5 px-3 font-mono text-[#686864]">
                      {new Date(entry.createdAt).toLocaleDateString()}
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-[#242424]">
                      {entry.type.replace('_', ' ')}
                    </td>
                    <td className="py-2.5 px-3 capitalize text-[#686864]">{entry.pool}</td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono font-bold ${
                        entry.amount > 0 ? 'text-[#24724E]' : 'text-[#BC3E3E]'
                      }`}
                    >
                      {entry.amount > 0 ? `+${entry.amount}` : entry.amount}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-[#242424]">
                      {entry.balanceAfter}
                    </td>
                    <td className="py-2.5 px-3 text-[#686864] truncate max-w-xs">
                      {entry.notes || entry.featureId}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-[#8E8E88]">
                    No transactions recorded yet. Credits granted upon plan selection will appear
                    here.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 5. Invoices & Billing Receipts */}
      <div className="p-6 rounded-[14px] border border-[#E6E6E2] bg-[#FFFFFF] bw-surface-raised space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-heading font-bold text-[#171717]">
              Tax Invoices &amp; Receipts
            </h3>
            <p className="text-xs text-[#686864] mt-0.5">
              GST-compliant tax invoices for your accounting and business tax filings.
            </p>
          </div>
          <CreditCard className="w-4 h-4 text-[#8E8E88]" />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#E6E6E2] text-[#8E8E88] uppercase tracking-wider font-semibold">
                <th className="py-2.5 px-3">Invoice #</th>
                <th className="py-2.5 px-3">Date</th>
                <th className="py-2.5 px-3">Total Amount</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F1EF]">
              {invoices.length > 0 ? (
                invoices.map((inv) => (
                  <tr key={inv.invoiceId} className="hover:bg-[#FAFAF9]">
                    <td className="py-2.5 px-3 font-mono font-semibold text-[#171717]">
                      {inv.invoiceNumber}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[#686864]">
                      {new Date(inv.paidAt).toLocaleDateString()}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold text-[#242424]">
                      {inv.currency === 'INR' ? '₹' : '$'}
                      {inv.totalAmount.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3">
                      <StatusBadge status={inv.status.toUpperCase()} tone="success" />
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <a
                        href={`/api/v1/workspaces/${workspaceId}/billing/invoices/${inv.invoiceId}/download`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[#FF7417] hover:underline font-semibold"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download
                      </a>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-[#8E8E88]">
                    No invoices generated yet. Invoices are generated automatically on checkout.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Credit Pack Modal */}
      {selectedPackModal && (
        <Modal
          open={Boolean(selectedPackModal)}
          onClose={() => setSelectedPackModal(null)}
          title="Buy Additional Credit Packs"
          subtitle="Top up your permanent credit pool. Purchased credits never expire."
          size="lg"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 py-3">
            {creditPacks.length === 0 ? (
              <div className="col-span-full py-6 text-center text-xs text-[#686864]">
                {catalogError || 'No credit packs available right now.'}
              </div>
            ) : (
              creditPacks.map((pack) => (
                <div
                  key={pack.packId}
                  className={`p-4 rounded-[12px] border flex flex-col justify-between transition-all ${
                    pack.isPopular
                      ? 'border-[#FF7417] bg-[#FFF8F2] shadow-xs'
                      : 'border-[#E6E6E2] bg-white hover:border-[#CCCCCC]'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="font-heading font-bold text-sm text-[#171717]">
                        {pack.name}
                      </span>
                      {pack.isPopular && (
                        <span className="text-[10px] font-bold uppercase tracking-wider text-[#FF7417] bg-[#FFEADA] px-2 py-0.5 rounded-full">
                          Popular
                        </span>
                      )}
                    </div>
                    <div className="mt-2 text-2xl font-extrabold font-heading text-[#171717]">
                      +{pack.creditQuantity?.toLocaleString()} credits
                    </div>
                    <p className="text-xs text-[#686864] mt-1">{pack.tagline}</p>
                  </div>

                  <div className="mt-4 pt-3 border-t border-[#E6E6E2]/50 flex items-center justify-between">
                    <div className="font-heading font-bold text-base text-[#171717]">
                      ₹{pack.price?.toLocaleString()}
                    </div>
                    <Button
                      variant={pack.isPopular ? 'primary' : 'secondary'}
                      size="sm"
                      onClick={() => handleBuyCreditPack(pack)}
                      disabled={actionLoading}
                    >
                      Buy Pack
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </Modal>
      )}

      {/* Cancel Confirmation Dialog */}
      <ConfirmationDialog
        open={cancelModalOpen}
        onClose={() => setCancelModalOpen(false)}
        onConfirm={handleCancelSubscription}
        title="Schedule Subscription Cancellation?"
        message="Your subscription benefits and credit allowances will remain active until the end of your current paid billing period. After that, your workspace will revert to the Free Starter tier."
        confirmLabel="Confirm Cancellation"
        destructive={true}
      />
    </div>
  );
};
