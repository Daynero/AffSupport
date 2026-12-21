import { useEffect, useRef, useState } from 'react';
import { ListPlus } from 'lucide-react';
import { isR2Space } from '../../api/space-storage';
import {
  clampedGrowCountText,
  teamApi,
  TeamApiError,
  type CatalogUpdaterInterval
} from '../../api/team';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Input, PictoToggle } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { CATALOG_FIELDS } from '../catalog-updater/CatalogIconControls';
import { UpdaterIntervalPicker } from '../catalog-updater/UpdaterIntervalPicker';
import { useLegacyCatalogImageSettings, useOptionalTeam } from '../TeamContext';
import { useProductCountMax } from './useProductCountMax';
import {
  initialUpdateChoice,
  summarizeUpdateChoice,
  updateAvailability,
  updateProfileForRow,
  effectiveUpdateChoice,
  UPDATE_TOGGLES,
  type RememberedUpdate,
  type SpaceUpdateDefaults,
  type UpdateChoice,
  type UpdateRowShape,
  type UpdateToggle,
  type UpdateUnavailable
} from './catalogUpdateRules';

/** How long the window waits for the space's defaults before it goes on without the key. */
export const UPDATE_DEFAULTS_WAIT_MS = 5000;

type Read =
  { state: 'loading' } | { state: 'ready'; defaults: SpaceUpdateDefaults } | { state: 'late' };

async function readSpaceDefaults(
  teamId: string,
  r2: boolean,
  legacyImages: boolean
): Promise<SpaceUpdateDefaults> {
  const [changeIds, refreshTexts, growProducts, growCount, randomLinkVariation, refreshImages] =
    await Promise.all([
      teamApi.getCatalogUpdaterChangeIds(teamId),
      teamApi.getCatalogUpdaterRefreshTexts(teamId),
      teamApi.getCatalogUpdaterGrow(teamId),
      teamApi.getCatalogUpdaterGrowCount(teamId),
      r2 ? Promise.resolve(false) : teamApi.getCatalogUpdaterRandomLinkVariation(teamId),
      legacyImages ? teamApi.getCatalogUpdaterRefreshImages(teamId) : Promise.resolve(false)
    ]);
  return { changeIds, refreshTexts, growProducts, growCount, randomLinkVariation, refreshImages };
}

/**
 * The «Оновлення» choice of the quick window: what a new catalog updates and when. Starts from
 * the person's own last answer, else the space's defaults (read once, never awaited by the
 * window). Without the right to process, or without the defaults read, no key is sent.
 */
export function useCatalogUpdateChoice({
  teamId,
  remembered,
  remember,
  restitch,
  rows
}: {
  teamId: string;
  remembered: RememberedUpdate | undefined;
  remember: (update: RememberedUpdate) => void;
  /** The batch's re-stitch switch. */
  restitch: boolean;
  /** The filled rows: their kind and how many creatives each holds. */
  rows: readonly { kind: 'video' | 'image'; creatives: number }[];
}) {
  const permitted = Boolean(useOptionalTeam()?.can('process'));
  const r2 = isR2Space(teamId);
  const legacyImages = useLegacyCatalogImageSettings();
  const [read, setRead] = useState<Read>({ state: 'loading' });
  const [own, setOwn] = useState<RememberedUpdate>(() => remembered ?? {});
  const [unset, setUnset] = useState(false);
  const started = useRef<UpdateChoice | null>(null);
  useEffect(() => {
    if (!permitted) return;
    let current = true;
    setRead({ state: 'loading' });
    const timer = window.setTimeout(() => {
      if (current) setRead(now => (now.state === 'loading' ? { state: 'late' } : now));
    }, UPDATE_DEFAULTS_WAIT_MS);
    readSpaceDefaults(teamId, r2, legacyImages).then(
      defaults => {
        if (current) setRead({ state: 'ready', defaults });
      },
      () => {
        if (current) setRead({ state: 'late' });
      }
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [permitted, teamId, r2, legacyImages]);
  const defaults = read.state === 'ready' ? read.defaults : null;
  const choice = initialUpdateChoice(own, defaults);
  if (read.state === 'ready' && !started.current) started.current = choice;
  const shapes: UpdateRowShape[] = rows.map(row => ({
    ...row,
    restitch: restitch && row.kind === 'video'
  }));
  const context = { r2, legacyImages, rows: shapes };
  return {
    visible: permitted,
    state: read.state,
    /** The window cannot go on: the defaults are still being read. */
    waiting: permitted && read.state === 'loading',
    choice,
    context,
    teamId,
    set(change: Partial<UpdateChoice>) {
      const next = { ...own, ...change };
      setOwn(next);
      remember(next);
    },
    /** The key of one request row, or nothing: no right, or the defaults were not read. */
    requestKey(row: { kind: 'video' | 'image'; creatives: number; restitch: boolean }) {
      if (!permitted || read.state !== 'ready') return {};
      return { updateProfile: updateProfileForRow(choice, row, context) };
    },
    /** For the analytics: what is switched on, the schedule, and whether it was changed. */
    summary: () =>
      started.current ? summarizeUpdateChoice(choice, started.current, context) : null,
    markUnset: () => setUnset(true),
    notice: unset ? <UpdateUnsetNotice /> : null
  };
}

function UpdateUnsetNotice() {
  const { t } = useI18n();
  return (
    <p className="m-0 text-caption text-ink-muted" role="status">
      {t('quickCatalogUpdateUnset')}
    </p>
  );
}

const TOGGLE_LABEL: Record<UpdateToggle, TranslationKey> = {
  changeIds: 'catalogUpdaterIds',
  refreshTexts: 'catalogUpdaterRefreshTexts',
  growProducts: 'quickCatalogUpdateGrow',
  randomLinkVariation: 'quickCatalogUpdateLink',
  refreshImages: 'catalogUpdaterRefreshImages'
};
const UNAVAILABLE: Record<UpdateUnavailable, TranslationKey> = {
  images: 'quickCatalogUpdateImagesOnly',
  growNeedsRestitch: 'quickCatalogUpdateGrowNeedsRestitch'
};
const ICONS = Object.fromEntries(CATALOG_FIELDS.map(({ field, icon }) => [field, icon]));

/** The row «Оновлення» of the quick window: the manager's toggles with names, and a schedule. */
export function CatalogUpdateChoice({
  model,
  disabled
}: {
  model: ReturnType<typeof useCatalogUpdateChoice>;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const countMax = useProductCountMax(model.teamId);
  const [growText, setGrowText] = useState(() => String(model.choice.growCount ?? ''));
  const typed = useRef(false);
  // The space's own number arrives after the window opened; the person's typing wins.
  useEffect(() => {
    if (!typed.current) setGrowText(String(model.choice.growCount ?? ''));
  }, [model.choice.growCount]);
  if (!model.visible) return null;
  const availability = updateAvailability(model.context);
  const effective = effectiveUpdateChoice(model.choice, model.context);
  const frozen = disabled || model.state !== 'ready';
  const unread = model.state === 'late' ? t('quickCatalogUpdateUnread') : undefined;
  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-2"
      role="group"
      aria-label={t('quickCatalogUpdate')}
      aria-busy={model.state === 'loading' || undefined}
      data-catalog-update-choice={model.state}
    >
      <span className="text-caption">{t('quickCatalogUpdate')}</span>
      {UPDATE_TOGGLES.filter(toggle => availability[toggle].shown).map(toggle => {
        const unavailable = availability[toggle].unavailable;
        const Icon = toggle === 'growProducts' ? ListPlus : (ICONS[toggle] ?? ListPlus);
        const reason = unavailable ? t(UNAVAILABLE[unavailable]) : unread;
        const pressed = effective[toggle];
        return (
          <span key={toggle} className="flex items-center gap-2">
            <PictoToggle
              pressed={pressed}
              unavailable={frozen || Boolean(unavailable)}
              title={reason}
              aria-label={t(TOGGLE_LABEL[toggle])}
              data-catalog-field={toggle}
              onClick={() => {
                if (!frozen && !unavailable) model.set({ [toggle]: !pressed });
              }}
            >
              <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </PictoToggle>
            <span className="text-caption" aria-hidden="true">
              {t(TOGGLE_LABEL[toggle])}
            </span>
            {toggle === 'growProducts' && pressed && (
              <Input
                width="narrow"
                inputMode="numeric"
                placeholder="1–5"
                aria-label={t('catalogGrowCountNumber')}
                value={growText}
                disabled={frozen}
                onChange={event => {
                  const text = clampedGrowCountText(event.currentTarget.value, countMax.max);
                  typed.current = true;
                  setGrowText(text);
                  model.set({ growCount: text === '' ? null : Number(text) });
                }}
              />
            )}
          </span>
        );
      })}
      <span className="flex items-center gap-2">
        <span className="text-caption">{t('quickCatalogUpdateSchedule')}</span>
        <UpdaterIntervalPicker
          value={model.choice.updateInterval as CatalogUpdaterInterval | null}
          label={t('quickCatalogUpdateSchedule')}
          disabled={frozen}
          onChange={next => model.set({ updateInterval: next })}
        />
      </span>
    </div>
  );
}

/** A server that does not know the key refuses the request as malformed. */
export function isUnknownUpdateKey(cause: unknown): boolean {
  return cause instanceof TeamApiError && cause.code === 'INVALID_INPUT';
}
