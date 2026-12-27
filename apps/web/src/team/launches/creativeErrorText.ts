import type { TranslationKey } from '../../i18n.js';
import { teamErrorMessageFor } from '../errors.js';
import type { CreativePickError } from './creativeDelivery.js';

/** Why a creative was not taken, in the words the picker and the toasts share. */
export function creativeErrorText(
  error: CreativePickError,
  t: (key: TranslationKey) => string
): string {
  switch (error.kind) {
    case 'upload':
      return teamErrorMessageFor(error.cause, t);
    case 'mixed':
      return t('launchCreativesMixed');
    case 'duplicate':
      return t('launchCreativeDuplicate');
    case 'limit':
      return t('launchCreativesLimit');
    case 'oversize':
      return t('launchCreativeVideoSizeLimit');
    case 'selection':
      return t('launchesOneFile');
  }
}
