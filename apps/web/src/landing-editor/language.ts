import {
  LANDING_UNKNOWN_LANGUAGE,
  sourceLanguage,
  type LandingEditState
} from '@video-compressor/shared';
import { creditsCountKey, useI18n } from '../i18n';
import { languageDisplayName } from '../transcription/language';

/** The languages the landing already has; the one it came in stands first. */
export const landingLanguages = (state: LandingEditState): string[] => [
  ...new Set([sourceLanguage(state), ...state.languages])
];

/** The names and prices were looked for, and the language is known. */
export const isAnalyzed = (state: LandingEditState) => state.language !== null;

export function useWords() {
  const { t, language } = useI18n();
  return {
    t,
    locale: language,
    languageName: (code: string) =>
      code === LANDING_UNKNOWN_LANGUAGE
        ? t('landingEditorOriginal')
        : languageDisplayName(code, language),
    /** «5 чарунок» */
    price: (count: number) => t(creditsCountKey(language, count), { count })
  };
}
