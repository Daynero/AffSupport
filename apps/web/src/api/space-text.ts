import type { TeamPreviewResult } from '@video-compressor/shared';

/** The viewer shows the first mebibyte of a text; the rest is for «Download». */
export const TEXT_PREVIEW_BYTES = 1024 * 1024;

type TranscriptResult = Extract<TeamPreviewResult, { kind: 'transcript' }>;

/**
 * Reads a text file of an R2 space the way the video plays: from the files host through the same
 * read grant, one Range request, no server of ours in between (090). A refused or failed read is
 * "unavailable" and a file that is not UTF-8 is "invalid_encoding", so the viewer says which.
 */
export async function readSpaceText(
  url: string,
  sizeBytes: number | null,
  doFetch: typeof fetch = fetch
): Promise<TranscriptResult> {
  const base = {
    indexedBytes: 0,
    sourceVersion: null,
    allowedActions: ['download'] as TranscriptResult['allowedActions']
  };
  try {
    const response = await doFetch(url, {
      headers: { Range: `bytes=0-${TEXT_PREVIEW_BYTES - 1}` }
    });
    if (!response.ok) {
      return {
        kind: 'transcript',
        text: null,
        ingestState: 'unavailable',
        truncated: false,
        ...base
      };
    }
    const bytes = new Uint8Array(await response.arrayBuffer()).slice(0, TEXT_PREVIEW_BYTES);
    // A Range answer names the whole size after the slash; failing that, a full-length read says
    // there may be more.
    const total = Number(/\/(\d+)\s*$/u.exec(response.headers.get('content-range') ?? '')?.[1]);
    const knownSize = sizeBytes ?? (Number.isFinite(total) ? total : null);
    const truncated =
      knownSize !== null ? knownSize > TEXT_PREVIEW_BYTES : bytes.length >= TEXT_PREVIEW_BYTES;
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      // A cut can end inside a character; only a failure before the last 3 bytes is a real one.
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(
          bytes.slice(0, Math.max(0, bytes.length - 3))
        );
        if (!truncated) throw new Error('not utf-8');
      } catch {
        return {
          kind: 'transcript',
          text: null,
          ingestState: 'invalid_encoding',
          truncated: false,
          ...base
        };
      }
    }
    return {
      kind: 'transcript',
      text,
      ingestState: truncated ? 'truncated' : 'full',
      truncated,
      ...base,
      indexedBytes: bytes.length
    };
  } catch {
    return {
      kind: 'transcript',
      text: null,
      ingestState: 'unavailable',
      truncated: false,
      ...base
    };
  }
}
