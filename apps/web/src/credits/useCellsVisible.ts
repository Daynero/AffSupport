/**
 * Whether this person is shown чарунки, kept fresh while something on screen asks. Unknown reads
 * as no. A refresh never blanks an answer; a sign-out or another account does.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useOptionalAuth } from '../auth/AuthContext';
import { SPACE_ACCESS_RECHECK_EVENT, spaceTariffApi } from '../api/team';
import { paidAccessState, setPaidOwner, subscribePaidAccess } from './access';

/** How long an answer stands before a returning tab, or the clock, asks again. */
const FRESH_MS = 60_000;
const AGAIN_MS = 10 * 60_000;
const RETRY_MS = 15_000;

let watchers = 0;
let askedAt = 0;
let askedFor: string | null = null;
let failures = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

function schedule(delay: number) {
  if (timer) clearTimeout(timer);
  timer = watchers > 0 ? setTimeout(() => void ask(), delay) : null;
}

async function ask(): Promise<void> {
  askedAt = Date.now();
  askedFor = paidAccessState().owner;
  try {
    // The reply reaches the answer inside the api call, as every other reader's does.
    await spaceTariffApi.getMySpaceAccess();
    failures = 0;
    schedule(AGAIN_MS);
  } catch {
    schedule(Math.min(RETRY_MS * 2 ** failures++, AGAIN_MS));
  }
}

function askIfStale() {
  if (document.visibilityState === 'hidden') return;
  if (askedFor === paidAccessState().owner && Date.now() - askedAt < FRESH_MS) return;
  void ask();
}

/** A refused team call is how a tab learns a tariff has ended. */
let refusedAt = 0;
function onRefused() {
  if (Date.now() - refusedAt < 2_000) return;
  refusedAt = Date.now();
  void ask();
}

export function useCellsVisible(): boolean {
  const userId = useOptionalAuth()?.user?.id ?? null;
  const state = useSyncExternalStore(subscribePaidAccess, paidAccessState, paidAccessState);
  useEffect(() => {
    setPaidOwner(userId);
    if (!userId) return;
    if (watchers++ === 0) {
      document.addEventListener('visibilitychange', askIfStale);
      window.addEventListener('focus', askIfStale);
      window.addEventListener(SPACE_ACCESS_RECHECK_EVENT, onRefused);
      if (paidAccessState().paid !== null) schedule(AGAIN_MS);
    }
    askIfStale();
    return () => {
      if (--watchers > 0) return;
      document.removeEventListener('visibilitychange', askIfStale);
      window.removeEventListener('focus', askIfStale);
      window.removeEventListener(SPACE_ACCESS_RECHECK_EVENT, onRefused);
      if (timer) clearTimeout(timer);
      timer = null;
    };
  }, [userId]);
  return state.owner === userId && state.paid === true;
}
