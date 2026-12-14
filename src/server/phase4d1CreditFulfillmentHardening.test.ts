/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from './db/firestore';
import { workspaceService } from './services/workspaceService';
import { creditEngine } from './billing/creditEngine';
import { creditPackService } from './billing/creditPackService';
import { billingManager } from './billing/billingManager';
import { getCreditPack } from './billing/pricingConfig';
import type { PaymentRecord } from './billing/types';

test('4D-02: holdCredits checks idempotencyKey before availableBalance and grantCredits deduplicates concurrently on paymentId', async () => {
  db.resetForTesting();
  const ownerId = `p4d1_owner_${Date.now()}`;
  const { workspace: ws } = await workspaceService.createWorkspace({
    ownerUserId: ownerId,
    workspaceName: '4D1 Credit Idempotency WS',
  });

  // Start with known availableBalance
  const initialAcct = await creditEngine.getAccount(ws.workspaceId);
  const fullBalance = initialAcct.availableBalance;
  assert.ok(fullBalance > 0, 'Workspace should start with positive welcome credits');

  // 1. Hold entire remaining balance with idempotencyKey 'hold-full-1' -> balance becomes 0
  const r1 = await creditEngine.holdCredits({
    workspaceId: ws.workspaceId,
    featureId: 'ai_copy',
    amount: fullBalance,
    idempotencyKey: 'hold-full-1',
  });
  const afterHold1 = await creditEngine.getAccount(ws.workspaceId);
  assert.equal(afterHold1.availableBalance, 0);
  assert.equal(afterHold1.reservedCredits, fullBalance);

  // 2. Retry with the SAME idempotencyKey while availableBalance is 0 -> must return existing reservation (NOT INSUFFICIENT_CREDITS)
  const r1Retry = await creditEngine.holdCredits({
    workspaceId: ws.workspaceId,
    featureId: 'ai_copy',
    amount: fullBalance,
    idempotencyKey: 'hold-full-1',
  });
  assert.equal(r1Retry.reservationId, r1.reservationId);
  const afterRetry = await creditEngine.getAccount(ws.workspaceId);
  assert.equal(afterRetry.availableBalance, 0);
  assert.equal(afterRetry.reservedCredits, fullBalance);

  // 3. Different idempotencyKey while availableBalance is 0 -> must reject with INSUFFICIENT_CREDITS
  await assert.rejects(
    () =>
      creditEngine.holdCredits({
        workspaceId: ws.workspaceId,
        featureId: 'ai_copy',
        amount: 1,
        idempotencyKey: 'hold-different-key',
      }),
    /INSUFFICIENT_CREDITS/
  );

  // Release original hold
  await creditEngine.releaseCredits({
    workspaceId: ws.workspaceId,
    reservationId: r1.reservationId,
    reason: 'Cleanup',
  });

  // 4. Concurrent grantCredits calls with identical paymentId must grant only once
  const beforeGrant = (await creditEngine.getAccount(ws.workspaceId)).availableBalance;
  await Promise.all([
    creditEngine.grantCredits({
      workspaceId: ws.workspaceId,
      pool: 'purchased',
      amount: 100,
      transactionType: 'PURCHASED_GRANT',
      paymentId: 'pay_concurrent_dedupe_1',
      notes: 'Concurrent grant 1',
    }),
    creditEngine.grantCredits({
      workspaceId: ws.workspaceId,
      pool: 'purchased',
      amount: 100,
      transactionType: 'PURCHASED_GRANT',
      paymentId: 'pay_concurrent_dedupe_1',
      notes: 'Concurrent grant 2',
    }),
    creditEngine.grantCredits({
      workspaceId: ws.workspaceId,
      pool: 'purchased',
      amount: 100,
      transactionType: 'PURCHASED_GRANT',
      paymentId: 'pay_concurrent_dedupe_1',
      notes: 'Concurrent grant 3',
    }),
  ]);
  const afterGrant = (await creditEngine.getAccount(ws.workspaceId)).availableBalance;
  assert.equal(
    afterGrant,
    beforeGrant + 100,
    'Concurrent grantCredits with same paymentId must grant only once'
  );
});

test('4D-01: Concurrent completePackPurchase calls for same orderId grant credits and invoice exactly once', async () => {
  db.resetForTesting();
  const ownerId = `p4d1_pack_owner_${Date.now()}`;
  const { workspace: ws } = await workspaceService.createWorkspace({
    ownerUserId: ownerId,
    workspaceName: '4D1 Pack Fulfillment WS',
  });

  const pack = getCreditPack('pack_quick_500');
  const orderId = `order_pack_race_${Date.now()}`;
  const paymentId = `pay_pack_race_${Date.now()}`;

  const paymentRecord: PaymentRecord = {
    paymentId,
    orderId,
    workspaceId: ws.workspaceId,
    amount: pack.price,
    currency: pack.currency,
    baseAmount: pack.price,
    taxAmount: 0,
    taxRate: 0,
    status: 'created',
    type: 'credit_pack',
    itemReferenceId: pack.packId,
    providerName: 'cashfree',
    customerEmail: 'founder@brainwise.test',
    createdAt: new Date().toISOString(),
  };
  await db
    .doc<PaymentRecord>(`workspaces/${ws.workspaceId}/payments/${paymentId}`)
    .set(paymentRecord);

  const startBalance = (await creditEngine.getAccount(ws.workspaceId)).availableBalance;

  const originalGetProvider = billingManager.getProvider.bind(billingManager);
  (billingManager as unknown as { getProvider: typeof billingManager.getProvider }).getProvider =
    () =>
      ({
        verifyPayment: async () => ({
          isPaid: true,
          paymentStatus: 'successful',
          providerReference: 'cf_ref_race_1',
          paymentMethod: 'upi',
          amountPaid: paymentRecord.amount,
          currency: paymentRecord.currency,
        }),
      }) as unknown as ReturnType<typeof billingManager.getProvider>;

  try {
    const results = await Promise.all([
      creditPackService.completePackPurchase({ workspaceId: ws.workspaceId, orderId }),
      creditPackService.completePackPurchase({ workspaceId: ws.workspaceId, orderId }),
      creditPackService.completePackPurchase({ workspaceId: ws.workspaceId, orderId }),
    ]);

    const grantedCounts = results.map((r) => r.creditsGranted).sort((a, b) => a - b);
    assert.deepEqual(
      grantedCounts,
      [0, 0, pack.creditQuantity],
      'Exactly one concurrent completePackPurchase call may grant credits'
    );

    const endBalance = (await creditEngine.getAccount(ws.workspaceId)).availableBalance;
    assert.equal(
      endBalance,
      startBalance + pack.creditQuantity,
      'Total credits granted across concurrent pack completions must equal 1x pack.creditQuantity'
    );
  } finally {
    (billingManager as unknown as { getProvider: typeof billingManager.getProvider }).getProvider =
      originalGetProvider;
  }
});

test('4D-03: Credit-pack fulfillment rejects provider amount or currency mismatches', async () => {
  db.resetForTesting();
  const ownerId = `p4d1_mismatch_owner_${Date.now()}`;
  const { workspace: ws } = await workspaceService.createWorkspace({
    ownerUserId: ownerId,
    workspaceName: '4D1 Payment Verification WS',
  });
  const pack = getCreditPack('pack_quick_500');
  const orderId = `order_pack_mismatch_${Date.now()}`;
  const paymentId = `pay_pack_mismatch_${Date.now()}`;
  const paymentRecord: PaymentRecord = {
    paymentId,
    orderId,
    workspaceId: ws.workspaceId,
    amount: pack.price,
    currency: pack.currency,
    baseAmount: pack.price,
    taxAmount: 0,
    taxRate: 0,
    status: 'created',
    type: 'credit_pack',
    itemReferenceId: pack.packId,
    providerName: 'cashfree',
    customerEmail: 'founder@brainwise.test',
    createdAt: new Date().toISOString(),
  };
  await db
    .doc<PaymentRecord>(`workspaces/${ws.workspaceId}/payments/${paymentId}`)
    .set(paymentRecord);
  const startingBalance = (await creditEngine.getAccount(ws.workspaceId)).availableBalance;

  const originalGetProvider = billingManager.getProvider.bind(billingManager);
  (billingManager as unknown as { getProvider: typeof billingManager.getProvider }).getProvider =
    () =>
      ({
        verifyPayment: async () => ({
          isPaid: true,
          paymentStatus: 'successful',
          providerReference: 'cf_ref_mismatch',
          paymentMethod: 'upi',
          amountPaid: paymentRecord.amount - 1,
          currency: paymentRecord.currency,
        }),
      }) as unknown as ReturnType<typeof billingManager.getProvider>;

  try {
    await assert.rejects(
      creditPackService.completePackPurchase({ workspaceId: ws.workspaceId, orderId }),
      /PAYMENT_AMOUNT_MISMATCH/
    );
    assert.equal(
      (await creditEngine.getAccount(ws.workspaceId)).availableBalance,
      startingBalance,
      'An amount mismatch must not grant credits'
    );

    (billingManager as unknown as { getProvider: typeof billingManager.getProvider }).getProvider =
      () =>
        ({
          verifyPayment: async () => ({
            isPaid: true,
            paymentStatus: 'successful',
            providerReference: 'cf_ref_mismatch',
            paymentMethod: 'upi',
            amountPaid: paymentRecord.amount,
            currency: 'USD',
          }),
        }) as unknown as ReturnType<typeof billingManager.getProvider>;

    await assert.rejects(
      creditPackService.completePackPurchase({ workspaceId: ws.workspaceId, orderId }),
      /PAYMENT_CURRENCY_MISMATCH/
    );
    assert.equal(
      (await creditEngine.getAccount(ws.workspaceId)).availableBalance,
      startingBalance,
      'A currency mismatch must not grant credits'
    );
  } finally {
    (billingManager as unknown as { getProvider: typeof billingManager.getProvider }).getProvider =
      originalGetProvider;
  }
});
