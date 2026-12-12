import { useEffect, useRef, useState } from 'react';
import { CATALOG_VARIANT_COUNT_MAX } from '@video-compressor/shared';
import { Button, FormField, Input } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
export function CatalogProfileVideoCount({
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
  return (
    <div className="team-updater-filter-field">
      <FormField
        label={t('catalogVideoVariationCount')}
        help={t('catalogVideoCountFuture')}
        error={
          conflict
            ? t('catalogUpdaterProfileConflict')
            : tooFew
              ? t('launchVariationsRange')
              : invalid
                ? t('catalogVideoVariationLimit', { count: limit })
                : (error ?? undefined)
        }
      >
        <Input
          aria-label={t('catalogVideoVariationCount')}
          width="narrow"
          inputMode="numeric"
          value={draft}
          disabled={disabled || pending}
          onChange={event => {
            if (!dirty) base.current = value;
            setDraft(event.target.value.replace(/[^\d]/gu, '').slice(0, 3));
            setError(null);
          }}
        />
      </FormField>
      {dirty && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            color="primary"
            size="sm"
            disabled={disabled || pending || conflict || invalid || draft === ''}
            loading={pending}
            onClick={() => void save()}
          >
            {t('catalogUpdaterSaveProfile')}
          </Button>
          <Button color="neutral" size="sm" variant="ghost" disabled={pending} onClick={reset}>
            {t('cancel')}
          </Button>
        </div>
      )}
    </div>
  );
}
