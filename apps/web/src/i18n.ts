import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analytics } from './analytics/service';
import type { en } from './locales/en';
import { pluralRules } from './lib/plural-rules';
import { repaint } from './lib/repaint';
import { dictionaryFor, isLanguageLoaded, loadLanguage } from './dictionaries';

export type Language = 'en' | 'uk';

export type TranslationKey = keyof typeof en;

/** The shape of `t`, for a component handed one rather than calling `useI18n` (moved here from the shim, 070). */
export type Translate = (key: TranslationKey, values?: Record<string, string | number>) => string;

export { isLanguageLoaded, loadLanguage };

export function detectLanguage(
  saved: string | null,
  browserLanguages: readonly string[]
): Language {
  if (saved === 'en' || saved === 'uk') return saved;
  // A browser set to Russian belongs, among the people this product is made
  // for, to someone who reads Ukrainian far more readily than English; the
  // first screen they see — sign-in, before any choice is saved — should not
  // be the one they have to translate.
  return browserLanguages.some(value => /^(uk|ru)\b/u.test(value.toLowerCase())) ? 'uk' : 'en';
}

export function translate(
  language: Language,
  key: TranslationKey,
  values: Record<string, string | number> = {}
) {
  // A language still on its way borrows whichever one is here; a key is the last resort, and
  // only reachable if the boot could not load any dictionary at all.
  const dictionary = dictionaryFor(language);
  return Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    dictionary?.[key] ?? key
  );
}

/**
 * Plural category for a count, from the platform's own rules.
 *
 * The hand-written version knew two forms, and Ukrainian has three: one file,
 * two files, five files. "2 файлів" was shown for every selection of two, three
 * or four — grammatically wrong, on a string a user sees every time they tick a
 * second checkbox.
 *
 * `Intl.PluralRules` is in every browser this application supports and it
 * already knows these rules for every language, including the ones we have not
 * translated into yet. Writing them out again would be reimplementing a table
 * that ships with the platform, and getting it wrong the same way.
 */
export function pluralCategory(language: Language, count: number): 'one' | 'few' | 'many' {
  const category = pluralRules(language).select(count);
  if (category === 'one') return 'one';
  if (category === 'few') return 'few';
  return 'many';
}

export function fileCountKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'chipFilesOne';
  return category === 'few' ? 'chipFilesFew' : 'chipFilesMany';
}

/** 090 — «2 відео» beside a button on the selection bar: what the button takes of the selection. */
export function videoCountKey(language: Language, count: number): TranslationKey {
  return pluralCategory(language, count) === 'one' ? 'teamCountVideoOne' : 'teamCountVideoMany';
}

/** 090 — «1 креатив», «3 креативи», «5 креативів»: the videos or pictures a launch takes. */
export function creativeCountKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'teamCountCreativeOne';
  return category === 'few' ? 'teamCountCreativeFew' : 'teamCountCreativeMany';
}

/** 090 — «Видалити 21 елемент?», «…3 елементи?», «…5 елементів?». */
export function deleteItemsManyTitleKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'deleteItemsManyTitleOne';
  return category === 'few' ? 'deleteItemsManyTitleFew' : 'deleteItemsManyTitleMany';
}

/** 090 — «Видалено 21 елемент», «…3 елементи», «…5 елементів»: the one summary of a delete. */
export function deletedManyKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'teamToastDeletedManyOne';
  return category === 'few' ? 'teamToastDeletedManyFew' : 'teamToastDeletedManyMany';
}

/** Ukrainian has three forms and the toolbar prints the number: "1 лендінгів" is not one. */
export function landingCountKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'landingQueueCountOne';
  return category === 'few' ? 'landingQueueCountFew' : 'landingQueueCount';
}

/** 091 — one of three forms of a counted word, by the count's own plural category. */
export function catalogContentCountKey(
  language: Language,
  count: number,
  keys: readonly [TranslationKey, TranslationKey, TranslationKey]
): TranslationKey {
  const category = pluralCategory(language, count);
  return category === 'one' ? keys[0] : category === 'few' ? keys[1] : keys[2];
}

/** 023 — "3 catalogs selected" in the updater's toolbar. */
export function catalogSelectedCountKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'catalogUpdaterSelectedOne';
  return category === 'few' ? 'catalogUpdaterSelectedFew' : 'catalogUpdaterSelectedMany';
}

/** 091 — «Налаштувати 1 каталог», «…3 каталоги», «…5 каталогів»: the title of the selection's window. */
export function catalogBulkTitleKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'catalogBulkTitleOne';
  return category === 'few' ? 'catalogBulkTitleFew' : 'catalogBulkTitleMany';
}

/** 1.4.3 — "Move 4 selected catalogs to the trash?", declined like every other count. */
export function catalogDeleteConfirmKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'catalogUpdaterDeleteConfirmOne';
  return category === 'few' ? 'catalogUpdaterDeleteConfirmFew' : 'catalogUpdaterDeleteConfirmMany';
}

/** 064 — «1 чернетка», «3 чернетки», «5 чернеток» on an assistant card. */
export function assistantDraftsKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'assistantDraftsOne';
  return category === 'few' ? 'assistantDraftsFew' : 'assistantDraftsMany';
}

/** 088 — «1 вставка», «3 вставки», «22 вставок»: the places found in a finished video. */
export function reinsertFoundKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'reinsertFoundOne';
  return category === 'few' ? 'reinsertFoundFew' : 'reinsertFoundMany';
}

/** «Додати варіацію», «Додати 2 варіації», «Додати 5 варіацій»: beside the ones there are. */
export function montageAddKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'montageAddOne';
  return category === 'few' ? 'montageAddFew' : 'montageAddMany';
}

/** 064 — «98 чарунок»: the AI balance, wherever it is shown. */
export function creditsCountKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'creditsCountOne';
  return category === 'few' ? 'creditsCountFew' : 'creditsCountMany';
}

/** The same count after «до»: «до 1 чарунки», «до 3 чарунок», «до 21 чарунки». */
export function creditsUpToKey(language: Language, count: number): TranslationKey {
  return pluralCategory(language, count) === 'one' ? 'creditsUpToOne' : 'creditsCountMany';
}

/** 071 — «1 хвилина», «54 хвилини», «45 хвилин»: an exact final-picture length, read aloud. */
export function restitchMinutesKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'teamRestitchValueExactOne';
  return category === 'few' ? 'teamRestitchValueExactFew' : 'teamRestitchValueExactMany';
}

/** 20261229400000 — «не більше 1 простору», «не більше 5 просторів» on Soty storage. */
export function spaceLimitKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'spaceStorageSpaceLimitOne';
  return category === 'few' ? 'spaceStorageSpaceLimitFew' : 'spaceStorageSpaceLimitMany';
}

/** 023 — "12 catalogs" on the updater's chip. */
export function catalogCountKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'catalogUpdaterChipCatalogsOne';
  return category === 'few' ? 'catalogUpdaterChipCatalogsFew' : 'catalogUpdaterChipCatalogsMany';
}

/** "Delete 1 task?" — the bulk delete question, declined like every other count. */
export function taskDeleteTitleKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'teamTaskBulkDeleteTitleOne';
  return category === 'few' ? 'teamTaskBulkDeleteTitleFew' : 'teamTaskBulkDeleteTitleMany';
}

/** «Видалити 3 монтажі?» — the Studio's own bulk delete question. */
export function studioRemoveTitleKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'studioRemoveManyOne';
  return category === 'few' ? 'studioRemoveManyFew' : 'studioRemoveMany';
}

/** 059 — "14 launches" beside a creative's emblem: "14 запусків", "2 запуски", "1 запуск". */
export function launchCountKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'creativeRankLaunchesOne';
  return category === 'few' ? 'creativeRankLaunchesFew' : 'creativeRankLaunchesMany';
}

/** 1.5.9 — the picker of a catalog launch takes several: "Обрати 3 креативи". */
export function creativeSelectKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'launchesSelectCreativesOne';
  return category === 'few' ? 'launchesSelectCreativesFew' : 'launchesSelectCreativesMany';
}

/** «14 креативів» — the count of a generated Launch's creatives. */
export function launchCreativeCountKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'launchResultCreativesOne';
  return category === 'few' ? 'launchResultCreativesFew' : 'launchResultCreativesMany';
}

/** «Згенерувати 3 каталоги» — the quick catalogs button names what it will make. */
export function quickCatalogCountKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'quickCatalogGenerateOne';
  return category === 'few' ? 'quickCatalogGenerateFew' : 'quickCatalogGenerateMany';
}

/** «140 товарів». */
export function launchProductCountKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'launchResultProductsOne';
  return category === 'few' ? 'launchResultProductsFew' : 'launchResultProductsMany';
}

/** «по 10 товарів кожен» — every creative holds the same share. */
export function launchEachProductKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'launchResultEachProductOne';
  return category === 'few' ? 'launchResultEachProductFew' : 'launchResultEachProductMany';
}

export function selectedCountKey(language: Language, count: number): TranslationKey {
  const category = pluralCategory(language, count);
  if (category === 'one') return 'selectedOne';
  return category === 'few' ? 'selectedFew' : 'selectedMany';
}

export function syncProfileLanguage(language: Language) {
  if (typeof window === 'undefined') return;
  // A choice made on this browser takes precedence over an older profile value.
  const saved = localStorage.getItem('language');
  if (saved === 'en' || saved === 'uk') language = saved;
  localStorage.setItem('language', language);
  document.documentElement.lang = language;
  analytics.setLocale(language);
  window.dispatchEvent(new CustomEvent('wishly-language-changed', { detail: language }));
}

/** The language this browser will be shown in, before anything has rendered. */
export function initialLanguage(): Language {
  return detectLanguage(
    typeof localStorage === 'undefined' ? null : localStorage.getItem('language'),
    typeof navigator === 'undefined'
      ? ['en']
      : navigator.languages?.length
        ? navigator.languages
        : [navigator.language]
  );
}

/** A language the person chose has not arrived; `LanguageFailure` says so. */
export const LANGUAGE_FAILED_EVENT = 'soty-language-failed';
export const sayLanguageFailed = () => window.dispatchEvent(new Event(LANGUAGE_FAILED_EVENT));

/** Runs `apply` once `language` is here: at once when it already is, so a switch between two loaded languages stays synchronous. */
export function whenLoaded(
  language: Language,
  apply: () => void,
  failed: () => void = () => undefined
) {
  if (isLanguageLoaded(language)) apply();
  else void loadLanguage(language).then(apply, failed);
}

/** A switch the person made that the local app has not heard yet (api/interface-language.ts). */
export const LANGUAGE_FOR_APP_KEY = 'soty-language-for-app';

export function useI18n() {
  const [language, update] = useState<Language>(initialLanguage);
  const languageRef = useRef(language);
  languageRef.current = language;
  useEffect(() => {
    // Every component that shows text comes through here as it appears. Writing the attribute,
    // even with the value it has, makes the browser work out the styles of the whole page again.
    if (document.documentElement.lang !== language) document.documentElement.lang = language;
  }, [language]);
  useEffect(() => {
    const sync = (event: Event) => {
      const next =
        event instanceof CustomEvent
          ? event.detail
          : event instanceof StorageEvent
            ? event.newValue
            : null;
      if (next === 'en' || next === 'uk') whenLoaded(next, () => update(next));
    };
    window.addEventListener('wishly-language-changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('wishly-language-changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const setLanguage = useCallback((next: Language) => {
    localStorage.setItem('language', next);
    if (languageRef.current === next) return;
    const apply = () => {
      // A second choice made while this one was loading wins.
      if (languageRef.current === next || localStorage.getItem('language') !== next) return;
      languageRef.current = next;
      localStorage.setItem(LANGUAGE_FOR_APP_KEY, next);
      // Every word of the page changes at once: one dissolve, not a cut (owner, 2026-12-22).
      repaint(() => {
        update(next);
        window.dispatchEvent(new CustomEvent('wishly-language-changed', { detail: next }));
      });
      analytics.setLocale(next);
      analytics.track('language_changed', { language: next });
    };
    whenLoaded(next, apply, () => {
      if (languageRef.current === next || localStorage.getItem('language') !== next) return;
      // The page stays in its language, and so does the next visit.
      localStorage.setItem('language', languageRef.current);
      sayLanguageFailed();
    });
  }, []);
  const t = useMemo(
    () => (key: TranslationKey, values?: Record<string, string | number>) =>
      translate(language, key, values),
    [language]
  );
  return { language, setLanguage, t };
}
