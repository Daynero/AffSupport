import { compareProductVersions } from '@video-compressor/shared';

/** The news this browser has shown. By id, not by version: a hotfix does not repeat them. */
const SEEN = 'soty.whats-new.seen.v1';
const KEPT = 60;
/** An account younger than this has no «before» to compare the news with. */
const NEW_ACCOUNT_MS = 3 * 24 * 60 * 60_000;

/** Where nothing can be kept, a page still shows itself once. */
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

export function keepSeen(ids: readonly string[]): void {
  seenHere = [...new Set([...seenNews(), ...ids])].slice(-KEPT);
  try {
    localStorage.setItem(SEEN, JSON.stringify(seenHere));
  } catch {
    // `seenHere` keeps them for this page.
  }
}

export const hasUnseen = (ids: readonly string[]) => {
  const seen = new Set(seenNews());
  return ids.some(id => !seen.has(id));
};

/** Takes the showing for this tab, or answers that another tab already has it. */
export async function claimNews(ids: readonly string[]): Promise<boolean> {
  const take = () => {
    if (!hasUnseen(ids)) return false;
    keepSeen(ids);
    return true;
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
