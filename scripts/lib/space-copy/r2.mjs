/**
 * 080: the few S3 calls a space copy makes against the R2 space bucket, header-signed with
 * SigV4 (region auto, service s3) like scripts/space-storage-qualify.mjs. Only keys under
 * `t/{team}/o/{content_id}` are written, and only through multipart, the way
 * space-storage/uploads.ts writes an original. No error carries the host, the account or a key.
 */
import { createHash, createHmac } from 'node:crypto';

const SPACE_BUCKET = /^soty-spaces-(?:production|beta|dev)$/u;
const OBJECT_KEY =
  /^t\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/o\/[0-9a-f]{64}$/u;

const sha256Hex = (/** @type {string | Buffer} */ data) =>
  createHash('sha256').update(data).digest('hex');
const hmac = (/** @type {string | Buffer} */ key, /** @type {string} */ data) =>
  createHmac('sha256', key).update(data).digest();
export const rfc3986 = (/** @type {string} */ value) =>
  encodeURIComponent(value).replace(
    /[!'()*]/gu,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ accountId: string, accessKeyId: string, secretAccessKey: string, bucket: string }}
 */
export function readR2Config(env) {
  // The space's own keys, else the catalog-video keys of the same account (docs/PRODUCTION.md
  // «Space bucket and files host (057)»); the two sets are never mixed.
  const own = Boolean(
    env.R2_SPACE_ACCOUNT_ID || env.R2_SPACE_ACCESS_KEY_ID || env.R2_SPACE_SECRET_ACCESS_KEY
  );
  const accountId = own ? env.R2_SPACE_ACCOUNT_ID : env.R2_CATALOG_ACCOUNT_ID;
  const accessKeyId = own ? env.R2_SPACE_ACCESS_KEY_ID : env.R2_CATALOG_VIDEO_ACCESS_KEY_ID;
  const secretAccessKey = own
    ? env.R2_SPACE_SECRET_ACCESS_KEY
    : env.R2_CATALOG_VIDEO_SECRET_ACCESS_KEY;
  const bucket = env.R2_SPACE_BUCKET;
  if (!accountId || !/^[a-f0-9]{32}$/u.test(accountId) || !accessKeyId || !secretAccessKey)
    throw new Error(
      'R2 credentials are not set (R2_SPACE_* or R2_CATALOG_ACCOUNT_ID + R2_CATALOG_VIDEO_*)'
    );
  if (!bucket || !SPACE_BUCKET.test(bucket))
    throw new Error('R2_SPACE_BUCKET must be soty-spaces-production, -beta or -dev');
  return { accountId, accessKeyId, secretAccessKey, bucket };
}

/** @param {Date} now */
export function amzDate(now) {
  const stamp = now
    .toISOString()
    .replace(/[-:]/gu, '')
    .replace(/\.\d{3}/u, '');
  return { stamp, date: stamp.slice(0, 8) };
}

/**
 * The SigV4 Authorization of one request (pure; exported for the test vector).
 * @param {{ method: string, host: string, path: string, query: Record<string, string>,
 *   headers: Record<string, string>, payloadHash: string, accessKeyId: string,
 *   secretAccessKey: string, now: Date }} input
 */
export function signRequest(input) {
  const { stamp, date } = amzDate(input.now);
  /** @type {Record<string, string>} */
  const all = { host: input.host, 'x-amz-date': stamp, 'x-amz-content-sha256': input.payloadHash };
  for (const [name, value] of Object.entries(input.headers)) all[name.toLowerCase()] = value;
  const names = Object.keys(all).sort();
  const query = Object.keys(input.query)
    .sort()
    .map(name => `${rfc3986(name)}=${rfc3986(input.query[name] ?? '')}`)
    .join('&');
  const canonical = [
    input.method,
    input.path,
    query,
    names.map(name => `${name}:${String(all[name]).trim()}\n`).join(''),
    names.join(';'),
    input.payloadHash
  ].join('\n');
  const scope = `${date}/auto/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256Hex(canonical)].join('\n');
  const key = hmac(
    hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, date), 'auto'), 's3'),
    'aws4_request'
  );
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  const headers = Object.fromEntries(Object.entries(all).filter(([name]) => name !== 'host'));
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
  return { headers, query };
}

const xmlAll = (/** @type {string} */ body, /** @type {string} */ tag) =>
  [...body.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'gu'))].map(m => m[1] ?? '');
const xmlOne = (/** @type {string} */ body, /** @type {string} */ tag) =>
  xmlAll(body, tag)[0] ?? null;

export class R2Error extends Error {
  /** @param {string} operation @param {number} status @param {string | null} code */
  constructor(operation, status, code) {
    super(`R2 ${operation} failed (${status}${code ? ` ${code}` : ''})`);
    this.name = 'R2Error';
    this.status = status;
    this.code = code;
    this.retryable = status === 0 || status === 408 || status === 429 || status >= 500;
  }
}

/**
 * Without R2 keys on this machine, the space-copy function presigns each call: the keys stay
 * server secrets (POST /functions/v1/space-copy/r2-sign, service role only, target keys only).
 * @param {{ url: string, key: string, runId: string, fetchImpl?: typeof fetch }} options
 * @returns {(method: string, key: string, query: Record<string, string>) => Promise<string>}
 */
export function createRemoteSigner({ url, key, runId, fetchImpl = fetch }) {
  const endpoint = `${url.replace(/\/+$/u, '')}/functions/v1/space-copy/r2-sign`;
  return async (method, objectKey, query) => {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          apikey: key,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ runId, method, key: objectKey, query }),
        signal: AbortSignal.timeout(30_000)
      });
    } catch {
      throw new R2Error('sign', 0, 'NETWORK');
    }
    /** @type {any} */
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok || typeof body.value?.url !== 'string')
      throw new R2Error('sign', response.status, String(body?.error?.code ?? 'SIGN_FAILED'));
    return body.value.url;
  };
}

/** Whether this machine holds R2 keys of its own (else the server signs). */
export function hasLocalR2Keys(env) {
  return Boolean(env.R2_SPACE_SECRET_ACCESS_KEY || env.R2_CATALOG_VIDEO_SECRET_ACCESS_KEY);
}

/**
 * @param {{ accountId: string, accessKeyId: string, secretAccessKey: string, bucket: string } | { presign: (method: string, key: string, query: Record<string, string>) => Promise<string> }} config
 * @param {typeof fetch} [fetchImpl]
 */
export function createR2(config, fetchImpl = fetch) {
  const remote = 'presign' in config ? config.presign : null;
  const local = 'presign' in config ? null : config;
  const host = local ? `${local.accountId}.r2.cloudflarestorage.com` : '';
  const pathOf = (/** @type {string} */ key) =>
    `/${local?.bucket}/${key.split('/').map(rfc3986).join('/')}`;

  /**
   * @param {string} operation
   * @param {string} method
   * @param {string} key
   * @param {{ query?: Record<string, string>, headers?: Record<string, string>, body?: Buffer }} [options]
   */
  async function send(operation, method, key, options = {}) {
    if (!OBJECT_KEY.test(key)) throw new Error('Refusing a key outside t/{team}/o/{content_id}');
    const query = options.query ?? {};
    if (remote) return sendPresigned(operation, method, key, query, options);
    const payloadHash = options.body ? sha256Hex(options.body) : sha256Hex('');
    const signed = signRequest({
      method,
      host,
      path: pathOf(key),
      query,
      headers: options.headers ?? {},
      payloadHash,
      accessKeyId: /** @type {any} */ (local).accessKeyId,
      secretAccessKey: /** @type {any} */ (local).secretAccessKey,
      now: new Date()
    });
    let response;
    try {
      response = await fetchImpl(
        `https://${host}${pathOf(key)}${signed.query ? `?${signed.query}` : ''}`,
        {
          method,
          headers: signed.headers,
          body: /** @type {BodyInit | undefined} */ (/** @type {unknown} */ (options.body)),
          signal: AbortSignal.timeout(120_000)
        }
      );
    } catch {
      // Never the error itself: it may name the host, which carries the account id.
      throw new R2Error(operation, 0, 'NETWORK');
    }
    const text = await response.text();
    if (!response.ok) {
      throw new R2Error(
        operation,
        response.status,
        /<Code>([^<]{1,80})<\/Code>/u.exec(text)?.[1] ?? null
      );
    }
    return { text, headers: response.headers };
  }

  /**
   * @param {string} operation @param {string} method @param {string} key
   * @param {Record<string, string>} query
   * @param {{ headers?: Record<string, string>, body?: Buffer }} options
   */
  async function sendPresigned(operation, method, key, query, options) {
    const signedUrl = await /** @type {NonNullable<typeof remote>} */ (remote)(method, key, query);
    let response;
    try {
      response = await fetchImpl(signedUrl, {
        method,
        headers: options.headers ?? {},
        body: /** @type {BodyInit | undefined} */ (/** @type {unknown} */ (options.body)),
        signal: AbortSignal.timeout(120_000)
      });
    } catch {
      throw new R2Error(operation, 0, 'NETWORK');
    }
    const text = await response.text();
    if (!response.ok)
      throw new R2Error(
        operation,
        response.status,
        /<Code>([^<]{1,80})<\/Code>/u.exec(text)?.[1] ?? null
      );
    return { text, headers: response.headers };
  }

  return {
    /** @param {string} key @param {string} contentType */
    async createMultipart(key, contentType) {
      const { text } = await send('create', 'POST', key, {
        query: { uploads: '' },
        headers: { 'content-type': contentType }
      });
      const uploadId = xmlOne(text, 'UploadId');
      if (!uploadId) throw new R2Error('create', 200, 'NO_UPLOAD_ID');
      return uploadId;
    },
    /** @param {string} key @param {string} uploadId @param {number} partNumber @param {Buffer} body @param {string} md5Hex */
    async uploadPart(key, uploadId, partNumber, body, md5Hex) {
      const { headers } = await send('part', 'PUT', key, {
        query: { partNumber: String(partNumber), uploadId },
        headers: { 'content-md5': Buffer.from(md5Hex, 'hex').toString('base64') },
        body
      });
      return headers.get('etag');
    },
    /** @param {string} key @param {string} uploadId */
    async listParts(key, uploadId) {
      /** @type {{ partNumber: number, etag: string, bytes: number }[]} */
      const parts = [];
      let marker = '';
      for (let page = 0; page < 20; page += 1) {
        const { text } = await send('list', 'GET', key, {
          query: {
            uploadId,
            'max-parts': '1000',
            ...(marker ? { 'part-number-marker': marker } : {})
          }
        });
        for (const block of xmlAll(text, 'Part'))
          parts.push({
            partNumber: Number(xmlOne(block, 'PartNumber')),
            etag: (xmlOne(block, 'ETag') ?? '')
              .replace(/&quot;/gu, '')
              .replace(/"/gu, '')
              .toLowerCase(),
            bytes: Number(xmlOne(block, 'Size'))
          });
        if (xmlOne(text, 'IsTruncated') !== 'true') break;
        marker = xmlOne(text, 'NextPartNumberMarker') ?? '';
        if (!marker) break;
      }
      return parts.sort((a, b) => a.partNumber - b.partNumber);
    },
    /** @param {string} key @param {string} uploadId @param {readonly string[]} partMd5s */
    async completeMultipart(key, uploadId, partMd5s) {
      const body = Buffer.from(
        `<CompleteMultipartUpload>${partMd5s
          .map(
            (md5, index) =>
              `<Part><PartNumber>${index + 1}</PartNumber><ETag>"${md5}"</ETag></Part>`
          )
          .join('')}</CompleteMultipartUpload>`
      );
      const { text } = await send('complete', 'POST', key, { query: { uploadId }, body });
      // R2 can answer 200 with an <Error> body.
      if (/<Error>/u.test(text)) throw new R2Error('complete', 200, xmlOne(text, 'Code'));
    },
    /** @param {string} key @param {string} uploadId */
    async abortMultipart(key, uploadId) {
      await send('abort', 'DELETE', key, { query: { uploadId } });
    },
    /** @param {string} key @returns {Promise<{ bytes: number, etag: string } | null>} */
    async head(key) {
      try {
        const { headers } = await send('head', 'HEAD', key);
        return {
          bytes: Number(headers.get('content-length') ?? '-1'),
          etag: (headers.get('etag') ?? '').replace(/"/gu, '')
        };
      } catch (error) {
        if (error instanceof R2Error && error.status === 404) return null;
        throw error;
      }
    }
  };
}
