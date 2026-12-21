import { Check, LoaderCircle } from 'lucide-react';
import { ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import type { InlineChangeState } from './useCatalogInlineChanges';

/** «Saving…» and «Saved» beside a catalog's name and in its card: the same mark in both. */
export function CatalogSaveIndicator({ state }: { state: InlineChangeState | undefined }) {
  const { t } = useI18n();
  const text =
    state?.phase === 'pending'
      ? t('catalogIconsSaving')
      : state?.phase === 'saved'
        ? t('catalogIconsSaved')
        : undefined;
  return (
    <span
      className="catalog-save-indicator"
      role="status"
      data-phase={state?.phase}
      aria-label={text}
      title={text}
    >
      {state?.phase === 'pending' ? (
        <LoaderCircle
          size={16}
          strokeWidth={ICON_STROKE}
          className="is-spinning"
          aria-hidden="true"
        />
      ) : state?.phase === 'saved' ? (
        <Check size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
      ) : null}
    </span>
  );
}
