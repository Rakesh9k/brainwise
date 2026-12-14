/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import { db } from '../db/firestore';
import type {
  EnhancedCreditLedgerEntry,
  MultiPoolCreditAccount,
  PaymentRecord,
  RefundRecord,
} from './types';
import { billingManager } from './billingManager';
import { getCreditPack } from './pricingConfig';

type RefundStatus = 'SUCCESS' | 'PENDING' | 'ONHOLD' | 'FAILED' | 'CANCELLED';

interface RefundStateRecord {
  workspaceId: string;
  paymentId: string;
  refundedAmountCents: number;
  reservedAmountCents: number;
  creditReversalTarget: number;
  reservedCreditReversal?: number;
  updatedAt: string;
}

function normalizeRefundStatus(status: string): RefundStatus | null {
  const normalized = status.toUpperCase();
  return ['SUCCESS', 'PENDING', 'ONHOLD', 'FAILED', 'CANCELLED'].includes(normalized)
    ? (normalized as RefundStatus)
    : null;
}

function toRecordStatus(status: RefundStatus): RefundRecord['status'] {
  if (status === 'SUCCESS') return 'successful';
  if (status === 'PENDING' || status === 'ONHOLD') return 'pending';
  return 'failed';
}

function toMinorUnits(amount: number): number {
  return Math.round(amount * 100);
}

export class RefundService {
  public async processRefund(params: {
    workspaceId: string;
    paymentId: string;
    refundAmount?: number;
    reason: string;
    approvedBy?: string;
    idempotencyKey?: string;
  }): Promise<RefundRecord> {
    const { workspaceId, paymentId, reason, approvedBy } = params;
    if (!reason?.trim()) {
      throw new Error('A refund reason is required.');
    }

    const initialPayment = await db
      .doc<PaymentRecord>(`workspaces/${workspaceId}/payments/${paymentId}`)
      .get();
    if (!initialPayment.exists || !initialPayment.data()) {
      throw new Error(`Payment record not found: ${paymentId}`);
    }

    const refundAmount = params.refundAmount ?? initialPayment.data()!.amount;
    if (!Number.isFinite(refundAmount) || refundAmount <= 0) {
      throw new Error('Refund amount must be a positive finite number.');
    }
    if (Math.abs(refundAmount * 100 - toMinorUnits(refundAmount)) > 1e-8) {
      throw new Error('Refund amount must have no more than two decimal places.');
    }

    const idempotencyKey =
      params.idempotencyKey?.trim() ||
      `${paymentId}:${toMinorUnits(refundAmount)}:${reason.trim()}`;
    const refundId = this.getRefundId(workspaceId, paymentId, idempotencyKey);
    const paymentRef = db.doc<PaymentRecord>(`workspaces/${workspaceId}/payments/${paymentId}`);
    const refundRef = db.doc<RefundRecord>(`workspaces/${workspaceId}/refunds/${refundId}`);
    const accountRef = db.doc<MultiPoolCreditAccount>(
      `workspaces/${workspaceId}/creditAccount/root`
    );
    const stateRef = this.getRefundStateRef(workspaceId, paymentId);

    const claim = await db.runTransaction(async (tx) => {
      const [paymentSnap, refundSnap, stateSnap, accountSnap] = await Promise.all([
        tx.get(paymentRef),
        tx.get(refundRef),
        tx.get(stateRef),
        tx.get(accountRef),
      ]);
      if (!paymentSnap.exists || !paymentSnap.data()) {
        throw new Error(`Payment record not found: ${paymentId}`);
      }

      const payment = paymentSnap.data()!;
      if (!Number.isFinite(payment.amount) || payment.amount <= 0) {
        throw new Error(`Payment ${paymentId} has an invalid original amount.`);
      }
      if (refundAmount > payment.amount) {
        throw new Error(
          `Refund amount (${refundAmount}) cannot exceed original payment amount (${payment.amount})`
        );
      }

      if (refundSnap.exists && refundSnap.data()) {
        const existingRefund = refundSnap.data()!;
        if (toMinorUnits(existingRefund.amount) !== toMinorUnits(refundAmount)) {
          throw new Error(`Idempotency key was already used for a different refund amount.`);
        }
        return { payment, refund: existingRefund, shouldSubmit: false };
      }

      if (payment.status !== 'successful' && payment.status !== 'partially_refunded') {
        throw new Error(`Cannot refund payment with status: ${payment.status}`);
      }

      if (!stateSnap.exists && payment.status === 'partially_refunded') {
        throw new Error(
          `Refund history for partially refunded payment ${paymentId} must be reconciled before another refund.`
        );
      }

      const state: RefundStateRecord = stateSnap.data()
        ? { ...stateSnap.data()! }
        : {
            workspaceId,
            paymentId,
            refundedAmountCents: toMinorUnits(payment.refundedAmount || 0),
            reservedAmountCents: 0,
            creditReversalTarget: 0,
            reservedCreditReversal: 0,
            updatedAt: new Date().toISOString(),
          };

      if (state.workspaceId !== workspaceId || state.paymentId !== paymentId) {
        throw new Error(`Refund state does not belong to payment ${paymentId}.`);
      }
      const remainingAmount =
        toMinorUnits(payment.amount) - state.refundedAmountCents - state.reservedAmountCents;
      if (toMinorUnits(refundAmount) > remainingAmount) {
        throw new Error(
          `Refund amount (${refundAmount}) exceeds the remaining refundable amount (${Math.max(remainingAmount, 0) / 100}).`
        );
      }

      const now = new Date().toISOString();
      const refund: RefundRecord = {
        refundId,
        paymentId,
        workspaceId,
        amount: refundAmount,
        currency: payment.currency,
        reason,
        status: 'processing',
        approvedBy,
        createdAt: now,
      };
      if (payment.type === 'credit_pack') {
        const account = accountSnap.data();
        if (!accountSnap.exists || !account) {
          throw new Error(`Credit account not found for workspace: ${workspaceId}`);
        }

        const pack = getCreditPack(payment.itemReferenceId);
        const potentialRefundedCents =
          state.refundedAmountCents + state.reservedAmountCents + toMinorUnits(refundAmount);
        const potentialCreditTarget =
          potentialRefundedCents >= toMinorUnits(payment.amount)
            ? pack.creditQuantity
            : Math.floor(
                (pack.creditQuantity * potentialRefundedCents) / toMinorUnits(payment.amount)
              );
        const creditsToReserve = Math.max(
          0,
          potentialCreditTarget - state.creditReversalTarget - (state.reservedCreditReversal || 0)
        );

        if (creditsToReserve > 0) {
          if (account.reservedCredits > 0) {
            throw new Error(
              'Wait for in-progress credit usage to finish before refunding this credit pack.'
            );
          }
          const unreservedPurchased =
            account.pools.purchased - (account.reservedRefundCredits || 0);
          if (
            account.availableBalance < creditsToReserve ||
            unreservedPurchased < creditsToReserve
          ) {
            throw new Error(
              `Cannot refund this credit pack: ${creditsToReserve} credits have already been spent or are otherwise unavailable.`
            );
          }

          account.availableBalance -= creditsToReserve;
          account.reservedRefundCredits = (account.reservedRefundCredits || 0) + creditsToReserve;
          account.lastUpdated = now;
          state.reservedCreditReversal = (state.reservedCreditReversal || 0) + creditsToReserve;
          refund.creditsToReverse = creditsToReserve;
          tx.set(accountRef, account);
        } else {
          refund.creditsToReverse = 0;
        }
      }
      state.reservedAmountCents += toMinorUnits(refundAmount);
      state.updatedAt = now;
      tx.set(refundRef, refund);
      tx.set(stateRef, state);
      return { payment, refund, shouldSubmit: true };
    });

    if (!claim.shouldSubmit) {
      if (claim.refund.status === 'successful') {
        return this.applyProviderRefundStatus({
          workspaceId,
          refundId,
          status: 'SUCCESS',
          providerRefundId: claim.refund.providerRefundId,
        });
      }
      return claim.refund;
    }

    const provider = billingManager.getProvider(claim.payment.providerName);
    const providerResult = await provider.processRefund({
      orderId: claim.payment.orderId,
      refundAmount,
      refundReason: reason,
      refundId,
    });
    const normalizedStatus = providerResult.success
      ? normalizeRefundStatus(providerResult.status)
      : 'FAILED';

    return this.applyProviderRefundStatus({
      workspaceId,
      refundId,
      status: normalizedStatus || 'FAILED',
      providerRefundId: providerResult.providerRefundId,
    });
  }

  public async applyProviderRefundStatus(params: {
    workspaceId: string;
    refundId: string;
    status: string;
    providerRefundId?: string;
  }): Promise<RefundRecord> {
    const providerStatus = normalizeRefundStatus(params.status);
    if (!providerStatus) {
      throw new Error(`Unsupported provider refund status: ${params.status}`);
    }

    const refundRef = db.doc<RefundRecord>(
      `workspaces/${params.workspaceId}/refunds/${params.refundId}`
    );
    const result = await db.runTransaction(async (tx) => {
      const refundSnap = await tx.get(refundRef);
      if (!refundSnap.exists || !refundSnap.data()) {
        throw new Error(`Refund record not found: ${params.refundId}`);
      }

      const currentRefund = refundSnap.data()!;
      const paymentRef = db.doc<PaymentRecord>(
        `workspaces/${params.workspaceId}/payments/${currentRefund.paymentId}`
      );
      const stateRef = this.getRefundStateRef(params.workspaceId, currentRefund.paymentId);
      const [paymentSnap, stateSnap] = await Promise.all([tx.get(paymentRef), tx.get(stateRef)]);
      if (!paymentSnap.exists || !paymentSnap.data()) {
        throw new Error(`Payment record not found: ${currentRefund.paymentId}`);
      }
      if (!stateSnap.exists || !stateSnap.data()) {
        throw new Error(`Refund state not found for payment ${currentRefund.paymentId}`);
      }

      const payment = paymentSnap.data()!;
      const state = stateSnap.data()!;
      const accountRef = db.doc<MultiPoolCreditAccount>(
        `workspaces/${params.workspaceId}/creditAccount/root`
      );
      const accountSnap = payment.type === 'credit_pack' ? await tx.get(accountRef) : null;
      if (
        currentRefund.workspaceId !== params.workspaceId ||
        payment.workspaceId !== params.workspaceId ||
        payment.paymentId !== currentRefund.paymentId ||
        !payment.orderId ||
        !Number.isFinite(currentRefund.amount) ||
        currentRefund.amount <= 0 ||
        currentRefund.amount > payment.amount ||
        currentRefund.currency !== payment.currency ||
        state.workspaceId !== params.workspaceId ||
        state.paymentId !== currentRefund.paymentId
      ) {
        throw new Error(
          `Refund record does not match persisted payment ${currentRefund.paymentId}`
        );
      }

      const incomingStatus = toRecordStatus(providerStatus);
      let status = incomingStatus;
      if (currentRefund.status === 'successful') {
        status = 'successful';
      } else if (currentRefund.status === 'failed' && incomingStatus === 'pending') {
        status = 'failed';
      }

      const now = new Date().toISOString();
      const nextState: RefundStateRecord = { ...state, updatedAt: now };
      const nextPayment: PaymentRecord = { ...payment };
      let creditsToReverse = currentRefund.creditsToReverse;
      const wasReserved =
        currentRefund.status === 'processing' || currentRefund.status === 'pending';
      const shouldFinalizeSuccessful =
        status === 'successful' &&
        (currentRefund.status !== 'successful' ||
          (payment.type === 'credit_pack' && currentRefund.creditsReversed === undefined));

      if (shouldFinalizeSuccessful) {
        const amountMinor = toMinorUnits(currentRefund.amount);
        const previousRefundedMinor = state.refundedAmountCents;
        const previousReservedMinor = state.reservedAmountCents;
        const remainingReservedMinor = wasReserved
          ? Math.max(0, previousReservedMinor - amountMinor)
          : previousReservedMinor;
        const totalRefundedMinor =
          currentRefund.status === 'successful'
            ? previousRefundedMinor
            : previousRefundedMinor + amountMinor;
        if (totalRefundedMinor + remainingReservedMinor > toMinorUnits(payment.amount)) {
          throw new Error('Provider-confirmed refund exceeds the remaining refundable amount.');
        }

        nextState.refundedAmountCents = totalRefundedMinor;
        nextState.reservedAmountCents = remainingReservedMinor;
        nextPayment.refundedAmount = totalRefundedMinor / 100;
        nextPayment.status =
          totalRefundedMinor >= toMinorUnits(payment.amount) ? 'refunded' : 'partially_refunded';

        if (payment.type === 'credit_pack') {
          const pack = getCreditPack(payment.itemReferenceId);
          const cumulativeCreditTarget =
            totalRefundedMinor >= toMinorUnits(payment.amount)
              ? pack.creditQuantity
              : Math.floor(
                  (pack.creditQuantity * totalRefundedMinor) / toMinorUnits(payment.amount)
                );
          const account = accountSnap?.data();
          if (!accountSnap?.exists || !account) {
            throw new Error(`Credit account not found for workspace: ${params.workspaceId}`);
          }
          const hasCreditHold =
            wasReserved && typeof creditsToReverse === 'number' && creditsToReverse >= 0;
          if (!hasCreditHold) {
            creditsToReverse = Math.max(
              0,
              cumulativeCreditTarget -
                state.creditReversalTarget -
                (state.reservedCreditReversal || 0)
            );
            if (creditsToReverse > 0) {
              const unreservedPurchased =
                account.pools.purchased - (account.reservedRefundCredits || 0);
              if (
                account.reservedCredits > 0 ||
                account.availableBalance < creditsToReverse ||
                unreservedPurchased < creditsToReverse
              ) {
                throw new Error(
                  `Cannot finalize refund ${params.refundId}: the purchased credits are no longer available for reversal.`
                );
              }
              account.availableBalance -= creditsToReverse;
              account.reservedRefundCredits =
                (account.reservedRefundCredits || 0) + creditsToReverse;
            }
          }
          const refundCreditsHeld = account.reservedRefundCredits || 0;
          if (
            (creditsToReverse || 0) > 0 &&
            (refundCreditsHeld < (creditsToReverse || 0) ||
              account.pools.purchased - (creditsToReverse || 0) <
                refundCreditsHeld - (creditsToReverse || 0))
          ) {
            throw new Error(
              `Cannot finalize refund ${params.refundId}: reserved purchased credits are inconsistent.`
            );
          }
          if ((creditsToReverse || 0) > 0) {
            const balanceBefore = account.availableBalance + (creditsToReverse || 0);
            account.reservedRefundCredits = refundCreditsHeld - (creditsToReverse || 0);
            account.pools.purchased -= creditsToReverse || 0;
            account.lastUpdated = now;
            const txId = `tx_ref_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
            const ledgerEntry: EnhancedCreditLedgerEntry = {
              txId,
              workspaceId: params.workspaceId,
              userId: currentRefund.approvedBy || 'system_refund_worker',
              type: 'CREDIT_REFUND',
              pool: 'purchased',
              amount: -(creditsToReverse || 0),
              balanceBefore,
              balanceAfter: account.availableBalance,
              notes: `Credit-pack refund reversal for ${params.refundId}`,
              createdAt: now,
            };
            tx.set(accountRef, account);
            tx.set(
              db.doc<EnhancedCreditLedgerEntry>(
                `workspaces/${params.workspaceId}/creditAccount/root/ledger/${txId}`
              ),
              ledgerEntry
            );
          }
          nextState.reservedCreditReversal = Math.max(
            0,
            (state.reservedCreditReversal || 0) - (creditsToReverse || 0)
          );
          nextState.creditReversalTarget = cumulativeCreditTarget;
        }
      } else if (status === 'failed' && wasReserved) {
        nextState.reservedAmountCents = Math.max(
          0,
          state.reservedAmountCents - toMinorUnits(currentRefund.amount)
        );
        if (payment.type === 'credit_pack') {
          const account = accountSnap?.data();
          const creditsToRelease = currentRefund.creditsToReverse || 0;
          if (!accountSnap?.exists || !account) {
            throw new Error(`Credit account not found for workspace: ${params.workspaceId}`);
          }
          if (creditsToRelease > 0) {
            const reservedRefundCredits = account.reservedRefundCredits || 0;
            if (reservedRefundCredits < creditsToRelease) {
              throw new Error(`Refund credit reservation is inconsistent for ${params.refundId}.`);
            }
            account.reservedRefundCredits = reservedRefundCredits - creditsToRelease;
            account.availableBalance += creditsToRelease;
            account.lastUpdated = now;
            nextState.reservedCreditReversal = Math.max(
              0,
              (state.reservedCreditReversal || 0) - creditsToRelease
            );
            tx.set(accountRef, account);
          }
        }
      }

      const nextRefund: RefundRecord = {
        ...currentRefund,
        status,
        ...(creditsToReverse === undefined ? {} : { creditsToReverse }),
        ...(shouldFinalizeSuccessful && payment.type === 'credit_pack'
          ? { creditsReversed: creditsToReverse || 0 }
          : {}),
        providerRefundId: params.providerRefundId || currentRefund.providerRefundId,
        ...(status === 'successful' || status === 'failed'
          ? {
              completedAt:
                status === 'successful' && currentRefund.status !== 'successful'
                  ? now
                  : currentRefund.completedAt || now,
            }
          : {}),
      };

      tx.set(refundRef, nextRefund);
      if (status !== 'successful' || shouldFinalizeSuccessful) {
        tx.set(stateRef, nextState);
      }
      if (status === 'successful') {
        tx.set(paymentRef, nextPayment);
      }

      return {
        refund: nextRefund,
        payment: nextPayment,
      };
    });

    return result.refund;
  }

  private getRefundId(workspaceId: string, paymentId: string, idempotencyKey: string): string {
    const digest = crypto
      .createHash('sha256')
      .update(`${workspaceId}:${paymentId}:${idempotencyKey}`)
      .digest('hex')
      .slice(0, 32);
    return `rfnd_${digest}`;
  }

  private getRefundStateRef(workspaceId: string, paymentId: string) {
    const paymentKey = crypto.createHash('sha256').update(paymentId).digest('hex').slice(0, 32);
    return db.doc<RefundStateRecord>(`workspaces/${workspaceId}/refundStates/${paymentKey}`);
  }

  public async getRefund(workspaceId: string, refundId: string): Promise<RefundRecord | null> {
    const snap = await db.doc<RefundRecord>(`workspaces/${workspaceId}/refunds/${refundId}`).get();
    return snap.exists && snap.data() ? snap.data()! : null;
  }

  public async listRefunds(workspaceId: string): Promise<RefundRecord[]> {
    const snap = await db.collection<RefundRecord>(`workspaces/${workspaceId}/refunds`).get();
    return snap.docs
      .map((d) => d.data())
      .filter((d): d is RefundRecord => Boolean(d))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }
}

export const refundService = new RefundService();
