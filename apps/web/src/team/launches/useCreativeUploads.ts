import { useCallback, useEffect, useRef, useState } from 'react';
import type { LaunchCreativeKind } from '@video-compressor/shared';
import { teamApi } from '../../api/team.js';
import {
  completeTeamFileAttempt,
  startTeamFileAttempt,
  teamAnalyticsSizeBucket
} from '../../analytics/service.js';
import {
  analyticsOutcome,
  reportFileAttemptError,
  retryableError
} from '../../analytics/file-attempt-errors.js';
import { uploadTeamFile } from '../catalog/material-actions-client.js';
import { privateCacheEpoch, usePrivateCacheEpoch } from '../private-cache-scope.js';
import type { CreativeRefusal, PickedCreative } from './launchCreatives.js';

export type CreativePickError =
  { kind: CreativeRefusal | 'oversize' } | { kind: 'upload'; cause?: unknown };

export interface CreativeUploads {
  /** Bytes are still on their way. */
  transferring: boolean;
  /** Uploaded, and waiting for the draft to take changes. */
  held: boolean;
  error: CreativePickError | null;
  clearError: () => void;
  /** File names of what was uploaded here, by material. */
  names: Readonly<Record<string, string>>;
  start: (files: ReadonlyArray<{ file: File; kind: LaunchCreativeKind }>) => void;
  /** Hands over what is held although the draft is not `ready`: the way out of a launch. */
  flush: () => void;
}

/**
 * Creatives on their way from the computer into a launch.
 *
 * The owner decides how long an upload lives. The launch session owns it for a launch, so the
 * settings form may close (the Result tab, an old version) or lock (a save) and the files still
 * reach the draft; a quick-catalog row owns its own, for as long as the row takes edits.
 */
export function useCreativeUploads({
  teamId,
  scope,
  ready,
  onArrived,
  onFailed,
  onBusyChange
}: {
  teamId: string;
  /** While this stays the same the upload is still wanted; a change abandons its result. */
  scope: string;
  /** The draft takes changes now; until it does, what has arrived is held. */
  ready: boolean;
  onArrived: (picked: PickedCreative[]) => CreativeRefusal | null;
  onFailed?: (cause: unknown) => void;
  onBusyChange?: (busy: boolean) => void;
}): CreativeUploads {
  const [transferring, setTransferring] = useState(false);
  const [arrived, setArrived] = useState<PickedCreative[]>([]);
  const [error, setError] = useState<CreativePickError | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const epoch = usePrivateCacheEpoch();
  const authority = useRef({ scope, revision: 0 });
  if (authority.current.scope !== scope)
    authority.current = { scope, revision: authority.current.revision + 1 };
  const mounted = useRef(true);
  const active = useRef<{ revision: number; finish: () => void } | null>(null);
  const handlers = useRef({ onArrived, onFailed, onBusyChange });
  handlers.current = { onArrived, onFailed, onBusyChange };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.finish();
    };
  }, []);
  useEffect(() => {
    setError(null);
    setArrived([]);
    if (active.current && active.current.revision !== authority.current.revision)
      active.current.finish();
  }, [scope]);

  const start: CreativeUploads['start'] = files => {
    if (active.current || arrived.length > 0 || files.length === 0) return;
    const revision = authority.current.revision;
    const wanted = () =>
      mounted.current && revision === authority.current.revision && epoch === privateCacheEpoch();
    if (!wanted()) return;
    // One observed attempt per file, started before the destination is found.
    const attempts = files.map(({ file }) => ({
      attempt: startTeamFileAttempt({
        action: 'upload',
        storageKind: 'unknown',
        sizeBucket: teamAnalyticsSizeBucket(file.size),
        stage: 'finding'
      }),
      stage: 'finding' as 'finding' | 'uploading' | 'finalizing',
      done: false
    }));
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      // Leaving the owner ends this observation, not the independently owned upload.
      for (const entry of attempts)
        if (!entry.done) {
          entry.done = true;
          completeTeamFileAttempt(entry.attempt, {
            outcome: 'skipped',
            retryable: false,
            stage: entry.stage
          });
        }
      if (active.current?.finish === finish) active.current = null;
      if (mounted.current) setTransferring(false);
      handlers.current.onBusyChange?.(false);
    };
    active.current = { revision, finish };
    setTransferring(true);
    setError(null);
    handlers.current.onBusyChange?.(true);
    void (async () => {
      const picked: PickedCreative[] = [];
      let current: (typeof attempts)[number] | undefined;
      try {
        const folder = await teamApi.ensureTaskDropFolder(teamId);
        if (!wanted()) return;
        for (const [index, { file, kind }] of files.entries()) {
          current = attempts[index]!;
          current.stage = 'uploading';
          const result = await uploadTeamFile({
            teamId,
            destinationFolderId: folder.materialId,
            file,
            conflictMode: 'keep_both',
            replaceMaterialId: null,
            versionOfMaterialId: null
          });
          if (!wanted()) return;
          if (!result.materialId || result.state !== 'succeeded')
            throw new Error('INVALID_RESPONSE');
          current.stage = 'finalizing';
          picked.push({ id: result.materialId, name: file.name, kind });
          current.done = true;
          completeTeamFileAttempt(current.attempt, {
            outcome: 'success',
            retryable: false,
            stage: current.stage
          });
        }
      } catch (cause) {
        if (wanted()) {
          // The failing file (or, before any upload, every file) carries the cause.
          for (const entry of current ? [current] : attempts) {
            entry.done = true;
            reportFileAttemptError(entry.attempt, cause);
            completeTeamFileAttempt(entry.attempt, {
              outcome: analyticsOutcome(cause),
              retryable: retryableError(cause),
              stage: entry.stage
            });
          }
          setError({ kind: 'upload', cause });
          handlers.current.onFailed?.(cause);
        }
      } finally {
        // Files already uploaded stay chosen even when a later one fails.
        if (picked.length && wanted()) {
          setNames(previous => ({
            ...previous,
            ...Object.fromEntries(picked.map(item => [item.id, item.name]))
          }));
          setArrived(picked);
        }
        finish();
      }
    })();
  };

  const flush = useCallback(() => {
    if (arrived.length === 0) return;
    setArrived([]);
    const refusal = handlers.current.onArrived(arrived);
    if (refusal) setError({ kind: refusal });
  }, [arrived]);
  useEffect(() => {
    if (ready) flush();
  }, [ready, flush]);

  return {
    transferring,
    held: arrived.length > 0,
    error,
    clearError: useCallback(() => setError(null), []),
    names,
    start,
    flush
  };
}
