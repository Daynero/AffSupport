import type { Language } from '../i18n';
import { widgetStrings, type WidgetKey, type WidgetTranslate } from './widget-strings';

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

export function widgetTranslator(language: Language): WidgetTranslate {
  const strings = widgetStrings[language];
  return (key: WidgetKey, values: Record<string, string | number> = {}) =>
    Object.entries(values).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
      strings[key]
    );
}
