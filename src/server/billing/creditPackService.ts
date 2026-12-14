/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { db } from '../db/firestore';
import type { InvoiceRecord, PaymentRecord } from './types';
import { getCreditPack, GST_RATE } from './pricingConfig';
import { billingManager } from './billingManager';
import { creditEngine } from './creditEngine';
import { invoiceService } from './invoiceService';
import { orderRepository, type BillingOrderEntity } from '../repositories/orderRepository';

export class CreditPackService {
  public async createPackOrder(params: {
    workspaceId: string;
    packId: string;
    customerEmail: string;
    customerName: string;
    customerPhone?: string;
    customerGstin?: string;
    returnUrl: string;
  }): Promise<{
    paymentSessionId: string;
    checkoutUrl: string;
    orderId: string;
    paymentId: string;
    totalAmount: number;
    environment?: string;
  }> {
    const {
      workspaceId,
      packId,
      customerEmail,
      customerName,
      customerPhone,
      customerGstin,
      returnUrl,
    } = params;

    const pack = getCreditPack(packId);
    const baseAmount = pack.price;
    const taxAmount = Number((baseAmount * GST_RATE).toFixed(2));
    const totalAmount = Number((baseAmount + taxAmount).toFixed(2));

    const orderId = `order_pack_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const paymentId = `pay_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    const provider = billingManager.getProvider();
    const session = await provider.createCheckoutSession({
      orderId,
      orderAmount: totalAmount,
      orderCurrency: pack.currency,
      customerEmail,
      customerPhone,
      customerName,
      returnUrl,
      metadata: {
        workspaceId,
        packId,
        creditQuantity: pack.creditQuantity,
      },
    });

    const now = new Date().toISOString();
    const paymentRecord: PaymentRecord = {
      paymentId,
      orderId,
      workspaceId,
      amount: totalAmount,
      currency: pack.currency,
      baseAmount,
      taxAmount,
      taxRate: GST_RATE,
      status: 'created',
      type: 'credit_pack',
      itemReferenceId: packId,
      providerName: 'cashfree',
      customerEmail,
      customerPhone,
      customerGstin,
      createdAt: now,
    };

    await db
      .doc<PaymentRecord>(`workspaces/${workspaceId}/payments/${paymentId}`)
      .set(paymentRecord);

    const orderEntity: BillingOrderEntity = {
      orderId,
      cfOrderId: (session as any).cfOrderId,
      workspaceId,
      type: 'credit_pack',
      itemReferenceId: packId,
      amount: totalAmount,
      baseAmount,
      taxAmount,
      currency: pack.currency,
      status: 'CREATED',
      paymentSessionId: session.paymentSessionId,
      checkoutUrl: session.checkoutUrl,
      customerEmail,
      customerName,
      customerPhone,
      customerGstin,
      metadata: {
        packId,
        creditQuantity: pack.creditQuantity,
        paymentId,
      },
      createdAt: now,
      updatedAt: now,
    };
    await orderRepository.create(orderEntity);

    return {
      paymentSessionId: session.paymentSessionId,
      checkoutUrl: session.checkoutUrl,
      orderId,
      paymentId,
      totalAmount,
      environment: (provider as { environment?: string }).environment || 'sandbox',
    };
  }

  public async completePackPurchase(params: {
    workspaceId: string;
    orderId: string;
    customerBillingAddress?: string;
  }): Promise<{
    success: boolean;
    creditsGranted: number;
    availableBalance: number;
    invoice: InvoiceRecord;
    payment: PaymentRecord;
  }> {
    const { workspaceId, orderId, customerBillingAddress } = params;

    // Find payment record by orderId
    const paymentsSnap = await db
      .collection<PaymentRecord>(`workspaces/${workspaceId}/payments`)
      .where('orderId', '==', orderId)
      .limit(1)
      .get();

    if (paymentsSnap.empty) {
      throw new Error(`Order payment record not found: ${orderId}`);
    }

    const paymentDoc = paymentsSnap.docs[0];
    const payment = paymentDoc?.data();

    if (!payment) {
      throw new Error(`Payment data not found for order: ${orderId}`);
    }

    if (payment.status === 'successful') {
      // Idempotent return
      const account = await creditEngine.getAccount(workspaceId);
      const invoices = await invoiceService.listInvoices(workspaceId);
      const invoice = invoices.find((inv) => inv.paymentId === payment.paymentId)!;
      return {
        success: true,
        creditsGranted: 0,
        availableBalance: account.availableBalance,
        invoice,
        payment,
      };
    }

    const provider = billingManager.getProvider(payment.providerName);
    const verification = await provider.verifyPayment(orderId);

    if (!verification.isPaid || verification.paymentStatus !== 'successful') {
      payment.status = 'failed';
      await db
        .doc<PaymentRecord>(`workspaces/${workspaceId}/payments/${payment.paymentId}`)
        .set(payment);
      throw new Error(`Payment verification failed for order ${orderId}`);
    }

    if (
      !Number.isFinite(verification.amountPaid) ||
      Math.round(verification.amountPaid * 100) !== Math.round(payment.amount * 100)
    ) {
      throw new Error('PAYMENT_AMOUNT_MISMATCH: verified amount does not match persisted payment');
    }

    if (verification.currency.toUpperCase() !== payment.currency.toUpperCase()) {
      throw new Error(
        'PAYMENT_CURRENCY_MISMATCH: verified currency does not match persisted payment'
      );
    }

    const pack = getCreditPack(payment.itemReferenceId);
    const now = new Date().toISOString();
    const paymentRef = db.doc<PaymentRecord>(
      `workspaces/${workspaceId}/payments/${payment.paymentId}`
    );

    // Atomically claim fulfillment inside a Firestore transaction so concurrent webhook + /verify calls cannot double-grant
    const claim = await db.runTransaction(async (tx) => {
      const freshSnap = await tx.get(paymentRef);
      const current = freshSnap.exists && freshSnap.data() ? freshSnap.data()! : payment;
      if (current.status === 'successful') {
        return { alreadyFulfilled: true, claimedPayment: current };
      }
      const nextPayment: PaymentRecord = {
        ...current,
        status: 'successful',
        providerReference: verification.providerReference,
        paymentMethod: verification.paymentMethod,
        completedAt: now,
      };
      tx.set(paymentRef, nextPayment);
      return { alreadyFulfilled: false, claimedPayment: nextPayment };
    });

    if (claim.alreadyFulfilled) {
      const account = await creditEngine.getAccount(workspaceId);
      const invoices = await invoiceService.listInvoices(workspaceId);
      const invoice = invoices.find((inv) => inv.paymentId === payment.paymentId)!;
      return {
        success: true,
        creditsGranted: 0,
        availableBalance: account.availableBalance,
        invoice,
        payment: claim.claimedPayment,
      };
    }

    const claimedPayment = claim.claimedPayment;

    await orderRepository
      .update(workspaceId, orderId, {
        status: 'PAID',
        paidAt: now,
        providerPaymentId: verification.providerReference,
        paymentMethod: verification.paymentMethod,
      })
      .catch(() => {});

    // Grant purchased credits (permanent rollover, never expires)
    const updatedAccount = await creditEngine.grantCredits({
      workspaceId,
      pool: 'purchased',
      amount: pack.creditQuantity,
      transactionType: 'PURCHASED_GRANT',
      paymentId: claimedPayment.paymentId,
      notes: `Credit pack purchase: ${pack.name} (+${pack.creditQuantity} credits)`,
    });

    // Generate GST Tax Invoice
    const invoice = await invoiceService.generateInvoice({
      payment: claimedPayment,
      customerName: claimedPayment.customerEmail.split('@')[0],
      customerBillingAddress,
      customerGstin: claimedPayment.customerGstin,
    });

    return {
      success: true,
      creditsGranted: pack.creditQuantity,
      availableBalance: updatedAccount.availableBalance,
      invoice,
      payment: claimedPayment,
    };
  }
}

export const creditPackService = new CreditPackService();
