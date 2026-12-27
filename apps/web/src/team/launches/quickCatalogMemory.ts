import type { LaunchDraft } from '@video-compressor/shared';
import type { RestitchDurationValue } from '../../components/ui/index';
import {
  parseRememberedUpdate,
  type RememberedUpdate
} from '../product-catalog/catalogUpdateRules';

/**
 * What the person set for a batch themselves: a buyer makes the same batch many times a day,
 * and the form came back with the space's defaults every time, to be typed again.
 *
 * Only the fields they changed are kept — an untouched one goes on following the space — and
 * only while the space's own defaults are the ones they were chosen over: a lead who changes
 * them is not overridden by an old habit.
 */
export interface QuickCatalogSettings {
  productCount?: number;
  restitch?: boolean;
  /** What follows the video once re-stitch is on; chosen, so 'image' is kept as well (086). */
  tail?: 'image' | 'video';
  variationCount?: number;
  duration?: RestitchDurationValue;
  /** 091: the update choice, only the answers the person gave (an older note has none). */
  update?: RememberedUpdate;
}

const keyOf = (teamId: string, actorId: string) =>
  `soty.quick-catalog-settings.${teamId}.${actorId}`;

const markOf = (defaults: LaunchDraft['catalog']) =>
  JSON.stringify([
    defaults?.productCount ?? null,
    defaults?.restitchEnabled ?? null,
    defaults?.videoVariationCount ?? null,
    defaults?.finalDurationMode ?? null,
    defaults?.customFinalDurationSeconds ?? null,
    defaults?.finalDurationRangeSeconds ?? null,
    // Appended only when set, so every mark written before 086 still matches.
    ...(defaults?.restitchTail ? [defaults.restitchTail] : [])
  ]);

const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

export function readQuickCatalogSettings(
  teamId: string,
  actorId: string,
  defaults: LaunchDraft['catalog']
): QuickCatalogSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(keyOf(teamId, actorId)) ?? 'null') as
      (QuickCatalogSettings & { mark?: string }) | null;
    if (!stored || stored.mark !== markOf(defaults)) return {};
    return {
      ...(positive(stored.productCount) ? { productCount: stored.productCount } : {}),
      ...(typeof stored.restitch === 'boolean' ? { restitch: stored.restitch } : {}),
      ...(stored.tail === 'image' || stored.tail === 'video' ? { tail: stored.tail } : {}),
      ...(positive(stored.variationCount) ? { variationCount: stored.variationCount } : {}),
      ...(typeof stored.duration?.finalDurationMode === 'string'
        ? { duration: stored.duration }
        : {}),
      ...(Object.keys(parseRememberedUpdate(stored.update)).length
        ? { update: parseRememberedUpdate(stored.update) }
        : {})
    };
  } catch {
    return {};
  }
}

export function rememberQuickCatalogSettings(
  teamId: string,
  actorId: string,
  defaults: LaunchDraft['catalog'],
  settings: QuickCatalogSettings
): void {
  try {
    if (!Object.keys(settings).length) localStorage.removeItem(keyOf(teamId, actorId));
    else
      localStorage.setItem(
        keyOf(teamId, actorId),
        JSON.stringify({ ...settings, mark: markOf(defaults) })
      );
  } catch {
    // Not remembered: the next batch starts from the space's defaults.
  }
}
