import { compareProductVersions } from '@video-compressor/shared';
import type { InstalledReleaseStatus } from '../release-manifest';

/**
 * 098 — how loudly Soty speaks about an update, and when.
 *
 * `quiet`  — the header button and its dot, nothing else.
 * `daily`  — also one window a day until the app is updated.
 * The third voice, «this action needs a newer Soty», belongs to the action itself: it opens
 * the moment the person asks for what this app cannot do, whatever the level.
 */
export type UpdateLevel = 'none' | 'quiet' | 'daily';

/** Set by an administrator in the database; a page that cannot read it uses the defaults. */
export interface UpdatePolicy {
  /** Apps older than this version are reminded every day. Null: nobody by version. */
  remindBelow: string | null;
  /** An app left behind for this many days is reminded daily. 0: never by days. */
  remindAfterDays: number;
}

export const DEFAULT_UPDATE_POLICY: UpdatePolicy = { remindBelow: null, remindAfterDays: 14 };

const DAY_MS = 24 * 60 * 60_000;
const MAX_DAYS = 365;

/** Reads the policy the server sent; anything malformed falls back field by field. */
export function parseUpdatePolicy(value: unknown): UpdatePolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_UPDATE_POLICY;
  const { remindBelow, remindAfterDays } = value as Record<string, unknown>;
  return {
    remindBelow:
      typeof remindBelow === 'string' && compareProductVersions(remindBelow, remindBelow) === 0
        ? remindBelow
        : null,
    remindAfterDays:
      Number.isInteger(remindAfterDays) &&
      Number(remindAfterDays) >= 0 &&
      Number(remindAfterDays) <= MAX_DAYS
        ? Number(remindAfterDays)
        : DEFAULT_UPDATE_POLICY.remindAfterDays
  };
}

export function updateLevel(input: {
  status: InstalledReleaseStatus;
  installedVersion: string | null;
  /** Since when this app has had a newer one waiting, as `outdatedSince` keeps it. */
  since: number | null;
  /** An everyday ability is missing and the offered version brings it. */
  missesCore: boolean;
  policy: UpdatePolicy;
  now: number;
}): UpdateLevel {
  if (input.status === 'update_required') return 'daily';
  if (input.status !== 'update_available') return 'none';
  if (input.missesCore) return 'daily';
  const { remindBelow, remindAfterDays } = input.policy;
  if (
    remindBelow &&
    input.installedVersion &&
    compareProductVersions(input.installedVersion, remindBelow) === -1
  )
    return 'daily';
  if (
    remindAfterDays > 0 &&
    input.since !== null &&
    input.now - input.since >= remindAfterDays * DAY_MS
  )
    return 'daily';
  return 'quiet';
}

export interface OutdatedMark {
  version: string;
  since: number;
}

/**
 * Since when the installed version has been behind. The channel dates only its newest release,
 * so a release every ten days would keep the count from ever reaching fourteen: the first date
 * seen for an installed version stays until that version changes.
 */
export function outdatedSince(
  kept: OutdatedMark | null,
  installedVersion: string,
  publishedAt: string | null,
  now: number
): OutdatedMark {
  const published = publishedAt ? Date.parse(publishedAt) : Number.NaN;
  const seen = Number.isNaN(published) ? now : Math.min(published, now);
  const since = kept?.version === installedVersion ? Math.min(kept.since, seen) : seen;
  return { version: installedVersion, since };
}

/** The person's own calendar day: «once a day» means their morning, not 24 hours later. */
export function localDay(now: number): string {
  const date = new Date(now);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/**
 * Whether today's window may open right now. A page in the middle of something keeps it for
 * the next quiet moment of the same day; it is never dropped and never shown twice.
 */
export function reminderDue(input: {
  level: UpdateLevel;
  /** The day the window was last shown on this computer, as `localDay` wrote it. */
  shownOn: string | null;
  /** A window is open, text is being typed, or work is running in this tab. */
  busy: boolean;
  /** The update already runs, or its installer was already downloaded today. */
  underway: boolean;
  now: number;
}): boolean {
  if (input.level !== 'daily' || input.busy || input.underway) return false;
  return input.shownOn !== localDay(input.now);
}
