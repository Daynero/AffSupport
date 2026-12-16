/**
 * The local app's two routes that come before an export: reading the voiceover, taking the
 * captions. The export itself is an ordinary space run (`startTeamAgentProcess` with
 * `toolId: 'inserts'`); the paid call is the Studio's own (studio/ai).
 */

import type { InsertWord, TeamTransferGrant } from '@video-compressor/shared';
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

/** Hands the drawn captions to the local app; answers the id the export names. */
export async function uploadCaptions(
  { pictures, sizes, segments }: PackedCaptionTrack,
  width: number,
  height: number
): Promise<string> {
  const form = new FormData();
  // First what is said of the pictures: the app reads a form in its order.
  form.append('track', JSON.stringify({ width, height, sizes, segments }));
  form.append('pictures', new Blob([pictures]), 'captions');
  const { id } = await uploadForm<{ id: string }>('/api/inserts/captions', form);
  return id;
}
