import { isRecord } from '../contract.js';
import type {
  LaunchConfig,
  LaunchPreview,
  LaunchOverrides,
  LaunchParseResult,
  LaunchSources
} from '../launches.js';
import { normalizeLaunchSub } from './validation.js';
import { LAUNCH_SUB_VALUE_MAX } from '../launches.js';
import { isLaunchUrl } from './url.js';
/** JSONB key order is irrelevant; ordered SUB/rows and exact URL strings are not. */
export function launchValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => launchValuesEqual(value, right[index]))
    );
  if (!isRecord(left) || !isRecord(right)) return false;
  const keys = Object.keys(left)
    .filter(key => left[key] !== undefined)
    .sort();
  const other = Object.keys(right)
    .filter(key => right[key] !== undefined)
    .sort();
  return (
    keys.length === other.length &&
    keys.every((key, index) => key === other[index] && launchValuesEqual(left[key], right[key]))
  );
}
/** Reuse the existing binary fingerprint; permission-only Drive versions do not change bytes. */
export function launchMaterialIdentity(source: LaunchSources): string | null {
  const checksum = source.materialChecksum;
  const identity =
    typeof checksum === 'string' && /^[0-9a-f]{32}$/iu.test(checksum)
      ? `md5:${checksum.toLowerCase()}`
      : source.materialVersion !== null
        ? `version:${source.materialVersion}`
        : null;
  return identity ? JSON.stringify([source.materialDriveFileId ?? null, identity]) : null;
}
/** Actual derived values determine catalog reuse, not the fact that a form field changed. */
export function launchRevisionImpact(
  previous: LaunchPreview,
  next: LaunchPreview,
  before: LaunchConfig,
  after: LaunchConfig,
  beforeSources?: LaunchSources,
  afterSources?: LaunchSources
): { namesChanged: boolean; urlChanged: boolean; mediaChanged: boolean; catalogChanged: boolean } {
  const namesChanged = JSON.stringify(previous.campaigns) !== JSON.stringify(next.campaigns);
  const urlChanged = previous.advertisingUrl !== next.advertisingUrl;
  const mediaChanged =
    before.materialId !== after.materialId ||
    (beforeSources !== undefined &&
      afterSources !== undefined &&
      (launchMaterialIdentity(beforeSources) === null ||
        launchMaterialIdentity(afterSources) === null ||
        launchMaterialIdentity(beforeSources) !== launchMaterialIdentity(afterSources) ||
        (after.catalog.restitchEnabled &&
          (beforeSources.restitchSettingsVersion == null ||
            afterSources.restitchSettingsVersion == null ||
            beforeSources.restitchSettingsVersion !== afterSources.restitchSettingsVersion)))) ||
    JSON.stringify({
      on: before.catalog.restitchEnabled,
      ...(before.catalog.restitchEnabled
        ? {
            tail: before.catalog.restitchTail === 'video' ? 'video' : undefined,
            mode: before.catalog.finalDurationMode,
            range:
              before.catalog.finalDurationMode === 'random-centered'
                ? before.catalog.finalDurationRangeSeconds
                : undefined,
            ...(before.catalog.finalDurationMode === 'custom' ||
            before.catalog.finalDurationMode === 'random-centered'
              ? { seconds: before.catalog.customFinalDurationSeconds }
              : {})
          }
        : {})
    }) !==
      JSON.stringify({
        on: after.catalog.restitchEnabled,
        ...(after.catalog.restitchEnabled
          ? {
              tail: after.catalog.restitchTail === 'video' ? 'video' : undefined,
              mode: after.catalog.finalDurationMode,
              range:
                after.catalog.finalDurationMode === 'random-centered'
                  ? after.catalog.finalDurationRangeSeconds
                  : undefined,
              ...(after.catalog.finalDurationMode === 'custom' ||
              after.catalog.finalDurationMode === 'random-centered'
                ? { seconds: after.catalog.customFinalDurationSeconds }
                : {})
            }
          : {})
      });
  return {
    namesChanged,
    urlChanged,
    mediaChanged,
    catalogChanged:
      after.method === 'catalog' &&
      (before.method !== 'catalog' ||
        urlChanged ||
        mediaChanged ||
        before.catalog.productCount !== after.catalog.productCount ||
        before.catalog.catalogVideoProtocolVersion !== after.catalog.catalogVideoProtocolVersion ||
        (before.catalog.videoVariationCount ?? 1) !== (after.catalog.videoVariationCount ?? 1) ||
        JSON.stringify(before.catalog.videoPublication ?? { mode: 'immediate' }) !==
          JSON.stringify(after.catalog.videoPublication ?? { mode: 'immediate' }) ||
        (beforeSources !== undefined &&
          afterSources !== undefined &&
          (beforeSources.catalogSettingsVersion == null ||
            afterSources.catalogSettingsVersion == null ||
            beforeSources.catalogSettingsVersion !== afterSources.catalogSettingsVersion)))
  };
}
export function parseLaunchOverrides(
  value: unknown,
  campaignCount: number
): LaunchParseResult<LaunchOverrides> {
  if (!isRecord(value)) return { ok: false, errors: { overrides: 'INVALID_INPUT' } };
  const errors: Record<string, string> = {};
  const result: LaunchOverrides = {};
  for (const key of Object.keys(value))
    if (!['advertisingUrl', 'catalogName', 'catalogUrl', 'campaigns', 'subValues'].includes(key))
      errors[key] = 'INVALID_INPUT';
  for (const key of ['advertisingUrl', 'catalogName', 'catalogUrl'] as const) {
    const field = value[key];
    if (field === undefined) continue;
    if (
      typeof field !== 'string' ||
      !field.length ||
      field.length > 8192 ||
      /\p{Cc}/u.test(field) ||
      (key !== 'catalogName' && !isLaunchUrl(field))
    )
      errors[key] = 'INVALID_INPUT';
    else result[key] = field;
  }
  if (value.campaigns !== undefined) {
    if (!isRecord(value.campaigns)) errors.campaigns = 'INVALID_INPUT';
    else {
      result.campaigns = {};
      for (const [ordinal, row] of Object.entries(value.campaigns)) {
        if (
          !/^[1-9][0-9]{0,2}$/u.test(ordinal) ||
          Number(ordinal) < 1 ||
          Number(ordinal) > campaignCount ||
          !isRecord(row)
        ) {
          errors.campaigns = 'INVALID_INPUT';
          continue;
        }
        const parsed: { name?: string; budget?: string; adRange?: string } = {};
        for (const [key, text] of Object.entries(row)) {
          if (
            typeof text !== 'string' ||
            !text.length ||
            text.length > 2000 ||
            /\p{Cc}/u.test(text)
          ) {
            errors.campaigns = 'INVALID_INPUT';
            continue;
          }
          if (key === 'name') parsed.name = text;
          else if (
            key === 'budget' &&
            /^[1-9][0-9]{0,15}$/u.test(text) &&
            Number.isSafeInteger(Number(text)) &&
            Number(text) > 0
          )
            parsed.budget = text;
          else if (
            key === 'adRange' &&
            /^[1-9][0-9]{0,15}-[1-9][0-9]{0,15}$/u.test(text) &&
            text.split('-').every(x => Number.isSafeInteger(Number(x)) && Number(x) > 0) &&
            Number(text.split('-')[0]) <= Number(text.split('-')[1])
          )
            parsed.adRange = text;
          else errors.campaigns = 'INVALID_INPUT';
        }
        result.campaigns[ordinal] = parsed;
      }
    }
  }
  if (value.subValues !== undefined) {
    if (!isRecord(value.subValues)) errors.subValues = 'INVALID_INPUT';
    else {
      result.subValues = {};
      for (const [key, text] of Object.entries(value.subValues)) {
        if (
          (key !== 'sub1' && key !== 'sub2' && key !== 'sub3') ||
          typeof text !== 'string' ||
          normalizeLaunchSub(text, LAUNCH_SUB_VALUE_MAX) !== text
        )
          errors.subValues = 'LAUNCH_SUB_INVALID';
        else result.subValues[key] = text;
      }
    }
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: result };
}

/** What a new generation may take over from the edits made by hand in the result. */
export type LaunchCarriedOverrides = Pick<LaunchOverrides, 'advertisingUrl' | 'campaigns'>;
export interface LaunchManualEdits {
  /**
   * The hand-made link; `moved` when the settings now give another one, so keeping it is a choice.
   * `fits` is false for one that is no address: no result can hold it.
   */
  link: { value: string; moved: boolean; fits: boolean } | null;
  /** Hand-made campaign names; `moved` as for the link. */
  names: { ordinal: number; value: string; moved: boolean }[];
  /** False once the campaigns are not the same in number: no name has its campaign any more. */
  fits: boolean;
  /** The link to the catalog this generation replaces: it has no place in the new result. */
  catalogUrl: string | null;
}
/** Which edits go over: the link, and the names of these campaigns. */
export interface LaunchKeptEdits {
  link: boolean;
  names: readonly number[];
}
/** The edits a person made in the result, as «Update launch» has to show them before the press. */
export function launchManualEdits(
  overrides: LaunchOverrides,
  previous: LaunchPreview,
  next: LaunchPreview,
  after: LaunchConfig
): LaunchManualEdits | null {
  const link =
    overrides.advertisingUrl && overrides.advertisingUrl !== next.advertisingUrl
      ? {
          value: overrides.advertisingUrl,
          // A SUB with the catalog's name is filled in later, with the new catalog's.
          moved:
            previous.advertisingUrl !== next.advertisingUrl ||
            (after.method === 'catalog' &&
              Object.values(after.subConfig).some(
                part => Array.isArray(part) && (part as readonly string[]).includes('catalogName')
              )),
          fits: isLaunchUrl(overrides.advertisingUrl)
        }
      : null;
  const nameIn = (preview: LaunchPreview, ordinal: number) =>
    preview.campaigns.find(c => c.ordinal === ordinal)?.name;
  const names = Object.entries(overrides.campaigns ?? {})
    .flatMap(([key, row]) => {
      const ordinal = Number(key);
      const generated = nameIn(next, ordinal);
      return row.name && generated !== row.name
        ? [{ ordinal, value: row.name, moved: nameIn(previous, ordinal) !== generated }]
        : [];
    })
    .sort((left, right) => left.ordinal - right.ordinal);
  const catalogUrl = overrides.catalogUrl ?? null;
  if (!link && names.length === 0 && !catalogUrl) return null;
  return { link, names, fits: previous.campaigns.length === next.campaigns.length, catalogUrl };
}
/**
 * What is kept unless the person says otherwise: every edit the settings did not move under.
 * After a press already answered, its answer stands, and an edit made since goes over as well.
 */
export function launchKeptByDefault(
  edits: LaunchManualEdits | null,
  answered?: { overrides: LaunchOverrides; carry?: LaunchCarriedOverrides | undefined } | null
): LaunchKeptEdits {
  const kept = (
    value: string,
    moved: boolean,
    then: string | undefined,
    carried: string | undefined
  ) => (!answered ? !moved : then === value ? carried === value : true);
  return {
    link:
      !!edits?.link &&
      kept(
        edits.link.value,
        edits.link.moved,
        answered?.overrides.advertisingUrl,
        answered?.carry?.advertisingUrl
      ),
    names: (edits?.names ?? [])
      .filter(row =>
        kept(
          row.value,
          row.moved,
          answered?.overrides.campaigns?.[row.ordinal]?.name,
          answered?.carry?.campaigns?.[row.ordinal]?.name
        )
      )
      .map(row => row.ordinal)
  };
}
/** The chosen edits in the shape the generation request carries; nothing chosen is `undefined`. */
export function launchCarriedOverrides(
  edits: LaunchManualEdits | null,
  keep: LaunchKeptEdits
): LaunchCarriedOverrides | undefined {
  const link = keep.link && edits?.link?.fits ? edits.link : null;
  const names = edits?.fits ? edits.names.filter(row => keep.names.includes(row.ordinal)) : [];
  if (!link && names.length === 0) return undefined;
  return {
    ...(link ? { advertisingUrl: link.value } : {}),
    ...(names.length
      ? { campaigns: Object.fromEntries(names.map(row => [row.ordinal, { name: row.value }])) }
      : {})
  };
}
