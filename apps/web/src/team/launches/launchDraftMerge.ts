import {
  launchValuesEqual,
  type LaunchDraft,
  type LaunchSourceSnapshot
} from '@video-compressor/shared';
import { mergedNotes } from './launchFieldLabels';

export interface LaunchDraftMerge {
  config: LaunchDraft;
  sources: LaunchSourceSnapshot | null;
  /** Fields both this editor and the newer saved draft changed, each its own way. */
  clashes: string[];
}

/**
 * A three-way merge of a launch's settings, field by field (1.8.2, owner: «I sit alone and an
 * error will not let me close»). `base` is the draft this editor last knew as saved, `mine` what
 * the form holds now, `theirs` the newer saved draft. A field only this editor changed keeps its
 * value, a field only the newer draft changed takes that one, and a field both changed keeps the
 * value on screen: the person is looking at it and expects it saved. Such a field is named in
 * `clashes`.
 *
 * Notes are the exception: each is a field of its own, so a colleague's new note stays beside the
 * one being written here, and only a note both changed is a clash.
 *
 * Sources are resolved from the settings, not typed: the editor's own resolution stays when it
 * made one, otherwise the newer draft's does.
 */
export function mergeLaunchDraft(
  base: { config: LaunchDraft; sources: LaunchSourceSnapshot | null },
  mine: { config: LaunchDraft; sources: LaunchSourceSnapshot | null },
  theirs: { config: LaunchDraft; sources: LaunchSourceSnapshot | null }
): LaunchDraftMerge {
  const config: Record<string, unknown> = {};
  const clashes: string[] = [];
  const baseFields = base.config as Record<string, unknown>;
  const mineFields = mine.config as Record<string, unknown>;
  const theirFields = theirs.config as Record<string, unknown>;
  const keys = new Set([
    ...Object.keys(baseFields),
    ...Object.keys(mineFields),
    ...Object.keys(theirFields)
  ]);
  for (const key of keys) {
    const was = baseFields[key];
    const own = mineFields[key];
    const other = theirFields[key];
    let value: unknown;
    if (launchValuesEqual(own, was)) value = other;
    else if (key === 'notes')
      value = mergedNotes(mine.config.notes, base.config.notes, theirs.config.notes, () =>
        clashes.push(key)
      );
    else {
      value = own;
      if (!launchValuesEqual(other, was) && !launchValuesEqual(other, own)) clashes.push(key);
    }
    if (value !== undefined) config[key] = value;
  }
  const sources = launchValuesEqual(mine.sources, base.sources) ? theirs.sources : mine.sources;
  return { config: config as LaunchDraft, sources, clashes };
}
