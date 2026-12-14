/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

process.env.NODE_ENV = 'test';
process.env.TEST_MODE = 'true';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app';
import { db } from './db/firestore';
import { signBwSessionToken } from './middleware/auth';
import { workspaceRepository } from './repositories/workspaceRepository';
import { memberRepository } from './repositories/memberRepository';
import { orderRepository } from './repositories/orderRepository';
import { creditEngine } from './billing/creditEngine';
import { billingManager } from './billing/billingManager';
import { CashfreeProvider } from './billing/providers/cashfreeProvider';

describe('PHASE 1 SECURITY REMEDIATION — BILLING, EVIDENCE & WEBHOOKS', () => {
  let server: ReturnType<ReturnType<typeof createApp>['listen']>;
  let baseUrl: string;

  const ownerA = 'usr_sec_owner_a';
  const memberA = 'usr_sec_member_a';
  const outsiderB = 'usr_sec_outsider_b';
  const wsA = `ws_sec_a_${Date.now()}`;
  const wsB = `ws_sec_b_${Date.now()}`;

  const ownerTokenA = signBwSessionToken(ownerA);
  const memberTokenA = signBwSessionToken(memberA);
  const outsiderTokenB = signBwSessionToken(outsiderB);

  before(async () => {
    db.resetForTesting();
    const app = createApp();
    server = app.listen(0);
    const port = (server.address() as any).port;
    baseUrl = `http://127.0.0.1:${port}`;

    await workspaceRepository.create({
      workspaceId: wsA,
      workspaceName: 'Security Tenant A',
      workspaceSlug: `sec-a-${Date.now()}`,
      workspaceType: 'startup',
      ownerUserId: ownerA,
      industry: 'SaaS',
      country: 'IN',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      planId: 'starter',
      workspaceStatus: 'active',
    });
    await memberRepository.addMember({
      membershipId: `mem_${wsA}_${ownerA}`,
      workspaceId: wsA,
      userId: ownerA,
      role: 'owner',
      membershipStatus: 'active',
      joinedAt: new Date().toISOString(),
    });
    await memberRepository.addMember({
      membershipId: `mem_${wsA}_${memberA}`,
      workspaceId: wsA,
      userId: memberA,
      role: 'member',
      membershipStatus: 'active',
      joinedAt: new Date().toISOString(),
    });

    await workspaceRepository.create({
      workspaceId: wsB,
      workspaceName: 'Security Tenant B',
      workspaceSlug: `sec-b-${Date.now()}`,
      workspaceType: 'startup',
      ownerUserId: outsiderB,
      industry: 'SaaS',
      country: 'IN',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      planId: 'starter',
      workspaceStatus: 'active',
    });
    await memberRepository.addMember({
      membershipId: `mem_${wsB}_${outsiderB}`,
      workspaceId: wsB,
      userId: outsiderB,
      role: 'owner',
      membershipStatus: 'active',
      joinedAt: new Date().toISOString(),
    });

    await creditEngine.initializeAccount(wsA, 150);
    await creditEngine.initializeAccount(wsB, 150);
  });

  after(() => {
    server.close();
  });

  it('1. BillingRouter keeps catalog public while rejecting anonymous, invalid-token, and cross-tenant billing calls', async () => {
    const plansRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/billing/plans`);
    assert.equal(plansRes.status, 200);

    const anonCredits = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/billing/credits`);
    assert.equal(anonCredits.status, 401);

    const invalidTokenRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/billing/credits`, {
      headers: { Authorization: 'Bearer invalid.jwt.token' },
    });
    assert.equal(invalidTokenRes.status, 401);

    const crossTenantCredits = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/billing/credits`, {
      headers: { Authorization: `Bearer ${outsiderTokenB}` },
    });
    assert.equal(crossTenantCredits.status, 403);

    // Member can read credits, but cannot mutate billing (checkout/upgrade/cancel)
    const memberRead = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/billing/credits`, {
      headers: { Authorization: `Bearer ${memberTokenA}` },
    });
    assert.equal(memberRead.status, 200);

    const memberCheckout = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/billing/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memberTokenA}` },
      body: JSON.stringify({ planId: 'professional' }),
    });
    assert.equal(memberCheckout.status, 403);

    // Owner can read and initiate checkout
    const ownerOrders = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/billing/orders`, {
      headers: { Authorization: `Bearer ${ownerTokenA}` },
    });
    assert.equal(ownerOrders.status, 200);
  });

  it('2. EvidenceRoutes blocks anonymous and cross-workspace access while allowing workspace members', async () => {
    const anonGet = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/evidence`);
    assert.equal(anonGet.status, 401);

    const crossTenantGet = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/evidence`, {
      headers: { Authorization: `Bearer ${outsiderTokenB}` },
    });
    assert.equal(crossTenantGet.status, 403);

    const crossTenantPost = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/evidence`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${outsiderTokenB}` },
      body: JSON.stringify({
        topic: 'Pricing',
        sourceTitle: 'Unauthorized',
        sourceUrl: 'https://example.com',
        sourceType: 'WEB',
        extractedEvidence: 'Test',
        relatedDepartment: 'MARKETING',
      }),
    });
    assert.equal(crossTenantPost.status, 403);

    const memberGet = await fetch(`${baseUrl}/api/v1/workspaces/${wsA}/evidence`, {
      headers: { Authorization: `Bearer ${memberTokenA}` },
    });
    assert.equal(memberGet.status, 200);
  });

  it('3. Cashfree webhook enforces replay timestamp window, valid 2-segment path, amount validation & concurrent idempotency', async () => {
    const provider = billingManager.getProvider() as CashfreeProvider;
    provider.setCustomFetcher(async (url: any, init: any) => {
      const requestUrl = String(url);
      if (init?.method === 'GET' && requestUrl.endsWith('/payments')) {
        return new Response(
          JSON.stringify([
            {
              cf_payment_id: 'cf_pay_sec_verified',
              payment_status: 'SUCCESS',
              payment_amount: 3538.82,
              payment_currency: 'INR',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (init?.method === 'GET') {
        const orderId = requestUrl.split('/').filter(Boolean).pop();
        return new Response(
          JSON.stringify({
            cf_order_id: 'cf_ord_sec_verified',
            order_id: orderId,
            order_currency: 'INR',
            order_amount: 3538.82,
            order_status: 'PAID',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });
    const orderId = `order_sub_sec_${Date.now()}`;
    const cfPaymentId = `cf_pay_sec_${Date.now()}`;

    await orderRepository.create({
      orderId,
      workspaceId: wsA,
      userId: ownerA,
      type: 'subscription',
      itemReferenceId: 'professional',
      billingCycle: 'monthly',
      amount: 3538.82,
      baseAmount: 2999,
      taxAmount: 539.82,
      currency: 'INR',
      status: 'CREATED',
      paymentSessionId: 'sess_sec_1',
      checkoutUrl: 'https://sandbox.cashfree.com/sess_sec_1',
      customerEmail: 'owner@sec-a.test',
      customerName: 'Owner A',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const payload = {
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: {
        order: {
          order_id: orderId,
          order_amount: 3538.82,
          order_currency: 'INR',
          order_tags: { workspaceId: wsA, planId: 'professional', billingCycle: 'monthly' },
        },
        payment: {
          cf_payment_id: cfPaymentId,
          payment_status: 'SUCCESS',
          payment_amount: 3538.82,
          payment_method: { upi: { channel: 'collect' } },
        },
      },
    };
    const rawBody = JSON.stringify(payload);

    // Expired timestamp (> 300s old) must fail even with valid HMAC
    const expiredTs = String(Math.floor(Date.now() / 1000) - 600);
    const expiredSig = provider.generateWebhookSignature(rawBody, expiredTs);
    const expiredRes = await fetch(`${baseUrl}/api/v1/billing/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-signature': expiredSig,
        'x-webhook-timestamp': expiredTs,
      },
      body: rawBody,
    });
    assert.equal(expiredRes.status, 401);

    // Far-future timestamp (> 60s ahead) must fail
    const futureTs = String(Math.floor(Date.now() / 1000) + 300);
    const futureSig = provider.generateWebhookSignature(rawBody, futureTs);
    const futureRes = await fetch(`${baseUrl}/api/v1/billing/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-signature': futureSig,
        'x-webhook-timestamp': futureTs,
      },
      body: rawBody,
    });
    assert.equal(futureRes.status, 401);

    // Timestamp-less signatures must be rejected (no legacy payload-only fallback).
    const timestampLessSig = provider.generateWebhookSignature(rawBody);
    assert.equal(provider.verifyWebhookSignature(rawBody, timestampLessSig), false);

    // Explicit failed payment status must never activate entitlements.
    const failedPayload = {
      ...payload,
      data: {
        ...payload.data,
        payment: { ...payload.data.payment, payment_status: 'FAILED' },
      },
    };
    const failedRawBody = JSON.stringify(failedPayload);
    const failedTs = String(Math.floor(Date.now() / 1000));
    const failedSig = provider.generateWebhookSignature(failedRawBody, failedTs);
    const failedRes = await fetch(`${baseUrl}/api/v1/billing/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-signature': failedSig,
        'x-webhook-timestamp': failedTs,
      },
      body: failedRawBody,
    });
    assert.equal(failedRes.status, 400);

    // Concurrent valid deliveries must allocate credits at most once
    const beforeBal = (await creditEngine.getAccount(wsA)).availableBalance;
    const freshTs = String(Math.floor(Date.now() / 1000));
    const freshSig = provider.generateWebhookSignature(rawBody, freshTs);

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/v1/billing/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-signature': freshSig,
          'x-webhook-timestamp': freshTs,
        },
        body: rawBody,
      }),
      fetch(`${baseUrl}/api/v1/billing/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-signature': freshSig,
          'x-webhook-timestamp': freshTs,
        },
        body: rawBody,
      }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);

    const afterBal = (await creditEngine.getAccount(wsA)).availableBalance;
    // Professional plan monthly grants 1500 credits (never 3000)
    assert.equal(afterBal - beforeBal, 1500);

    // Verify 2-segment Firestore path record exists
    const eventDoc = await db
      .doc(`system_billing_webhooks/cf_pay_${cfPaymentId}_PAYMENT_SUCCESS_WEBHOOK`)
      .get();
    assert.equal(eventDoc.exists, true);
    assert.equal(eventDoc.data()?.processed, true);
  });
});
