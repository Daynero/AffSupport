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
/** The number of the latest question, and whether it is still unanswered. */
let question = 0;
let waiting = false;
let timer: ReturnType<typeof setTimeout> | null = null;

function schedule(delay: number) {
  if (timer) clearTimeout(timer);
  timer = watchers > 0 ? setTimeout(() => void ask(), delay) : null;
}

async function ask(): Promise<void> {
  askedAt = Date.now();
  askedFor = paidAccessState().owner;
  const mine = ++question;
  waiting = true;
  try {
    // The reply reaches the answer inside the api call, as every other reader's does.
    await spaceTariffApi.getMySpaceAccess();
    failures = 0;
    // Still unknown: the reply was for an account that has since signed out and back in.
    schedule(paidAccessState().paid === null ? RETRY_MS : AGAIN_MS);
  } catch {
    schedule(Math.min(RETRY_MS * 2 ** failures++, AGAIN_MS));
  } finally {
    if (mine === question) waiting = false;
  }
}

function askIfStale() {
  if (document.visibilityState === 'hidden') return;
  const { owner, paid } = paidAccessState();
  // A recent question counts only while its answer is here or on its way: a failed one, whose
  // retry left with the header that was watching, is asked again.
  const recent = askedFor === owner && Date.now() - askedAt < FRESH_MS;
  if (recent && (paid !== null || waiting)) return;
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
