/**
 * One part of a browser's R2 upload, carried by this computer's Soty (2026-12-07).
 *
 * The page uploads straight to R2 on part URLs the server signed for the signed-in member's own
 * session (web `team/storage/spaceUpload.ts`). When the browser cannot reach R2 at all — a VPN,
 * a blocker or Safari cutting the connection — the page hands each remaining part here instead:
 * the bytes, the signed URL and its `Content-MD5`. Soty sends exactly that PUT from Node and
 * answers what R2 said (status and ETag); the page then completes the upload as before.
 *
 * Nothing new is granted: the URL is the one the server signed for that member's upload, it is
 * accepted only for the R2 S3 endpoint, and nothing here is kept, logged or retried. The route is
 * behind the pairing token like every other `/api/` route.
 */
import { SPACE_STORAGE_LIMITS } from '@video-compressor/shared';

export const SPACE_PART_RELAY_PATH = '/api/team/space/part';
/** Parts carried at once; the page asks for no more, another tab is told to wait (429). */
export const SPACE_PART_RELAY_CONCURRENCY = SPACE_STORAGE_LIMITS.agentParallelParts;
/** The largest part R2 is ever asked for (shared `spacePartBytes`). */
export const SPACE_PART_RELAY_MAX_BYTES = SPACE_STORAGE_LIMITS.largePartBytes;

/** A part URL of the R2 S3 endpoint, signed, for one part of one multipart upload; else null. */
export function spacePartRelayUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 8192) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!url.hostname.endsWith('.r2.cloudflarestorage.com')) return null;
  const params = url.searchParams;
  if (!params.get('X-Amz-Signature') || !params.get('uploadId')) return null;
  const part = Number(params.get('partNumber'));
  return Number.isSafeInteger(part) && part >= 1 && part <= 10_000 ? url : null;
}

/** The base64 `Content-MD5` of 16 bytes the page signed the part with; else null. */
export function spacePartRelayMd5(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9+/]{22}==$/u.test(value) ? value : null;
}

export type SpacePartRelayAnswer =
  | { kind: 'answered'; status: number; etag: string | null }
  /** R2 never answered this computer either: the same network failure the browser had. */
  | { kind: 'unreachable' };

export async function relaySpacePart(
  input: { url: URL; contentMd5: string; body: Buffer; signal: AbortSignal },
  fetchImpl: typeof fetch = fetch
): Promise<SpacePartRelayAnswer> {
  let response: Response;
  try {
    response = await fetchImpl(input.url, {
      method: 'PUT',
      headers: {
        'content-length': String(input.body.byteLength),
        'content-md5': input.contentMd5
      },
      body: input.body as unknown as BodyInit,
      cache: 'no-store',
      redirect: 'error',
      signal: input.signal
    });
  } catch (error) {
    input.signal.throwIfAborted();
    if (error instanceof TypeError) return { kind: 'unreachable' };
    throw error;
  }
  await response.body?.cancel().catch(() => undefined);
  return { kind: 'answered', status: response.status, etag: response.headers.get('etag') };
}
