/**
 * The new version of a finished video, made without the editor (088): the steps of the
 * editor's «Replace inserts», one after another, for one video and one variation.
 *
 * 1. The Soty app on this computer must be there and know how to look and how to render.
 * 2. The old inserts are found (`reinsert/find.ts`). The paid step's key is made of the shots the
 *    app hands over, so the same video asked again is answered by the server for nothing; the
 *    seed is not part of it.
 * 3. The folders' clips are read the editor's way (`clips.ts`) and laid on the places for
 *    nothing (`reinsert/fill.ts`): no hook, no music, no captions of the Studio, the motion the
 *    mode's default. The seed moves the moment the choice is seeded with, and nothing else.
 * 4. The document is rendered the editor's way (`render.ts`) into the destination, and watched
 *    until the space has the file: by the app's own answer, and by the run in the space for an
 *    answer lost on the way.
 *
 * A stop at any step ends what runs for it: the app's search, the reading, the run in the
 * space and in the app. A file that is already made is not taken back.
 */

import {
  frameMs,
  insertsExportSupported,
  reinsertSupported,
  type FoundInserts,
  type HealthResponse,
  type ReinsertLabel,
  type ToolContracts
} from '@video-compressor/shared';
import { cancelTeamAgentProcess, request } from '../../api/client';
import { overLink } from '../../api/over-link';
import { teamApi } from '../../api/team';
import { refreshCredits } from '../../credits/store';
import { initialLanguage, translate, type TranslationKey } from '../../i18n';
import { askPaid, paidFailure } from '../../studio/ai/paidStep';
import { studioAttempt } from '../../studio/diagnostics';
import { renderShare } from '../../studio/export/progress';
import { teamErrorCodeOf, teamErrorMessageFor } from '../../team/errors';
import { privateCacheActor } from '../../team/private-cache-scope';
import type { ReinsertAsking } from '../api';
import { readInsertClips } from '../clips';
import { findingFailure, reinsertLabelsOf } from '../finding';
import {
  appendJournal,
  exportOutputName,
  exportUses,
  INITIAL_SETUP,
  type InsertsSetup
} from '../job';
import { blankDoc, exportFailure, readFolders } from '../plan';
import { handOverRender, renderRunOf, startSpaceRender } from '../render';
import {
  ReinsertVersionError,
  type ReinsertVersionFailure,
  type ReinsertVersionInput,
  type ReinsertVersionResult
} from '../reinsertVersion';
import { libraryClient } from '../useRecipe';
import { filledDocs, reinsertPlaces } from './fill';
import { agreedJob, findInserts, NotPaidFor, reinsertFindJob } from './find';
import { forgetPaid } from './foundMemory';

/** How often the run in the space is asked about: the editor's observer asks as often. */
export const RUN_POLL_MS = 6_000;
/**
 * How far a seed moves the moment the clips are chosen at. The choice is seeded by that moment
 * to the millisecond, so any other millisecond is another choice; the journal («do not repeat»)
 * still counts what was used before it, a second at the most later than now.
 */
export const SEED_SPREAD_MS = 997;

/**
 * The paid search asks the server for a fresh key only after it said the old one is spent; the
 * next try for the same video takes it, as the editor's paid step does.
 */
const salts = new Map<string, string>();

/** The page's words now, for a failure whose sentence depends on what went wrong. */
const pageWords = (key: TranslationKey) => translate(initialLanguage(), key);

/** Another millisecond for another seed; none for none. */
export function seedOffset(seed: string | undefined): number {
  if (!seed) return 0;
  let hash = 0x811c9dc5;
  for (let at = 0; at < seed.length; at += 1) {
    hash ^= seed.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return 1 + (hash % (SEED_SPREAD_MS - 1));
}

/** The recipe of a version made without the editor: the folders, one variation, the defaults. */
export function versionSetup(input: Pick<ReinsertVersionInput, 'folders' | 'avoid'>): InsertsSetup {
  return {
    ...INITIAL_SETUP,
    folders: [...input.folders],
    variations: 1,
    rememberAcrossJobs: (input.avoid ?? 'journal') === 'journal',
    hook: { ...INITIAL_SETUP.hook, source: 'none' },
    music: null
  };
}

/** Failures of the paid step itself: their words are the paid step's. */
const paidCauses = new WeakSet<object>();

function failure(kind: ReinsertVersionFailure, cause?: unknown): ReinsertVersionError {
  let sentence: string | null = null;
  if (kind === 'find_failed' && cause !== undefined) {
    const paid = paidCauses.has(cause as object);
    if (paid) {
      const details = (cause as { details?: Record<string, unknown> } | null)?.details;
      const { copy } = paidFailure(teamErrorCodeOf(cause), details);
      sentence = copy ? pageWords(copy) : teamErrorMessageFor(cause, pageWords);
    } else sentence = findingFailure(cause, pageWords);
  } else if (kind === 'render_failed' && cause !== undefined)
    // The export's sentence for a full disk names its own button, which the catalogs have not.
    sentence =
      cause instanceof Error && cause.message === 'INSERTS_DISK_FULL'
        ? pageWords('errorDiskFull')
        : exportFailure(cause, pageWords);
  const error = new ReinsertVersionError(kind, sentence);
  if (cause !== undefined) error.cause = cause;
  return error;
}

/** What a caught error is, at the step it was caught in. */
function failureOf(caught: unknown, step: 'app' | 'finding' | 'making'): ReinsertVersionError {
  if (caught instanceof ReinsertVersionError) return caught;
  if (caught instanceof NotPaidFor) return failure('price_changed', caught);
  const code = teamErrorCodeOf(caught) ?? (caught instanceof Error ? caught.message : '');
  if (code === 'AGENT_UPDATE_REQUIRED') return failure('app_old', caught);
  if (code === 'INSUFFICIENT_CREDITS') return failure('no_credits', caught);
  if (code === 'INSERTS_NO_CLIPS') return failure('no_clips', caught);
  if (step === 'app') return failure('app_offline', caught);
  return failure(step === 'finding' ? 'find_failed' : 'render_failed', caught);
}

/** The app's contracts; anything but an answer is an app that is not there. */
async function appContracts(signal: AbortSignal): Promise<ToolContracts> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET', signal);
  return health.toolContracts ?? {};
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason ?? new Error('ABORTED'));
      },
      { once: true }
    );
  });

export async function makeVersion(input: ReinsertVersionInput): Promise<ReinsertVersionResult> {
  const { teamId, video, signal, onStage } = input;
  const flow = crypto.randomUUID();
  /** The run in the space, once it is opened: a stop ends it. */
  let opened: string | null = null;
  let step: 'app' | 'finding' | 'making' = 'app';
  try {
    signal.throwIfAborted();

    // ---------------------------------------------------------------- the app
    const contracts = await appContracts(signal);
    if (!reinsertSupported(contracts) || !insertsExportSupported(contracts))
      throw failure('app_old');
    // Nothing is paid for a version that could not be made: the folders must hold clips.
    const groups = readFolders({ folders: [...input.folders] });
    if (!groups.some(group => group.clips > 0)) throw failure('no_clips');

    // ---------------------------------------------------------------- the old inserts
    step = 'finding';
    onStage({ step: 'finding', stage: 'downloading', progress: null });
    const paid = { price: 0, reused: true };
    const salted = `${teamId}\u0000${video.id}`;
    const ask = async (asking: ReinsertAsking): Promise<ReinsertLabel[]> => {
      // Said before anything is paid for: the file would come out with broken captions.
      if (asking.captions === 'unsure') throw failure('captions_unsure');
      const job = reinsertFindJob(teamId, video.id, asking);
      // The person agreed to the price on the button. If the app measured another length and the
      // price moved with it, nothing is charged, as in the editor (`useFinding`).
      const agreed = agreedJob(job, input.expectedPrice);
      if (!agreed) throw new ReinsertVersionError('price_changed', null, job.price);
      const answer = await askPaid(agreed, salts.get(salted) ?? '').catch((caught: unknown) => {
        void refreshCredits();
        const details = (caught as { details?: Record<string, unknown> } | null)?.details;
        // The button said «paid for», the server says it is not: the price is shown now.
        if (agreed.price === 0 && teamErrorCodeOf(caught) === 'PRICE_CHANGED') {
          forgetPaid(teamId, video.id);
          throw new ReinsertVersionError('price_changed', null, job.price);
        }
        if (paidFailure(teamErrorCodeOf(caught), details).freshKey)
          salts.set(salted, crypto.randomUUID());
        if (caught && typeof caught === 'object') paidCauses.add(caught);
        throw caught;
      });
      void refreshCredits();
      // Asked again after a break in the link, the same shots cost nothing more: what the first
      // answer cost still counts.
      paid.price += answer.price;
      paid.reused &&= answer.reused;
      return reinsertLabelsOf(
        answer,
        asking.frames.map(frame => frame.n)
      );
    };
    const finding = studioAttempt('find', flow);
    let found: FoundInserts;
    try {
      // The app looks on through a break in the link; a second request joins that search.
      ({ found } = await overLink(
        () =>
          findInserts({
            teamId,
            videoId: video.id,
            free: input.expectedPrice === 0,
            onProgress: (stage, progress) =>
              onStage({
                step: 'finding',
                stage,
                progress: progress === null ? null : progress / 100
              }),
            ask,
            signal
          }),
        { signal }
      ));
      finding('analysis_ready', 'success');
    } catch (caught) {
      if (signal.aborted) finding('cancelled', 'cancelled');
      else finding('failed', 'failed');
      throw caught;
    }
    if (!found.slots.length) throw failure('no_inserts');
    // A search kept from the Studio, where the person went on all the same.
    if (found.carry === 'unsure') throw failure('captions_unsure');

    // ---------------------------------------------------------------- the clips on the places
    step = 'making';
    onStage({ step: 'clips', done: 0, total: 0 });
    const read = await readInsertClips({
      client: libraryClient,
      teamId,
      groups,
      signal,
      onClip: (done, total) => onStage({ step: 'clips', done, total })
    });
    const fixed = reinsertPlaces(found, read.clips);
    if (!fixed.length) throw failure('no_inserts');
    const scope = JSON.stringify([privateCacheActor(), teamId]);
    const [doc] = filledDocs(
      {
        scope,
        setup: versionSetup(input),
        at: Date.now() + seedOffset(input.seed),
        words: [],
        durationMs: frameMs(found.grid, found.grid.frames),
        clips: read.clips,
        fixed
      },
      // A finished video has its captions in the picture: the montage has none of its own.
      [blankDoc('none')]
    );

    // ---------------------------------------------------------------- the file
    onStage({ step: 'rendering', progress: null });
    const facts = new Map(read.clips.map(clip => [clip.key, clip]));
    const { placements, hook, music, run } = await renderRunOf({
      teamId,
      doc,
      analysis: null,
      reinsert: { fps: found.grid.fps, captions: found.captions },
      facts: key => facts.get(key),
      signal
    });
    const outputName =
      input.outputName ?? exportOutputName(video.name, 0, 1, pageWords('insertsOutputLabel'));
    const destinationFolderId =
      input.destinationFolderId === 'root'
        ? await teamApi.spaceRoot(teamId)
        : input.destinationFolderId;
    if (!destinationFolderId) throw new Error('INSERTS_DESTINATION_MISSING');
    signal.throwIfAborted();
    const trace = studioAttempt('space', flow);
    const started = await startSpaceRender({
      teamId,
      videoId: video.id,
      destinationFolderId,
      outputName,
      inserts: placements.length,
      variation: 0,
      idempotencyKey: crypto.randomUUID(),
      toolContract: contracts.inserts ?? 0
    });
    opened = started.operationId;
    trace('accepted', undefined, opened);
    input.onStarted?.(opened);
    signal.throwIfAborted();
    let handed = false;
    const answer = overLink(
      async () => {
        // Handed over again after a break, under the same id: a run the app still has is refused
        // (`WRONG_STATE`), and one that ended in the space is not made a second time.
        if (handed && (await runEnded(teamId, started.operationId))) throw new Error('WRONG_STATE');
        handed = true;
        return handOverRender(started, run);
      },
      { signal }
    );
    const materialId = await watchRun({
      teamId,
      operationId: opened,
      answer,
      signal,
      onStage
    }).catch(caught => {
      if (!signal.aborted) trace('failed', 'failed', opened ?? undefined);
      throw caught;
    });
    // From here the file is made: a stop is too late, as it is in the editor's export.
    opened = null;
    onStage({ step: 'saving' });
    // The clips used are written down for «do not repeat», as the editor's export does.
    appendJournal(scope, exportUses({ placements, hook, music, now: Date.now() }));
    trace('saved', 'success', started.operationId);
    return {
      operationId: started.operationId,
      materialId,
      places: found.slots.length,
      doubtful: found.doubtful.length,
      price: paid.price,
      reused: paid.reused
    };
  } catch (caught) {
    if (signal.aborted) {
      if (opened) stopRun(teamId, opened);
      throw failure('canceled');
    }
    throw failureOf(caught, step);
  }
}

/** Ends a run that was opened: in the app and in the space, as the editor's cancel does. */
function stopRun(teamId: string, operationId: string) {
  void cancelTeamAgentProcess(operationId).catch(() => undefined);
  void teamApi.cancelOperation(teamId, operationId).catch(() => undefined);
}

/** Whether the space has seen the run's end; a space that does not answer has not said so. */
async function runEnded(teamId: string, operationId: string): Promise<boolean> {
  const operation = await teamApi.getOperation(teamId, operationId).catch(() => null);
  return operation !== null && ['succeeded', 'failed', 'canceled'].includes(operation.state);
}

/**
 * Waits for the run's end: the app's answer when it comes, and the run in the space every
 * `RUN_POLL_MS`, which also tells how far it is. Answers the new file's id.
 */
async function watchRun(input: {
  teamId: string;
  operationId: string;
  answer: ReturnType<typeof handOverRender>;
  signal: AbortSignal;
  onStage: ReinsertVersionInput['onStage'];
}): Promise<string> {
  const { teamId, operationId, signal, onStage } = input;
  // A lost answer is not a failure: the run in the space still tells the end.
  let answered: Awaited<ReturnType<typeof handOverRender>> | null | undefined;
  const answer = input.answer.then(
    value => (answered = value),
    () => (answered = null)
  );
  for (;;) {
    if (answered === undefined) await Promise.race([answer, sleep(RUN_POLL_MS, signal)]);
    else await sleep(RUN_POLL_MS, signal);
    signal.throwIfAborted();
    if (answered) {
      if (answered.state === 'succeeded' && answered.materialId) return answered.materialId;
      if (answered.state === 'canceled') throw failure('canceled');
      if (answered.state === 'failed') throw await runFailure(teamId, operationId);
    }
    const operation = await teamApi.getOperation(teamId, operationId).catch(() => null);
    signal.throwIfAborted();
    if (!operation) continue;
    if (operation.state === 'succeeded' && operation.resultMaterialId)
      return operation.resultMaterialId;
    if (operation.state === 'canceled') throw failure('canceled');
    if (operation.state === 'failed')
      throw failure('render_failed', new Error(operation.errorCode ?? 'INSERTS_RENDER_FAILED'));
    if (['uploading', 'finalizing', 'completed'].includes(operation.stage))
      onStage({ step: 'saving' });
    else {
      const share = renderShare(operation.stage, operation.progress, false);
      onStage({ step: 'rendering', progress: share === null ? null : share / 100 });
    }
  }
}

/** A run the app says failed, in the words of the space's code for it when there is one. */
async function runFailure(teamId: string, operationId: string): Promise<ReinsertVersionError> {
  const operation = await teamApi.getOperation(teamId, operationId).catch(() => null);
  return failure('render_failed', new Error(operation?.errorCode ?? 'INSERTS_RENDER_FAILED'));
}
