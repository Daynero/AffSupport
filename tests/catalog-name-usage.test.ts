import { describe, expect, it } from 'vitest';
import { parseCatalogNameUsages } from '../packages/shared/src/team/catalog-name-usage';

describe('reading where an old catalog name is still used (079 US4)', () => {
  it('keeps each place once, in a stable order', () => {
    expect(
      parseCatalogNameUsages([
        { name: 'TR 84', places: ['sub', 'campaign', 'sub'] },
        { name: 'TR 84 v2', places: ['link'] }
      ])
    ).toEqual([
      { name: 'TR 84', places: ['campaign', 'sub'] },
      { name: 'TR 84 v2', places: ['link'] }
    ]);
  });

  it('reads an empty list as no old names', () => {
    expect(parseCatalogNameUsages([])).toEqual([]);
  });

  it.each([
    ['not a list', { name: 'a', places: ['sub'] }],
    ['more than 100 names', Array.from({ length: 101 }, () => ({ name: 'a', places: ['sub'] }))],
    ['a null entry', [null]],
    ['a name that is not text', [{ name: 7, places: ['sub'] }]],
    ['places that are not a list', [{ name: 'a', places: 'sub' }]],
    ['an empty name', [{ name: '', places: ['sub'] }]],
    ['a name with no place', [{ name: 'a', places: [] }]],
    ['a place the server never sends', [{ name: 'a', places: ['sheet'] }]]
  ])('refuses %s', (_label, value) => {
    expect(parseCatalogNameUsages(value)).toBeNull();
  });
});
