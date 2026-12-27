/**
 * The local app's two routes that come before an export: reading the voiceover, taking the
 * captions. The export itself is an ordinary space run (`startTeamAgentProcess` with
 * `toolId: 'inserts'`); the paid call is the Studio's own (studio/ai).
 */

import {
  INSERTS_CAPTIONS_MAX_BYTES,
  INSERTS_CAPTIONS_MAX_PICTURES,
  type CaptionsCarry,
  type FoundInserts,
  type InsertWord,
  type ReinsertGrid,
  type ReinsertLabel,
  type TeamTransferGrant
} from '@video-compressor/shared';
import { request, requestBody, uploadForm } from '../api/client';
import type { PackedCaptionTrack } from '../studio/preview/captionDraw';

export interface VoiceoverAnalysis {
  durationMs: number;
  width: number;
  height: number;
  frameRate: number;
  hasAudio: boolean;
  language: string | null;
  words: InsertWord[];
}

export type VoiceoverAnalysisState =
  | { state: 'running'; stage: 'downloading' | 'listening'; progress: number }
  | { state: 'done'; analysis: VoiceoverAnalysis }
  | { state: 'failed'; errorCode: string };

export interface AgentTransfer {
  transferUrl: string;
  grant: TeamTransferGrant;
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

/**
 * An app that no longer knows a job it has just started has restarted and lost it: a break in
 * the link like any other (`overLink`), not a refusal.
 */
function restarted(error: unknown): never {
  throw (error as { status?: number } | null)?.status === 404
    ? new Error('CONNECTION_FAILED', { cause: error })
    : error;
}

/** Reads a voiceover on this computer: length, frame and every word with its time. */
export async function analyzeVoiceover(
  input: { contentKey: string; transfer: AgentTransfer; language?: string },
  onProgress: (state: Extract<VoiceoverAnalysisState, { state: 'running' }>) => void,
  signal: AbortSignal
): Promise<VoiceoverAnalysis> {
  const { id } = await requestBody<{ id: string }>(
    '/api/inserts/analyze',
    {
      contentKey: input.contentKey,
      transferUrl: input.transfer.transferUrl,
      grant: input.transfer.grant,
      language: input.language ?? 'auto'
    },
    'POST',
    signal
  );
  const stop = () =>
    void requestBody(`/api/inserts/analyze/${id}/cancel`, {}).catch(() => undefined);
  signal.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      const state = await request<VoiceoverAnalysisState>(
        `/api/inserts/analyze/${id}`,
        'GET',
        signal
      ).catch(restarted);
      if (state.state === 'done') return state.analysis;
      if (state.state === 'failed') throw new Error(state.errorCode);
      onProgress(state);
      await sleep(700, signal);
    }
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/** Hands the drawn captions to the local app; answers the id the export names. */
export async function uploadCaptions(
  { pictures, sizes, segments }: PackedCaptionTrack,
  width: number,
  height: number
): Promise<string> {
  // Said here: the app would take the hundreds of megabytes first and refuse them after.
  if (
    sizes.length > INSERTS_CAPTIONS_MAX_PICTURES ||
    pictures.byteLength > INSERTS_CAPTIONS_MAX_BYTES
  )
    throw new Error('INSERTS_CAPTIONS_TOO_BIG');
  const form = new FormData();
  // First what is said of the pictures: the app reads a form in its order.
  form.append('track', JSON.stringify({ width, height, sizes, packed: true, segments }));
  form.append('pictures', new Blob([pictures]), 'captions');
  const { id } = await uploadForm<{ id: string }>('/api/inserts/captions', form);
  return id;
}

// ---------------------------------------------------------------- finding the old inserts (088)

/** A shot of the finished video, as the agent hands it over to be asked about. */
export interface ReinsertFrame {
  n: number;
  jpeg: string;
}

export type ReinsertStage = 'downloading' | 'looking' | 'measuring';

export interface ReinsertAsking {
  grid: ReinsertGrid;
  durationMs: number;
  frames: ReinsertFrame[];
  /** Whether the captions in the picture carry over: known before anything is paid for. */
  captions: CaptionsCarry;
}

export type ReinsertScanState =
  | { state: 'running'; stage: ReinsertStage; progress: number }
  | ({ state: 'asking' } & ReinsertAsking)
  | { state: 'done'; found: FoundInserts }
  | { state: 'failed'; errorCode: string };

export interface ReinsertScanHandlers {
  onProgress(stage: ReinsertStage | 'asking', progress: number | null): void;
  /**
   * The agent has the shots; whoever answers says what each one is (the paid step). The app does
   * not wait for ever: after a wait of one's own, `stillAsked` says that the answer is wanted
   * yet, and fails as a break in the link does when it is not.
   */
  ask(asking: ReinsertAsking, stillAsked: () => Promise<void>): Promise<ReinsertLabel[]>;
}

/** What `work` comes to, or the stop if that is first; the work itself goes on to its end. */
function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason ?? new Error('ABORTED'));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/**
 * Looks for the old inserts of a finished video on this computer: the agent reads the video, the
 * shots it cannot tell apart are asked about (the one paid step, on the caller's side), and the
 * places come back. The same file is answered from the agent's cache.
 */
export async function scanReinsert(
  input: { contentKey: string; transfer: AgentTransfer },
  handlers: ReinsertScanHandlers,
  signal: AbortSignal
): Promise<FoundInserts> {
  const { id } = await requestBody<{ id: string }>(
    '/api/reinsert/scan',
    {
      contentKey: input.contentKey,
      transferUrl: input.transfer.transferUrl,
      grant: input.transfer.grant
    },
    'POST',
    signal
  );
  const stop = () => void requestBody(`/api/reinsert/scan/${id}/cancel`, {}).catch(() => undefined);
  signal.addEventListener('abort', stop, { once: true });
  const read = () =>
    request<ReinsertScanState>(`/api/reinsert/scan/${id}`, 'GET', signal).catch(restarted);
  const stillAsked = async () => {
    if ((await read()).state !== 'asking') throw new Error('CONNECTION_FAILED');
  };
  let answered = false;
  try {
    for (;;) {
      const state = await read();
      if (state.state === 'done') return state.found;
      if (state.state === 'failed') throw new Error(state.errorCode);
      if (state.state === 'asking') {
        // The agent keeps asking until it is answered; one answer is enough.
        if (!answered) {
          answered = true;
          handlers.onProgress('asking', null);
          const labels = await untilStopped(handlers.ask(state, stillAsked), signal);
          signal.throwIfAborted();
          await requestBody(`/api/reinsert/scan/${id}/labels`, { labels }, 'POST', signal).catch(
            restarted
          );
        }
      } else handlers.onProgress(state.stage, state.progress);
      await sleep(700, signal);
    }
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
