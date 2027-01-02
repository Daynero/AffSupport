import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, FormField, Input, Popover, SegmentedControl } from '../../components/ui/index';
import { CATALOG_GROW_COUNT_MAX, clampedGrowCountText } from '../../api/team';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { useProductCountMax } from '../product-catalog/useProductCountMax';

/**
 * How many products an update adds (owner, 2026-12-04): the 1–5 draw, or the person's own number.
 * A draft keeps the number as typed, so an empty or unfinished field is not yet a value.
 */
export type GrowCountDraft = { mode: 'random' } | { mode: 'exact'; text: string };

export const growCountDraft = (value: number | null | undefined): GrowCountDraft =>
  value == null ? { mode: 'random' } : { mode: 'exact', text: String(value) };

/** The value a draft stands for: a number, null for the draw, undefined while it is not a number. */
export function growCountOf(draft: GrowCountDraft): number | null | undefined {
  if (draft.mode === 'random') return null;
  const value = Number(draft.text);
  return draft.text !== '' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= CATALOG_GROW_COUNT_MAX
    ? value
    : undefined;
}

/** The name of the growth setting as it is now: «1–5 new products», or the number. */
export function growLabel(
  t: ReturnType<typeof useI18n>['t'],
  count: number | null | undefined
): string {
  return count == null ? t('catalogUpdaterGrow') : t('catalogUpdaterGrowExact', { count });
}

/**
 * The two answers on one line, with the field beside «my number». Controlled; it saves nothing
 * itself.
 */
export function CatalogGrowCountChoice({
  draft,
  disabled,
  onChange,
  help,
  error,
  after
}: {
  draft: GrowCountDraft;
  disabled?: boolean;
  onChange: (draft: GrowCountDraft) => void;
  help?: string;
  error?: string;
  /** Stands on the same line, after the field: the outcome of the last save. */
  after?: ReactNode;
}) {
  const { t } = useI18n();
  // A Drive space's catalog holds 400, so it never grows by more (owner, 2026-12-05).
  const countMax = useProductCountMax();
  // The number last typed comes back when «my number» is chosen again in the same sitting.
  const typed = useRef(draft.mode === 'exact' ? draft.text : '3');
  if (draft.mode === 'exact' && draft.text !== '') typed.current = draft.text;
  // Clamped as typed, the field is either a number that will do or empty: then it says what will.
  const exact = draft.mode === 'exact';
  const invalid = exact && growCountOf(draft) === undefined;
  const range = t('productCatalogCountInvalid', { max: countMax.text });
  return (
    <FormField
      label={t('catalogGrowCountLabel')}
      help={exact ? [range, help].filter(Boolean).join(' ') : help}
      error={error ?? (invalid ? range : undefined)}
    >
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          label={t('catalogGrowCountLabel')}
          size="sm"
          value={draft.mode}
          disabled={disabled}
          options={[
            { value: 'random', label: t('catalogGrowCountRandom') },
            { value: 'exact', label: t('catalogGrowCountExact') }
          ]}
          onChange={mode => onChange(mode === 'random' ? { mode } : { mode, text: typed.current })}
        />
        {exact && (
          <Input
            aria-label={t('catalogGrowCountNumber')}
            aria-invalid={invalid || undefined}
            width="narrow"
            inputMode="numeric"
            value={draft.text}
            disabled={disabled}
            onChange={event =>
              onChange({
                mode: 'exact',
                text: clampedGrowCountText(event.target.value, countMax.max)
              })
            }
          />
        )}
        {after}
      </div>
    </FormField>
  );
}

/**
 * A catalog's own answer, in its settings window: saved on its own like the variation count,
 * and offered only while the catalog adds products at all.
 */
export function CatalogProfileGrowCount({
  value,
  disabled,
  onSave
}: {
  value: number | null;
  disabled: boolean;
  onSave(value: number | null): Promise<void>;
}) {
  const { t } = useI18n();
  const countMax = useProductCountMax();
  const [draft, setDraft] = useState<GrowCountDraft>(() => growCountDraft(value)),
    [pending, setPending] = useState(false),
    [error, setError] = useState<string | null>(null);
  const base = useRef(value),
    mounted = useRef(true),
    locked = useRef(false);
  const wanted = growCountOf(draft);
  const dirty =
    draft.mode === 'exact' ? draft.text !== String(base.current ?? '') : base.current !== null;
  // Someone else changed it while this draft was open: saving would overwrite their number.
  const conflict = dirty && value !== base.current;
  useEffect(() => {
    if (!dirty) {
      base.current = value;
      setDraft(growCountDraft(value));
    }
  }, [value, dirty]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const reset = () => {
    base.current = value;
    setDraft(growCountDraft(value));
    setError(null);
  };
  const save = async () => {
    if (locked.current || disabled || !dirty || conflict || wanted === undefined) return;
    locked.current = true;
    setPending(true);
    setError(null);
    try {
      await onSave(wanted);
      if (mounted.current) {
        base.current = wanted;
        setDraft(growCountDraft(wanted));
      }
    } catch (cause) {
      if (mounted.current) setError(teamErrorMessageFor(cause, t));
    } finally {
      locked.current = false;
      if (mounted.current) setPending(false);
    }
  };
  return (
    <div className="grid gap-2" data-testid="catalog-grow-count">
      <CatalogGrowCountChoice
        draft={draft}
        disabled={disabled || pending}
        help={t('catalogGrowCountFuture', { max: countMax.text })}
        error={conflict ? t('catalogUpdaterProfileConflict') : (error ?? undefined)}
        onChange={next => {
          if (!dirty) base.current = value;
          setDraft(next);
          setError(null);
        }}
      />
      {dirty && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            color="primary"
            size="sm"
            disabled={disabled || pending || conflict || wanted === undefined}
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

/**
 * The number beside the «+ products» toggle in the manager's row (owner, 2026-12-05: «не бачу
 * налаштувань щоб обрати скільки товарів додати»): it was only inside the catalog's settings.
 * «1–5» or the number; pressed, it opens the same choice.
 */
export function CatalogGrowCountButton({
  value,
  disabled,
  onSave,
  label
}: {
  value: number | null;
  disabled: boolean;
  onSave(value: number | null): Promise<void>;
  /** The card names the number in words beside its toggle: the words are the button. */
  label?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={anchor}
        size="sm"
        variant="ghost"
        className={label ? undefined : 'catalog-grow-count-button'}
        disabled={disabled}
        aria-label={`${label ?? t('catalogGrowCountLabel')}: ${value == null ? '1–5' : value}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(current => !current)}
      >
        {label ?? (value == null ? '1–5' : `+${value}`)}
      </Button>
      <Popover
        anchor={anchor}
        open={open}
        onClose={() => setOpen(false)}
        label={t('catalogGrowCountLabel')}
        placement="bottom-start"
        frequent
      >
        <div className="catalog-grow-count-popover">
          <CatalogProfileGrowCount
            value={value}
            disabled={disabled}
            onSave={async next => {
              await onSave(next);
              setOpen(false);
            }}
          />
        </div>
      </Popover>
    </>
  );
}
