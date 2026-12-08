import { describe, expect, it } from 'vitest';
import {
  catalogVideoR2StepsPerIsolate,
  createCatalogVideoR2Lane,
  createCatalogVideoR2Permit
} from '../supabase/functions/_shared/catalog-video-r2';

/** perf/r2-copy-permit: three steps side by side in one isolate, one readback at a time. */
describe('catalog video R2 steps in one isolate', () => {
  it('admits as many steps as it has slots and turns the next away', () => {
    const permit = createCatalogVideoR2Permit(3);
    const held = [permit.acquire(), permit.acquire(), permit.acquire()];
    expect(held.every(release => release !== null)).toBe(true);
    expect(permit.acquire()).toBeNull();
    held[0]!();
    held[0]!(); // a second release frees nothing more
    const again = permit.acquire();
    expect(again).not.toBeNull();
    expect(permit.acquire()).toBeNull();
  });

  it('keeps one slot by default, as before', () => {
    const permit = createCatalogVideoR2Permit();
    expect(permit.acquire()).not.toBeNull();
    expect(permit.acquire()).toBeNull();
  });

  it('lets one readback through at a time, in arrival order', async () => {
    const lane = createCatalogVideoR2Lane();
    const order: string[] = [];
    const readback = async (name: string, ms: number) => {
      const leave = await lane.enter();
      order.push(`${name}+`);
      await new Promise(resolve => setTimeout(resolve, ms));
      order.push(`${name}-`);
      leave();
      leave();
    };
    await Promise.all([readback('a', 15), readback('b', 1), readback('c', 1)]);
    expect(order).toEqual(['a+', 'a-', 'b+', 'b-', 'c+', 'c-']);
    // The lane is free again.
    const leave = await lane.enter();
    leave();
  });

  it('reads the slot count from the secret, 1 to 3, and falls back to 3', () => {
    expect(catalogVideoR2StepsPerIsolate(undefined)).toBe(3);
    expect(catalogVideoR2StepsPerIsolate('')).toBe(3);
    expect(catalogVideoR2StepsPerIsolate(' 2 ')).toBe(2);
    expect(catalogVideoR2StepsPerIsolate('1')).toBe(1);
    expect(catalogVideoR2StepsPerIsolate('3')).toBe(3);
    for (const raw of ['0', '4', '2.5', '-1', 'two', '1e1'])
      expect(catalogVideoR2StepsPerIsolate(raw)).toBe(3);
  });
});
