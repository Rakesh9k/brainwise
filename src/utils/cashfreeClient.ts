/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type CashfreeMode = 'sandbox' | 'production';

interface CashfreeCheckoutResult {
  error?: { message?: string; code?: string };
  redirect?: boolean;
  paymentDetails?: { paymentMessage?: string };
}

interface CashfreeInstance {
  checkout: (opts: {
    paymentSessionId: string;
    redirectTarget?: '_modal' | '_self' | '_top' | '_blank';
  }) => Promise<CashfreeCheckoutResult>;
}

declare global {
  interface Window {
    Cashfree?: (opts: { mode: CashfreeMode }) => CashfreeInstance;
  }
}

let cachedInstance: CashfreeInstance | null = null;
let cachedMode: CashfreeMode | null = null;

/**
 * Initializes Cashfree.js v3 SDK once per mode (never re-created per click).
 */
export function getCashfreeInstance(mode: CashfreeMode): CashfreeInstance | null {
  if (typeof window === 'undefined' || typeof window.Cashfree !== 'function') {
    return null;
  }
  if (!cachedInstance || cachedMode !== mode) {
    cachedInstance = window.Cashfree({ mode });
    cachedMode = mode;
  }
  return cachedInstance;
}

export type CheckoutOutcome =
  | { status: 'completed' }
  | { status: 'dismissed'; message?: string }
  | { status: 'redirected' }
  | { status: 'mock_or_unavailable' };

/**
 * Opens Cashfree Drop-in modal and handles all 3 terminal states per Cashfree Web SDK v3 guidelines.
 */
export async function openCashfreeCheckout(params: {
  paymentSessionId: string;
  checkoutUrl?: string;
  mode?: CashfreeMode;
}): Promise<CheckoutOutcome> {
  const { paymentSessionId, checkoutUrl, mode = 'sandbox' } = params;

  if (
    !paymentSessionId ||
    paymentSessionId.startsWith('session_order_') ||
    paymentSessionId.startsWith('session_mock_')
  ) {
    return { status: 'mock_or_unavailable' };
  }

  const cf = getCashfreeInstance(mode);
  if (cf) {
    const result = await cf.checkout({
      paymentSessionId,
      redirectTarget: '_modal',
    });

    if (result?.error) {
      return {
        status: 'dismissed',
        message: result.error.message || 'Payment window closed. No charges were made.',
      };
    }
    if (result?.redirect) {
      return { status: 'redirected' };
    }
    if (result?.paymentDetails) {
      return { status: 'completed' };
    }
    return { status: 'dismissed' };
  }

  if (checkoutUrl && /^https:\/\//i.test(checkoutUrl)) {
    window.location.assign(checkoutUrl);
    return { status: 'redirected' };
  }

  return { status: 'mock_or_unavailable' };
}
