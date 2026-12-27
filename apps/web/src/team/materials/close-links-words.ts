import { useCallback } from 'react';
import { pluralCategory, translate, useI18n, type Language, type TranslationKey } from '../../i18n';

/**
 * The words of «Закрити посилання» once its window is open. Not in the site's locale files: every
 * reader downloads those before the first screen, and these come with the window's own chunk. What
 * the menu and a row say before that (`materialActionClose…`, `openLinkMark`) stays there.
 */
const en = {
  closeLinksTitle: 'Close links',
  closeLinksTitleOne: 'Close {count} link?',
  closeLinksTitleFew: 'Close {count} links?',
  closeLinksTitleMany: 'Close {count} links?',
  closeLinksDoneOne: '{count} link closed.',
  closeLinksDoneFew: '{count} links closed.',
  closeLinksDoneMany: '{count} links closed.',
  closeLinksInAdsOne: 'Also close the {count} used in catalogs or launches',
  closeLinksInAdsFew: 'Also close the {count} used in catalogs or launches',
  closeLinksInAdsMany: 'Also close the {count} used in catalogs or launches',
  closeLinksOthersOne: '{count} link of another member stays open.',
  closeLinksOthersFew: '{count} links of other members stay open.',
  closeLinksOthersMany: '{count} links of other members stay open.',
  closeLinksLeftOne: '{count} link is still open.',
  closeLinksLeftFew: '{count} links are still open.',
  closeLinksLeftMany: '{count} links are still open.',
  closeLinksBody: 'The old addresses will no longer open.',
  closeLinksConfirm: 'Close links',
  closeLinksFinish: 'Done',
  closeLinksNothing: 'There are no open links.',
  closeLinksCounting: 'Counting links…',
  closeLinksProgress: '{closed} of {total} closed',
  closeLinksStopped: 'Some links are still open'
};

const uk: Record<keyof typeof en, string> = {
  closeLinksTitle: 'Закрити посилання',
  closeLinksTitleOne: 'Закрити {count} посилання?',
  closeLinksTitleFew: 'Закрити {count} посилання?',
  closeLinksTitleMany: 'Закрити {count} посилань?',
  closeLinksDoneOne: 'Закрито {count} посилання.',
  closeLinksDoneFew: 'Закрито {count} посилання.',
  closeLinksDoneMany: 'Закрито {count} посилань.',
  closeLinksInAdsOne: 'Закрити й те {count}, що стоїть у каталогах або запусках',
  closeLinksInAdsFew: 'Закрити й ті {count}, що стоять у каталогах або запусках',
  closeLinksInAdsMany: 'Закрити й ті {count}, що стоять у каталогах або запусках',
  closeLinksOthersOne: '{count} посилання іншого учасника лишиться відкритим.',
  closeLinksOthersFew: '{count} посилання інших учасників лишаться відкритими.',
  closeLinksOthersMany: '{count} посилань інших учасників лишаться відкритими.',
  closeLinksLeftOne: '{count} посилання лишилось відкритим.',
  closeLinksLeftFew: '{count} посилання лишились відкритими.',
  closeLinksLeftMany: '{count} посилань лишились відкритими.',
  closeLinksBody: 'Старі адреси більше не відкриються.',
  closeLinksConfirm: 'Закрити посилання',
  closeLinksFinish: 'Готово',
  closeLinksNothing: 'Відкритих посилань немає.',
  closeLinksCounting: 'Рахуємо посилання…',
  closeLinksProgress: 'Закрито {closed} з {total}',
  closeLinksStopped: 'Закрито не всі посилання'
};

export const closeLinksWords = { en, uk };

export type CloseLinksWord = keyof typeof en;

/** «Закрити 24 посилання?», «…25 посилань?», and the same words once it is done. */
export function closeLinksKey(
  language: Language,
  count: number,
  say: 'title' | 'done' | 'ads' | 'others' | 'left'
): CloseLinksWord {
  const category = pluralCategory(language, count);
  const form = category === 'one' ? 'One' : category === 'few' ? 'Few' : 'Many';
  const stem = {
    title: 'closeLinksTitle',
    done: 'closeLinksDone',
    ads: 'closeLinksInAds',
    others: 'closeLinksOthers',
    left: 'closeLinksLeft'
  } as const;
  return `${stem[say]}${form}`;
}

const own = (key: string): key is CloseLinksWord => Object.hasOwn(en, key);

export function translateCloseLinks(
  language: Language,
  key: CloseLinksWord | TranslationKey,
  values: Record<string, string | number> = {}
): string {
  if (!own(key)) return translate(language, key, values);
  return Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    closeLinksWords[language][key]
  );
}

/** `t` of the site, which also knows the words above. */
export function useCloseLinksWords() {
  const { language } = useI18n();
  const t = useCallback(
    (key: CloseLinksWord | TranslationKey, values?: Record<string, string | number>) =>
      translateCloseLinks(language, key, values),
    [language]
  );
  return { t, language };
}
