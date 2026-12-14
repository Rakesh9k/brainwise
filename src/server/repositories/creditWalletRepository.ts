/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { db } from '../db/firestore';
import { creditEngine } from '../billing/creditEngine';
import type { MultiPoolCreditAccount, EnhancedCreditLedgerEntry } from '../billing/types';
import type {
  CreditWalletEntity,
  CreditReservationEntity,
  CreditTransactionEntity,
} from '../types/api';

function mapAccountToWallet(account: MultiPoolCreditAccount): CreditWalletEntity {
  const renewal = new Date();
  renewal.setDate(renewal.getDate() + 30);
  const quota = (account.pools?.subscription || 0) + (account.pools?.welcome || 0);
  return {
    workspaceId: account.workspaceId,
    balance: account.availableBalance + account.reservedCredits,
    reserved: account.reservedCredits,
    monthlyQuota: quota > 0 ? quota : account.lifetimeGranted,
    quotaRenewalDate: renewal.toISOString(),
    lifetimeGranted: account.lifetimeGranted,
    lifetimeConsumed: account.lifetimeConsumed,
    updatedAt: account.lastUpdated,
  };
}

function mapLedgerToTransaction(entry: EnhancedCreditLedgerEntry): CreditTransactionEntity {
  const typeMap: Record<string, CreditTransactionEntity['type']> = {
    WELCOME_GRANT: 'GRANT',
    SUBSCRIPTION_GRANT: 'GRANT',
    PACK_PURCHASE: 'GRANT',
    PROMO_GRANT: 'GRANT',
    ADJUSTMENT_GRANT: 'ADMIN_ADJUST',
    CREDIT_SETTLEMENT: 'SETTLEMENT',
    CREDIT_RELEASE: 'REFUND',
    EXPIRATION: 'SETTLEMENT',
    REFUND_DEDUCTION: 'REFUND',
  };
  return {
    txId: entry.txId,
    workspaceId: entry.workspaceId,
    userId: entry.userId,
    type: typeMap[entry.type] || 'ADMIN_ADJUST',
    amount: entry.amount,
    balanceBefore: entry.balanceBefore,
    balanceAfter: entry.balanceAfter,
    featureId: entry.featureId || 'SYSTEM',
    notes: entry.notes || '',
    createdAt: entry.createdAt,
  };
}

/**
 * Unified Credit Wallet Repository Adapter
 * Delegates all operations to `creditEngine` (`workspaces/{workspaceId}/creditAccount/root`)
 * so billing, subscriptions, credit packs, refunds, and AI deductions share a single source of truth.
 */
export class CreditWalletRepository {
  public async getWallet(workspaceId: string): Promise<CreditWalletEntity | null> {
    const snap = await db
      .doc<MultiPoolCreditAccount>(`workspaces/${workspaceId}/creditAccount/root`)
      .get();
    if (snap.exists && snap.data()) {
      return mapAccountToWallet(snap.data()!);
    }
    return null;
  }

  public async initializeWallet(
    workspaceId: string,
    initialQuota = 150
  ): Promise<CreditWalletEntity> {
    const existing = await this.getWallet(workspaceId);
    if (existing) return existing;
    const account = await creditEngine.initializeAccount(workspaceId, initialQuota);
    return mapAccountToWallet(account);
  }

  /**
   * Phase 1: Hold Credits (Atomic Reservation Lock via unified creditEngine)
   */
  public async holdCredits(params: {
    workspaceId: string;
    userId: string;
    featureId: string;
    amount: number;
    idempotencyKey: string;
  }): Promise<CreditReservationEntity> {
    const res = await creditEngine.holdCredits({
      workspaceId: params.workspaceId,
      userId: params.userId,
      featureId: params.featureId,
      amount: params.amount,
      idempotencyKey: params.idempotencyKey,
    });
    return {
      reservationId: res.reservationId,
      workspaceId: res.workspaceId,
      userId: res.userId || params.userId,
      featureId: res.featureId,
      amount: res.amount,
      idempotencyKey: res.idempotencyKey || params.idempotencyKey,
      status:
        res.status === 'PENDING' ? 'HOLD' : res.status === 'COMMITTED' ? 'COMMITTED' : 'RELEASED',
      expiresAt: new Date(Date.now() + 120 * 1000).toISOString(),
      createdAt: res.createdAt,
    };
  }

  /**
   * Phase 2A: Commit Credits (Permanent Settlement via unified creditEngine)
   */
  public async commitCredits(params: {
    workspaceId: string;
    reservationId: string;
    featureId: string;
    notes?: string;
  }): Promise<{ transaction: CreditTransactionEntity; remainingBalance: number }> {
    const result = await creditEngine.commitCredits({
      workspaceId: params.workspaceId,
      reservationId: params.reservationId,
      featureId: params.featureId,
      notes: params.notes,
    });
    return {
      transaction: mapLedgerToTransaction(result.transaction),
      remainingBalance: result.remainingBalance,
    };
  }

  /**
   * Phase 2B: Refund / Release Credits (Rollback Lock via unified creditEngine)
   */
  public async refundCredits(params: {
    workspaceId: string;
    reservationId: string;
    reason: string;
  }): Promise<{ releasedAmount: number; availableBalance: number }> {
    const resSnap = await db
      .doc<{ amount?: number; status?: string }>(
        `workspaces/${params.workspaceId}/creditAccount/root/reservations/${params.reservationId}`
      )
      .get();
    const resData = resSnap.data();
    const wasPending = resSnap.exists && resData?.status === 'PENDING';
    const releaseAmount = wasPending ? Number(resData?.amount || 0) : 0;

    const result = await creditEngine.releaseCredits({
      workspaceId: params.workspaceId,
      reservationId: params.reservationId,
      reason: params.reason,
    });
    return {
      releasedAmount: releaseAmount,
      availableBalance: result.availableBalance,
    };
  }

  public async listTransactions(
    workspaceId: string,
    limit = 50
  ): Promise<CreditTransactionEntity[]> {
    const entries = await creditEngine.getLedger(workspaceId, limit);
    return entries.map(mapLedgerToTransaction);
  }
}

export const creditWalletRepository = new CreditWalletRepository();
