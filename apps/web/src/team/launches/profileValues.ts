import {
  applyLaunchDefaultValues,
  launchDefaultValues,
  type LaunchDraft
} from '@video-compressor/shared';

/**
 * What an offer or the space remembers about a launch. The link is not part of it (owner,
 * 2026-12-07): it is typed for every launch. The shared field list still names it — taken out
 * here and in the assistant, so the change ships without an app release.
 */
export function profileValues(config: LaunchDraft): LaunchDraft {
  const values = launchDefaultValues(config);
  delete values.originalUrl;
  return values;
}

/** A profile applied over a launch; the link already typed into it stays. */
export function applyProfileValues(current: LaunchDraft, profile: LaunchDraft): LaunchDraft {
  const next = applyLaunchDefaultValues(current, profileValues(profile));
  return current.originalUrl === undefined ? next : { ...next, originalUrl: current.originalUrl };
}
