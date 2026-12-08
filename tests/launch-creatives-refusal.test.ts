import { describe, expect, it } from 'vitest';
import { launchCreativesRefusal } from '../apps/web/src/team/launches/launchCreativesRefusal';
import { en } from '../apps/web/src/locales/en';
import { uk } from '../apps/web/src/locales/uk';

const creative = (n: number, copies: number) => ({
  materialId: `c0620000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  alias: `C_${n}`,
  copies,
  pinned: null
});
const config = (copies: number[], productCount: number, videoVariationCount = 1) => ({
  creatives: copies.map((value, index) => creative(index + 1, value)),
  catalog: {
    productCount,
    restitchEnabled: true,
    finalDurationMode: 'random-30-40' as const,
    customFinalDurationSeconds: null,
    catalogVideoProtocolVersion: 1 as const,
    videoVariationCount
  }
});

describe('a refused creative list says what does not add up', () => {
  it('names the shared and the catalog product counts (prod, Goor 2026-12-08)', () => {
    expect(
      launchCreativesRefusal('DISTRIBUTION_INVALID', config([20, 20, 20, 20, 20], 200))
    ).toEqual({ key: 'launchesCreativesShareMismatch', values: { shared: 100, products: 200 } });
  });
  it('names more creatives than products', () => {
    expect(launchCreativesRefusal('DISTRIBUTION_INVALID', config([1, 1, 1], 2))?.key).toBe(
      'launchesCreativesMoreThanProducts'
    );
  });
  it('names too few and too many variations', () => {
    expect(
      launchCreativesRefusal('VARIATIONS_RANGE', config([20, 20, 20, 20, 20], 100, 3))
    ).toEqual({ key: 'launchesCreativesVariationsShort', values: { count: 5, variations: 3 } });
    expect(launchCreativesRefusal('VARIATIONS_RANGE', config([2, 2], 4, 9))?.key).toBe(
      'launchesCreativesVariationsOver'
    );
  });
  it('falls back to the field list for anything else', () => {
    expect(launchCreativesRefusal('CREATIVE_DUPLICATE', config([50, 50], 100))).toBeNull();
    expect(launchCreativesRefusal(undefined, config([50, 50], 100))).toBeNull();
  });
  it('has every message in both languages', () => {
    for (const key of [
      'launchesCreativesShareMismatch',
      'launchesCreativesMoreThanProducts',
      'launchesCreativesVariationsShort',
      'launchesCreativesVariationsOver'
    ] as const) {
      expect(en[key]).toBeTruthy();
      expect(uk[key]).toBeTruthy();
    }
  });
});
