#!/usr/bin/env node
/**
 * 086: Soty's shared pool of tail videos — operator only, no UI (specs/086-end-video-pool).
 *
 *   node scripts/restitch-global-videos.mjs add <file>... [--dry-run]
 *   node scripts/restitch-global-videos.mjs retire <video-id>
 *   node scripts/restitch-global-videos.mjs list
 *
 * Options: --env-file <path> (dotenv; values are never printed), --keep (leave the prepared files
 * in the scratch directory). A production bucket also needs --yes-production: the pool is shared
 * by every space, and the owner says when it changes.
 *
 * Environment (or --env-file):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY            the database (admin_restitch_global_videos)
 *   R2_SPACE_BUCKET (soty-spaces-production|beta|dev)  with R2_SPACE_ACCOUNT_ID +
 *   R2_SPACE_ACCESS_KEY_ID + R2_SPACE_SECRET_ACCESS_KEY, or R2_CATALOG_ACCOUNT_ID +
 *   R2_CATALOG_VIDEO_ACCESS_KEY_ID + R2_CATALOG_VIDEO_SECRET_ACCESS_KEY (scripts/lib/space-copy/r2.mjs)
 *
 * What `add` does to each file: reads it with ffprobe, re-encodes it into the pool's light
 * mezzanine (H.264 High, the longer side at most 1080, no sound, moov first so an agent reads only
 * the prefix it needs), hashes it, uploads it to `tail/v1/<id>` — outside every space's `t/<team>/`
 * prefix, so the space sweeper never sees it — and registers it. The agent fits it to each body
 * itself; the mezzanine only has to be small and readable from its first bytes.
 */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseEnvFile } from './lib/env-file.mjs';
import { createRpc } from './lib/space-copy/io.mjs';
import { R2Error, readR2Config, rfc3986, signRequest } from './lib/space-copy/r2.mjs';

const TAIL_KEY = /^tail\/v1\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const PART_BYTES = 64 * 1024 * 1024;
/** The mezzanine: small enough to read quickly, good enough to be re-encoded once more. */
const MEZZANINE_ARGS = [
  '-map',
  '0:v:0',
  '-an',
  '-sn',
  '-dn',
  '-vf',
  "scale='if(gte(iw,ih),min(1080,iw),-2)':'if(gte(iw,ih),-2,min(1080,ih))',fps='min(source_fps,60)',format=yuv420p",
  '-c:v',
  'libx264',
  '-preset',
  'medium',
  '-profile:v',
  'high',
  '-crf',
  '28',
  '-g',
  '120',
  '-movflags',
  '+faststart'
];

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'env-file': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    'yes-production': { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false }
  }
});

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr = (stderr + chunk).slice(-4000)));
    child.on('error', reject);
    child.on('close', code =>
      code === 0
        ? resolve(stdout)
        : reject(new Error(`${command} exited ${code}: ${stderr.slice(-600)}`))
    );
  });
}

async function probe(file) {
  const out = JSON.parse(
    await run('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      file
    ])
  );
  const video = (out.streams ?? []).find(stream => stream.codec_type === 'video');
  if (!video) throw new Error('NO_VIDEO_STREAM');
  const [num, den] = String(video.avg_frame_rate || video.r_frame_rate || '0/1')
    .split('/')
    .map(Number);
  const duration = Number(out.format?.duration ?? video.duration);
  if (!(duration > 0)) throw new Error('NO_DURATION');
  return {
    durationSeconds: Math.round(duration * 1000) / 1000,
    width: Number(video.width),
    height: Number(video.height),
    frameRate: den ? Math.round((num / den) * 1000) / 1000 : null
  };
}

async function sha256File(file) {
  const hash = createHash('sha256');
  const handle = await open(file, 'r');
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk);
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

async function environment() {
  const env = { ...process.env };
  if (values['env-file'])
    Object.assign(env, parseEnvFile(await readFile(values['env-file'], 'utf8')), process.env);
  return env;
}

/** The handful of S3 calls a multipart upload of one tail key needs. */
function tailBucket(config) {
  const host = `${config.accountId}.r2.cloudflarestorage.com`;
  const pathOf = key => `/${config.bucket}/${key.split('/').map(rfc3986).join('/')}`;
  const sha = data => createHash('sha256').update(data).digest('hex');
  /**
   * @param {string} operation @param {string} method @param {string} key
   * @param {{ query?: Record<string, string>, headers?: Record<string, string>, body?: Buffer }} [options]
   */
  async function send(operation, method, key, { query = {}, headers = {}, body } = {}) {
    if (!TAIL_KEY.test(key)) throw new Error('Refusing a key outside tail/v1/{id}');
    const signed = signRequest({
      method,
      host,
      path: pathOf(key),
      query,
      headers,
      payloadHash: body ? sha(body) : sha(''),
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      now: new Date()
    });
    let response;
    try {
      response = await fetch(
        `https://${host}${pathOf(key)}${signed.query ? `?${signed.query}` : ''}`,
        {
          method,
          headers: signed.headers,
          body: body ? new Uint8Array(body) : undefined,
          signal: AbortSignal.timeout(300_000)
        }
      );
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
    async upload(key, file, sizeBytes) {
      const created = await send('create', 'POST', key, {
        query: { uploads: '' },
        headers: { 'content-type': 'video/mp4' }
      });
      const uploadId = /<UploadId>([^<]+)<\/UploadId>/u.exec(created.text)?.[1];
      if (!uploadId) throw new R2Error('create', 200, 'NO_UPLOAD_ID');
      const etags = [];
      const handle = await open(file, 'r');
      try {
        for (let offset = 0, part = 1; offset < sizeBytes; offset += PART_BYTES, part += 1) {
          const length = Math.min(PART_BYTES, sizeBytes - offset);
          const body = Buffer.alloc(length);
          await handle.read(body, 0, length, offset);
          const md5 = createHash('md5').update(body).digest('base64');
          for (let attempt = 0; ; attempt += 1) {
            try {
              const { headers } = await send('part', 'PUT', key, {
                query: { partNumber: String(part), uploadId },
                headers: { 'content-md5': md5 },
                body
              });
              etags.push(headers.get('etag'));
              break;
            } catch (error) {
              if (!(error instanceof R2Error) || !error.retryable || attempt >= 4) throw error;
              await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
            }
          }
          process.stdout.write(`  part ${part} (${Math.round((offset + length) / 1048576)} MiB)\n`);
        }
      } finally {
        await handle.close();
      }
      const xml = `<CompleteMultipartUpload>${etags
        .map(
          (etag, index) => `<Part><PartNumber>${index + 1}</PartNumber><ETag>${etag}</ETag></Part>`
        )
        .join('')}</CompleteMultipartUpload>`;
      await send('complete', 'POST', key, {
        query: { uploadId },
        headers: { 'content-type': 'application/xml' },
        body: Buffer.from(xml)
      });
    }
  };
}

async function main() {
  const [command, ...rest] = positionals;
  if (!['add', 'retire', 'list'].includes(command ?? '')) {
    console.error('usage: restitch-global-videos.mjs add <file>... | retire <id> | list');
    process.exit(2);
  }
  const env = await environment();
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY)
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  const rpc = createRpc({ url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY });
  const admin = (action, payload) =>
    rpc.call('admin_restitch_global_videos', { p_action: action, p_payload: payload });

  if (command === 'list') {
    console.log(JSON.stringify(await admin('list', {}), null, 2));
    return;
  }
  if (command === 'retire') {
    if (!rest[0]) throw new Error('retire needs a video id');
    console.log(JSON.stringify(await admin('retire', { id: rest[0] })));
    return;
  }

  if (!rest.length) throw new Error('add needs at least one file');
  const config = values['dry-run'] ? null : readR2Config(env);
  if (config?.bucket === 'soty-spaces-production' && !values['yes-production'])
    throw new Error('the production pool changes only with --yes-production (the owner says when)');
  const bucket = config ? tailBucket(config) : null;
  const scratch = await mkdtemp(path.join(tmpdir(), 'soty-tail-pool-'));
  try {
    for (const source of rest) {
      const name = path.basename(source);
      const before = await probe(source);
      console.log(
        `${name}: ${before.durationSeconds}s ${before.width}x${before.height} @${before.frameRate}`
      );
      const id = randomUUID();
      const prepared = path.join(scratch, `${id}.mp4`);
      await run('ffmpeg', [
        '-hide_banner',
        '-nostdin',
        '-y',
        '-i',
        source,
        ...MEZZANINE_ARGS,
        prepared
      ]);
      const after = await probe(prepared);
      const sizeBytes = (await stat(prepared)).size;
      const checksum = await sha256File(prepared);
      console.log(
        `  prepared: ${after.durationSeconds}s ${after.width}x${after.height} @${after.frameRate}, ${Math.round(sizeBytes / 1048576)} MiB`
      );
      if (!bucket) continue;
      const objectKey = `tail/v1/${id}`;
      await bucket.upload(objectKey, prepared, sizeBytes);
      const added = await admin('add', {
        id,
        durationSeconds: after.durationSeconds,
        width: after.width,
        height: after.height,
        frameRate: after.frameRate,
        sizeBytes,
        checksum
      });
      console.log(`  added: ${JSON.stringify(added)}`);
    }
  } finally {
    if (!values.keep) await rm(scratch, { recursive: true, force: true });
    else console.log(`prepared files kept in ${scratch}`);
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
