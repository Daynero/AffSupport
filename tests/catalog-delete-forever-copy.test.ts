import { describe, expect, it } from 'vitest';
import { catalogDeleteConfirmKey, translate, type Language } from '../apps/web/src/i18n';

/**
 * Owner, 2026-12-05: «з якою логікою ми відправляємо каталог в корзину а відос видаляємо? …
 * Тому видаляємо все одразу, попередження відповідно змінити». In a space on Soty storage a
 * catalog is deleted at once and for good (20261227220000), and every question about it says so:
 * no trash, no thirty days, no megabytes of «shared».
 */

const ask = (language: Language, count: number, forever: boolean) =>
  translate(language, catalogDeleteConfirmKey(language, count, forever), { count });

describe('what deleting a catalog asks', () => {
  it('a Drive space still moves its catalogs to the trash', () => {
    expect(ask('uk', 1, false)).toBe('Перемістити 1 вибраний каталог у кошик?');
    expect(ask('en', 3, false)).toBe('Move 3 selected catalogs to the trash?');
  });

  it('a space on Soty storage says it is for good, in every plural', () => {
    expect(ask('uk', 1, true)).toContain('Видалити 1 вибраний каталог назавжди?');
    expect(ask('uk', 3, true)).toContain('Видалити 3 вибрані каталоги назавжди?');
    expect(ask('uk', 7, true)).toContain('Видалити 7 вибраних каталогів назавжди?');
    expect(ask('en', 1, true)).toContain('Delete 1 selected catalog forever?');
    expect(ask('en', 7, true)).toContain('Delete 7 selected catalogs forever?');
    for (const language of ['uk', 'en'] as const)
      for (const count of [1, 3, 7])
        expect(ask(language, count, true)).not.toMatch(/кошик|trash|30/iu);
  });

  it('the storage list and the video’s own catalogs ask the same, and name what stays', () => {
    for (const language of ['uk', 'en'] as const) {
      const body = translate(language, 'spaceStorageDeleteCatalogBody', { size: '26,4 MB' });
      expect(body).toContain('26,4 MB');
      expect(body).not.toMatch(/кошик|trash|30|\{shared\}/iu);
      expect(translate(language, 'spaceStorageDeleteCatalogSharedNote')).not.toMatch(/MB|\{/u);
      expect(translate(language, 'catalogSpaceDeleteBody', { name: 'TR 1' })).toContain('TR 1');
    }
    expect(translate('uk', 'spaceStorageDeleteCatalogBody', { size: '26,4 MB' })).toBe(
      'Каталог і його відео для реклами буде видалено назавжди. Оригінал відео лишиться у просторі. Звільниться 26,4 MB.'
    );
  });
});
