/**
 * 080: the network side of scripts/space-copy.mjs — PostgREST RPCs with the service-role key,
 * the space-copy edge function for a Drive token, and Drive reads. Keys and tokens are kept in
 * closures and never printed; errors carry codes, not URLs or bodies.
 */
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export class RpcError extends Error {
  /** @param {string} name @param {number} status @param {string} code */
  constructor(name, status, code) {
    super(`${name}: ${code}`);
    this.name = 'RpcError';
    this.status = status;
    this.code = code;
  }
}

const sleep = (/** @type {number} */ ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * @param {{ url: string, key: string, fetchImpl?: typeof fetch }} options
 */
export function createRpc({ url, key, fetchImpl = fetch }) {
  const base = url.replace(/\/+$/u, '');
  /** @type {Record<string, string>} */
  const headers = { apikey: key, 'content-type': 'application/json' };
  // A legacy service-role JWT also goes as the bearer; a new secret key travels as apikey alone.
  if (key.split('.').length === 3) headers.authorization = `Bearer ${key}`;

  /**
   * @param {string} name
   * @param {Record<string, unknown>} parameters
   * @returns {Promise<any>}
   */
  async function call(name, parameters) {
    for (let attempt = 0; ; attempt += 1) {
      let response;
      try {
        response = await fetchImpl(`${base}/rest/v1/rpc/${name}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(parameters),
          signal: AbortSignal.timeout(300_000)
        });
      } catch {
        if (attempt < 4) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new RpcError(name, 0, 'NETWORK');
      }
      const text = await response.text();
      if (response.ok) return text ? JSON.parse(text) : null;
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        /* not JSON */
      }
      const raised = /\b[A-Z][A-Z0-9_]{2,63}\b/u.exec(String(body?.message ?? ''))?.[0];
      const code = raised ?? String(body?.code ?? `HTTP_${response.status}`);
      if ((response.status >= 500 || response.status === 429) && attempt < 4 && code !== 'SC080') {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      throw new RpcError(name, response.status, code);
    }
  }
  return { call };
}

/**
 * A Drive access token from the space-copy edge function, renewed a minute before it lapses.
 * @param {{ url: string, key: string, runId: string, fetchImpl?: typeof fetch, now?: () => number }} options
 */
export function createDriveTokens({ url, key, runId, fetchImpl = fetch, now = Date.now }) {
  const endpoint = `${url.replace(/\/+$/u, '')}/functions/v1/space-copy/drive-token`;
  /** @type {{ token: string, until: number } | null} */
  let cached = null;
  /** @type {Promise<string> | null} */
  let pending = null;
  async function fetchToken() {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, apikey: key, 'content-type': 'application/json' },
      body: JSON.stringify({ runId }),
      signal: AbortSignal.timeout(30_000)
    });
    /** @type {any} */
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok || typeof body.value?.accessToken !== 'string')
      throw new RpcError(
        'space-copy/drive-token',
        response.status,
        String(body?.error?.code ?? `HTTP_${response.status}`)
      );
    cached = {
      token: body.value.accessToken,
      until: now() + Math.max(60, Number(body.value.expiresIn) - 60) * 1000
    };
    return cached.token;
  }
  return {
    /** @param {boolean} [force] */
    async get(force = false) {
      if (!force && cached && cached.until > now()) return cached.token;
      if (!pending) pending = fetchToken().finally(() => (pending = null));
      return pending;
    }
  };
}

export class DriveError extends Error {
  /** @param {string} code @param {number} status */
  constructor(code, status) {
    super(code);
    this.name = 'DriveError';
    this.code = code;
    this.status = status;
  }
}

/**
 * @param {{ tokens: { get(force?: boolean): Promise<string> }, fetchImpl?: typeof fetch }} options
 */
export function createDrive({ tokens, fetchImpl = fetch }) {
  /**
   * @param {string} fileId
   * @param {string | null} resourceKey
   * @param {string} query
   */
  async function request(fileId, resourceKey, query) {
    for (let attempt = 0; ; attempt += 1) {
      const token = await tokens.get(attempt > 0 && attempt % 2 === 1);
      /** @type {Record<string, string>} */
      const headers = { authorization: `Bearer ${token}` };
      if (resourceKey) headers['x-goog-drive-resource-keys'] = `${fileId}/${resourceKey}`;
      let response;
      try {
        response = await fetchImpl(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${query}&supportsAllDrives=true`,
          { headers, signal: AbortSignal.timeout(600_000) }
        );
      } catch {
        if (attempt < 5) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new DriveError('DRIVE_UNAVAILABLE', 0);
      }
      if (response.ok) return response;
      await response.body?.cancel();
      if (response.status === 404) throw new DriveError('DRIVE_NOT_FOUND', 404);
      // 401: the token lapsed (next attempt forces a new one); 403 may be a rate limit.
      if (
        (response.status === 401 ||
          response.status === 403 ||
          response.status === 429 ||
          response.status >= 500) &&
        attempt < 5
      ) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      throw new DriveError(
        response.status === 403 ? 'DRIVE_FORBIDDEN' : 'DRIVE_UNAVAILABLE',
        response.status
      );
    }
  }
  return {
    /** @param {string} fileId @param {string | null} resourceKey */
    async metadata(fileId, resourceKey) {
      const response = await request(
        fileId,
        resourceKey,
        'fields=id,size,md5Checksum,mimeType,trashed'
      );
      /** @type {any} */
      const body = await response.json();
      return {
        size: body.size === undefined ? null : Number(body.size),
        md5: typeof body.md5Checksum === 'string' ? body.md5Checksum.toLowerCase() : null,
        trashed: body.trashed === true
      };
    },
    /** @param {string} fileId @param {string | null} resourceKey @param {string} path */
    async download(fileId, resourceKey, path) {
      const response = await request(fileId, resourceKey, 'alt=media');
      if (!response.body) throw new DriveError('DRIVE_UNAVAILABLE', response.status);
      await pipeline(Readable.fromWeb(/** @type {any} */ (response.body)), createWriteStream(path));
    }
  };
}
