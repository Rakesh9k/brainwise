/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Router, Request, Response } from 'express';
import { db } from '../../db/firestore';
import { serverConfig } from '../../config/index';
import { authenticateToken } from '../../middleware/auth';
import { requireWorkspaceMember, requireWorkspaceRole } from '../../middleware/workspace';
import {
  getAllPlans,
  getAllCreditPacks,
  getPlan,
  GST_RATE,
  calculatePlanAmount,
} from '../../billing/pricingConfig';
import { subscriptionEngine } from '../../billing/subscriptionEngine';
import { creditEngine } from '../../billing/creditEngine';
import { creditPackService } from '../../billing/creditPackService';
import { invoiceService } from '../../billing/invoiceService';
import { refundService } from '../../billing/refundService';
import { entitlementEngine } from '../../billing/entitlementEngine';
import { billingManager } from '../../billing/billingManager';
import { orderRepository, type BillingOrderEntity } from '../../repositories/orderRepository';
import type { PaymentRecord } from '../../billing/types';

export const billingCatalogRouter = Router();
billingCatalogRouter.get('/plans', (_req: Request, res: Response) => {
  res.json({
    status: 'success',
    data: { plans: getAllPlans() },
  });
});

billingCatalogRouter.get('/credit-packs', (_req: Request, res: Response) => {
  res.json({
    status: 'success',
    data: { packs: getAllCreditPacks() },
  });
});

export const billingRouter = Router({ mergeParams: true });
export const billingRoutes = billingRouter;

// -------------------------------------------------------------
// 1. PUBLIC CATALOG ENDPOINTS
// -------------------------------------------------------------
billingRouter.use(billingCatalogRouter);

// -------------------------------------------------------------
// 2. WORKSPACE CHECKOUT & PAYMENT VERIFICATION (AUTHENTICATED + WORKSPACE SCOPED)
// -------------------------------------------------------------
billingRouter.use(authenticateToken);
billingRouter.use(requireWorkspaceMember);

function resolveSafeReturnUrl(rawReturnUrl: unknown): string {
  const appBaseUrl = process.env.VITE_APP_URL || 'http://localhost:5173';
  const defaultReturnUrl = `${appBaseUrl}/settings?tab=subscription-billing`;
  if (typeof rawReturnUrl !== 'string' || !rawReturnUrl.trim()) {
    return defaultReturnUrl;
  }

  const allowedOrigins = new Set<string>(serverConfig.corsOrigins);
  try {
    allowedOrigins.add(new URL(appBaseUrl).origin);
  } catch {
    // Ignore malformed VITE_APP_URL fallback
  }

  try {
    const parsed = new URL(rawReturnUrl.trim());
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      allowedOrigins.has(parsed.origin)
    ) {
      return parsed.toString();
    }
  } catch {
    // Fall back to defaultReturnUrl on malformed URLs
  }
  return defaultReturnUrl;
}

billingRouter.post(
  '/checkout',
  requireWorkspaceRole(['owner', 'admin']),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.workspace!.workspaceId;
      const {
        type,
        planId,
        billingCycle = 'monthly',
        packId,
        currency = 'INR',
        customerEmail = 'founder@workspace.com',
        customerName = 'Founder',
        customerPhone,
        customerGstin,
        returnUrl: rawReturnUrl,
      } = req.body;
      const returnUrl = resolveSafeReturnUrl(rawReturnUrl);

      if (!workspaceId) {
        res.status(400).json({ status: 'error', error: { message: 'Workspace ID required' } });
        return;
      }

      if (type === 'credit_pack') {
        if (!packId) {
          res.status(400).json({
            status: 'error',
            error: { message: 'packId required for credit_pack checkout' },
          });
          return;
        }
        const session = await creditPackService.createPackOrder({
          workspaceId,
          packId,
          customerEmail,
          customerName,
          customerPhone,
          customerGstin,
          returnUrl,
        });
        res.status(200).json({ status: 'success', data: session });
        return;
      }

      // Default: Subscription checkout
      const requestedPlanId =
        typeof planId === 'string' && planId.trim() ? planId.trim().toLowerCase() : 'professional';
      if (requestedPlanId === 'free') {
        res.status(400).json({
          status: 'error',
          error: {
            code: 'INVALID_PLAN_FOR_CHECKOUT',
            message: 'Free plan does not require payment checkout.',
          },
        });
        return;
      }
      if (billingCycle !== 'monthly' && billingCycle !== 'annual') {
        res.status(400).json({
          status: 'error',
          error: {
            code: 'INVALID_BILLING_CYCLE',
            message: 'billingCycle must be monthly or annual.',
          },
        });
        return;
      }
      if (currency !== 'INR' && currency !== 'USD') {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_CURRENCY', message: 'currency must be INR or USD.' },
        });
        return;
      }

      let plan;
      try {
        plan = getPlan(requestedPlanId);
      } catch {
        res.status(400).json({
          status: 'error',
          error: { code: 'PLAN_NOT_FOUND', message: `Unknown planId: ${requestedPlanId}` },
        });
        return;
      }
      const { totalAmount } = calculatePlanAmount(plan.planId, billingCycle, currency);
      const taxAmount = Number((totalAmount * GST_RATE).toFixed(2));
      const grandTotal = Number((totalAmount + taxAmount).toFixed(2));

      const orderId = `order_sub_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const paymentId = `pay_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

      const provider = billingManager.getProvider();
      const session = await provider.createCheckoutSession({
        orderId,
        orderAmount: grandTotal,
        orderCurrency: currency,
        customerEmail,
        customerPhone,
        customerName,
        returnUrl,
        metadata: {
          workspaceId,
          planId: plan.planId,
          billingCycle,
        },
      });

      const now = new Date().toISOString();
      const paymentRecord: PaymentRecord = {
        paymentId,
        orderId,
        workspaceId,
        amount: grandTotal,
        currency,
        baseAmount: totalAmount,
        taxAmount,
        taxRate: GST_RATE,
        status: 'created',
        type: 'subscription',
        itemReferenceId: plan.planId,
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
        userId: (req as any).user?.uid,
        type: 'subscription',
        itemReferenceId: plan.planId,
        billingCycle,
        amount: grandTotal,
        baseAmount: totalAmount,
        taxAmount,
        currency,
        status: 'CREATED',
        paymentSessionId: session.paymentSessionId,
        checkoutUrl: session.checkoutUrl,
        customerEmail,
        customerName,
        customerPhone,
        customerGstin,
        metadata: {
          planId: plan.planId,
          billingCycle,
          paymentId,
        },
        createdAt: now,
        updatedAt: now,
      };
      await orderRepository.create(orderEntity);

      res.status(200).json({
        status: 'success',
        data: {
          paymentSessionId: session.paymentSessionId,
          checkoutUrl: session.checkoutUrl,
          orderId,
          paymentId,
          totalAmount: grandTotal,
          environment: (provider as { environment?: string }).environment || 'sandbox',
        },
      });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ status: 'error', error: { message: errorMsg } });
    }
  }
);

billingRouter.post(
  '/verify',
  requireWorkspaceRole(['owner', 'admin']),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.workspace!.workspaceId;
      const { orderId, customerBillingAddress } = req.body;

      if (!workspaceId || !orderId) {
        res
          .status(400)
          .json({ status: 'error', error: { message: 'workspaceId and orderId required' } });
        return;
      }

      // Find payment record by orderId
      const paymentsSnap = await db
        .collection<PaymentRecord>(`workspaces/${workspaceId}/payments`)
        .where('orderId', '==', orderId)
        .limit(1)
        .get();

      if (paymentsSnap.empty) {
        res
          .status(404)
          .json({ status: 'error', error: { message: `Payment not found for order: ${orderId}` } });
        return;
      }

      const paymentDoc = paymentsSnap.docs[0];
      const payment = paymentDoc?.data();

      if (!payment) {
        res.status(404).json({
          status: 'error',
          error: { message: `Payment data not found for order: ${orderId}` },
        });
        return;
      }

      // Idempotent return if already fulfilled
      if (payment.status === 'successful') {
        const subscription = await subscriptionEngine.getSubscription(workspaceId);
        const invoices = await invoiceService.listInvoices(workspaceId);
        const invoice = invoices.find((inv) => inv.paymentId === payment.paymentId) || null;
        res.status(200).json({
          status: 'success',
          data: {
            subscription,
            payment,
            invoice,
            alreadyFulfilled: true,
          },
        });
        return;
      }

      if (payment.type === 'credit_pack') {
        const result = await creditPackService.completePackPurchase({
          workspaceId,
          orderId,
          customerBillingAddress,
        });
        res.status(200).json({ status: 'success', data: result });
        return;
      }

      // Fulfill subscription
      const provider = billingManager.getProvider(payment.providerName);
      const verification = await provider.verifyPayment(orderId);

      if (!verification.isPaid) {
        if (verification.paymentStatus === 'pending') {
          payment.status = 'pending';
          await db
            .doc<PaymentRecord>(`workspaces/${workspaceId}/payments/${payment.paymentId}`)
            .set(payment);
          await orderRepository.update(workspaceId, orderId, { status: 'PENDING' }).catch(() => {});
          res.status(200).json({
            status: 'pending',
            data: {
              orderId,
              paymentStatus: 'pending',
              message:
                'Payment is pending confirmation from gateway. Please wait or check your payment app.',
            },
          });
          return;
        }

        payment.status = verification.paymentStatus || 'failed';
        await db
          .doc<PaymentRecord>(`workspaces/${workspaceId}/payments/${payment.paymentId}`)
          .set(payment);
        await orderRepository
          .update(workspaceId, orderId, {
            status: 'FAILED',
            failureReason: `Payment verification returned status: ${verification.paymentStatus}`,
          })
          .catch(() => {});
        res.status(400).json({
          status: 'error',
          error: {
            code: 'PAYMENT_VERIFICATION_FAILED',
            message: `Payment verification failed (status: ${verification.paymentStatus})`,
          },
        });
        return;
      }

      if (
        !Number.isFinite(verification.amountPaid) ||
        Math.round(verification.amountPaid * 100) !== Math.round(payment.amount * 100)
      ) {
        res.status(400).json({
          status: 'error',
          error: {
            code: 'PAYMENT_AMOUNT_MISMATCH',
            message: 'Verified payment amount does not match order amount.',
          },
        });
        return;
      }

      if (verification.currency.toUpperCase() !== payment.currency.toUpperCase()) {
        res.status(400).json({
          status: 'error',
          error: {
            code: 'PAYMENT_CURRENCY_MISMATCH',
            message: 'Verified payment currency does not match order currency.',
          },
        });
        return;
      }

      if (verification.paymentStatus !== 'successful') {
        res.status(400).json({
          status: 'error',
          error: {
            code: 'PAYMENT_VERIFICATION_FAILED',
            message: 'Provider did not confirm the payment as successful.',
          },
        });
        return;
      }

      const now = new Date().toISOString();
      const paymentRef = db.doc<PaymentRecord>(
        `workspaces/${workspaceId}/payments/${payment.paymentId}`
      );

      // Atomically claim subscription fulfillment inside a Firestore transaction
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
        const subscription = await subscriptionEngine.getSubscription(workspaceId);
        const invoices = await invoiceService.listInvoices(workspaceId);
        const invoice = invoices.find((inv) => inv.paymentId === payment.paymentId) || null;
        res.status(200).json({
          status: 'success',
          data: {
            subscription,
            payment: claim.claimedPayment,
            invoice,
            alreadyFulfilled: true,
          },
        });
        return;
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

      const existingOrder = await orderRepository.findById(workspaceId, orderId);
      const resolvedBillingCycle = existingOrder?.billingCycle || 'monthly';

      const subscription = await subscriptionEngine.activateSubscription({
        workspaceId,
        planId: claimedPayment.itemReferenceId,
        billingCycle: resolvedBillingCycle,
        currency: claimedPayment.currency,
        providerSubscriptionId: orderId,
        paymentMethod: verification.paymentMethod,
        paymentId: claimedPayment.paymentId,
      });

      const invoice = await invoiceService.generateInvoice({
        payment: claimedPayment,
        customerName: claimedPayment.customerEmail.split('@')[0],
        customerBillingAddress,
        customerGstin: claimedPayment.customerGstin,
      });

      res.status(200).json({
        status: 'success',
        data: {
          subscription,
          payment: claimedPayment,
          invoice,
        },
      });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ status: 'error', error: { message: errorMsg } });
    }
  }
);

billingRouter.get('/orders', async (req: Request, res: Response): Promise<void> => {
  try {
    const workspaceId = req.workspace!.workspaceId;
    if (!workspaceId) {
      res.status(400).json({ status: 'error', error: { message: 'workspaceId required' } });
      return;
    }
    const orders = await orderRepository.listByWorkspace(workspaceId);
    res.status(200).json({ status: 'success', data: { orders } });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ status: 'error', error: { message: errorMsg } });
  }
});

// -------------------------------------------------------------
// 3. SUBSCRIPTION CONTROLS
// -------------------------------------------------------------
billingRouter.get('/subscription', async (req: Request, res: Response): Promise<void> => {
  try {
    const workspaceId = req.params.workspaceId;
    const subscription = await subscriptionEngine.getSubscription(workspaceId);
    const plan = getPlan(subscription.planId);
    res.json({
      status: 'success',
      data: { subscription, plan },
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ status: 'error', error: { message: errorMsg } });
  }
});

billingRouter.post(
  '/subscription/upgrade',
  requireWorkspaceRole(['owner', 'admin']),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.workspace!.workspaceId;
      const { newPlanId, billingCycle } = req.body;
      const result = await subscriptionEngine.upgradeSubscription({
        workspaceId,
        newPlanId,
        billingCycle,
      });
      res.json({ status: 'success', data: result });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ status: 'error', error: { message: errorMsg } });
    }
  }
);

billingRouter.post(
  '/subscription/downgrade',
  requireWorkspaceRole(['owner', 'admin']),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.workspace!.workspaceId;
      const { targetPlanId } = req.body;
      const subscription = await subscriptionEngine.scheduleDowngrade({
        workspaceId,
        targetPlanId,
      });
      res.json({ status: 'success', data: { subscription } });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ status: 'error', error: { message: errorMsg } });
    }
  }
);

billingRouter.post(
  '/subscription/cancel',
  requireWorkspaceRole(['owner', 'admin']),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.workspace!.workspaceId;
      const { immediately, reason } = req.body;
      const subscription = await subscriptionEngine.cancelSubscription({
        workspaceId,
        immediately,
        reason,
      });
      res.json({ status: 'success', data: { subscription } });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ status: 'error', error: { message: errorMsg } });
    }
  }
);

billingRouter.post(
  '/subscription/reactivate',
  requireWorkspaceRole(['owner', 'admin']),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.workspace!.workspaceId;
      const subscription = await subscriptionEngine.reactivateSubscription(workspaceId);
      res.json({ status: 'success', data: { subscription } });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ status: 'error', error: { message: errorMsg } });
    }
  }
);

// -------------------------------------------------------------
// 4. CREDIT WALLET & MULTI-POOL BALANCES
// -------------------------------------------------------------
billingRouter.get('/credits', async (req: Request, res: Response): Promise<void> => {
  try {
    const workspaceId = req.params.workspaceId;
    const account = await creditEngine.getAccount(workspaceId);
    res.json({
      status: 'success',
      data: {
        account,
        balance: account.availableBalance,
        reserved: account.reservedCredits,
        pools: account.pools,
      },
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ status: 'error', error: { message: errorMsg } });
  }
});

billingRouter.get('/ledger', async (req: Request, res: Response): Promise<void> => {
  try {
    const workspaceId = req.params.workspaceId;
    const limit = Number(req.query.limit) || 50;
    const entries = await creditEngine.getLedger(workspaceId, limit);
    res.json({
      status: 'success',
      data: { ledger: entries, count: entries.length },
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ status: 'error', error: { message: errorMsg } });
  }
});

// -------------------------------------------------------------
// 5. INVOICES
// -------------------------------------------------------------
billingRouter.get('/invoices', async (req: Request, res: Response): Promise<void> => {
  try {
    const workspaceId = req.params.workspaceId;
    const invoices = await invoiceService.listInvoices(workspaceId);
    res.json({ status: 'success', data: { invoices } });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ status: 'error', error: { message: errorMsg } });
  }
});

billingRouter.get('/invoices/:invoiceId', async (req: Request, res: Response): Promise<void> => {
  try {
    const { workspaceId, invoiceId } = req.params;
    const invoice = await invoiceService.getInvoice(workspaceId, invoiceId);
    if (!invoice) {
      res.status(404).json({ status: 'error', error: { message: 'Invoice not found' } });
      return;
    }
    res.json({ status: 'success', data: { invoice } });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ status: 'error', error: { message: errorMsg } });
  }
});

billingRouter.get(
  '/invoices/:invoiceId/download',
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { workspaceId, invoiceId } = req.params;
      const invoice = await invoiceService.getInvoice(workspaceId, invoiceId);
      if (!invoice) {
        res.status(404).send('Invoice not found');
        return;
      }
      const html = invoiceService.renderInvoiceHtml(invoice);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      res.status(500).send(`Error generating invoice: ${errorMsg}`);
    }
  }
);

// -------------------------------------------------------------
// 6. ENTITLEMENT BARRIER CHECK
// -------------------------------------------------------------
billingRouter.get(
  '/entitlements/:featureKey',
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { workspaceId, featureKey } = req.params;
      const currentUsage = Number(req.query.currentUsage) || 0;
      const result = await entitlementEngine.checkEntitlement(
        workspaceId,
        featureKey,
        currentUsage
      );
      res.json({ status: 'success', data: result });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ status: 'error', error: { message: errorMsg } });
    }
  }
);

// -------------------------------------------------------------
// 7. ADMINISTRATIVE BILLING CONTROLS
// -------------------------------------------------------------
export const adminBillingRouter = Router();

adminBillingRouter.use(authenticateToken);
adminBillingRouter.use((req: Request, res: Response, next) => {
  if (!req.user?.isSuperAdmin) {
    res.status(403).json({
      success: false,
      error: {
        code: 'FORBIDDEN_ADMIN_ACCESS',
        message: 'Super-admin privileges required for administrative billing operations.',
        category: 'AUTHORIZATION_ERROR',
      },
    });
    return;
  }
  next();
});

adminBillingRouter.post('/adjust-credits', async (req: Request, res: Response): Promise<void> => {
  try {
    const { workspaceId, amount, reason, adminUserId = 'system_admin' } = req.body;
    if (!workspaceId || amount === undefined || !reason) {
      res.status(400).json({
        status: 'error',
        error: { message: 'workspaceId, amount, and reason are required' },
      });
      return;
    }

    const updated = await creditEngine.adjustCredits({
      workspaceId,
      amount: Number(amount),
      reason,
      adminUserId,
    });

    res.json({ status: 'success', data: { account: updated } });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ status: 'error', error: { message: errorMsg } });
  }
});

adminBillingRouter.post('/refund', async (req: Request, res: Response): Promise<void> => {
  try {
    const { workspaceId, paymentId, refundAmount, reason, approvedBy = 'system_admin' } = req.body;
    if (!workspaceId || !paymentId || !reason) {
      res.status(400).json({
        status: 'error',
        error: { message: 'workspaceId, paymentId, and reason are required' },
      });
      return;
    }

    const refund = await refundService.processRefund({
      workspaceId,
      paymentId,
      refundAmount:
        refundAmount === undefined || refundAmount === null ? undefined : Number(refundAmount),
      reason,
      approvedBy,
      idempotencyKey: req.get('Idempotency-Key') || undefined,
    });

    res.json({ status: 'success', data: { refund } });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ status: 'error', error: { message: errorMsg } });
  }
});

adminBillingRouter.get(
  '/reconcile/:workspaceId',
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { workspaceId } = req.params;
      const report = await creditEngine.reconcile(workspaceId);
      res.json({ status: 'success', data: report });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ status: 'error', error: { message: errorMsg } });
    }
  }
);
