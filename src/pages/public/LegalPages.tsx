/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { ArrowLeft, Mail, ShieldCheck, FileText, RotateCcw } from 'lucide-react';
import { useBrainWise } from '../../context/BrainWiseContext';
import type { PublicRoute } from '../../types/brainwise';

export type LegalPageMode = 'terms' | 'privacy' | 'refund-policy' | 'contact';

const LEGAL_PLACEHOLDERS = {
  entityName: 'Mindfull Studios (operating BrainWise)',
  registeredAddress: 'Aliabad Jhanda, Charminar, Hyderabad, Telangana 500053, India',
  gstin: 'Not Applicable (Pre-Incorporation / Below GST Threshold)',
  supportEmail: 'support@brain-wise.com',
  grievanceOfficer: 'Mindfull Studios — Help@brain-wise.com / vishesh.kakar@brain-wise.com',
  effectiveDate: '27 November 2026',
};

const NAV_LINKS: Array<{ route: LegalPageMode; label: string; href: string }> = [
  { route: 'terms', label: 'Terms & Conditions', href: '/terms' },
  { route: 'privacy', label: 'Privacy Policy', href: '/privacy' },
  { route: 'refund-policy', label: 'Refund & Cancellation', href: '/refund-policy' },
  { route: 'contact', label: 'Contact & Support', href: '/contact' },
];

export const LegalPages: React.FC<{ mode: LegalPageMode }> = ({ mode }) => {
  const { state, navigate } = useBrainWise();

  const handleBack = () => {
    navigate(state.isAuthenticated ? 'dashboard' : 'landing');
  };

  return (
    <div className="min-h-screen bg-[#FAFAF9] text-[#252525] flex flex-col">
      {/* Top Header */}
      <header className="sticky top-0 z-30 bg-[#FFFFFF]/90 backdrop-blur-md border-b border-[#E7E5E4]">
        <div className="max-w-[1040px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={handleBack}
            className="flex items-center gap-2 text-sm font-medium text-[#252525] hover:text-[#FF7417] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{state.isAuthenticated ? 'Back to Workspace' : 'Back to BrainWise'}</span>
          </button>
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              handleBack();
            }}
            className="flex items-center gap-2"
          >
            <img src="/brainwise-logo.png" alt="BrainWise" className="h-6 w-auto object-contain" />
          </a>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1040px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
        {/* Sub-navigation tabs */}
        <nav
          aria-label="Legal and compliance pages"
          className="flex flex-wrap gap-2 mb-8 pb-4 border-b border-[#E7E5E4]"
        >
          {NAV_LINKS.map((item) => {
            const active = item.route === mode;
            return (
              <a
                key={item.route}
                href={item.href}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(item.route as PublicRoute);
                }}
                className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[#252525] text-[#FFFFFF]'
                    : 'bg-[#FFFFFF] text-[#686864] border border-[#E7E5E4] hover:text-[#252525]'
                }`}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        <article className="bg-[#FFFFFF] border border-[#E7E5E4] rounded-2xl p-6 sm:p-10 shadow-2xs space-y-8">
          {mode === 'terms' && (
            <section aria-labelledby="terms-heading" className="space-y-6">
              <div className="flex items-center gap-3">
                <FileText className="w-6 h-6 text-[#FF7417]" />
                <h1
                  id="terms-heading"
                  className="text-2xl sm:text-3xl font-semibold tracking-tight"
                >
                  Terms &amp; Conditions
                </h1>
              </div>
              <p className="text-xs text-[#686864]">
                Effective Date: {LEGAL_PLACEHOLDERS.effectiveDate} · Operated by{' '}
                {LEGAL_PLACEHOLDERS.entityName}
              </p>

              <div className="space-y-5 text-sm leading-relaxed text-[#3F3F46]">
                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    1. Platform Overview &amp; Scope
                  </h2>
                  <p>
                    BrainWise is an AI Growth Operating System providing structured Business Brain
                    context, Idea &amp; Market Intelligence, Competitive Intelligence, Brand Studio
                    (vector, static visual, and copywriting collateral), and Growth Planning tools.
                    BrainWise explicitly excludes AI video generation or video rendering services.
                  </p>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    2. Subscriptions, Billing Cycles &amp; Taxes
                  </h2>
                  <p>
                    Paid plans (Launchpad, Growth OS, Scale Studio) and one-time Credit Packs are
                    billed in INR (or USD where applicable) on a monthly or annual billing cycle via
                    Cashfree Payments. Applicable Indian Goods and Services Tax (18% GST) is
                    calculated and itemized on invoices.
                  </p>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    3. Renewal &amp; Cancellation
                  </h2>
                  <p>
                    Subscriptions renew according to the selected monthly or annual cycle unless
                    cancelled prior to the renewal date from Workspace Settings → Subscription &amp;
                    Billing. Upon cancellation, access to paid features continues until the end of
                    the current paid billing period, after which the workspace reverts to Free
                    Starter limits.
                  </p>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    4. AI-Generated Content Limitations
                  </h2>
                  <p>
                    BrainWise distinguishes between user-confirmed facts, externally retrieved
                    evidence, estimates, and AI-inferred hypotheses. AI outputs, market sizing
                    (TAM/SAM/SOM), financial projections, and preliminary trademark checks are
                    decision-support tools only and do not constitute legal, financial, tax, or
                    investment advice. You remain responsible for verifying critical business
                    decisions and third-party rights before commercial use.
                  </p>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    5. Acceptable Use &amp; Account Termination
                  </h2>
                  <p>
                    Users must not attempt unauthorized cross-workspace access, automated abuse, or
                    bypassing billing entitlements. For full operator details, contact{' '}
                    {LEGAL_PLACEHOLDERS.supportEmail}.
                  </p>
                </div>
              </div>
            </section>
          )}

          {mode === 'privacy' && (
            <section aria-labelledby="privacy-heading" className="space-y-6">
              <div className="flex items-center gap-3">
                <ShieldCheck className="w-6 h-6 text-[#FF7417]" />
                <h1
                  id="privacy-heading"
                  className="text-2xl sm:text-3xl font-semibold tracking-tight"
                >
                  Privacy Policy (DPDPA 2023 Aligned)
                </h1>
              </div>
              <p className="text-xs text-[#686864]">
                Effective Date: {LEGAL_PLACEHOLDERS.effectiveDate} · Data Fiduciary:{' '}
                {LEGAL_PLACEHOLDERS.entityName}
              </p>

              <div className="space-y-5 text-sm leading-relaxed text-[#3F3F46]">
                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    1. Data Collection &amp; Usage
                  </h2>
                  <p>
                    We collect account registration details (name, email, authentication
                    identifiers), Business Brain profile information, uploaded documents, brand
                    assets, and workspace usage telemetry solely to operate your isolated BrainWise
                    workspace and ground AI recommendations in your business context.
                  </p>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    2. Third-Party Integrations &amp; Sub-Processors
                  </h2>
                  <p>
                    When you explicitly authorize external integrations (such as Google Analytics 4,
                    Google Search Console, Shopify, HubSpot, Zoho Books, or Slack), OAuth tokens are
                    encrypted at rest (AES-256-GCM) and used only to fetch authorized workspace
                    telemetry. AI processing and live research may invoke Google Gemini and Tavily
                    APIs; payment processing is handled by Cashfree Payments.
                  </p>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    3. Multi-Tenant Isolation &amp; Cross-Customer Learning
                  </h2>
                  <p>
                    Workspaces are strictly isolated under{' '}
                    <code>workspaces/&#123;workspaceId&#125;/</code>. Cross-customer learning is
                    disabled by default and never shares your private Business Brain data with other
                    tenants.
                  </p>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    4. Data Retention, Export &amp; Right to Erasure
                  </h2>
                  <p>
                    You may export your Business Brain and workspace data as JSON, revoke connected
                    integrations, or request account deletion / DPDPA Right to Erasure directly from
                    Settings → Data &amp; Privacy. Statutory tax invoices and billing ledgers are
                    retained for 72 months where required under Indian Companies Act and CGST laws.
                  </p>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    5. Grievance Officer
                  </h2>
                  <p>
                    For privacy inquiries or DPDPA requests, contact:{' '}
                    {LEGAL_PLACEHOLDERS.grievanceOfficer} at {LEGAL_PLACEHOLDERS.registeredAddress}.
                  </p>
                </div>
              </div>
            </section>
          )}

          {mode === 'refund-policy' && (
            <section aria-labelledby="refund-heading" className="space-y-6">
              <div className="flex items-center gap-3">
                <RotateCcw className="w-6 h-6 text-[#FF7417]" />
                <h1
                  id="refund-heading"
                  className="text-2xl sm:text-3xl font-semibold tracking-tight"
                >
                  Refund &amp; Cancellation Policy
                </h1>
              </div>
              <p className="text-xs text-[#686864]">
                Effective Date: {LEGAL_PLACEHOLDERS.effectiveDate} · Merchant:{' '}
                {LEGAL_PLACEHOLDERS.entityName}
              </p>

              <div className="space-y-5 text-sm leading-relaxed text-[#3F3F46]">
                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    1. Subscription Cancellation
                  </h2>
                  <p>
                    You may cancel your active monthly or annual subscription at any time from
                    Settings → Subscription &amp; Billing. Cancellation stops future recurring
                    billing while preserving access through the end of the current paid period.
                  </p>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    2. Automatic Credit Protection on Failed AI Runs
                  </h2>
                  <p>
                    BrainWise uses a Two-Phase Credit Reservation Protocol. If an AI generation or
                    research request fails due to an upstream error or Truth Check block, reserved
                    credits are automatically released back to your workspace balance with zero net
                    deduction.
                  </p>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    3. Monetary Refund Eligibility &amp; Process
                  </h2>
                  <p>
                    Refunds are eligible for verified duplicate charges, technical billing errors,
                    or unconsumed credit pack / subscription purchases requested within 7 calendar
                    days of the transaction. Approved refunds are processed back to the original
                    payment method via Cashfree Payments within 5–7 business days, with any
                    corresponding unconsumed credits reversed from the workspace balance.
                  </p>
                </div>

                <div>
                  <h2 className="text-base font-semibold text-[#252525] mb-1.5">
                    4. How to Request a Refund
                  </h2>
                  <p>
                    To request billing assistance or a refund review, include your Order ID and
                    Invoice Number and contact {LEGAL_PLACEHOLDERS.supportEmail} or submit a Billing
                    ticket via Help &amp; Support inside your workspace.
                  </p>
                </div>
              </div>
            </section>
          )}

          {mode === 'contact' && (
            <section aria-labelledby="contact-heading" className="space-y-6">
              <div className="flex items-center gap-3">
                <Mail className="w-6 h-6 text-[#FF7417]" />
                <h1
                  id="contact-heading"
                  className="text-2xl sm:text-3xl font-semibold tracking-tight"
                >
                  Contact &amp; Grievance Support
                </h1>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div className="p-5 rounded-xl border border-[#E7E5E4] bg-[#FAFAF9] space-y-2">
                  <h2 className="font-semibold text-[#252525]">Customer &amp; Billing Support</h2>
                  <p className="text-[#686864] text-xs">
                    For subscription, Cashfree invoice, or technical support inquiries:
                  </p>
                  <p className="font-medium text-[#252525]">{LEGAL_PLACEHOLDERS.supportEmail}</p>
                  <p className="text-xs text-[#686864]">
                    Authenticated users can also open a tracked ticket under Help &amp; Support.
                  </p>
                </div>

                <div className="p-5 rounded-xl border border-[#E7E5E4] bg-[#FAFAF9] space-y-2">
                  <h2 className="font-semibold text-[#252525]">
                    Legal Entity &amp; Grievance Officer
                  </h2>
                  <p className="text-xs text-[#3F3F46]">
                    <strong>Entity:</strong> {LEGAL_PLACEHOLDERS.entityName}
                  </p>
                  <p className="text-xs text-[#3F3F46]">
                    <strong>Address:</strong> {LEGAL_PLACEHOLDERS.registeredAddress}
                  </p>
                  <p className="text-xs text-[#3F3F46]">
                    <strong>GSTIN:</strong> {LEGAL_PLACEHOLDERS.gstin}
                  </p>
                  <p className="text-xs text-[#3F3F46]">
                    <strong>Grievance Officer:</strong> {LEGAL_PLACEHOLDERS.grievanceOfficer}
                  </p>
                </div>
              </div>
            </section>
          )}
        </article>
      </main>
    </div>
  );
};
