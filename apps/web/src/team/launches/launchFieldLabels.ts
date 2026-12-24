import { launchValuesEqual, type LaunchDraft } from '@video-compressor/shared';
import type { TranslationKey } from '../../i18n';

/** The editor label of each field a parse or preview refusal can name. */
export const LAUNCH_FIELD_LABELS: Record<string, TranslationKey> = {
  agentRowId: 'launchesAccount',
  offerId: 'launchesOffer',
  buyerId: 'launchesBuyer',
  materialId: 'launchesCreative',
  creativeAlias: 'launchesCreative',
  creatives: 'launchesCreative',
  campaignCount: 'launchesCampaignCount',
  adsCount: 'launchesAdsCount',
  minBudget: 'launchesMinBudget',
  maxBudget: 'launchesMaxBudget',
  budgets: 'launchesBudget',
  age: 'launchesAge',
  gender: 'launchesGender',
  launchDate: 'launchesDate',
  timezone: 'launchesDate',
  method: 'launchesMethod',
  productCount: 'launchesCatalogProductCount',
  catalog: 'launchesCatalogProductCount',
  originalUrl: 'launchesUrl',
  notes: 'launchesNotes',
  subConfig: 'launchesSubSettings',
  sub1: 'launchesSubSettings',
  sub2: 'launchesSubSettings',
  sub3: 'launchesSubSettings'
};

const RESTITCH = new Set([
  'restitchEnabled',
  'restitchTail',
  'finalDurationMode',
  'customFinalDurationSeconds',
  'finalDurationRangeSeconds'
]);
/** Kept from the form on a restore, or never shown in it. */
const UNSAID = new Set(['notes', 'schemaVersion', 'catalog']);

const changedKeys = (before: object, after: object) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    key =>
      !launchValuesEqual(
        (before as Record<string, unknown>)[key],
        (after as Record<string, unknown>)[key]
      )
  );

/** What a restore would change in the settings, as the labels of the fields it changes. */
export function launchDraftChanges(before: LaunchDraft, after: LaunchDraft): TranslationKey[] {
  const labels = changedKeys(before, after)
    .filter(key => !UNSAID.has(key))
    .map<TranslationKey>(key => {
      if (key === 'budgetMode') return 'launchesBudgetMode';
      if (key === 'creativeKind' || key === 'creativeLabel') return 'launchesCreative';
      if (key === 'advantagePlus') return 'launchesAdvantage';
      return LAUNCH_FIELD_LABELS[key] ?? 'launchesSettings';
    });
  const catalog = changedKeys(before.catalog ?? {}, after.catalog ?? {}).map<TranslationKey>(key =>
    key === 'productCount'
      ? 'launchesCatalogProductCount'
      : RESTITCH.has(key)
        ? 'launchesRestitch'
        : 'launchesCatalog'
  );
  return [...new Set([...labels, ...catalog])];
}

/** An undone restore gives back only what nobody has changed since. */
export function undoLaunchRestore(
  now: LaunchDraft,
  restored: LaunchDraft,
  previous: LaunchDraft
): LaunchDraft {
  const next: Record<string, unknown> = { ...now };
  const was = previous as Record<string, unknown>;
  for (const key of changedKeys(previous, restored)) {
    if (key === 'notes') continue;
    if (!launchValuesEqual(next[key], (restored as Record<string, unknown>)[key])) continue;
    if (was[key] === undefined) delete next[key];
    else next[key] = was[key];
  }
  return next as LaunchDraft;
}

/**
 * This page's notes together with what was saved elsewhere since it read them. A note changed on
 * both sides stands twice; with `onClash` this page's text stands and the clash is told instead.
 * That is for a merge that repeats with every save: a copy each time would never stop growing.
 */
export function mergedNotes(
  own: LaunchDraft['notes'],
  read: LaunchDraft['notes'],
  saved: LaunchDraft['notes'],
  onClash?: () => void
): LaunchDraft['notes'] {
  if (launchValuesEqual(own, read)) return saved;
  type Note = NonNullable<LaunchDraft['notes']>[number];
  const inside = (notes: LaunchDraft['notes'], { id }: Note) => notes?.find(item => item.id === id);
  // Deleted elsewhere and not touched here: it stays deleted.
  const next = (own ?? []).filter(
    note => inside(saved, note) || !launchValuesEqual(note, inside(read, note))
  );
  for (const note of saved ?? []) {
    const was = inside(read, note);
    if (launchValuesEqual(note, was)) continue;
    const at = next.findIndex(item => item.id === note.id);
    if (at < 0) next.push(note);
    else if (launchValuesEqual(next[at], was)) next[at] = note;
    else if (!launchValuesEqual(next[at], note)) {
      if (onClash) onClash();
      else next.push({ ...note, id: crypto.randomUUID() });
    }
  }
  return next;
}
