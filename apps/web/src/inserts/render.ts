/**
 * One variation made into a file, apart from React: what of the document is rendered, the
 * clips' download permits for the local app, the Studio's captions drawn and handed over, the
 * run options checked by the app's own parser, and the run opened in the space and handed to the
 * app. The editor's export (`useMovieExport`) and the new version of a finished video made
 * without the editor (`reinsertVersion`) both render this way, so the same document gives the
 * same run.
 */

import {
  clipVolume,
  insertBlurSupported,
  INSERTS_MAX_PLACEMENTS,
  INSERTS_RUN_MAX_CLIPS,
  runBlurs,
  type HealthResponse,
  type InsertPlacement,
  type InsertsRunOptions,
  type TeamProcessStartResult
} from '@video-compressor/shared';
import { request, startTeamAgentProcess } from '../api/client';
import { overLink } from '../api/over-link';
import { teamApi } from '../api/team';
import { mapLimited } from '../lib/map-limited';
import { cuesOfDoc } from '../studio/montage/document';
import type { ClipFacts, MontageDoc } from '../studio/montage/types';
import { drawCaptionTrack } from '../studio/preview/captionTrack';
import { uploadCaptions, type AgentTransfer, type VoiceoverAnalysis } from './api';
import {
  clipsOfExport,
  evenSide,
  exportRunOptions,
  REINSERT_EXPORT_CRF,
  type RenderedHook
} from './job';

/** Download permits asked of the space at once. */
const GRANTS_AT_ONCE = 6;

/** What of a document goes into the file. */
export interface Rendered {
  placements: InsertPlacement[];
  hook: RenderedHook | null;
  music: { clipKey: string; offsetMs: number } | null;
}

/**
 * A lane without sound is rendered at zero, and a hidden lane is not rendered at all; the clips
 * keep their own lines for when the lane is on again.
 */
export function renderedOf(doc: MontageDoc): Rendered {
  const lane = doc.tracks.insertsMuted ? 0 : 1;
  const shown = !doc.tracks.insertsHidden;
  const placements = shown
    ? doc.placements.map(entry => ({ ...entry, volume: lane * clipVolume(entry.volume) }))
    : [];
  const hook: RenderedHook | null =
    shown && doc.hook ? { ...doc.hook, volume: lane * clipVolume(doc.hook.volume) } : null;
  const music = doc.music ? { clipKey: doc.music.clipKey, offsetMs: doc.music.offsetMs } : null;
  return { placements, hook, music };
}

/**
 * A run that blurs goes only to an app that can: an older one would read it without the blur and
 * show what the person hid. Asked of the app that is there now, right before it is handed to.
 */
export async function assertAppBlurs(
  run: Pick<Rendered, 'placements' | 'hook'>,
  signal?: AbortSignal
): Promise<void> {
  if (!runBlurs(run)) return;
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET', signal);
  if (!insertBlurSupported(health.toolContracts ?? {})) throw new Error('AGENT_UPDATE_REQUIRED');
}

/**
 * Whether the app there is can render any of the variations. One without a blur keeps the export
 * open: each is asked about by itself before it is handed over (`assertAppBlurs`).
 */
export const appRendersAny = (
  docs: readonly MontageDoc[],
  contracts: Parameters<typeof insertBlurSupported>[0]
): boolean =>
  insertBlurSupported(contracts) ||
  !docs.length ||
  docs.some(doc => doc.tracks.insertsHidden || !runBlurs(doc));

async function clipTicket(
  space: string,
  materialId: string,
  signal: AbortSignal
): Promise<AgentTransfer> {
  const grant = await teamApi.requestDownload(space, materialId, 'agent', signal);
  if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
  return { transferUrl: grant.transferUrl, grant: grant.grant };
}

export interface RenderRunInput {
  teamId: string;
  doc: MontageDoc;
  /**
   * What was heard of the video: the Studio's own captions are drawn from it. Replace-inserts
   * mode draws none, and needs it not; nor does a document with no captions and no hook.
   */
  analysis: VoiceoverAnalysis | null;
  /** Replace-inserts mode (088): the finished video's frame rate and burned captions. */
  reinsert?: NonNullable<InsertsRunOptions['reinsert']> | null;
  /** What the space knows of a clip; one it no longer has cannot be rendered. */
  facts(key: string): Pick<ClipFacts, 'gone' | 'space'> | null | undefined;
  signal: AbortSignal;
  /** Whose video it is, for the app to keep it when only its upload fails. */
  montage?: InsertsRunOptions['montage'];
  /** How many of the clips' permits are here, of how many. */
  onGrants?(count: number, total: number): void;
}

export interface RenderRun extends Rendered {
  run: InsertsRunOptions;
  /**
   * The same run for a second handing over. The app keeps the captions in memory, so one that
   * restarted since has lost them, and they are handed over again.
   */
  again(): Promise<InsertsRunOptions>;
}

/**
 * The run options of one document, checked by the app's own parser. Throws a run's code
 * (`RUN_ERROR_KEYS`) or the space's error; a stop throws the signal's reason.
 */
export async function renderRunOf(input: RenderRunInput): Promise<RenderRun> {
  const { teamId, doc, analysis, reinsert, signal } = input;
  const { placements, hook, music } = renderedOf(doc);
  if (!reinsert && !analysis && (hook || doc.captions !== 'none'))
    throw new Error('INSERTS_SOURCE_NOT_VIDEO');
  const keys = clipsOfExport({ placements, hook, music });
  // A clip the space no longer has is a sentence, not a crash.
  if (keys.some(key => input.facts(key)?.gone)) throw new Error('INSERTS_CLIP_UNAVAILABLE');

  // The app would refuse these too, but only after every permit was asked for.
  if (placements.length > INSERTS_MAX_PLACEMENTS) throw new Error('INSERTS_TOO_MANY_INSERTS');
  if (keys.length > INSERTS_RUN_MAX_CLIPS) throw new Error('INSERTS_TOO_MANY_CLIPS');
  // Said before the captions are drawn and any permit is asked for.
  if (runBlurs({ placements, hook }))
    await overLink(() => assertAppBlurs({ placements, hook }, signal), { signal });
  input.onGrants?.(0, keys.length);

  // The captions are drawn here, by the same code that draws them in the preview: the same lines
  // the preview shows, the person's own among them. A replaced video has its own in the picture.
  const heard = reinsert ? null : analysis;
  const cues = heard ? cuesOfDoc({ ...doc, hook }, heard) : [];
  let handCaptions: (() => Promise<string>) | null = null;
  if (heard && cues.length) {
    const width = evenSide(heard.width);
    const height = evenSide(heard.height);
    const style = doc.captions === 'none' ? 'classic' : doc.captions;
    const options = { style, layout: doc.captionLayout, width, height };
    const track = await drawCaptionTrack(
      { cues, totalMs: heard.durationMs, options },
      signal
    ).catch(() => {
      signal.throwIfAborted();
      throw new Error('INSERTS_CAPTIONS_FAILED');
    });
    handCaptions = () => uploadCaptions(track, width, height);
  }
  // Handed over twice, a track is one more in the app's memory for an hour, and nothing else.
  const captionsId = handCaptions ? await overLink(handCaptions, { signal }) : null;
  signal.throwIfAborted();

  // Last: a permit is good for ten minutes, and the app has every clip to read with them.
  const transfers = new Map<string, AgentTransfer>();
  await mapLimited(keys, GRANTS_AT_ONCE, async key => {
    signal.throwIfAborted();
    // A clip of the team's is taken from the space it lies in.
    transfers.set(key, await clipTicket(input.facts(key)?.space ?? teamId, key, signal));
    input.onGrants?.(transfers.size, keys.length);
  });
  signal.throwIfAborted();

  const run = exportRunOptions({
    placements,
    hook,
    music,
    voiceVolume: doc.tracks.voiceMuted ? 0 : doc.voiceVolume,
    musicVolume: doc.tracks.musicMuted ? 0 : doc.musicVolume,
    captionsId,
    transfers,
    ...(input.montage ? { montage: input.montage } : {}),
    ...(reinsert ? { reinsert, crf: REINSERT_EXPORT_CRF } : {})
  });
  const again = async () => (handCaptions ? { ...run, captionsId: await handCaptions() } : run);
  return { placements, hook, music, run, again };
}

export interface SpaceRenderInput {
  teamId: string;
  /** The video the inserts stand over: the run's source. */
  videoId: string;
  /** The space's real folder id, never the picker's 'root'. */
  destinationFolderId: string;
  outputName: string;
  /** How many inserts, and which variation (from 0): what the space's list of runs says. */
  inserts: number;
  variation: number;
  /** The same attempt asked twice is one run. */
  idempotencyKey: string;
  /** The app's contract for the inserts tool. */
  toolContract: number;
}

/** Opens the run in the space. A name already there gets a number, never a refusal. */
export function startSpaceRender(input: SpaceRenderInput): Promise<TeamProcessStartResult> {
  return teamApi.startProcess({
    teamId: input.teamId,
    materialId: input.videoId,
    toolId: 'inserts',
    optionsSummary: { inserts: input.inserts, variation: input.variation + 1 },
    destinationFolderId: input.destinationFolderId,
    outputName: input.outputName,
    conflictMode: 'keep_both',
    idempotencyKey: input.idempotencyKey,
    agentContractVersion: 1,
    toolContractVersion: input.toolContract
  });
}

/** Hands an opened run to the app. The answer comes when the run ends, or is lost on the way. */
export function handOverRender(started: TeamProcessStartResult, run: InsertsRunOptions) {
  const hand = () =>
    startTeamAgentProcess({
      operationId: started.operationId,
      toolId: 'inserts',
      options: run,
      sourceGrant: started.sourceGrant,
      finalizeGrant: started.finalizeGrant
    });
  return runBlurs(run) ? assertAppBlurs(run).then(hand) : hand();
}
