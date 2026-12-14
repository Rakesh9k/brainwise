/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Router, Request, Response } from 'express';
import { db } from '../../db/firestore';
import { billingManager } from '../../billing/billingManager';
import { subscriptionEngine } from '../../billing/subscriptionEngine';
import { creditPackService } from '../../billing/creditPackService';
import { invoiceService } from '../../billing/invoiceService';
import { refundService } from '../../billing/refundService';
import { orderRepository, type BillingOrderEntity } from '../../repositories/orderRepository';
import { auditService } from '../../services/auditService';
import { getPlan, GST_RATE } from '../../billing/pricingConfig';
import type { PaymentRecord, RefundRecord, WebhookEventRecord } from '../../billing/types';

export const billingWebhookRouter = Router();

billingWebhookRouter.post('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const signature =
      (req.headers['x-webhook-signature'] as string) ||
      (req.headers['x-cashfree-signature'] as string) ||
      '';
    const timestamp = (req.headers['x-webhook-timestamp'] as string) || '';
    const rawPayload =
      (req as any).rawBody || (typeof req.body === 'string' ? req.body : JSON.stringify(req.body));

    const provider = billingManager.getProvider();
    const isValid = provider.verifyWebhookSignature(rawPayload, signature, timestamp);

    if (!isValid) {
      await auditService.logSecurityEvent({
        action: 'WEBHOOK_SIGNATURE_VERIFICATION_FAILED',
        resource: 'billing/webhook',
        userId: 'anonymous_webhook_sender',
        details: {
          timestamp,
          hasSignature: Boolean(signature),
          ip: req.ip || req.socket.remoteAddress,
        },
      });

      res.status(401).json({
        status: 'error',
        error: { code: 'INVALID_WEBHOOK_SIGNATURE', message: 'Signature verification failed' },
      });
      return;
    }

    const payload = typeof req.body === 'object' ? req.body : JSON.parse(rawPayload);
    const eventType = payload.type || payload.event || 'PAYMENT_SUCCESS';
    const paymentStatus =
      payload.data?.payment?.payment_status ||
      payload.data?.order?.order_status ||
      payload.payment_status;

    const paymentCfId = payload.data?.payment?.cf_payment_id;
    const refundData = payload.data?.refund;
    const refundId = refundData?.refund_id === undefined ? '' : String(refundData.refund_id);
    const refundStatus =
      refundData?.refund_status === undefined ? '' : String(refundData.refund_status).toUpperCase();
    const providerEventId = req.get('x-idempotency-key');
    const orderId =
      refundData?.order_id ||
      payload.data?.order?.order_id ||
      payload.order_id ||
      payload.data?.order_id ||
      payload.orderId;

    // Deterministic, path-safe deduplication key
    const rawEventId = providerEventId
      ? `cf_event_${providerEventId}`
      : refundId
        ? `cf_refund_${refundId}_${refundStatus || eventType}`
        : paymentCfId
          ? `cf_pay_${paymentCfId}_${eventType}`
          : orderId
            ? `cf_ord_${orderId}_${eventType}`
            : payload.event_id || `evt_${Date.now()}`;

    const eventId = String(rawEventId)
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 128);
    if (!eventId || eventId === '_' || eventId.includes('..')) {
      res.status(400).json({
        status: 'error',
        error: { code: 'INVALID_EVENT_ID', message: 'Invalid webhook event identifier' },
      });
      return;
    }

    // Atomic idempotency claim in valid 2-segment collection: system_billing_webhooks/{eventId}
    const webhookDocRef = db.doc<WebhookEventRecord & { processing?: boolean }>(
      `system_billing_webhooks/${eventId}`
    );
    const now = new Date().toISOString();
    const webhookRecord: WebhookEventRecord & { processing?: boolean } = {
      webhookId: eventId,
      provider: provider.id,
      eventType,
      eventId,
      processed: false,
      processing: true,
      receivedAt: now,
    };

    const claimOutcome = await db.runTransaction(async (tx) => {
      const existingSnap = await tx.get(webhookDocRef);
      const existingData = existingSnap.data();
      if (existingSnap.exists && existingData?.processed) {
        return 'ALREADY_PROCESSED' as const;
      }
      if (existingSnap.exists && existingData?.processing) {
        const receivedMs = Date.parse(existingData.receivedAt || '');
        if (Number.isFinite(receivedMs) && Date.now() - receivedMs < 60_000) {
          return 'IN_PROGRESS' as const;
        }
      }
      tx.set(webhookDocRef, webhookRecord);
      return 'CLAIMED' as const;
    });

    if (claimOutcome === 'ALREADY_PROCESSED' || claimOutcome === 'IN_PROGRESS') {
      console.info(
        `[BILLING_WEBHOOK] Duplicate/concurrent webhook event ignored (${claimOutcome}): ${eventId}`
      );
      res.status(200).json({
        status: 'ok',
        message:
          claimOutcome === 'ALREADY_PROCESSED'
            ? 'Event already processed'
            : 'Event processing in progress',
      });
      return;
    }

    // Resolve workspace and persistent order
    let workspaceId =
      payload.data?.order?.order_tags?.workspaceId ||
      payload.metadata?.workspaceId ||
      payload.workspaceId;

    let existingOrder: BillingOrderEntity | null = null;
    if (orderId) {
      if (workspaceId) {
        existingOrder = await orderRepository.findById(workspaceId, orderId);
      }
      if (!existingOrder) {
        existingOrder = await orderRepository.findByOrderId(orderId);
        if (existingOrder) {
          if (workspaceId && existingOrder.workspaceId !== workspaceId) {
            await webhookDocRef.set({ ...webhookRecord, processing: false, processed: false });
            res.status(403).json({
              status: 'error',
              error: {
                code: 'ORDER_WORKSPACE_MISMATCH',
                message: 'Order does not belong to target workspace',
              },
            });
            return;
          }
          workspaceId = existingOrder.workspaceId;
        }
      }
    }

    // -------------------------------------------------------------------------
    // 1. PAYMENT SUCCESS / ORDER PAID
    // -------------------------------------------------------------------------
    if (
      eventType === 'PAYMENT_SUCCESS_WEBHOOK' ||
      eventType === 'ORDER_PAID' ||
      eventType === 'PAYMENT_SUCCESS'
    ) {
      if (!workspaceId || !orderId || !existingOrder) {
        await webhookDocRef.set({ ...webhookRecord, processing: false, processed: false });
        res.status(400).json({
          status: 'error',
          error: {
            code: 'UNKNOWN_OR_UNOWNED_ORDER',
            message: 'Webhook must reference a persisted order owned by a workspace',
          },
        });
        return;
      }
      const normalizedStatus = String(paymentStatus || 'SUCCESS').toUpperCase();
      if (normalizedStatus !== 'SUCCESS' && normalizedStatus !== 'PAID') {
        await webhookDocRef.set({ ...webhookRecord, processing: false, processed: false });
        res.status(400).json({
          status: 'error',
          error: {
            code: 'INVALID_PAYMENT_STATUS',
            message: 'Webhook payment status is not successful',
          },
        });
        return;
      }
      if (workspaceId && orderId) {
        // Amount & currency verification against persisted order
        const webhookAmount =
          payload.data?.order?.order_amount ?? payload.data?.payment?.payment_amount;
        const webhookCurrency =
          payload.data?.order?.order_currency ?? payload.data?.payment?.payment_currency;
        if (existingOrder && webhookAmount !== undefined) {
          const parsedAmt = Number(webhookAmount);
          if (!Number.isFinite(parsedAmt) || Math.abs(parsedAmt - existingOrder.amount) > 0.05) {
            await auditService.logSecurityEvent({
              action: 'WEBHOOK_AMOUNT_MISMATCH',
              resource: 'billing/webhook',
              userId: existingOrder.userId || 'system_cashfree_webhook',
              details: { orderId, expected: existingOrder.amount, received: webhookAmount },
            });
            await webhookDocRef.set({ ...webhookRecord, processing: false, processed: false });
            res.status(400).json({
              status: 'error',
              error: {
                code: 'PAYMENT_AMOUNT_MISMATCH',
                message: 'Webhook order amount does not match persisted order',
              },
            });
            return;
          }
          if (webhookCurrency && String(webhookCurrency).toUpperCase() !== existingOrder.currency) {
            await webhookDocRef.set({ ...webhookRecord, processing: false, processed: false });
            res.status(400).json({
              status: 'error',
              error: {
                code: 'PAYMENT_CURRENCY_MISMATCH',
                message: 'Webhook currency does not match persisted order',
              },
            });
            return;
          }
        }

        // Authoritative server re-check: a valid webhook is not sufficient by itself.
        const verifiedPayment = await provider.verifyPayment(orderId);
        if (!verifiedPayment.isPaid || verifiedPayment.paymentStatus !== 'successful') {
          await webhookDocRef.set({ ...webhookRecord, processing: false, processed: false });
          res.status(409).json({
            status: 'error',
            error: {
              code: 'PAYMENT_NOT_CONFIRMED',
              message: 'Cashfree order status could not be confirmed as paid',
            },
          });
          return;
        }
        if (
          !Number.isFinite(verifiedPayment.amountPaid) ||
          Math.round(verifiedPayment.amountPaid * 100) !== Math.round(existingOrder.amount * 100)
        ) {
          await auditService.logSecurityEvent({
            action: 'PROVIDER_PAYMENT_AMOUNT_MISMATCH',
            resource: 'billing/webhook',
            userId: existingOrder.userId || 'system_cashfree_webhook',
            details: {
              orderId,
              expected: existingOrder.amount,
              received: verifiedPayment.amountPaid,
            },
          });
          await webhookDocRef.set({ ...webhookRecord, processing: false, processed: false });
          res.status(400).json({
            status: 'error',
            error: {
              code: 'PROVIDER_PAYMENT_AMOUNT_MISMATCH',
              message: 'Provider-confirmed amount does not match the persisted order',
            },
          });
          return;
        }
        if (verifiedPayment.currency.toUpperCase() !== existingOrder.currency.toUpperCase()) {
          await auditService.logSecurityEvent({
            action: 'PROVIDER_PAYMENT_CURRENCY_MISMATCH',
            resource: 'billing/webhook',
            userId: existingOrder.userId || 'system_cashfree_webhook',
            details: {
              orderId,
              expected: existingOrder.currency,
              received: verifiedPayment.currency,
            },
          });
          await webhookDocRef.set({ ...webhookRecord, processing: false, processed: false });
          res.status(400).json({
            status: 'error',
            error: {
              code: 'PROVIDER_PAYMENT_CURRENCY_MISMATCH',
              message: 'Provider-confirmed currency does not match the persisted order',
            },
          });
          return;
        }

        // Double-spending & duplicate entitlement protection: check if order already fulfilled
        if (existingOrder && existingOrder.status === 'PAID') {
          console.info(
            `[BILLING_WEBHOOK] Order ${orderId} already marked PAID. Skipping duplicate credit/plan allocation.`
          );
          webhookRecord.processed = true;
          webhookRecord.processing = false;
          webhookRecord.processedAt = now;
          await webhookDocRef.set(webhookRecord);
          res.status(200).json({ status: 'ok', message: 'Order already fulfilled' });
          return;
        }

        const cfPaymentReference = String(paymentCfId || existingOrder?.cfOrderId || orderId);
        const paymentMethod =
          typeof payload.data?.payment?.payment_method === 'object'
            ? Object.keys(payload.data.payment.payment_method)[0]?.toUpperCase() || 'UPI'
            : payload.data?.payment?.payment_method || 'UPI';

        if (orderId.startsWith('order_pack_')) {
          await creditPackService.completePackPurchase({ workspaceId, orderId });
        } else if (orderId.startsWith('order_sub_')) {
          const planId =
            existingOrder?.itemReferenceId ||
            payload.data?.order?.order_tags?.planId ||
            payload.metadata?.planId ||
            payload.planId ||
            'professional';

          const billingCycle =
            existingOrder?.billingCycle ||
            payload.data?.order?.order_tags?.billingCycle ||
            payload.metadata?.billingCycle ||
            payload.billingCycle ||
            'monthly';

          const currency = existingOrder?.currency || payload.data?.order?.order_currency || 'INR';

          const existingPaymentsSnap = await db
            .collection<PaymentRecord>(`workspaces/${workspaceId}/payments`)
            .where('orderId', '==', orderId)
            .limit(1)
            .get();
          const existingPaymentDoc = !existingPaymentsSnap.empty
            ? existingPaymentsSnap.docs[0]?.data()
            : undefined;
          const paymentId =
            existingPaymentDoc?.paymentId ||
            `pay_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

          // Activate subscription
          await subscriptionEngine.activateSubscription({
            workspaceId,
            planId,
            billingCycle,
            currency,
            providerSubscriptionId: orderId,
            paymentMethod,
            paymentId,
          });

          // Generate invoice for subscription
          const plan = getPlan(planId);
          const pricing = (plan.pricing as any)[currency] || plan.pricing.INR;
          const baseAmount = billingCycle === 'annual' ? pricing.annualTotal : pricing.monthly;
          const taxAmount = Number((baseAmount * GST_RATE).toFixed(2));
          const totalAmount = Number((baseAmount + taxAmount).toFixed(2));

          const payment: PaymentRecord = {
            paymentId,
            orderId,
            workspaceId,
            amount: totalAmount,
            currency,
            baseAmount,
            taxAmount,
            taxRate: GST_RATE,
            status: 'successful',
            type: 'subscription',
            itemReferenceId: planId,
            providerName: 'cashfree',
            providerReference: cfPaymentReference,
            paymentMethod,
            customerEmail:
              existingOrder?.customerEmail ||
              payload.data?.customer_details?.customer_email ||
              'founder@workspace.com',
            customerPhone:
              existingOrder?.customerPhone || payload.data?.customer_details?.customer_phone,
            customerGstin: existingOrder?.customerGstin,
            createdAt: now,
            completedAt: now,
          };

          await db
            .doc<PaymentRecord>(`workspaces/${workspaceId}/payments/${paymentId}`)
            .set(payment);

          await invoiceService.generateInvoice({
            payment,
            customerName:
              existingOrder?.customerName ||
              payload.data?.customer_details?.customer_name ||
              'Valued Founder',
          });

          // Update order to PAID
          if (existingOrder) {
            await orderRepository.update(workspaceId, orderId, {
              status: 'PAID',
              paidAt: now,
              providerPaymentId: cfPaymentReference,
              paymentMethod,
            });
          }
        }

        await auditService.log({
          workspaceId,
          actorUserId: existingOrder?.userId || 'system_cashfree_webhook',
          action: 'BILLING_PAYMENT_CONFIRMED',
          resourceType: 'order',
          resourceId: orderId,
          metadata: {
            eventType,
            cfPaymentId: paymentCfId,
            provider: 'cashfree',
          },
        });
      }
    }
    // -------------------------------------------------------------------------
    // 2. PAYMENT FAILED
    // -------------------------------------------------------------------------
    else if (eventType === 'PAYMENT_FAILED_WEBHOOK' || eventType === 'PAYMENT_FAILED') {
      const failReason =
        payload.data?.payment?.payment_message ||
        payload.data?.error_details?.error_description ||
        'Transaction declined by bank or gateway';

      if (workspaceId && orderId) {
        if (existingOrder && existingOrder.status !== 'PAID') {
          await orderRepository.update(workspaceId, orderId, {
            status: 'FAILED',
            failureReason: failReason,
          });
        }

        // Update payment record if exists
        const paymentsSnap = await db
          .collection<PaymentRecord>(`workspaces/${workspaceId}/payments`)
          .where('orderId', '==', orderId)
          .limit(1)
          .get();

        if (!paymentsSnap.empty) {
          const doc = paymentsSnap.docs[0];
          if (doc) {
            const p = doc.data();
            if (p) {
              p.status = 'failed';
              await db
                .doc<PaymentRecord>(`workspaces/${workspaceId}/payments/${p.paymentId}`)
                .set(p);
            }
          }
        }

        await auditService.log({
          workspaceId,
          actorUserId: existingOrder?.userId || 'system_cashfree_webhook',
          action: 'BILLING_PAYMENT_FAILED',
          resourceType: 'order',
          resourceId: orderId,
          metadata: { reason: failReason, cfPaymentId: paymentCfId },
        });
      }
    }
    // -------------------------------------------------------------------------
    // 3. USER DROPPED / CANCELLED
    // -------------------------------------------------------------------------
    else if (eventType === 'PAYMENT_USER_DROPPED_WEBHOOK' || eventType === 'PAYMENT_CANCELLED') {
      if (workspaceId && orderId && existingOrder && existingOrder.status !== 'PAID') {
        await orderRepository.update(workspaceId, orderId, {
          status: 'CANCELLED',
          failureReason: 'Customer dropped or cancelled payment window',
        });
      }
    }
    // -------------------------------------------------------------------------
    // 4. SUBSCRIPTION RENEWAL & CANCELLATION
    // -------------------------------------------------------------------------
    else if (eventType === 'SUBSCRIPTION_RENEWAL') {
      if (workspaceId) {
        await subscriptionEngine.renewSubscription(workspaceId);
      }
    } else if (eventType === 'SUBSCRIPTION_CANCELLED') {
      if (workspaceId) {
        await subscriptionEngine.cancelSubscription({ workspaceId, immediately: true });
      }
    } else if (eventType === 'REFUND_STATUS_WEBHOOK' || eventType === 'PAYMENT_REFUND') {
      if (!workspaceId || !orderId || !existingOrder || !refundData || !refundId) {
        await webhookDocRef.set({ ...webhookRecord, processing: false, processed: false });
        res.status(400).json({
          status: 'error',
          error: {
            code: 'INVALID_REFUND_WEBHOOK',
            message: 'Refund webhook must identify a persisted order and refund',
          },
        });
        return;
      }

      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(refundId)) {
        await webhookDocRef.set({ ...webhookRecord, processing: false, processed: false });
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_REFUND_ID', message: 'Refund identifier is invalid' },
        });
        return;
      }

      const expectedRefund = await refundService.getRefund(workspaceId, refundId);
      if (!expectedRefund) {
        await auditService.logSecurityEvent({
          action: 'UNMATCHED_REFUND_WEBHOOK',
          resource: 'billing/refund-webhook',
          userId: existingOrder.userId || 'system_cashfree_webhook',
          details: { orderId, refundId, refundStatus },
        });
      } else {
        const paymentSnap = await db
          .doc<PaymentRecord>(`workspaces/${workspaceId}/payments/${expectedRefund.paymentId}`)
          .get();
        const payment = paymentSnap.data();
        const receivedAmount = Number(refundData.refund_amount);
        const receivedCurrency = String(
          refundData.refund_currency || refundData.currency || ''
        ).toUpperCase();
        const normalizedStatus = refundStatus.toUpperCase();

        if (
          !paymentSnap.exists ||
          !payment ||
          payment.workspaceId !== workspaceId ||
          payment.orderId !== orderId ||
          expectedRefund.paymentId !== payment.paymentId ||
          expectedRefund.workspaceId !== workspaceId ||
          Math.round(receivedAmount * 100) !== Math.round(expectedRefund.amount * 100) ||
          receivedCurrency !== expectedRefund.currency ||
          !['SUCCESS', 'PENDING', 'ONHOLD', 'FAILED', 'CANCELLED'].includes(normalizedStatus)
        ) {
          await auditService.logSecurityEvent({
            action: 'REFUND_WEBHOOK_MISMATCH',
            resource: 'billing/refund-webhook',
            userId: existingOrder.userId || 'system_cashfree_webhook',
            details: {
              orderId,
              refundId,
              expectedAmount: expectedRefund.amount,
              receivedAmount: refundData.refund_amount,
              expectedCurrency: expectedRefund.currency,
              receivedCurrency,
              refundStatus,
            },
          });
          await webhookDocRef.set({ ...webhookRecord, processing: false, processed: false });
          res.status(400).json({
            status: 'error',
            error: {
              code: 'REFUND_WEBHOOK_MISMATCH',
              message: 'Refund details do not match the persisted refund request',
            },
          });
          return;
        }

        const updatedRefund: RefundRecord = await refundService.applyProviderRefundStatus({
          workspaceId,
          refundId,
          status: normalizedStatus,
          providerRefundId:
            refundData.cf_refund_id === undefined ? undefined : String(refundData.cf_refund_id),
        });
        if (updatedRefund.status === 'successful') {
          if (
            Math.round(((payment.refundedAmount || 0) + expectedRefund.amount) * 100) >=
            Math.round(payment.amount * 100)
          ) {
            await orderRepository.update(workspaceId, orderId, { status: 'REFUNDED' });
          }
          await auditService.log({
            workspaceId,
            actorUserId: existingOrder.userId || 'system_cashfree_webhook',
            action: 'BILLING_PAYMENT_REFUNDED',
            resourceType: 'order',
            resourceId: orderId,
            metadata: { eventType, refundId, refundStatus: normalizedStatus },
          });
        }
      }
    }

    webhookRecord.processed = true;
    webhookRecord.processing = false;
    webhookRecord.processedAt = new Date().toISOString();
    await webhookDocRef.set(webhookRecord);

    res.status(200).json({ status: 'ok', processed: true, eventId });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error('[BILLING_WEBHOOK_ERROR]', err);
    res.status(500).json({ status: 'error', error: { message: errorMsg } });
  }
});
