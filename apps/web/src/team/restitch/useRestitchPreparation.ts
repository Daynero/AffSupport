/**
 * Preparing a whole space, from one button.
 *
 * Three things happen, in this order: the space's Soty folder is made (or found, if a member
 * has since renamed or moved it), every video in the space is listed, and each one is looked at
 * once so that no later download has to. What is found is written back to the space, so the
 * member who prepares is not the only one who benefits.
 *
 * A space on Soty storage (R2) has no such folder to make: its records live only in the
 * database, keyed to each file's content id (`restitchSourceVersion`, owner 2026-12-04).
 *
 * Each grant is issued immediately before its material. A HEVC conversion can take
 * much longer than header inspection; pre-issuing grants for later videos would age
 * them in the queue. One material per request keeps later grants fresh.
 *
 * **Already-prepared materials are skipped**, so pressing the button again after adding two
 * videos costs two inspections rather than fifty.
 *
 * **The run belongs to the space, not to the settings page** (owner, 2026-12-05: «якщо я
 * запустив і потім вийшов назад до простору то це не має стопатись»). The loop that hands the
 * agent one video after another used to live in the page's hook and was aborted when the page
 * was left, so a space of a hundred videos stopped at the one in hand. It is kept here, per
 * space, for as long as the app is open: leaving the settings changes nothing, and coming back
 * shows the same run where it is now. It ends on Pause, when it is done, when another account
 * signs in, or when the tab is closed (everything read so far is already stored).
 */

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { usablePrep, type TeamMaterialRow } from '@video-compressor/shared';
import {
  agentCanRestitch,
  cancelTeamRestitchPreparation,
  prepareTeamRestitchMaterials,
  readTeamRestitchPreparation,
  type TeamRestitchPreparationPhase
} from '../../api/client';
import { teamApi } from '../../api/team';
import { isR2Space } from '../../api/space-storage';
import { restitchSourceVersion } from './restitch-version';
import { completeTeamWorkflow, startTeamWorkflow } from '../../analytics/service';
import { privateCacheActorEpoch, registerPrivateCache } from '../private-cache-scope';

/** Issue each grant just before its work: a long HEVC conversion must not age the next grant. */
const BATCH = 1;
const POLL_MS = 700;

export type RestitchPreparationPhase =
  'idle' | 'folder' | 'listing' | 'running' | 'finished' | 'canceled' | 'failed';

export interface RestitchPreparationState {
  phase: RestitchPreparationPhase;
  done: number;
  total: number;
  /** The tally SC-006 asks for: how many are ready, and how many could not be. */
  ready: number;
  unsupported: number;
  failed: number;
  /**
   * A machine code, translated by the caller.
   *
   * Also set when the run itself completed but every material inside it failed for the same
   * reason — an expired grant or a lost permission reads as "50 could not be prepared", which
   * tells a member nothing they can act on.
   */
  errorCode: string | null;
  mediaPhase?: TeamRestitchPreparationPhase | null;
  mediaProgress?: number;
  /** 071: how much of the video in hand has arrived from the drive, when the app says. */
  mediaBytes?: number;
  mediaBytesTotal?: number | null;
  /**
   * What the run is on (071): how many were ready before it started, when it started, and the
   * video in hand with when it was taken. A run reads every video in full from the drive, and a
   * long one sat as "1 of 256" for minutes with nothing moving; the name and the time on it are
   * what show it is working, and the pace of the finished ones is what an estimate rests on.
   */
  already?: number;
  shared?: boolean;
  waitingForPeer?: boolean;
  saved?: number;
  alreadyUnsupported?: number;
  startedAt?: number | null;
  current?: { name: string; since: number } | null;
}

const IDLE: RestitchPreparationState = {
  phase: 'idle',
  done: 0,
  total: 0,
  ready: 0,
  unsupported: 0,
  failed: 0,
  errorCode: null
};

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** Where every re-stitched copy of a space lands, on Drive and on Soty storage alike. */
const RESTITCHED_FOLDER_NAME = 'Restitched';

/** The «Restitched» folder and everything under it, by the id a listing is asked with. */
export function restitchedFolderIds(
  folders: readonly { driveFileId: string; parentFolderId: string | null; name: string }[]
): Set<string> {
  const inside = new Set(
    folders
      .filter(folder => folder.name === RESTITCHED_FOLDER_NAME)
      .map(folder => folder.driveFileId)
  );
  for (let grew = inside.size > 0; grew;) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentFolderId === null || inside.has(folder.driveFileId)) continue;
      if (!inside.has(folder.parentFolderId)) continue;
      inside.add(folder.driveFileId);
      grew = true;
    }
  }
  return inside;
}

async function restitchOutputs(teamId: string): Promise<Set<string>> {
  try {
    return await teamApi.listRestitchOutputs(teamId);
  } catch {
    return new Set();
  }
}

/**
 * Every video of the space a re-stitch can start from, with the version each preparation will
 * be keyed to.
 *
 * What re-stitching has made is left out (owner, 2026-12-05: the run was reading
 * «TR_33 restitched 1.mp4» and counting the copies in «Готово 24 з 114»): nobody re-stitches a
 * copy, only its original. That is everything in «Restitched», and every video the server knows
 * as a re-stitch output wherever it lies (20261227210000). A server that cannot say yet leaves
 * the folder rule alone to do it.
 */
export async function listVideos(teamId: string, signal: AbortSignal): Promise<TeamMaterialRow[]> {
  const [folders, outputs] = await Promise.all([
    teamApi.listFolderTree(teamId),
    restitchOutputs(teamId)
  ]);
  const copies = restitchedFolderIds(folders);
  const parents: (string | null)[] = [
    null,
    ...folders.filter(folder => !copies.has(folder.driveFileId)).map(folder => folder.driveFileId)
  ];
  const rows: TeamMaterialRow[] = [];
  for (const parentFolderId of parents) {
    let after = null as Parameters<typeof teamApi.listFolderPage>[1]['after'];
    do {
      if (signal.aborted) return rows;
      const page = await teamApi.listFolderPage(teamId, {
        parentFolderId,
        kinds: ['video'],
        after,
        limit: 100
      });
      rows.push(...page.rows.filter(row => row.kind === 'video' && !outputs.has(row.id)));
      after = page.next;
    } while (after);
  }
  return rows;
}

/** One space's run: what the card shows, and the handles that stop it. */
interface SpaceRun {
  state: RestitchPreparationState;
  controller: AbortController | null;
  /** The agent's operation for the video in hand. */
  operation: string | null;
  /** The account that started it; a run never goes on under another one. */
  actorEpoch: number;
  watchers: Set<() => void>;
}

const runs = new Map<string, SpaceRun>();

function runOf(teamId: string): SpaceRun {
  let run = runs.get(teamId);
  if (!run) {
    run = { state: IDLE, controller: null, operation: null, actorEpoch: 0, watchers: new Set() };
    runs.set(teamId, run);
  }
  return run;
}

function busy(phase: RestitchPreparationPhase): boolean {
  return phase === 'folder' || phase === 'listing' || phase === 'running';
}

function setRunState(
  run: SpaceRun,
  next: RestitchPreparationState | ((current: RestitchPreparationState) => RestitchPreparationState)
): void {
  run.state = typeof next === 'function' ? next(run.state) : next;
  for (const notify of run.watchers) notify();
}

// Another account (or nobody) signed in: its predecessor's runs stop with the video in hand.
// An access refresh for the same person changes nothing.
registerPrivateCache(() => {
  const epoch = privateCacheActorEpoch();
  for (const run of runs.values()) {
    if (run.actorEpoch === epoch) continue;
    const id = run.operation;
    run.controller?.abort();
    run.controller = null;
    run.operation = null;
    if (id) void cancelTeamRestitchPreparation(id).catch(() => false);
    setRunState(run, IDLE);
  }
});

export function useRestitchPreparation(teamId: string) {
  const run = runOf(teamId);
  const subscribe = useMemo(
    () => (notify: () => void) => {
      run.watchers.add(notify);
      return () => {
        run.watchers.delete(notify);
        // A run that has ended was shown; the next visit starts from the space's own count.
        // One that is still working stays, with nobody watching.
        if (run.watchers.size === 0 && !busy(run.state.phase)) run.state = IDLE;
      };
    },
    [run]
  );
  const read = useCallback(() => run.state, [run]);
  const state = useSyncExternalStore(subscribe, read, read);
  const setState = useCallback(
    (
      next:
        RestitchPreparationState | ((current: RestitchPreparationState) => RestitchPreparationState)
    ) => setRunState(run, next),
    [run]
  );

  const cancel = useCallback(async () => {
    const id = run.operation;
    run.controller?.abort();
    setState(current => ({ ...current, phase: 'canceled' }));
    if (id) await cancelTeamRestitchPreparation(id).catch(() => false);
  }, [run, setState]);

  const prepare = useCallback(async () => {
    if (run.controller && !run.controller.signal.aborted) return;
    const controller = new AbortController();
    run.controller = controller;
    run.actorEpoch = privateCacheActorEpoch();
    const signal = controller.signal;
    const r2 = isR2Space(teamId);
    setState({ ...IDLE, phase: r2 ? 'listing' : 'folder', shared: r2 });
    // How long preparing a space actually takes, and how it ends. Cold by definition: it is
    // the run that makes everything after it warm.
    const flow = startTeamWorkflow({ category: 'video', cacheState: 'cold', stage: 'processing' });

    try {
      const capability = await agentCanRestitch();
      if (signal.aborted) return;
      if (capability !== 'yes') {
        // Same distinction the delivery makes: an app that could not be asked is reported as
        // one that is not there, never as one that is out of date.
        setState({
          ...IDLE,
          phase: 'failed',
          errorCode: capability === 'too-old' ? 'AGENT_UPDATE_REQUIRED' : 'AGENT_REQUIRED'
        });
        return;
      }
      // The folder is made by this button and by nothing else: no member is ever asked to
      // create it, name it or find it (FR-016). An R2 space has none to make.
      if (!r2) await teamApi.ensureWorkspaceFolder(teamId);
      if (signal.aborted) return;

      setState(current => ({ ...current, phase: 'listing' }));
      const videos = await listVideos(teamId, signal);
      if (signal.aborted) return;

      // Skipping what somebody already looked at is what makes a second press cheap.
      const known = await teamApi.getMaterialRestitchPrep(
        teamId,
        videos.map(video => video.id)
      );
      if (signal.aborted) return;
      const cached = (video: TeamMaterialRow) =>
        usablePrep(known.get(video.id) ?? null, restitchSourceVersion(teamId, video));
      const pending = videos.filter(video => !cached(video));
      const already = videos.length - pending.length;
      const unsupported = videos.filter(video => cached(video)?.unsupportedReason).length;
      setState({
        phase: 'running',
        done: already,
        total: videos.length,
        ready: already - unsupported,
        unsupported,
        shared: r2,
        saved: 0,
        alreadyUnsupported: unsupported,
        failed: 0,
        errorCode: null,
        already,
        startedAt: Date.now(),
        current: null
      });

      if (r2) {
        await runSharedPreparation(teamId, pending, run, signal, setState);
      } else {
        for (let index = 0; index < pending.length; index += BATCH) {
          if (signal.aborted) return;
          const batch = pending.slice(index, index + BATCH);
          setState(current => ({
            ...current,
            current: { name: batch[0]!.name, since: Date.now() },
            mediaPhase: null,
            mediaProgress: 0,
            mediaBytes: 0,
            mediaBytesTotal: null
          }));
          const materials = [];
          let transferUrl = '';
          for (const video of batch) {
            const grant = await teamApi.requestDownload(teamId, video.id, 'agent');
            if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
            transferUrl = grant.transferUrl;
            materials.push({
              materialId: video.id,
              driveVersion: restitchSourceVersion(teamId, video) ?? '',
              fileName: video.name,
              transferGrant: grant.grant
            });
          }
          if (signal.aborted) return;

          const operationId = crypto.randomUUID();
          run.operation = operationId;
          await prepareTeamRestitchMaterials({
            operationId,
            teamId,
            transferUrl,
            materials,
            audio: { sampleRate: 48000, channels: 2 }
          });
          await follow(operationId, signal, setState);
        }
      }
      if (!signal.aborted) setState(current => ({ ...current, phase: 'finished', current: null }));
    } catch (error) {
      if (signal.aborted) return;
      setState(current => ({
        ...current,
        phase: 'failed',
        errorCode: error instanceof Error ? error.message : 'PREPARE_FAILED'
      }));
    } finally {
      const failed = run.state.phase === 'failed' || run.state.failed > 0;
      completeTeamWorkflow(flow, {
        outcome: signal.aborted
          ? 'cancelled'
          : failed
            ? 'failure'
            : run.state.unsupported > 0
              ? 'unsupported'
              : 'success',
        retryable: !signal.aborted && failed,
        stage: run.state.phase === 'finished' ? 'finalizing' : 'processing'
      });
      // A later run of this space may have replaced this one; its handles are not ours to drop.
      if (run.controller === controller) {
        run.controller = null;
        run.operation = null;
      }
    }
  }, [teamId, run, setState]);

  return { state, prepare, cancel, reset: () => setState(IDLE) };
}

type UpdatePreparation = (
  update: (state: RestitchPreparationState) => RestitchPreparationState
) => void;

async function runSharedPreparation(
  teamId: string,
  pending: TeamMaterialRow[],
  run: SpaceRun,
  signal: AbortSignal,
  update: UpdatePreparation
): Promise<void> {
  const actorEpoch = run.actorEpoch;
  // Try the other videos before waiting for leases held by another computer.
  while (pending.length && !signal.aborted) {
    const waiting: TeamMaterialRow[] = [];
    for (const video of pending) {
      if (signal.aborted) return;
      const revision = restitchSourceVersion(teamId, video);
      const token = crypto.randomUUID();
      const lease = (
        action: Parameters<typeof teamApi.r2RestitchPreparationLease>[4],
        prep?: Parameters<typeof teamApi.setMaterialRestitchPrep>[0]
      ) =>
        teamApi.r2RestitchPreparationLease(teamId, video.id, revision ?? '', token, action, prep);

      // A failed claim can have committed. Its token expires if this client cannot recover it.
      const claim = revision
        ? await lease('claim').catch(async (error: unknown) => {
            await sleep(POLL_MS, signal);
            if (signal.aborted) return 'stale' as const;
            return lease('claim').catch(() => {
              throw error;
            });
          })
        : 'stale';
      if (signal.aborted && claim !== 'claimed') return;
      if (claim === 'busy') {
        waiting.push(video);
        continue;
      }
      let outcome: 'ready' | 'unsupported' | 'stale' | 'saved' = 'stale';
      let reason: string | null = null;
      if (claim === 'ready' || claim === 'unsupported') outcome = claim;
      if (claim === 'claimed') {
        let operation: string | null = null;
        let terminal = false;
        try {
          if (signal.aborted) return;
          update(state => ({
            ...state,
            waitingForPeer: false,
            current: { name: video.name, since: Date.now() },
            mediaPhase: null,
            mediaProgress: 0,
            mediaBytes: 0,
            mediaBytesTotal: null
          }));
          const grant = await teamApi.requestDownload(teamId, video.id, 'agent');
          if (signal.aborted) return;
          if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
          if ((await lease('renew')) !== 'claimed') throw new Error('PREPARE_FAILED');
          if (signal.aborted) return;
          operation = token;
          run.operation = operation;
          await prepareTeamRestitchMaterials({
            operationId: operation,
            teamId,
            transferUrl: grant.transferUrl,
            materials: [
              {
                materialId: video.id,
                driveVersion: revision ?? '',
                fileName: video.name,
                transferGrant: grant.grant
              }
            ],
            audio: { sampleRate: 48000, channels: 2 }
          });
          let renewAt = Date.now() + 20_000;
          let readFailures = 0;
          while (!signal.aborted) {
            if (Date.now() >= renewAt) {
              if (
                (await lease('renew').catch(async (error: unknown) => {
                  await sleep(POLL_MS, signal);
                  if (signal.aborted) return 'stale' as const;
                  return lease('renew').catch(() => {
                    throw error;
                  });
                })) !== 'claimed'
              )
                break;
              renewAt = Date.now() + 20_000;
            }
            if (signal.aborted) return;
            const report = await readTeamRestitchPreparation(operation).catch(() => undefined);
            if (signal.aborted) return;
            if (!report) {
              if (++readFailures >= 3) break;
            } else {
              readFailures = 0;
              update(state => ({
                ...state,
                mediaPhase: report.phase,
                mediaProgress: report.currentProgress,
                mediaBytes: report.currentBytes ?? 0,
                mediaBytesTotal: report.currentBytesTotal ?? null
              }));
              if (report.state !== 'running') {
                terminal = true;
                const finding = report.findings.find(entry => entry.materialId === video.id);
                if (
                  finding?.prep?.materialId === video.id &&
                  finding.prep.driveVersion === revision &&
                  (finding.state === 'prepared' || finding.state === 'unsupported')
                ) {
                  const result = await lease('finish', finding.prep);
                  if (result === 'saved' || result === 'ready' || result === 'unsupported')
                    outcome = result;
                } else {
                  reason = finding?.reason ?? null;
                }
                break;
              }
            }
            await sleep(POLL_MS, signal);
          }
        } catch (error) {
          reason = error instanceof Error ? error.message : null;
        } finally {
          // If the app cannot confirm a stop, retain the lease until expiry.
          const stopped =
            !operation ||
            terminal ||
            (await cancelTeamRestitchPreparation(operation).catch(() => false)) ||
            (await readTeamRestitchPreparation(operation).catch(() => null))?.state === 'canceled';
          if (stopped && actorEpoch === privateCacheActorEpoch()) {
            await lease('release').catch(() => undefined);
          }
          if (run.operation === operation) run.operation = null;
        }
      }
      if (signal.aborted) return;
      update(state => ({
        ...state,
        done: state.done + 1,
        current: null,
        ready: state.ready + Number(outcome === 'ready' || outcome === 'saved'),
        unsupported: state.unsupported + Number(outcome === 'unsupported'),
        failed: state.failed + Number(outcome === 'stale'),
        saved: (state.saved ?? 0) + Number(outcome === 'saved'),
        errorCode: outcome === 'stale' ? (reason ?? state.errorCode) : state.errorCode
      }));
    }
    pending = waiting;
    if (waiting.length && !signal.aborted) {
      update(state => ({ ...state, waitingForPeer: true, current: null }));
      await sleep(5_000, signal);
    }
  }
  if (!signal.aborted) update(state => ({ ...state, waitingForPeer: false }));
}

/**
 * Follows one batch to its end, storing each finding as it lands.
 *
 * Storing as they land rather than at the end is deliberate: a run that is stopped, or a page
 * that is closed, keeps everything it had already found (FR-020).
 */
async function follow(
  operationId: string,
  signal: AbortSignal,
  setState: (update: (current: RestitchPreparationState) => RestitchPreparationState) => void
): Promise<void> {
  const stored = new Set<string>();
  for (;;) {
    if (signal.aborted) return;
    const report = await readTeamRestitchPreparation(operationId);
    // An agent that has forgotten the run — restarted, or the run aged out — is not a failure
    // of the materials: what was stored stays stored, and the next press picks up the rest.
    if (!report) return;
    // Paused, replaced or another account by now: this run writes nothing more.
    if (signal.aborted) return;
    setState(current => ({
      ...current,
      mediaPhase: report.phase,
      mediaProgress: report.currentProgress,
      mediaBytes: report.currentBytes ?? 0,
      mediaBytesTotal: report.currentBytesTotal ?? null
    }));

    for (const finding of report.findings) {
      if (finding.state === 'inspecting' || stored.has(finding.materialId)) continue;
      stored.add(finding.materialId);
      if (finding.prep) {
        await teamApi.setMaterialRestitchPrep(finding.prep).catch(() => {
          // Storing is what makes the next download fast; failing to store loses that
          // advantage and nothing else, so the run carries on.
        });
      }
      setState(current => ({
        ...current,
        done: current.done + 1,
        ready: current.ready + Number(finding.state === 'prepared'),
        saved: (current.saved ?? 0) + Number(finding.state === 'prepared'),
        unsupported: current.unsupported + (finding.state === 'unsupported' ? 1 : 0),
        failed: current.failed + (finding.state === 'failed' ? 1 : 0),
        // Kept rather than counted only: "could not be prepared" is not something a member can
        // act on, and "permission denied" is.
        errorCode: finding.state === 'failed' ? finding.reason : current.errorCode
      }));
    }
    if (report.state !== 'running') return;
    await sleep(POLL_MS, signal);
  }
}
