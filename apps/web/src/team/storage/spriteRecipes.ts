import { useSyncExternalStore } from 'react';
import { SPACE_DERIVATIVE_RECIPE_VERSION } from '@video-compressor/shared';
import { registerPrivateCache } from '../private-cache-scope';

/*
 * Which R2 videos have their hover frames made again (owner, 2026-12-05; 20261228500000).
 *
 * A sprite made again lives at recipe 2, under a key of its own: the old one is served
 * `immutable` and kept by address, so frames written over it would never reach a browser that
 * once loaded them. The space says which files have one; a file it does not name keeps recipe 1.
 */

export const REBUILT_SPRITE_RECIPE = 2;

const rebuilt = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** The recipe of a file's sprite: 2 once its frames were made again, else the upload's. */
export function spriteRecipeOf(teamId: string, contentId: string): number {
  return rebuilt.get(teamId)?.has(contentId)
    ? REBUILT_SPRITE_RECIPE
    : SPACE_DERIVATIVE_RECIPE_VERSION;
}

/** What the space said, all at once. */
export function rememberRebuiltSprites(teamId: string, contentIds: readonly string[]): void {
  const known = rebuilt.get(teamId);
  if (known && known.size === contentIds.length && contentIds.every(id => known.has(id))) return;
  rebuilt.set(teamId, new Set(contentIds));
  changed();
}

/** One file whose frames this page has just made again. */
export function markSpriteRebuilt(teamId: string, contentId: string): void {
  const known = rebuilt.get(teamId) ?? new Set<string>();
  if (known.has(contentId)) return;
  known.add(contentId);
  rebuilt.set(teamId, known);
  changed();
}

/**
 * A kept sprite address was refused (its grant ran out before the browser had the bytes): the
 * surfaces that build sprite addresses draw again, from the current grant.
 */
export function spriteAddressesChanged(): void {
  changed();
}

/** Tests, and a sign-out. */
export function forgetRebuiltSprites(): void {
  rebuilt.clear();
  changed();
}
registerPrivateCache(forgetRebuiltSprites);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Re-renders a surface that builds sprite addresses when the list changes. */
export function useSpriteRecipesVersion(): number {
  return useSyncExternalStore(
    subscribe,
    () => version,
    () => version
  );
}
