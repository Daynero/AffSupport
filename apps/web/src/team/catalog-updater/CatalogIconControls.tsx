import { isR2Space } from '../../api/space-storage';
import { useProductCountMax } from '../product-catalog/useProductCountMax';
import { useLegacyCatalogImageSettings, useOptionalTeam } from '../TeamContext';
import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { Clapperboard, CloudUpload, Link, Image, Type, ListPlus, LoaderCircle } from 'lucide-react';
import type { CatalogUpdateProfile } from '@video-compressor/shared';
import { IdLettersIcon } from './IdLettersIcon';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { spaceRouteFor } from '../SpaceSettingsLink';
import { PictoToggle, Tooltip } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import type { CatalogField, InlineChangeState } from './useCatalogInlineChanges';
import type { CatalogVideoR2Row } from '../product-catalog/useCatalogVideoR2Team';
import { teamErrorMessageFor } from '../errors';
import { CatalogGrowCountButton, growLabel } from './CatalogGrowCount';
import { catalogFieldAllowed } from './catalogFieldAllowed';

type Translate = ReturnType<typeof useI18n>['t'];

/** One sentence for the settings panel: where the catalog's video link is now (050). */
export function catalogVideoR2Sentence(row: CatalogVideoR2Row, t: Translate): string {
  if (row.link === 'r2' && row.enabled) return t('catalogVideoR2PanelReady');
  // Every reason message already says that the Drive link stays.
  if (row.reason) return teamErrorMessageFor({ code: row.reason }, t);
  // The copy is done; only the sheet write is left, which the copy does not control.
  if (row.copyState === 'ready') return t('catalogVideoR2PanelCopied');
  return t('catalogVideoR2PanelPending');
}

/** Where the catalog's link is now, in the words the tooltip uses (050). */
export function catalogVideoR2Status(row: CatalogVideoR2Row, t: Translate): string {
  if (row.link === 'r2' && row.enabled) return t('catalogVideoR2StatusR2');
  // Turned off, but the cells still hold the R2 link until the Drive links are back.
  if (!row.enabled && row.link === 'r2') return t('catalogVideoR2StatusReturning');
  if (!row.enabled) return t('catalogVideoR2StatusDrive');
  if (row.reason) return teamErrorMessageFor({ code: row.reason }, t);
  if (row.copyState === 'ready') return t('catalogVideoR2StatusCopied');
  return t('catalogVideoR2StatusPending');
}

export const CATALOG_FIELDS = [
  {
    field: 'restitch',
    icon: Clapperboard,
    label: 'catalogUpdaterRestitch',
    effect: 'catalogUpdaterRestitchEffect'
  },
  {
    field: 'refreshImages',
    icon: Image,
    label: 'catalogUpdaterRefreshImages',
    effect: 'catalogUpdaterImagesEffect'
  },
  {
    field: 'randomLinkVariation',
    icon: Link,
    label: 'catalogRandomLinkVariation',
    effect: 'catalogUpdaterLinkVariationEffect'
  },
  // Owner, 2026-12-05: its own button between the video and the texts. On is «change», the
  // default; off keeps the IDs the products carry.
  {
    field: 'changeIds',
    icon: IdLettersIcon,
    label: 'catalogUpdaterIds',
    effect: 'catalogUpdaterIdsEffect'
  },
  {
    field: 'refreshTexts',
    icon: Type,
    label: 'catalogUpdaterRefreshTexts',
    effect: 'catalogUpdaterTextsEffect'
  },
  {
    field: 'growProducts',
    icon: ListPlus,
    label: 'catalogUpdaterGrow',
    effect: 'catalogUpdaterGrowEffect'
  }
] as const;

/**
 * The places of the row's toggles, in order (091): the same toggle stands on the same vertical in
 * every row. A toggle the catalog does not have leaves its place empty; one the space never has
 * (the link variation in R2) has no place at all. The images' place is kept while the space's
 * picture policy is still unread, so the set does not jump when it arrives.
 */
export type CatalogToggleSlot = (typeof CATALOG_FIELDS)[number]['field'] | 'growCount' | 'videoR2';

/**
 * Whether the list keeps a place for the growth value's tile: only when some catalog in it has
 * one, so a space where none does has no empty place between the toggles and the schedule.
 */
export const CatalogGrowSlotContext = createContext(true);

export function useCatalogToggleSlots(own?: boolean): readonly CatalogToggleSlot[] {
  const fromList = useContext(CatalogGrowSlotContext);
  const growSlot = own ?? fromList;
  const activeTeamId = useOptionalTeam()?.activeTeamId;
  const spaceR2 = Boolean(activeTeamId && isR2Space(activeTeamId));
  const legacyImages = useLegacyCatalogImageSettings();
  return useMemo(
    () => [
      ...CATALOG_FIELDS.map(({ field }) => field).filter(
        field =>
          (legacyImages || field !== 'refreshImages') &&
          (!spaceR2 || field !== 'randomLinkVariation')
      ),
      ...(growSlot ? ['growCount' as const] : []),
      ...(spaceR2 ? [] : ['videoR2' as const])
    ],
    [legacyImages, spaceR2, growSlot]
  );
}

export function CatalogIconControls({
  profile,
  name,
  disabledReason,
  state,
  restitchProgress,
  updatePending,
  restitching,
  onChange,
  onReadiness,
  videoR2,
  onGrowCount
}: {
  profile: CatalogUpdateProfile;
  name: string;
  disabledReason?: string;
  state?: InlineChangeState;
  restitchProgress?: number | null;
  /**
   * Whether an update is running now. Without one nothing is preparing a video yet, so "waiting
   * for video preparation" read as a stuck job on a catalog nobody had asked to update (1.4.3).
   * Absent keeps the waiting wording.
   */
  updatePending?: boolean;
  /**
   * The running round is stitching this catalog's video now. The profile's own status lags the
   * round and still says «waiting», so without this the icon read «Очікуємо підготовку відео…»
   * through the whole stitch.
   */
  restitching?: boolean;
  onChange: (field: CatalogField, value: boolean) => void;
  onReadiness?: () => void;
  /** 050: the catalog's R2 option, saved on its own; absent while R2 is unavailable. */
  videoR2?: { row: CatalogVideoR2Row; disabledReason?: string; onToggle: (next: boolean) => void };
  /** Saves how many products an update adds; with it, the number stands beside the toggle. */
  onGrowCount?: (value: number | null) => Promise<void>;
}) {
  const activeTeamId = useOptionalTeam()?.activeTeamId;
  const spaceR2 = Boolean(activeTeamId && isR2Space(activeTeamId));
  const slots = useCatalogToggleSlots();
  // 062: several videos keep restitch and texts; images keep texts (R2 is separate).
  // In an R2 space several videos also add products, while they re-stitch.
  const fieldsHere = new Set(
    CATALOG_FIELDS.filter(({ field }) => catalogFieldAllowed(profile, field, { r2: spaceR2 })).map(
      ({ field }) => field
    )
  );
  const hasGrowCount = Boolean(
    onGrowCount && profile.growProducts && profile.growCount !== undefined
  );
  /** What this catalog actually shows, in the order of its places: the arrow keys walk these. */
  const present = slots.filter(slot =>
    slot === 'videoR2' ? Boolean(videoR2) : slot === 'growCount' ? false : fieldsHere.has(slot)
  );
  const { t } = useI18n();
  const count = present.length;
  const group = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const activeIndex = Math.min(active, Math.max(0, count - 1));
  const pending = state?.phase === 'pending';
  const reported = !profile.restitch ? 'off' : (profile.restitchStatus ?? 'waiting');
  const videoState = reported === 'waiting' && restitching ? 'preparing' : reported;
  const measured = typeof restitchProgress === 'number' && Number.isFinite(restitchProgress);
  // Processing completion is not proof that the finalized spare can be consumed.
  const percent =
    videoState === 'ready'
      ? 100
      : videoState === 'preparing' && measured
        ? Math.min(99, Math.max(0, restitchProgress))
        : 0;
  /*
   * An R2 catalog of several creatives or variations never keeps a spare video (760000): a manual
   * update stitches each creative's video itself and swaps it in. «Not prepared» would read as
   * a fault on a catalog that is fine; the label says what happens instead.
   */
  const stitchedOnUpdate =
    spaceR2 && ((profile.creatives?.length ?? 1) > 1 || (profile.videoVariantCount ?? 1) > 1);
  const videoLabel =
    videoState === 'ready'
      ? t('catalogSpareVideoReady')
      : videoState === 'preparing'
        ? `${t('catalogRunPreparingVideo')}${measured ? ` · ${Math.round(percent)}%` : ''}`
        : videoState === 'blocked'
          ? t('catalogRunNextVideoFailed')
          : updatePending === false
            ? t(stitchedOnUpdate ? 'catalogRunVideoOnUpdate' : 'catalogRunVideoNotPrepared')
            : t('catalogRunVideoWaiting');

  const empty = (key: string) => (
    <span key={key} className="catalog-icon-slot" aria-hidden="true" />
  );

  const renderField = (field: (typeof CATALOG_FIELDS)[number]['field']): ReactNode => {
    const entry = CATALOG_FIELDS.find(candidate => candidate.field === field)!;
    const Icon = entry.icon;
    const index = present.indexOf(field);
    const selected = profile[field] === true;
    const waiting = pending && state.field === field;
    // The growth icon says the catalog's own number when it has one.
    const fieldLabel = field === 'growProducts' ? growLabel(t, profile.growCount) : t(entry.label);
    const description = `${fieldLabel} · ${t(selected ? 'catalogUpdaterBulkOn' : 'catalogUpdaterBulkOff')}${field === 'restitch' && selected ? ` · ${videoLabel}` : ''}${disabledReason ? ` · ${disabledReason}` : ''}`;
    return (
      <div
        key={field}
        className={`fit-mode-pictos is-single${field === 'restitch' ? ' catalog-video-toggle' : ''}`}
      >
        <Tooltip asChild label={description} disabled={pending}>
          <PictoToggle
            pressed={selected}
            unavailable={Boolean(disabledReason)}
            busy={waiting}
            fill={field === 'restitch' ? percent / 100 : undefined}
            data-video-state={field === 'restitch' ? videoState : undefined}
            tabIndex={activeIndex === index ? 0 : -1}
            aria-label={`${description}: ${name}`}
            data-catalog-field={field}
            onFocus={() => setActive(index)}
            onClick={() => {
              if (!disabledReason) onChange(field, !selected);
              else onReadiness?.();
            }}
          >
            {waiting ? (
              <LoaderCircle
                size={ICON_SIZE}
                strokeWidth={ICON_STROKE}
                className="is-spinning"
                aria-hidden="true"
              />
            ) : (
              <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            )}
          </PictoToggle>
        </Tooltip>
        {field === 'restitch' && videoState === 'preparing' && (
          <span
            className="sr-only"
            role="progressbar"
            aria-label={`${t('catalogRunPreparingVideo')}: ${name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={measured ? percent : undefined}
            aria-valuetext={videoLabel}
          />
        )}
      </div>
    );
  };

  const renderVideoR2 = (): ReactNode => {
    if (!videoR2) return empty('videoR2');
    const { row, disabledReason: r2Disabled, onToggle } = videoR2;
    const index = present.indexOf('videoR2');
    const error = row.error ? teamErrorMessageFor(row.error, t) : null;
    const description = [
      t('catalogVideoR2Toggle'),
      t(row.enabled ? 'catalogUpdaterBulkOn' : 'catalogUpdaterBulkOff'),
      catalogVideoR2Status(row, t),
      ...(error ? [error] : []),
      ...(r2Disabled ? [r2Disabled] : [])
    ].join(' · ');
    return (
      <div key="videoR2" className="fit-mode-pictos is-single catalog-video-r2-toggle">
        <Tooltip asChild label={description} disabled={row.pending}>
          <PictoToggle
            pressed={row.enabled}
            unavailable={Boolean(r2Disabled) || row.pending}
            busy={row.pending}
            data-video-r2-state={
              !row.enabled
                ? 'off'
                : row.link === 'r2'
                  ? 'ready'
                  : row.reason
                    ? 'blocked'
                    : 'preparing'
            }
            tabIndex={activeIndex === index ? 0 : -1}
            aria-invalid={error ? true : undefined}
            aria-label={`${description}: ${name}`}
            data-catalog-field="copyVideoToR2"
            onFocus={() => setActive(index)}
            onClick={() => {
              if (!r2Disabled && !row.pending) onToggle(!row.enabled);
            }}
          >
            {row.pending ? (
              <LoaderCircle
                size={ICON_SIZE}
                strokeWidth={ICON_STROKE}
                className="is-spinning"
                aria-hidden="true"
              />
            ) : (
              <CloudUpload size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            )}
          </PictoToggle>
        </Tooltip>
      </div>
    );
  };

  return (
    <div className="catalog-icon-group">
      <div
        className="catalog-icon-toolbar"
        role="toolbar"
        aria-label={`${t('catalogUpdaterWhat')}: ${name}`}
        ref={group}
        onKeyDown={event => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          // Only the toggles move along the row. The growth field's popover is rendered in a
          // portal but its events still reach this handler: its arrows belong to its input.
          const from = event.target as HTMLElement;
          if (
            !event.currentTarget.contains(from) ||
            from.closest('input, textarea, [role="radiogroup"]') ||
            !from.closest('button')
          )
            return;
          const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
          if (!delta && event.key !== 'Home' && event.key !== 'End') return;
          event.preventDefault();
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? count - 1
                : (activeIndex + delta + count) % count;
          setActive(next);
          const toggles = group.current?.querySelectorAll<HTMLButtonElement>(
            'button[data-catalog-field]'
          );
          toggles?.[next]?.focus();
        }}
      >
        {slots.map(slot => {
          if (slot === 'videoR2') return renderVideoR2();
          if (slot === 'growCount')
            return hasGrowCount && onGrowCount ? (
              <CatalogGrowCountButton
                key="growCount"
                value={profile.growCount ?? null}
                disabled={Boolean(disabledReason)}
                onSave={onGrowCount}
              />
            ) : (
              empty('growCount')
            );
          return fieldsHere.has(slot) ? renderField(slot) : empty(slot);
        })}
      </div>
    </div>
  );
}

export function CatalogIconLegend({
  teamId,
  onOpenSettings,
  videoR2 = false,
  growCount,
  ids = false
}: {
  teamId: string;
  onOpenSettings: (href: string) => void;
  /** List the ID button only where the server offers the choice. */
  ids?: boolean;
  /** One catalog's own number of new products: its legend then says the number, not 1–5. */
  growCount?: number | null;
  /** 050: list the R2 icon only where the option is offered. */
  videoR2?: boolean;
}) {
  const legacyImages = useLegacyCatalogImageSettings();
  const fields = CATALOG_FIELDS.filter(
    ({ field }) =>
      (legacyImages || field !== 'refreshImages') &&
      (!isR2Space(teamId) || field !== 'randomLinkVariation') &&
      (ids || field !== 'changeIds')
  );
  const { t } = useI18n();
  const countMax = useProductCountMax(teamId);
  const linkedEffect = (field: CatalogField, effect: Parameters<typeof t>[0]) => {
    if (field !== 'restitch') return t(effect, { max: countMax.text });
    const [before, after] = t('catalogLegendRestitch', { settings: '[[settings]]' }).split(
      '[[settings]]'
    );
    const href = spaceRouteFor(teamId, { kind: 'settings', tab: 'restitch' });
    return (
      <>
        {before}
        <a
          href={href}
          onClick={event => {
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            onOpenSettings(href);
          }}
        >
          {t('catalogLegendSettings')}
        </a>
        {after}
      </>
    );
  };
  return (
    <div className="catalog-icon-legend">
      {fields.map(({ field, icon: Icon, label, effect }) => (
        <div key={field}>
          <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          <span>
            <strong>{field === 'growProducts' ? growLabel(t, growCount) : t(label)}</strong>
            <small>
              {field === 'growProducts' && growCount != null
                ? t('catalogUpdaterGrowEffectExact', { count: growCount, max: countMax.text })
                : linkedEffect(field, effect)}
            </small>
          </span>
        </div>
      ))}
      {videoR2 && (
        <div>
          <CloudUpload size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          <span>
            <strong>{t('catalogVideoR2Toggle')}</strong>
            <small>{t('catalogVideoR2Legend')}</small>
          </span>
        </div>
      )}
      <p>{t('catalogIconsLegendHint')}</p>
    </div>
  );
}
