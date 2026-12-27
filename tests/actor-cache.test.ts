import { describe, expect, it, vi } from 'vitest';
import { registerActorCache, setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';

describe('a cache that goes with the account only', () => {
  it('survives a change of the same person’s rights and is dropped for another person', () => {
    setPrivateCacheScope('a', 'editor');
    const clear = vi.fn();
    registerActorCache(clear);
    setPrivateCacheScope('a', 'viewer');
    expect(clear).not.toHaveBeenCalled();
    setPrivateCacheScope('b', 'viewer');
    expect(clear).toHaveBeenCalledOnce();
  });
});
