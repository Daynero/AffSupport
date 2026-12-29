import { useEffect, useSyncExternalStore } from 'react';
import {
  billingMonthCents,
  billingPlan,
  parseBillingOpen,
  type BillingCatalog
} from '@video-compressor/shared';

/**
 * Whether paying is open (099), from the one switch on the server — `billing_open()`. The payment
 * screens, their entries and «Приведи друга» all read this and nothing else.
 *
 * Asked once for a page load, and only by a page that has something to show. The last answer is
 * kept, so an entry is on its place in the first frame; a failed request changes nothing.
 *
 * On the trial (101) the switch is open to one person and closed to the rest, so an answer belongs
 * to whoever is signed in: another person in the same browser starts from «closed» and asks anew.
 */
const KEY = 'soty.billing-open.v2';
/** Kept before an answer had a person. */
const OLD_KEY = 'soty.billing-open.v1';

let catalog: BillingCatalog | null = null;
/** «Приведи друга» is on with it. A server that does not say so gives nothing for a friend. */
let referral = false;
let read = false;
let asked = false;
/** The server has answered, or could not: what is known now is all there is to know. */
let settled = false;
/** Whose answer it is, and which request it came from. */
let person: string | null = null;
let turn = 0;
let watched = false;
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
  referral = catalog !== null && (reply as { referral?: unknown }).referral === true;
}

/** Who is signed in, read as the auth library keeps it: before it is even loaded. */
function signedIn(): string | null {
  try {
    const key = Object.keys(window.localStorage).find(name => /^sb-.+-auth-token$/u.test(name));
    const session: unknown = JSON.parse((key && window.localStorage.getItem(key)) || 'null');
    const id = (session as { user?: { id?: unknown } } | null)?.user?.id;
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

function current(): BillingCatalog | null {
  if (!read) {
    read = true;
    person = signedIn();
    try {
      const kept = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as {
        person?: unknown;
        reply?: unknown;
      } | null;
      keep(kept && kept.person === person ? kept.reply : null);
    } catch {
      catalog = null;
    }
  }
  return catalog;
}

function take(reply: unknown): void {
  const next = parseBillingOpen(reply);
  const before = JSON.stringify([current(), referral]);
  try {
    if (next) window.localStorage.setItem(KEY, JSON.stringify({ person, reply }));
    else window.localStorage.removeItem(KEY);
    window.localStorage.removeItem(OLD_KEY);
  } catch {
    // A private window: the answer lives as long as the page.
  }
  keep(reply);
  if (JSON.stringify([catalog, referral]) === before) return;
  listeners.forEach(tell => tell());
}

interface Client {
  rpc: (name: string) => PromiseLike<{ data: unknown; error: unknown }>;
  auth?: {
    onAuthStateChange?: (
      tell: (event: string, session: { user?: { id?: string } } | null) => void
    ) => unknown;
  };
}

/** Somebody else is signed in now: what the last one was told is not said to them. */
function met(next: string | null): void {
  if (next === person) return;
  current();
  person = next;
  const shown = catalog !== null || settled;
  keep(null);
  asked = false;
  settled = false;
  if (shown) listeners.forEach(tell => tell());
  ask();
}

function ask(): void {
  if (asked) return;
  asked = true;
  current();
  const mine = ++turn;
  void import('./supabase')
    .then(({ getSupabaseClient }) => {
      const client = getSupabaseClient() as unknown as Client | null;
      if (client && !watched) {
        watched = true;
        // The library holds its lock while it tells: nothing is asked from inside of it.
        client.auth?.onAuthStateChange?.((_event, session) => {
          const next = session?.user?.id ?? null;
          window.setTimeout(() => met(next), 0);
        });
      }
      return client?.rpc('billing_open');
    })
    .then(reply => {
      if (mine !== turn) return;
      if (reply && !reply.error) take(reply.data);
      else asked = false;
    })
    .catch(() => {
      if (mine === turn) asked = false;
    })
    .finally(() => mine === turn && settle());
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

/** Whether «closed» can be believed: before the first answer it is only what was kept last time. */
export const useBillingSettled = (): boolean =>
  useSyncExternalStore(
    listen,
    () => settled,
    () => false
  );

export function setBillingOpenForTests(reply: unknown): void {
  read = true;
  asked = true;
  settled = true;
  take(reply);
}
