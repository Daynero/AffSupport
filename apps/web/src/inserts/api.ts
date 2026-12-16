/**
 * The local app's two routes that come before an export: reading the voiceover, taking the
 * captions. The export itself is an ordinary space run (`startTeamAgentProcess` with
 * `toolId: 'inserts'`); the paid call is the Studio's own (studio/ai).
 */

import type { InsertWord, TeamTransferGrant } from '@video-compressor/shared';
import { request, requestBody } from '../api/client';
import type { CaptionTrack } from '../studio/preview/captionDraw';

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
      );
      if (state.state === 'done') return state.analysis;
      if (state.state === 'failed') throw new Error(state.errorCode);
      onProgress(state);
      await sleep(700, signal);
    }
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

function base64(bytes: Uint8Array): string {
  let text = '';
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step)
    text += String.fromCharCode(...bytes.subarray(index, index + step));
  return btoa(text);
}

/** Hands the drawn captions to the local app; answers the id the export names. */
export async function uploadCaptions(
  track: CaptionTrack,
  width: number,
  height: number
): Promise<string> {
  const { id } = await requestBody<{ id: string }>('/api/inserts/captions', {
    width,
    height,
    frames: track.frames.map(base64),
    segments: track.segments
  });
  return id;
}
