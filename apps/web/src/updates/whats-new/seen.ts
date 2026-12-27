import { compareProductVersions } from '@video-compressor/shared';

/** The news this browser has shown. By id, not by version: a hotfix does not repeat them. */
const SEEN = 'soty.whats-new.seen.v1';
const KEPT = 60;
/** An account younger than this has no «before» to compare the news with. */
const NEW_ACCOUNT_MS = 3 * 24 * 60 * 60_000;

/** Where nothing can be kept, this page still knows what it has shown. */
let seenHere: string[] = [];

export function seenNews(): string[] {
  try {
    const kept = JSON.parse(localStorage.getItem(SEEN) ?? '[]') as unknown;
    if (Array.isArray(kept))
      return [...seenHere, ...kept.filter((id): id is string => typeof id === 'string')];
  } catch {
    // Storage blocked or holding something else: this page's own memory.
  }
  return seenHere;
}

/** Answers whether the next page will know it too. */
export function keepSeen(ids: readonly string[]): boolean {
  seenHere = [...new Set([...seenNews(), ...ids])].slice(-KEPT);
  try {
    localStorage.setItem(SEEN, JSON.stringify(seenHere));
    return true;
  } catch {
    return false;
  }
}

/** For tests: a page that has shown nothing yet. */
export const forgetSeen = () => {
  seenHere = [];
};

export const unseen = (ids: readonly string[]) => {
  const seen = new Set(seenNews());
  return ids.filter(id => !seen.has(id));
};

/**
 * Takes for this tab the news nobody has seen here; none, if another tab was first. None as well
 * where it cannot be kept: the screen would open by itself on every page.
 */
export async function claimNews(ids: readonly string[]): Promise<readonly string[]> {
  const take = () => {
    const mine = unseen(ids);
    return mine.length > 0 && keepSeen(mine) ? mine : [];
  };
  if (!navigator.locks) return take();
  return navigator.locks.request('soty.whats-new', take);
}

export function newAccount(createdAt: string | undefined, now: number): boolean {
  const born = Date.parse(createdAt ?? '');
  return Number.isFinite(born) && now - born < NEW_ACCOUNT_MS;
}

/** The app is the one the news is about: the site alone is often ahead of it. */
export function appHasNews(installed: string | null, release: string): boolean {
  const order = installed ? compareProductVersions(installed, release) : null;
  return order !== null && order >= 0;
}
