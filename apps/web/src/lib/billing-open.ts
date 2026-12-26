import { useEffect, useSyncExternalStore } from 'react';
import {
  billingMonthCents,
  billingPlan,
  parseBillingOpen,
  type BillingCatalog
} from '@video-compressor/shared';

/**
 * Whether paying is open (099), from the one switch on the server — `billing_open()`. The payment
 * screens, their entries, the bonus account and «Приведи друга» all read this and nothing else.
 *
 * Asked once for a page load, and only by a page that has something to show. The last answer is
 * kept, so an entry is on its place in the first frame; a failed request changes nothing.
 */
const KEY = 'soty.billing-open.v1';

let catalog: BillingCatalog | null = null;
/** «Приведи друга» is on with it; a server from before 20270405100000 does not say, and it was. */
let referral = false;
let read = false;
let asked = false;
/** The server has answered, or could not: what is known now is all there is to know. */
let settled = false;
const listeners = new Set<() => void>();
const listen = (tell: () => void) => {
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
  };
};
function settle(): void {
  if (settled) return;
  settled = true;
  listeners.forEach(tell => tell());
}

function keep(reply: unknown): void {
  catalog = parseBillingOpen(reply);
  referral = catalog !== null && (reply as { referral?: unknown }).referral !== false;
}

function current(): BillingCatalog | null {
  if (!read) {
    read = true;
    try {
      keep(JSON.parse(window.localStorage.getItem(KEY) ?? 'null'));
    } catch {
      catalog = null;
    }
  }
  return catalog;
}

function take(reply: unknown): void {
  const next = parseBillingOpen(reply);
  try {
    if (next) window.localStorage.setItem(KEY, JSON.stringify(reply));
    else window.localStorage.removeItem(KEY);
  } catch {
    // A private window: the answer lives as long as the page.
  }
  const before = JSON.stringify([current(), referral]);
  keep(reply);
  if (JSON.stringify([catalog, referral]) === before) return;
  listeners.forEach(tell => tell());
}

function ask(): void {
  if (asked) return;
  asked = true;
  void import('./supabase')
    .then(({ getSupabaseClient }) =>
      (
        getSupabaseClient() as unknown as {
          rpc: (name: string) => PromiseLike<{ data: unknown; error: unknown }>;
        } | null
      )?.rpc('billing_open')
    )
    .then(reply => {
      if (reply && !reply.error) take(reply.data);
      else asked = false;
    })
    .catch(() => {
      asked = false;
    })
    .finally(settle);
}

/** The switch as it is known now, for code outside React. */
export const billingOpen = (): boolean => current() !== null;

/** Whether the friend programme is offered: paying is open and the programme is on. */
export const referralOpen = (): boolean => current() !== null && referral;

export function useReferralOpen(): boolean {
  useEffect(ask, []);
  return useSyncExternalStore(listen, referralOpen, () => false);
}

/** The price list while paying is open, else null. */
export function useBillingCatalog(): BillingCatalog | null {
  useEffect(ask, []);
  return useSyncExternalStore(listen, current, () => null);
}

/** Dollars a month a plan is sold from; null while the list has no such plan. */
export function planFromUsd(list: BillingCatalog | null, code: string): number | null {
  const plan = list && billingPlan(list, code);
  if (!plan) return null;
  const cents = billingMonthCents(list, {
    planCode: code,
    buyers: plan.buyersMin,
    helpers: 0,
    storageGb: 0
  });
  return cents === null ? null : cents / 100;
}

export const useBillingOpen = (): boolean => useBillingCatalog() !== null;

/** Whether «closed» can be believed: before the first answer it only means «not known yet». */
export const useBillingSettled = (): boolean =>
  useSyncExternalStore(
    listen,
    () => settled || current() !== null,
    () => false
  );

export function setBillingOpenForTests(reply: unknown): void {
  read = true;
  asked = true;
  settled = true;
  take(reply);
}
