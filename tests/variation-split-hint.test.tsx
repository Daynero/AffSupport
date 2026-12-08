// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it } from 'vitest';
import { CatalogCreationVideoFields } from '../apps/web/src/team/product-catalog/CatalogCreationVideoFields';
import {
  variationFieldLabelKey,
  variationSplitHint
} from '../apps/web/src/team/product-catalog/variationSplitHint';
import { loadLanguage, translate, type Translate } from '../apps/web/src/i18n';
afterEach(cleanup);
beforeAll(async () => {
  await loadLanguage('uk');
});
const uk: Translate = (key, values) => translate('uk', key, values);
const en: Translate = (key, values) => translate('en', key, values);

/** Prod 2026-12-08: «3 variations» over 3 creatives read as 3 per video; the sheet had 1 each. */
it('says the count is a total over several creatives, and which number gives N each', () => {
  expect(uk(variationFieldLabelKey(3))).toBe('Варіацій відео — усього');
  expect(variationSplitHint(uk, [100, 100, 100], 3, 300)).toBe(
    'Усього 3: по 1 на кожен із 3 креативів. Щоб мати по 3 на кожен — постав 9.'
  );
  expect(variationSplitHint(en, [100, 100, 100], 3, 300)).toBe(
    'Total 3: 1 for each of the 3 creatives. For 3 on each, enter 9.'
  );
});

it('spells an uneven split per creative', () => {
  expect(variationSplitHint(uk, [100, 100, 100], 4, 300)).toBe(
    'Усього 4: 2 · 1 · 1 по креативах. Щоб мати по 4 на кожен — постав 12.'
  );
  expect(variationSplitHint(en, [100, 100, 100], 4, 300)).toBe(
    'Total 4: 2 · 1 · 1 across the creatives. For 4 on each, enter 12.'
  );
});

it('leaves the per-creative advice out when that number is past the limit', () => {
  expect(variationSplitHint(uk, [2, 2, 2], 3, 6)).toBe('Усього 3: по 1 на кожен із 3 креативів.');
  expect(variationSplitHint(uk, [100, 100, 100], 3, 8)).toBe(
    'Усього 3: по 1 на кожен із 3 креативів.'
  );
});

it('keeps one creative as it was: its own label, no split', () => {
  expect(uk(variationFieldLabelKey(1))).toBe('Варіації відео');
  expect(variationSplitHint(uk, [300], 3, 300)).toBeNull();
});

function Field({ copies, count }: { copies?: readonly number[]; count: string }) {
  return (
    <CatalogCreationVideoFields
      value={{
        variationCount: count,
        delayed: false,
        date: '',
        time: '12:00',
        zone: 'Europe/Kyiv'
      }}
      onChange={() => undefined}
      restitch
      productCount={300}
      disabled={false}
      part="variations"
      creativeCopies={copies}
    />
  );
}

it('the field names the total and describes itself with the split', () => {
  render(<Field copies={[100, 100, 100]} count="3" />);
  const field = screen.getByRole('textbox', { name: 'Video variations — total' });
  expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toBe(
    'Total 3: 1 for each of the 3 creatives. For 3 on each, enter 9.'
  );
});

it('one creative keeps the plain field without a hint', () => {
  render(<Field count="3" />);
  const field = screen.getByRole('textbox', { name: 'Video variations' });
  expect(field.getAttribute('aria-describedby')).toBeNull();
});
