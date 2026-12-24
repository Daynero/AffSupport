import { nowPaymentsProvider } from './billing-nowpayments.ts';
import { paddleProvider } from './billing-paddle.ts';
import {
  BillingCheckoutError,
  BillingWebhookError,
  MIN_SECRET_LENGTH,
  SANDBOX_CODES,
  sandboxProvider,
  type BillingProvider
} from './billing-provider.ts';

/** Known, but its keys are not here: nothing opens, and an event is asked for again later. */
const notConfigured = (code: string): BillingProvider => ({
  code,
  openCheckout: () => Promise.reject(new BillingCheckoutError('NOT_CONFIGURED')),
  readEvent: () => Promise.reject(new BillingWebhookError('NOT_CONFIGURED'))
});

/**
 * The adapters this environment has. Which of them sells is a row in `private.billing_providers`.
 *
 * Play money and real money never meet: a provider's test mode and the stand-ins work in beta only,
 * its live mode everywhere but beta. A key set in the wrong place leaves the provider switched off.
 */
export function billingProviders(
  env: (name: string) => string | undefined,
  fetcher: typeof fetch = fetch
): ReadonlyMap<string, BillingProvider> {
  const providers = new Map<string, BillingProvider>();
  const beta = env('SOTY_ENVIRONMENT') === 'beta';
  const site = env('WISHLY_SITE_URL') ?? (beta ? 'http://127.0.0.1:5175' : '');
  const returnUrl = (invoiceId: string) => {
    const url = new URL('/billing', site);
    url.searchParams.set('invoice', invoiceId);
    return url.toString();
  };
  const works = (mode: string | undefined) => mode === (beta ? 'sandbox' : 'live');

  const paddle = {
    apiKey: env('PADDLE_API_KEY'),
    webhookSecret: env('PADDLE_WEBHOOK_SECRET')
  };
  providers.set(
    'paddle',
    works(env('PADDLE_ENVIRONMENT')) &&
      site &&
      paddle.apiKey &&
      paddle.webhookSecret &&
      paddle.webhookSecret.length >= MIN_SECRET_LENGTH
      ? paddleProvider({
          sandbox: beta,
          apiKey: paddle.apiKey,
          webhookSecret: paddle.webhookSecret,
          checkoutPage: returnUrl,
          fetcher
        })
      : notConfigured('paddle')
  );

  const nowPayments = {
    apiKey: env('NOWPAYMENTS_API_KEY'),
    ipnSecret: env('NOWPAYMENTS_IPN_SECRET')
  };
  const api = env('SUPABASE_URL');
  providers.set(
    'nowpayments',
    works(env('NOWPAYMENTS_ENVIRONMENT')) &&
      site &&
      api &&
      nowPayments.apiKey &&
      nowPayments.ipnSecret &&
      nowPayments.ipnSecret.length >= 16
      ? nowPaymentsProvider({
          sandbox: beta,
          apiKey: nowPayments.apiKey,
          ipnSecret: nowPayments.ipnSecret,
          ipnUrl: new URL('/functions/v1/billing-webhook/nowpayments', api).toString(),
          returnUrl,
          fetcher
        })
      : notConfigured('nowpayments')
  );

  const secret = env('BILLING_SANDBOX_SECRET');
  if (beta && secret && secret.length >= MIN_SECRET_LENGTH) {
    const pageUrl = env('BILLING_SANDBOX_URL') ?? 'http://127.0.0.1:5199/';
    for (const code of SANDBOX_CODES)
      providers.set(code, sandboxProvider({ code, secret, pageUrl, returnUrl }));
  }
  return providers;
}
