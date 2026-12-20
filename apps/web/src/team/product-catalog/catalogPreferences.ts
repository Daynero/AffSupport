import {
  CATALOG_NAME_FIELDS,
  isLaunchNameTemplate,
  isLaunchTimezone,
  type CatalogNameField,
  type LaunchDraft,
  type LaunchNameBlock
} from '@video-compressor/shared';
import { resolveCatalogPublicationDraft } from './catalogPublicationDraft';
import { PRODUCT_COUNT_DEFAULT } from './limits';
import {
  publicationDayFor,
  publicationStart,
  type PublicationTimePreference
} from './publicationTime';

/*
 * A member's own catalog settings in a space (1.8.2 feedback: in a team the catalog settings
 * overwrote one another, and everyone wanted their own). Kept in this browser under the user and
 * the space, never sent as a change to the space: the space's template and defaults stay the
 * shared standard, these are laid over them for this person only.
 */

const PREFIX = 'soty.catalog-preference.v1:';
/** The stitch duration remembered before these (duration-preference.ts); cleared with them. */
const DURATION_PREFIX = 'soty.catalog-restitch-duration.v1:';

export type CatalogPreferenceKind = 'name' | 'count' | 'publication';

export function catalogPreferenceKey(
  kind: CatalogPreferenceKind,
  userId: string | null | undefined,
  teamId: string
): string | null {
  return userId ? `${PREFIX}${kind}:${userId}:${teamId}` : null;
}

function readJson(key: string | null): unknown {
  if (!key) return null;
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    // Corrupt or blocked storage means the space's own settings, never a refused dialog.
    return null;
  }
}

function writeJson(key: string | null, value: unknown): void {
  if (!key) return;
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not remembered: the next form starts from the space's settings.
  }
}

/** Every remembered catalog setting of every account: on sign-out, so the next one starts clean. */
export function clearCatalogPreferences(): void {
  try {
    const doomed: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(PREFIX) || key?.startsWith(DURATION_PREFIX)) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch {
    // Nothing remembered, nothing to forget.
  }
}

/* ---------------------------------------------------------------- name template */

export type PersonalCatalogTemplate = LaunchNameBlock<CatalogNameField>[];

/** A catalog template, or null for anything that is not one. */
export function personalCatalogTemplateOf(value: unknown): PersonalCatalogTemplate | null {
  return Array.isArray(value) &&
    value.length > 0 &&
    isLaunchNameTemplate(value, CATALOG_NAME_FIELDS)
    ? (value as PersonalCatalogTemplate)
    : null;
}

export function readPersonalCatalogTemplate(key: string | null): PersonalCatalogTemplate | null {
  return personalCatalogTemplateOf(readJson(key));
}

/**
 * The own template to send with a launch, a bulk launch or a quick catalog batch: the server
 * freezes it with the request in place of the space's (20261231960000). Nothing to send when
 * the person has none.
 */
export function personalCatalogTemplateFor(
  actorId: string | null | undefined,
  teamId: string
): { catalogNameTemplate: PersonalCatalogTemplate } | Record<string, never> {
  const template = readPersonalCatalogTemplate(catalogPreferenceKey('name', actorId, teamId));
  return template ? { catalogNameTemplate: template } : {};
}

/** `null` returns the person to the space's template. */
export function savePersonalCatalogTemplate(
  key: string | null,
  template: readonly LaunchNameBlock<CatalogNameField>[] | null
): void {
  writeJson(
    key,
    template && template.length > 0 && isLaunchNameTemplate(template, CATALOG_NAME_FIELDS)
      ? template
      : null
  );
}

/** The template a catalog this person makes is named by: their own, else the space's. */
export function effectiveCatalogTemplate<T extends readonly LaunchNameBlock<CatalogNameField>[]>(
  space: T | null,
  personal: T | null
): T | null {
  return personal ?? space;
}

/* ---------------------------------------------------------------- product count */

const positiveCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

export function readRememberedProductCount(key: string | null): number | null {
  const value = readJson(key);
  return positiveCount(value) ? value : null;
}

export function saveRememberedProductCount(key: string | null, count: number): void {
  if (positiveCount(count)) writeJson(key, count);
}

/**
 * Where a catalog's product count starts: the catalog being made again keeps its own; a new one
 * beside the video's catalogs takes the last of them; otherwise what this person used last;
 * otherwise the standing default.
 */
export function initialProductCount(input: {
  replaces?: number | null;
  lastOfVideo?: number | null;
  remembered?: number | null;
}): number {
  return (
    (positiveCount(input.replaces) ? input.replaces : null) ??
    (positiveCount(input.lastOfVideo) ? input.lastOfVideo : null) ??
    (positiveCount(input.remembered) ? input.remembered : null) ??
    PRODUCT_COUNT_DEFAULT
  );
}

/* ---------------------------------------------------------------- «add video later» time */

/** The time of day and zone, and whether «later» was on. The day itself is never kept. */
export interface RememberedPublication {
  delayed: boolean;
  time: string;
  zone: string;
}

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

function parsePublication(value: unknown): RememberedPublication | null {
  if (!value || typeof value !== 'object') return null;
  const { delayed, time, zone } = value as Record<string, unknown>;
  return typeof delayed === 'boolean' &&
    typeof time === 'string' &&
    TIME.test(time) &&
    typeof zone === 'string' &&
    isLaunchTimezone(zone)
    ? { delayed, time, zone }
    : null;
}

export function readRememberedPublication(key: string | null): RememberedPublication | null {
  return parsePublication(readJson(key));
}

export function saveRememberedPublication(key: string | null, value: RememberedPublication): void {
  const parsed = parsePublication(value);
  if (parsed) writeJson(key, parsed);
}

/** Today in the zone, or tomorrow when that time of day has already come there. */
export function rememberedPublicationDay(time: string, zone: string, now = Date.now()): string {
  return publicationDayFor(time, zone, now);
}

/**
 * The schedule a new form starts with; null when nothing usable is remembered. «Later» and the
 * zone come from this space's memory; the day and time from the person's «Запам'ятати час»
 * (publicationTime.ts): the remembered time today or tomorrow, else an hour from now. Without
 * that preference the time this space remembered stands in for it.
 */
export function rememberedPublicationDraft(
  remembered: RememberedPublication | null,
  now = Date.now(),
  time: PublicationTimePreference | null = null
): { delayed: boolean; date: string; time: string; zone: string } | null {
  if (!remembered) return null;
  try {
    const start = publicationStart(
      time ?? { remember: true, time: remembered.time },
      remembered.zone,
      now
    );
    return {
      delayed: remembered.delayed,
      date: start.date,
      time: start.time,
      zone: remembered.zone
    };
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- launches */

export interface RememberedCatalog {
  count: number | null;
  publication: RememberedPublication | null;
  /** The person's «Запам'ятати час»; absent, the space's remembered time stands in. */
  time?: PublicationTimePreference | null;
}

/**
 * A launch draft's catalog with what this person used last laid over the space's or offer's
 * defaults, as `withRememberedDuration` does for the stitch duration. A draft without a
 * catalog, or nothing remembered, is returned unchanged.
 */
export function withRememberedCatalog<T extends LaunchDraft>(
  draft: T,
  remembered: RememberedCatalog,
  now = Date.now()
): T {
  if (!draft.catalog || (!remembered.count && !remembered.publication)) return draft;
  const catalog = { ...draft.catalog };
  if (remembered.count) catalog.productCount = remembered.count;
  const schedule = rememberedPublicationDraft(remembered.publication, now, remembered.time ?? null);
  if (schedule) {
    let publication: NonNullable<LaunchDraft['catalog']>['videoPublication'] | null = null;
    if (!schedule.delayed) publication = { mode: 'immediate' };
    else {
      const localDateTime = `${schedule.date}T${schedule.time}`;
      try {
        const resolved = resolveCatalogPublicationDraft(
          { localDateTime, timeZone: schedule.zone },
          now
        );
        publication =
          resolved.kind === 'resolved'
            ? resolved.publication
            : // A repeated hour: the form asks which one, as for a time typed there.
              {
                mode: 'scheduled',
                localDateTime,
                timeZone: schedule.zone,
                resolvedOffset: '',
                dueAt: ''
              };
      } catch {
        // A time that does not exist that day: the space's own setting stays.
      }
    }
    if (publication) {
      catalog.catalogVideoProtocolVersion = 1;
      catalog.videoVariationCount = catalog.videoVariationCount ?? 1;
      catalog.videoPublication = publication;
    }
  }
  return { ...draft, catalog };
}

/** What a launch's publication field now says, to remember; null for an unfinished time. */
export function publicationToRemember(
  publication: NonNullable<LaunchDraft['catalog']>['videoPublication'],
  previous: RememberedPublication | null,
  fallbackZone: string
): RememberedPublication | null {
  if (publication?.mode === 'scheduled') {
    const time = publication.localDateTime.split('T')[1] ?? '';
    return TIME.test(time) && isLaunchTimezone(publication.timeZone)
      ? { delayed: true, time, zone: publication.timeZone }
      : null;
  }
  return {
    delayed: false,
    time: previous?.time ?? '12:00',
    zone: previous?.zone ?? fallbackZone
  };
}
