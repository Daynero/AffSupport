import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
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
import { privateCacheActorEpoch } from '../private-cache-scope.js';
import { draftCreatives, type CreativeRefusal, type PickedCreative } from './launchCreatives.js';
import {
  carryCreatives,
  creativesCarried,
  holdCreatives,
  receiveCarriedCreatives,
  watchCarriedCreatives,
  type CreativePickError,
  type CreativeResult,
  type CreativeTarget
} from './creativeDelivery.js';

export type { CreativePickError } from './creativeDelivery.js';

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
 * The owner decides how long an upload lives. A launch names the `launch` it uploads for: the
 * settings form may close (the Result tab) or lock (a save) and the files still reach the draft,
 * and when the whole window goes (closed, an old version, another section) `creativeDelivery`
 * takes the upload over. A quick-catalog row names none: its uploads end with the row's edits.
 */
export function useCreativeUploads({
  teamId,
  scope,
  ready,
  launch,
  onArrived,
  onFailed,
  onBusyChange
}: {
  teamId: string;
  /** While this stays the same the upload is still wanted; a change abandons its result. */
  scope: string;
  /** The draft takes changes now; until it does, what has arrived is held. */
  ready: boolean;
  /** The launch as it is now; `receives` when its form can take what an earlier window left. */
  launch?: Omit<CreativeTarget, 'teamId'> & { receives: boolean };
  onArrived: (picked: PickedCreative[]) => CreativeRefusal | null;
  onFailed?: (cause: unknown) => void;
  onBusyChange?: (busy: boolean) => void;
}): CreativeUploads {
  const [transferring, setTransferring] = useState(false);
  const [arrived, setArrived] = useState<PickedCreative[]>([]);
  const [error, setError] = useState<CreativePickError | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const authority = useRef({ scope, revision: 0 });
  if (authority.current.scope !== scope)
    authority.current = { scope, revision: authority.current.revision + 1 };
  const mounted = useRef(true);
  const active = useRef<{
    revision: number;
    finish: () => void;
    carry: (target: CreativeTarget) => void;
  } | null>(null);
  const handlers = useRef({ onArrived, onFailed, onBusyChange });
  handlers.current = { onArrived, onFailed, onBusyChange };
  const receivedFor = launch?.receives ? launch.launchId : null;
  const carried = useSyncExternalStore(watchCarriedCreatives, () =>
    creativesCarried(teamId, receivedFor)
  );
  const left = useRef({ teamId, launch, arrived });
  left.current = { teamId, launch, arrived };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const { teamId, launch, arrived: held } = left.current;
      // Read now, not at the last render: the save on the way out may just have made the launch.
      const target = launch && {
        teamId,
        launchId: launch.launchId,
        config: launch.config,
        sources: launch.sources
      };
      const upload = active.current;
      if (target && upload?.revision === authority.current.revision) upload.carry(target);
      else upload?.finish();
      if (target && held.length)
        carryCreatives(target, Promise.resolve({ picked: held, error: null }));
    };
  }, []);
  // After the effect above: on the way out the upload is carried first, then let go of here.
  const heldFor = transferring ? launch?.launchId : null;
  useEffect(() => (heldFor ? holdCreatives(teamId, heldFor) : undefined), [teamId, heldFor]);
  const settle = useCallback(({ picked, error: failure }: CreativeResult) => {
    // Files already uploaded stay chosen even when a later one fails.
    if (picked.length) {
      setNames(previous => ({
        ...previous,
        ...Object.fromEntries(picked.map(item => [item.id, item.name]))
      }));
      setArrived(previous => [...previous, ...picked]);
    }
    if (failure) {
      setError(failure);
      handlers.current.onFailed?.(failure.kind === 'upload' ? failure.cause : failure);
    }
  }, []);
  useEffect(
    () =>
      receivedFor
        ? receiveCarriedCreatives(teamId, receivedFor, result => {
            // Written in already, by a request whose answer was lost: that is what was wanted.
            const config = left.current.launch?.config;
            const there = new Set(config && draftCreatives(config).map(item => item.materialId));
            settle({ ...result, picked: result.picked.filter(item => !there.has(item.id)) });
          })
        : undefined,
    [teamId, receivedFor, settle]
  );
  useEffect(() => {
    setError(null);
    setArrived([]);
    if (active.current && active.current.revision !== authority.current.revision)
      active.current.finish();
  }, [scope]);

  const start: CreativeUploads['start'] = files => {
    if (active.current || carried || arrived.length > 0 || files.length === 0) return;
    if (!mounted.current) return;
    const revision = authority.current.revision;
    const actor = privateCacheActorEpoch();
    let handedOver = false;
    const wanted = () =>
      actor === privateCacheActorEpoch() &&
      (handedOver || (mounted.current && revision === authority.current.revision));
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
    const run = async (): Promise<CreativeResult | null> => {
      const picked: PickedCreative[] = [];
      let failure: CreativePickError | null = null;
      let current: (typeof attempts)[number] | undefined;
      try {
        const folder = await teamApi.ensureTaskDropFolder(teamId);
        if (!wanted()) return null;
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
          if (!wanted()) return null;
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
        if (!wanted()) return null;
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
        failure = { kind: 'upload', cause };
      }
      return { picked, error: failure };
    };
    setTransferring(true);
    setError(null);
    handlers.current.onBusyChange?.(true);
    const result = run();
    active.current = {
      revision,
      finish,
      carry: target => {
        handedOver = true;
        carryCreatives(target, result);
      }
    };
    void result.then(brought => {
      if (brought && !handedOver && wanted()) settle(brought);
      finish();
    });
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
    transferring: transferring || carried,
    held: arrived.length > 0,
    error,
    clearError: useCallback(() => setError(null), []),
    names,
    start,
    flush
  };
}
