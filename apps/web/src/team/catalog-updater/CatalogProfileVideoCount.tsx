import { useEffect, useRef, useState } from 'react';
import { CATALOG_VARIANT_COUNT_MAX } from '@video-compressor/shared';
import { FormField, Input } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
/**
 * The variation count's draft and its save, apart from where they are drawn: the catalog's card
 * keeps the one «Save» at the foot of the window, the standalone field keeps its own.
 */
export function useVideoCountDraft({
  value,
  productCount,
  videoCount = 1,
  disabled,
  onSave
}: {
  value: number;
  productCount: number;
  /** A catalog of several videos needs at least one variation per video (server: VARIATIONS_RANGE). */
  videoCount?: number;
  disabled: boolean;
  onSave(value: number): Promise<void>;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(String(value)),
    [pending, setPending] = useState(false),
    [error, setError] = useState<string | null>(null);
  const base = useRef(value),
    mounted = useRef(true),
    locked = useRef(false);
  const dirty = draft !== String(base.current),
    conflict = dirty && value !== base.current;
  useEffect(() => {
    if (!dirty) {
      base.current = value;
      setDraft(String(value));
    }
  }, [value, dirty]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // As many different videos as the catalog has products, and never more than a catalog shows.
  const limit = Math.min(productCount, CATALOG_VARIANT_COUNT_MAX);
  const minimum = Math.max(1, videoCount);
  const n = Number(draft),
    tooFew = draft !== '' && Number.isSafeInteger(n) && n < minimum && n >= 1,
    invalid = draft !== '' && (!Number.isSafeInteger(n) || n < minimum || n > limit);
  const reset = () => {
    base.current = value;
    setDraft(String(value));
    setError(null);
  };
  const save = async () => {
    if (locked.current || disabled || !dirty || conflict || !draft || invalid) return;
    locked.current = true;
    setPending(true);
    setError(null);
    try {
      await onSave(n);
      if (mounted.current) {
        base.current = n;
        setDraft(String(n));
      }
    } catch (cause) {
      if (mounted.current) setError(teamErrorMessageFor(cause, t));
    } finally {
      locked.current = false;
      if (mounted.current) setPending(false);
    }
  };
  const message = conflict
    ? t('catalogUpdaterProfileConflict')
    : tooFew
      ? t('launchVariationsRange')
      : invalid
        ? t('catalogVideoVariationLimit', { count: limit })
        : (error ?? undefined);
  return {
    draft,
    dirty,
    pending,
    message,
    canSave: !(disabled || pending || conflict || invalid || draft === ''),
    disabled: disabled || pending,
    save,
    reset,
    change: (text: string) => {
      if (!dirty) base.current = value;
      setDraft(text.replace(/[^\d]/gu, '').slice(0, 3));
      setError(null);
    }
  };
}

export type VideoCountDraft = ReturnType<typeof useVideoCountDraft>;

/** The field alone, for a window that holds the save itself. */
export function CatalogVideoCountField({ draft }: { draft: VideoCountDraft }) {
  const { t } = useI18n();
  return (
    <FormField error={draft.message}>
      <div className="catalog-card-line">
        <span>{t('catalogVideoVariationCount')}</span>
        <Input
          aria-label={t('catalogVideoVariationCount')}
          width="narrow"
          inputMode="numeric"
          value={draft.draft}
          disabled={draft.disabled}
          title={t('catalogVideoCountFuture')}
          onChange={event => draft.change(event.target.value)}
        />
      </div>
    </FormField>
  );
}
