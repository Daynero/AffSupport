import { useEffect, useState } from 'react';
import { restitchEndKind, type LaunchCatalogConfig } from '@video-compressor/shared';
import { isR2Space } from '../../api/space-storage';
import { SegmentedControl } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { registerPrivateCache } from '../private-cache-scope';
import { readRestitchRow } from '../workspace/restitch/restitch-row';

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

// The space's own end kind, read once per space and visit; a failed read means the picture.
let kinds = new Map<string, Promise<'image' | 'video'>>();
registerPrivateCache(() => {
  kinds = new Map();
});

function spaceEndKind(teamId: string): Promise<'image' | 'video'> {
  let known = kinds.get(teamId);
  if (!known) {
    known = readRestitchRow(teamId).then(
      row => restitchEndKind(row),
      () => 'image' as const
    );
    kinds.set(teamId, known);
  }
  return known;
}

/**
 * A NEW draft whose re-stitch came on by default (FR-003): the tail follows the space's own end,
 * so a space set to a video starts its catalogs on a video. Resolves to the same object when
 * nothing applies; a saved draft is never passed here, and a tail already written is kept.
 */
export async function withSpaceEndKind<T extends { catalog?: LaunchCatalogConfig | null }>(
  teamId: string,
  draft: T
): Promise<T> {
  const catalog = draft.catalog;
  if (!catalog?.restitchEnabled || catalog.restitchTail || !isR2Space(teamId)) return draft;
  return (await spaceEndKind(teamId)) === 'video'
    ? { ...draft, catalog: { ...catalog, restitchTail: 'video' as const } }
    : draft;
}

/** What a new re-stitch starts as: the video when the space's end is a video, else the picture. */
export function useDefaultRestitchMode(teamId: string): 'image' | 'video' {
  const [kind, setKind] = useState<'image' | 'video'>('image');
  useEffect(() => {
    if (isR2Space(teamId) === false) return;
    let live = true;
    void spaceEndKind(teamId).then(found => live && setKind(found));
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
