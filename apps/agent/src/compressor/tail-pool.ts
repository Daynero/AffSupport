import {
  BUILD_ID,
  SPACE_STORAGE_CAPABILITY,
  SPACE_STORAGE_CAPABILITY_HEADER,
  isRecord,
  parseRestitchTailVideos,
  type RestitchTailVideo
} from '@video-compressor/shared';

/**
 * Draws a video of Soty's shared tail pool for the compressor (086).
 *
 * The compressor has no space and no claim, so the edge asks for the person's own session
 * (`/agent/tail-global` is the one route of the pool that does). The agent never holds one: the
 * page that is signed in hands it over, here, and it lives in memory only — not written to
 * disk, not logged, and gone with the process or with `clear()`. With none, the pool is
 * simply unavailable and the tail falls back to a picture.
 */

export class TailPoolSession {
  #token: string | null = null;
  #apikey: string | null = null;

  set(token: string, apikey?: string | null) {
    this.#token = token;
    this.#apikey = apikey ?? null;
  }

  clear() {
    this.#token = null;
    this.#apikey = null;
  }

  get headers(): Record<string, string> | null {
    if (!this.#token) return null;
    return {
      authorization: `Bearer ${this.#token}`,
      ...(this.#apikey ? { apikey: this.#apikey } : {})
    };
  }
}

const RESPONSE_LIMIT_BYTES = 64 * 1024;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

function endpoint(backendOrigin: string): string {
  let url: URL;
  try {
    url = new URL(backendOrigin);
  } catch {
    throw new Error('INVALID_INPUT');
  }
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))))
    throw new Error('INVALID_INPUT');
  return `${url.origin}/functions/v1/space-storage/agent/tail-global`;
}

export function createTailPoolDraw(options: {
  backendOrigin: string;
  session: Pick<TailPoolSession, 'headers'>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}) {
  const call = options.fetchImpl ?? fetch;
  return async (signal?: AbortSignal): Promise<RestitchTailVideo | null> => {
    const auth = options.session.headers;
    if (!auth) return null;
    try {
      const response = await call(endpoint(options.backendOrigin), {
        method: 'POST',
        headers: {
          ...auth,
          'content-type': 'application/json',
          [SPACE_STORAGE_CAPABILITY_HEADER]: SPACE_STORAGE_CAPABILITY,
          'x-soty-client': `agent/${BUILD_ID}`
        },
        body: '{}',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([
          AbortSignal.timeout(options.timeoutMs ?? 20_000),
          ...(signal ? [signal] : [])
        ])
      });
      if (!response.ok) return null;
      const text = await response.text();
      if (text.length > RESPONSE_LIMIT_BYTES) return null;
      const payload: unknown = JSON.parse(text);
      if (!isRecord(payload) || payload.ok !== true || !isRecord(payload.value)) return null;
      return parseRestitchTailVideos([payload.value.video])[0] ?? null;
    } catch {
      return null;
    }
  };
}
