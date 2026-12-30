import { useEffect, useState } from 'react';
import { restitchEndKind, type LaunchCatalogConfig } from '@video-compressor/shared';
import { isR2Space } from '../../api/space-storage';
import { teamApi } from '../../api/team';
import { SegmentedControl } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { registerPrivateCache } from '../private-cache-scope';
import { RestitchTakesLine } from '../restitch/RestitchTakes';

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

/** The two fields a mode writes; the end is named either way, so a picture is a choice too. */
export function restitchFieldsOf(mode: RestitchMode): {
  restitchEnabled: boolean;
  restitchTail?: 'image' | 'video';
} {
  return mode === 'off'
    ? { restitchEnabled: false }
    : { restitchEnabled: true, restitchTail: mode };
}

/** `catalog` with its re-stitch mode changed and nothing else touched. */
export function withRestitchMode<T extends Pick<LaunchCatalogConfig, 'restitchEnabled'>>(
  catalog: T,
  mode: RestitchMode
): T {
  const rest: T & { restitchTail?: 'image' | 'video' } = { ...catalog };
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

/** null: never read yet, and this read failed. */
async function ownEndKind(teamId: string): Promise<'image' | 'video' | null> {
  const kinds = lastKinds;
  try {
    const kind = restitchEndKind(await teamApi.getRestitchDefaults(teamId));
    kinds.set(teamId, kind);
    return kind;
  } catch {
    return kinds.get(teamId) ?? null;
  }
}

const END_KIND_RETRY_MS = [2_000, 5_000, 15_000, 30_000];

/** The same, asking again after a failed read while it is `wanted`. */
async function patientEndKind(teamId: string, wanted: () => boolean = () => true) {
  for (let attempt = 0; ; attempt++) {
    const kind = await ownEndKind(teamId);
    const delay = END_KIND_RETRY_MS[attempt];
    if (kind || delay === undefined || !wanted()) return kind;
    await new Promise(resolve => setTimeout(resolve, delay));
  }
}

/**
 * Defaults that turn re-stitch on without naming its end (FR-003): it follows the person's
 * effective settings, so a space (or a member) set to a video starts its catalogs on a video.
 * Resolves to the same object when nothing applies; a saved draft is never passed here, and an
 * end already written is kept.
 */
export async function withSpaceEndKind<T extends { catalog?: LaunchCatalogConfig | null }>(
  teamId: string,
  draft: T
): Promise<T> {
  const catalog = draft.catalog;
  if (!catalog?.restitchEnabled || catalog.restitchTail || !isR2Space(teamId)) return draft;
  return (await patientEndKind(teamId)) === 'video'
    ? { ...draft, catalog: { ...catalog, restitchTail: 'video' as const } }
    : draft;
}

/** `draft` with an unnamed end written out as `kind`: for comparing what two of them make. */
export function withNamedEnd<T extends { catalog?: LaunchCatalogConfig | null }>(
  draft: T,
  kind: 'image' | 'video'
): T {
  const catalog = draft.catalog;
  return catalog?.restitchEnabled && !catalog.restitchTail
    ? { ...draft, catalog: { ...catalog, restitchTail: kind } }
    : draft;
}

/**
 * What a new re-stitch starts as: the end the person's effective settings name. null while it is
 * not known; a failed read is tried again, and until then nothing is claimed or sent as a choice.
 */
export function useDefaultRestitchMode(teamId: string): 'image' | 'video' | null {
  const r2 = isR2Space(teamId);
  const [found, setFound] = useState<{ teamId: string; kind: 'image' | 'video' } | null>(null);
  useEffect(() => {
    if (!r2) return;
    let live = true;
    void patientEndKind(teamId, () => live).then(kind => {
      if (live && kind) setFound({ teamId, kind });
    });
    return () => {
      live = false;
    };
  }, [teamId, r2]);
  if (!r2) return 'image';
  return found?.teamId === teamId ? found.kind : (lastKinds.get(teamId) ?? null);
}

export function RestitchModeControl({
  teamId,
  value,
  onChange,
  disabled,
  label
}: {
  teamId: string;
  /** null: re-stitch is on and its end is not known yet. */
  value: RestitchMode | null;
  onChange: (mode: RestitchMode) => void;
  disabled?: boolean;
  label?: string;
}) {
  const { t } = useI18n();
  return (
    <>
      <SegmentedControl
        className="restitch-mode"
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
      <RestitchTakesLine teamId={teamId} end={value === 'off' ? null : value} />
    </>
  );
}
