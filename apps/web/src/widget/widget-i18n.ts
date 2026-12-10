import { dictionaryFor, loadLanguage } from '../dictionaries';
import type { Language, Translate, TranslationKey } from '../i18n';

/**
 * The widget's words, from the application's own dictionaries (Finder widget).
 *
 * `i18n.ts` is not imported for its values: it brings analytics, and through it the Supabase
 * client, into a page that only needs a dozen strings. `dictionaries.ts` has no imports of its
 * own, so the widget loads the one language it shows and substitutes values the same way.
 */

/** `?lang=` from the shell first, then the reader's saved choice, then the system's languages. */
export function widgetLanguage(
  search: string,
  saved: string | null,
  browserLanguages: readonly string[]
): Language {
  const asked = new URLSearchParams(search).get('lang');
  if (asked === 'en' || asked === 'uk') return asked;
  if (saved === 'en' || saved === 'uk') return saved;
  // The same reading as `detectLanguage` in i18n.ts: a Russian-language system belongs, among
  // the people this product is for, to someone who reads Ukrainian far more readily than English.
  return browserLanguages.some(value => /^(uk|ru)\b/u.test(value.toLowerCase())) ? 'uk' : 'en';
}

export function loadWidgetLanguage(language: Language): Promise<void> {
  return loadLanguage(language);
}

export function widgetTranslator(language: Language): Translate {
  return (key: TranslationKey, values: Record<string, string | number> = {}) =>
    Object.entries(values).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
      dictionaryFor(language)?.[key] ?? key
    );
}
