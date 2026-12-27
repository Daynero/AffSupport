import { describe, expect, it } from 'vitest';
import { catalogDeleteConfirmKey, translate, type Language } from '../apps/web/src/i18n';
import {
  keptInTrash,
  keptMessage,
  reportOf,
  leavingSentence,
  standingSentence,
  toldBy
} from '../apps/web/src/team/deletionEffect';

/**
 * 20270221110000: a catalog waits in the trash for seven days. What is asked says the trash,
 * names what goes along, and nothing claims a kept file was erased.
 */

const t =
  (language: Language) =>
  (key: Parameters<typeof translate>[1], params = {}) =>
    translate(language, key, params);
const catalog = (id: string, name: string) => ({ id, name });

describe('what deleting says', () => {
  it('the manager asks about the trash', () => {
    expect(translate('uk', catalogDeleteConfirmKey('uk', 1), { count: 1 })).toBe(
      'Перемістити 1 вибраний каталог у кошик?'
    );
    expect(translate('en', catalogDeleteConfirmKey('en', 3), { count: 3 })).toBe(
      'Move 3 selected catalogs to the trash?'
    );
  });

  it('names what goes along and what stays, without what was chosen', () => {
    const effect = { leaving: [catalog('a', 'TR 1'), catalog('b', 'TR 2')], standing: [] };
    expect(leavingSentence(t('uk'), effect, ['a'])).toBe('Разом піде каталог «TR 2».');
    expect(leavingSentence(t('uk'), effect, ['a', 'b'])).toBe('');
    expect(standingSentence(t('uk'), [catalog('c', 'В')])).toBe(
      'Файл лишиться в кошику: його використовує каталог «В».'
    );
  });

  it('for good names what already lies in the trash too, within one limit for both', () => {
    const effect = {
      leaving: [catalog('a', 'TR 1')],
      standing: [],
      waiting: [catalog('b', 'TR 2')]
    };
    expect(leavingSentence(t('uk'), effect, [])).toBe('Разом піде каталог «TR 1».');
    expect(leavingSentence(t('uk'), effect, [], true)).toBe(
      'Разом підуть каталоги «TR 1», «TR 2».'
    );
    expect(toldBy(effect, []).withCatalogs).toEqual(['a', 'b']);
    // A catalog chosen itself has to be named too, and an unread effect still names it.
    expect(toldBy(effect, ['v']).withCatalogs).toEqual(['a', 'b', 'v']);
    expect(toldBy(null, ['v']).withCatalogs).toEqual(['v']);
    const many = Array.from({ length: 1000 }, (_, at) => catalog(`w${at}`, 'x'));
    expect(toldBy({ ...effect, waiting: many }, []).withCatalogs).toBeUndefined();
  });

  it('counts what stayed as not erased', () => {
    expect(keptInTrash({ deleted: 0, untoldCatalogs: 1 })).toBe(true);
    expect(keptInTrash({ deleted: 1, held: 1 })).toBe(true);
    expect(keptInTrash({ deleted: 1, remaining: 2 })).toBe(true);
    expect(keptInTrash({ deleted: 1, held: 0, remaining: 0 })).toBe(false);
    expect(keptMessage(t('uk'), { deleted: 0, held: 1 }, [catalog('c', 'В')])).toBe(
      'Файл лишився в кошику: його використовує каталог «В».'
    );
  });

  it('tells several deletes for good as one, and never says «nothing» after a part was erased', () => {
    expect(reportOf(t('uk'), [{ deleted: 1 }, undefined])).toEqual({ gone: 2, kept: null });
    expect(reportOf(t('uk'), ['trashed', { deleted: 2 }])).toEqual({
      gone: 1,
      kept: t('uk')('deleteKeptInTrash')
    });
    expect(reportOf(t('uk'), [{ deleted: 0, untoldCatalogs: 1 }])).toEqual({
      gone: 0,
      kept: t('uk')('deleteKeptUntold')
    });
    // A folder half erased before the server refused the rest.
    expect(reportOf(t('uk'), [{ deleted: 3, untoldCatalogs: 1 }]).kept).toBe(
      t('uk')('deleteEraseRefused')
    );
  });
});
