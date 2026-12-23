import { Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import type { InlineChangeState } from './useCatalogInlineChanges';

/** A change that is not on the server, or may not be, with its one way on: in the row and card. */
export function CatalogSaveProblem({
  state,
  className,
  disabled,
  onCheck,
  onRetry
}: {
  state: InlineChangeState | undefined;
  className?: string;
  /** The settings cannot be written now (a running round); a check still can be asked for. */
  disabled?: boolean;
  onCheck: () => void;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  if (!state || !['error', 'conflict', 'unknown'].includes(state.phase)) return null;
  const unknown = state.phase === 'unknown';
  const notSaved = state.phase === 'error' && state.code === 'NOT_SAVED';
  return (
    <div className={`catalog-row-error${className ? ` ${className}` : ''}`} role="alert">
      {unknown
        ? t('catalogIconsUnknown')
        : state.phase === 'conflict'
          ? t('catalogIconsConflict')
          : notSaved
            ? t('catalogIconsNotSaved')
            : teamErrorMessageFor({ code: state.code }, t)}
      <Button
        size="sm"
        variant="ghost"
        disabled={!unknown && disabled}
        onClick={unknown ? onCheck : onRetry}
      >
        {t(
          unknown
            ? 'catalogIconsCheck'
            : notSaved
              ? 'catalogUpdaterRetry'
              : 'catalogIconsRetryIntent'
        )}
      </Button>
    </div>
  );
}
