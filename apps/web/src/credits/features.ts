import type { AiCreditFeature } from '@video-compressor/shared';
import type { Translate, TranslationKey } from '../i18n';

/** What a person calls each paid AI feature; a new one does not compile without its name here. */
const FEATURE_NAME: Record<AiCreditFeature, TranslationKey> = {
  transcript_translation: 'creditsFeatureTranslation',
  launch_assistant: 'creditsFeatureAssistant',
  video_inserts: 'creditsFeatureVideoInserts',
  reinsert_find: 'creditsFeatureReinsertFind',
  landing_analyze: 'creditsFeatureLandingAnalyze',
  landing_translate: 'creditsFeatureLandingTranslate',
  clip_looks: 'creditsFeatureClipLooks'
};

/** A feature the server has and this page does not yet know is shown by its id, not by another's name. */
export function creditFeatureName(feature: string, t: Translate): string {
  const key = (FEATURE_NAME as Partial<Record<string, TranslationKey>>)[feature];
  return key ? t(key) : feature;
}
