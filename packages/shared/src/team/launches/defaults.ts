import type { LaunchDraft } from '../launches.js';

/**
 * The same reusable field boundary for saving and applying either profile.
 *
 * The link is not one of them (owner, 2026-12-07): it is typed for every launch. A profile
 * saved earlier may still hold one in the database; it is neither read nor written again.
 */
export const LAUNCH_DEFAULT_FIELDS = [
  'buyerId',
  'campaignCount',
  'minBudget',
  'maxBudget',
  'budgetMode',
  'budgets',
  'adsCount',
  'age',
  'gender',
  'method',
  'advantagePlus',
  'catalog',
  'subConfig',
  'launchDate',
  'timezone',
  'notes'
] as const;
export function launchDefaultValues(config: LaunchDraft): LaunchDraft {
  return Object.fromEntries(
    LAUNCH_DEFAULT_FIELDS.filter(key => config[key] !== undefined).map(key => [key, config[key]])
  );
}
/** Replace the entire profile, including absent optional fields; keep the selected offer, ad account and creative. */
export function applyLaunchDefaultValues(current: LaunchDraft, profile: LaunchDraft): LaunchDraft {
  const next = { ...current };
  for (const key of LAUNCH_DEFAULT_FIELDS) delete next[key];
  return { ...next, ...launchDefaultValues(profile) };
}
