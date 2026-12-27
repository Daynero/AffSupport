import { catalogUpdateFieldAllowed } from '@video-compressor/shared';
import type { CatalogToggleField } from '../catalog-updater/catalogFieldAllowed';

/**
 * 091 US6: what a catalog's update is, chosen while it is created. The window shows these as
 * the manager's own toggles and schedule; the server writes them as the catalog's profile.
 */
export type UpdateToggle = Exclude<CatalogToggleField, 'restitch'>;

export const UPDATE_TOGGLES: readonly UpdateToggle[] = [
  'changeIds',
  'refreshTexts',
  'growProducts',
  'randomLinkVariation',
  'refreshImages'
];

export interface UpdateChoice extends Record<UpdateToggle, boolean> {
  /** How many products an update adds; null is the 1–5 draw. */
  growCount: number | null;
  /** The schedule's interval as the server writes it; null is no schedule. */
  updateInterval: string | null;
}

/** What nothing has been read for: nothing runs, nothing is added, no schedule. */
export const SAFE_UPDATE_CHOICE: UpdateChoice = {
  changeIds: false,
  refreshTexts: false,
  growProducts: false,
  randomLinkVariation: false,
  refreshImages: false,
  growCount: null,
  updateInterval: null
};

/** The person's own earlier answers; only what they changed is kept. */
export type RememberedUpdate = Partial<UpdateChoice>;

/** The space's own defaults, as the client reads them. */
export type SpaceUpdateDefaults = Partial<UpdateChoice>;

const INTERVAL = /^(?:1h|1d|1w|[1-9][0-9]{0,2}h)$/u;

/** A stored value of the memory, or nothing when it is not one of ours. */
export function parseRememberedUpdate(value: unknown): RememberedUpdate {
  if (typeof value !== 'object' || value === null) return {};
  const stored = value as Record<string, unknown>;
  const out: RememberedUpdate = {};
  for (const field of UPDATE_TOGGLES) {
    if (typeof stored[field] === 'boolean') out[field] = stored[field];
  }
  const count = stored.growCount;
  if (count === null || (Number.isSafeInteger(count) && (count as number) >= 1))
    out.growCount = count as number | null;
  const interval = stored.updateInterval;
  if (interval === null || (typeof interval === 'string' && INTERVAL.test(interval)))
    out.updateInterval = interval as string | null;
  return out;
}

/** Where a window starts: the person's own answer, else the space's, else the safe one. */
export function initialUpdateChoice(
  remembered: RememberedUpdate,
  defaults: SpaceUpdateDefaults | null
): UpdateChoice {
  return { ...SAFE_UPDATE_CHOICE, ...(defaults ?? {}), ...remembered };
}

/** What the batch is made of: one entry per filled row. */
export interface UpdateRowShape {
  kind: 'video' | 'image';
  /** How many creatives (videos or pictures) the row holds. */
  creatives: number;
  /** Whether this row re-stitches (video rows, with re-stitch on). */
  restitch: boolean;
}

export interface UpdateContext {
  r2: boolean;
  /** The images toggle exists only where the space still has its own picture settings. */
  legacyImages: boolean;
  rows: readonly UpdateRowShape[];
}

export type UpdateUnavailable = 'images' | 'growNeedsRestitch';

export interface ToggleAvailability {
  shown: boolean;
  /** Why it cannot be changed; absent when it can. */
  unavailable?: UpdateUnavailable;
}

const profileOf = (row: UpdateRowShape) => ({
  creativeKind: row.kind,
  creatives: Array.from({ length: Math.max(1, row.creatives) }, () => ({
    alias: '',
    kind: row.kind
  })),
  restitch: row.restitch
});

/** The manager's own rule for what one catalog may update; «keep IDs» is allowed everywhere. */
export function rowAllows(toggle: UpdateToggle, row: UpdateRowShape, r2: boolean): boolean {
  return toggle === 'changeIds' ? true : catalogUpdateFieldAllowed(profileOf(row), toggle, { r2 });
}

export function updateAvailability(
  context: UpdateContext
): Record<UpdateToggle, ToggleAvailability> {
  // An empty window judges by one plain video, so nothing starts crossed out.
  const rows = context.rows.length
    ? context.rows
    : [{ kind: 'video', creatives: 1, restitch: false } satisfies UpdateRowShape];
  const out = {} as Record<UpdateToggle, ToggleAvailability>;
  for (const toggle of UPDATE_TOGGLES) {
    const shown =
      toggle === 'randomLinkVariation'
        ? !context.r2
        : toggle === 'refreshImages'
          ? context.legacyImages
          : true;
    const allowed = rows.some(row => rowAllows(toggle, row, context.r2));
    out[toggle] = {
      shown,
      ...(shown && !allowed
        ? {
            unavailable:
              toggle === 'growProducts' && rows.some(row => row.kind === 'video')
                ? ('growNeedsRestitch' as const)
                : ('images' as const)
          }
        : {})
    };
  }
  return out;
}

/** What the window shows pressed: the choice, where the batch can have it. */
export function effectiveUpdateChoice(choice: UpdateChoice, context: UpdateContext): UpdateChoice {
  const availability = updateAvailability(context);
  const out: UpdateChoice = { ...choice };
  for (const toggle of UPDATE_TOGGLES) {
    if (!availability[toggle].shown || availability[toggle].unavailable) out[toggle] = false;
  }
  return out;
}

/** The key of one request row (`updateProfile`); the server's parser is its authority. */
export interface UpdateProfileRequest {
  refreshTexts: boolean;
  changeIds: boolean;
  growProducts: boolean;
  growCount: number | null;
  randomLinkVariation?: boolean;
  refreshImages?: boolean;
  restitch: boolean;
  updateInterval: string | null;
}

export function updateProfileForRow(
  choice: UpdateChoice,
  row: UpdateRowShape,
  context: Pick<UpdateContext, 'r2' | 'legacyImages'>
): UpdateProfileRequest {
  const on = (toggle: UpdateToggle) => choice[toggle] && rowAllows(toggle, row, context.r2);
  const growProducts = on('growProducts');
  return {
    refreshTexts: on('refreshTexts'),
    changeIds: on('changeIds'),
    growProducts,
    growCount: growProducts ? choice.growCount : null,
    ...(context.r2 ? {} : { randomLinkVariation: on('randomLinkVariation') }),
    ...(context.legacyImages ? { refreshImages: on('refreshImages') } : {}),
    restitch: row.restitch,
    updateInterval: choice.updateInterval
  };
}

/** The same rows without the key, for a server that does not know it; null when none had it. */
export function withoutUpdateProfile(
  rows: readonly Record<string, unknown>[]
): Record<string, unknown>[] | null {
  if (!rows.some(row => 'updateProfile' in row)) return null;
  return rows.map(row => {
    const rest = { ...row };
    delete rest.updateProfile;
    return rest;
  });
}

/**
 * For the analytics (wave 4): which toggles are on, which schedule, and whether the person
 * changed anything against where the window started.
 */
export function summarizeUpdateChoice(
  choice: UpdateChoice,
  started: UpdateChoice,
  context: UpdateContext
): {
  toggles: UpdateToggle[];
  growCount: number | null;
  interval: string | null;
  changed: boolean;
} {
  const now = effectiveUpdateChoice(choice, context);
  const before = effectiveUpdateChoice(started, context);
  const toggles = UPDATE_TOGGLES.filter(toggle => now[toggle]);
  return {
    toggles,
    growCount: now.growProducts ? now.growCount : null,
    interval: now.updateInterval,
    changed:
      UPDATE_TOGGLES.some(toggle => now[toggle] !== before[toggle]) ||
      (now.growProducts && now.growCount !== before.growCount) ||
      now.updateInterval !== before.updateInterval
  };
}
