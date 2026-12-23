import { useEffect, useState } from 'react';
import { restitchEndKind, type LaunchCatalogConfig } from '@video-compressor/shared';
import { isR2Space } from '../../api/space-storage';
import { teamApi } from '../../api/team';
import { SegmentedControl } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { registerPrivateCache } from '../private-cache-scope';

/**
 * What follows a catalog's video (086), as the one three-way choice that replaces the re-stitch
 * switch: nothing, a picture, or a video. A Drive space has no video pool, so it offers two.
 */
export type RestitchMode = 'off' | 'image' | 'video';

export function restitchModeOf(
  catalog: Pick<LaunchCatalogConfig, 'restitchEnabled' | 'restitchTail'> | null | undefined
): RestitchMode {
  if (!catalog?.restitchEnabled) return 'off';
  return catalog.restitchTail === 'video' ? 'video' : 'image';
}

/** The two fields a mode writes; the tail is present only for a video, never a stored 'image'. */
export function restitchFieldsOf(mode: RestitchMode): {
  restitchEnabled: boolean;
  restitchTail?: 'video';
} {
  return {
    restitchEnabled: mode !== 'off',
    ...(mode === 'video' ? { restitchTail: 'video' as const } : {})
  };
}

/** `catalog` with its re-stitch mode changed and nothing else touched. */
export function withRestitchMode<T extends Pick<LaunchCatalogConfig, 'restitchEnabled'>>(
  catalog: T,
  mode: RestitchMode
): T {
  const rest: T & { restitchTail?: 'video' } = { ...catalog };
  delete rest.restitchTail;
  return { ...rest, ...restitchFieldsOf(mode) } as T;
}

// The end this person's re-stitching takes: their own settings, else the space's, as the server
// reads them. Asked again every time, because the settings change during a visit; the last answer
// is only what is shown until the next one comes, and a failed read is never remembered.
let lastKinds = new Map<string, 'image' | 'video'>();
registerPrivateCache(() => {
  lastKinds = new Map();
});

async function ownEndKind(teamId: string): Promise<'image' | 'video'> {
  const kinds = lastKinds;
  try {
    const kind = restitchEndKind(await teamApi.getRestitchDefaults(teamId));
    kinds.set(teamId, kind);
    return kind;
  } catch {
    return kinds.get(teamId) ?? 'image';
  }
}

/**
 * A NEW draft whose re-stitch came on by default (FR-003): the tail follows the person's effective
 * settings, so a space (or a member) set to a video starts its catalogs on a video. Resolves to the same object when
 * nothing applies; a saved draft is never passed here, and a tail already written is kept.
 */
export async function withSpaceEndKind<T extends { catalog?: LaunchCatalogConfig | null }>(
  teamId: string,
  draft: T
): Promise<T> {
  const catalog = draft.catalog;
  if (!catalog?.restitchEnabled || catalog.restitchTail || !isR2Space(teamId)) return draft;
  return (await ownEndKind(teamId)) === 'video'
    ? { ...draft, catalog: { ...catalog, restitchTail: 'video' as const } }
    : draft;
}

/** What a new re-stitch starts as: the end the person's effective settings name. */
export function useDefaultRestitchMode(teamId: string): 'image' | 'video' {
  const [kind, setKind] = useState<'image' | 'video'>(() => lastKinds.get(teamId) ?? 'image');
  useEffect(() => {
    if (isR2Space(teamId) === false) return;
    let live = true;
    setKind(lastKinds.get(teamId) ?? 'image');
    void ownEndKind(teamId).then(found => live && setKind(found));
    return () => {
      live = false;
    };
  }, [teamId]);
  return isR2Space(teamId) ? kind : 'image';
}

export function RestitchModeControl({
  teamId,
  value,
  onChange,
  disabled,
  label
}: {
  teamId: string;
  value: RestitchMode;
  onChange: (mode: RestitchMode) => void;
  disabled?: boolean;
  label?: string;
}) {
  const { t } = useI18n();
  return (
    <SegmentedControl
      label={label ?? t('launchesRestitch')}
      size="sm"
      value={value}
      disabled={disabled}
      options={[
        { value: 'off', label: t('launchesRestitchOff') },
        { value: 'image', label: t('launchesRestitchImage') },
        ...(isR2Space(teamId)
          ? [{ value: 'video' as const, label: t('launchesRestitchVideo') }]
          : [])
      ]}
      onChange={onChange}
    />
  );
}
