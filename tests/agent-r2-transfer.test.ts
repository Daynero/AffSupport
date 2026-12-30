import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spaceContentId, type TeamTransferGrant } from '@video-compressor/shared';
import { SpaceR2Transfer } from '../apps/agent/src/team-bridge/r2-transfer';
import { TeamSourceCache } from '../apps/agent/src/team-bridge/source-cache';
import { removeTemporaryDirectory } from './support/temp-dir';
import {
  createCachedSpaceTransfer,
  TeamSourceIntegrityError,
  TeamTransferClient
} from '../apps/agent/src/team-bridge/transfer';

/**
 * 057 T032 — the agent's transfer for an R2 space (T033): multipart output with `Content-MD5`
 * parts and at most four in flight, a journal that resumes a broken upload, Range reads from the
 * files host with a fresh grant on 401, a hash mismatch that commits nothing, the power governor
 * narrowing the parallelism, and the source cache keyed by content id (F11).
 */

const MIB = 1024 * 1024;
const BASE = 'https://project.supabase.co/functions/v1/space-storage';
const SOURCE_URL = `${BASE}/agent/source`;
const FILES = 'https://files-beta.soty.pp.ua';
const TEAM = '05732000-0000-4000-8000-000000000011';
const OPERATION = '05732000-0000-4000-8000-0000000000c1';
const UPLOAD = '05732000-0000-4000-8000-0000000000d1';
const md5 = (bytes: Uint8Array) => createHash('md5').update(bytes).digest('hex');

function grant(purpose: TeamTransferGrant['purpose']): TeamTransferGrant {
  return {
    ticket: `${purpose}-ticket`.padEnd(43, 'x'),
    purpose,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    maxRangeBytes: 32 * MIB,
    maxUses: 240
  };
}

function bytesOf(length: number, seed: number): Buffer {
  const buffer = Buffer.allocUnsafe(length);
  for (let index = 0; index < length; index += 4096) buffer[index] = (index / 4096 + seed) % 251;
  return buffer;
}

async function contentIdOf(buffer: Buffer): Promise<string> {
  const parts: string[] = [];
  for (let start = 0; start < buffer.length; start += 16 * MIB)
    parts.push(md5(buffer.subarray(start, Math.min(start + 16 * MIB, buffer.length))));
  const result = await spaceContentId(buffer.length, parts);
  if (!result.ok) throw new Error('fixture');
  return result.contentId;
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(status < 400 ? { ok: true, value } : { error: value }), {
    status,
    headers: { 'content-type': 'application/json' }
  });

let root: string;
let output: Buffer;
let outputFile: string;
let source: Buffer;

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'agent-r2-transfer-'));
  // Five parts: four of 16 MiB and a short last one.
  output = bytesOf(64 * MIB + 1024, 1);
  outputFile = path.join(root, 'output.mp4');
  await writeFile(outputFile, output);
  // Three parts, read in two 32 MiB ranges and a short one.
  source = bytesOf(33 * MIB, 2);
});

afterAll(async () => {
  await removeTemporaryDirectory(root);
});

/** The space-storage function, the files host and R2, as the agent meets them. */
function fakeCloud(
  options: {
    partFailures?: (partNumber: number, attempt: number) => 'network' | 'ok';
    wrongEtag?: boolean;
    firstReadExpired?: boolean;
    servedSource?: Buffer;
    declaredSource?: Buffer;
    putDelayMs?: number;
    /** What the start says about `/process/output/copy`; nothing when the storage has none. */
    partCopy?: { version: number; batch: number };
    /** Whether the storage makes a part it is asked to copy (default: it does). */
    copies?: (part: {
      partNumber: number;
      source: { contentId: string; offset: number };
    }) => boolean;
    copyStatus?: number;
    /** A PUT that is answered only when this ends; one that fails if it rejects. */
    hold?: (partNumber: number, attempt: number) => Promise<void> | undefined;
  } = {}
) {
  const state = {
    sourceTrades: 0,
    rangeReads: 0,
    puts: new Map<number, number>(),
    inFlight: 0,
    maxInFlight: 0,
    starts: [] as Record<string, unknown>[],
    signs: [] as number[][],
    copies: [] as {
      partNumber: number;
      md5: string;
      source: { contentId: string; offset: number };
    }[][],
    finalizes: [] as Record<string, unknown>[],
    md5Headers: new Map<number, string>()
  };
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body;
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(body)) as Record<string, unknown>;
      expect((init.headers as Record<string, string>)['x-soty-capabilities']).toBe('storage-r2/1');
      if (url.pathname.endsWith('/agent/source')) {
        state.sourceTrades += 1;
        return json({
          url: `${FILES}/t/${TEAM}/o/${await contentIdOf(options.declaredSource ?? source)}?g=grant-${state.sourceTrades}`,
          bytes: (options.declaredSource ?? source).length,
          contentId: await contentIdOf(options.declaredSource ?? source),
          expiresAt: new Date(Date.now() + 600_000).toISOString()
        });
      }
      if (url.pathname.endsWith('/process/output/start')) {
        state.starts.push(payload);
        return json({
          kind: 'session',
          uploadId: UPLOAD,
          partBytes: 16 * MIB,
          partCount: Math.ceil(Number(payload.bytes) / (16 * MIB)),
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          ...(options.partCopy ? { partCopy: options.partCopy } : {})
        });
      }
      if (url.pathname.endsWith('/process/output/copy')) {
        const parts = payload.parts as (typeof state.copies)[number];
        state.copies.push(parts);
        if (options.copyStatus)
          return json({ ok: false, error: { code: 'STORAGE_UNAVAILABLE' } }, options.copyStatus);
        return json({
          parts: parts.map(part => ({
            partNumber: part.partNumber,
            copied: options.copies?.(part) ?? true
          }))
        });
      }
      if (url.pathname.endsWith('/process/output/parts')) {
        const parts = payload.parts as { partNumber: number; md5: string }[];
        state.signs.push(parts.map(part => part.partNumber));
        return json({
          parts: parts.map(part => ({
            partNumber: part.partNumber,
            url: `https://acct.r2.cloudflarestorage.com/soty-spaces-beta/t/${TEAM}/o/x?partNumber=${part.partNumber}&X-Amz-Signature=s`,
            expiresAt: new Date(Date.now() + 600_000).toISOString()
          }))
        });
      }
      if (url.pathname.endsWith('/process/output/finalize')) {
        state.finalizes.push(payload);
        return json({
          operationId: payload.operationId,
          state: 'succeeded',
          materialId: '05732000-0000-4000-8000-0000000000e1',
          reused: state.finalizes.length > 1
        });
      }
      throw new Error(`unexpected POST ${url.pathname}`);
    }
    if (init?.method === 'PUT') {
      const partNumber = Number(url.searchParams.get('partNumber'));
      const attempt = (state.puts.get(partNumber) ?? 0) + 1;
      state.puts.set(partNumber, attempt);
      state.inFlight += 1;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      try {
        await new Promise(resolve => setTimeout(resolve, options.putDelayMs ?? 5));
        await options.hold?.(partNumber, attempt);
        if (options.partFailures?.(partNumber, attempt) === 'network')
          throw new TypeError('fetch failed');
        const bytes = body as Buffer;
        const header = (init.headers as Record<string, string>)['content-md5'];
        state.md5Headers.set(partNumber, header);
        const digest = createHash('md5').update(bytes).digest();
        // R2 refuses a part whose bytes are not the signed MD5.
        if (header !== digest.toString('base64')) return new Response('BadDigest', { status: 400 });
        const etag = options.wrongEtag ? 'f'.repeat(32) : digest.toString('hex');
        return new Response(null, { status: 200, headers: { etag: `"${etag}"` } });
      } finally {
        state.inFlight -= 1;
      }
    }
    if (url.origin === FILES) {
      state.rangeReads += 1;
      if (options.firstReadExpired && state.rangeReads === 1)
        return new Response(null, { status: 401 });
      const served = options.servedSource ?? source;
      const match = /^bytes=(\d+)-(\d+)$/u.exec((init?.headers as Record<string, string>).range)!;
      const start = Number(match[1]);
      const end = Math.min(Number(match[2]), served.length - 1);
      return new Response(new Uint8Array(served.subarray(start, end + 1)), {
        status: 206,
        headers: {
          'content-range': `bytes ${start}-${end}/${served.length}`,
          'content-length': String(end - start + 1)
        }
      });
    }
    throw new Error(`unexpected ${init?.method} ${url}`);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, state };
}

const uploadRequest = (overrides: Record<string, unknown> = {}) => ({
  operationId: OPERATION,
  cloudBaseUrl: BASE,
  finalizeGrant: grant('finalize'),
  file: outputFile,
  mimeType: 'video/mp4',
  sizeBytes: output.length,
  ...overrides
});

/** The gateway while the functions behind it are being restarted: `times` answers per path. */
function restarting(cloud: ReturnType<typeof fakeCloud>, answer: () => Response, times: number) {
  const asked = new Map<string, Record<string, unknown>[]>();
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    if (init?.method === 'POST') {
      const step = pathname.slice(pathname.lastIndexOf('/') + 1);
      const seen = asked.get(step) ?? [];
      asked.set(step, [...seen, JSON.parse(String(init.body)) as Record<string, unknown>]);
      if (seen.length < times) return answer();
    }
    return cloud.fetchImpl(input, init);
  }) as typeof fetch;
  return { fetchImpl, asked };
}
const gatewayDown = () =>
  json({ message: 'An invalid response was received from the upstream server' }, 502);

describe('a finished video outlives a restart of the storage functions', () => {
  it.each([
    ['a gateway without a function', gatewayDown],
    [
      'a broken link',
      () => {
        throw new TypeError('fetch failed');
      }
    ]
  ])('asks every step again after %s, for the same operation', async (name, answer) => {
    const cloud = fakeCloud();
    const edge = restarting(cloud, answer, 3);
    const transfer = new SpaceR2Transfer({
      fetchImpl: edge.fetchImpl,
      temporaryRoot: root,
      journalRoot: path.join(root, `journal-restart-${name.replaceAll(' ', '-')}`),
      retryDelayMs: 0
    });
    const result = await transfer.uploadResult(uploadRequest(), new AbortController().signal);
    expect(result).toMatchObject({ operationId: OPERATION, state: 'succeeded', reused: false });
    for (const step of ['start', 'parts', 'finalize']) {
      const bodies = edge.asked.get(step)!;
      expect(bodies.length).toBeGreaterThanOrEqual(4);
      expect(new Set(bodies.map(body => body.operationId))).toEqual(new Set([OPERATION]));
    }
    // One upload, and every part sent once.
    expect(cloud.state.starts).toHaveLength(1);
    expect(cloud.state.finalizes).toHaveLength(1);
    expect([...cloud.state.puts.values()]).toEqual([1, 1, 1, 1, 1]);
  });

  it.each([
    [401, 'AUTH_REQUIRED'],
    [403, 'PERMISSION_DENIED'],
    [409, 'WRONG_STATE'],
    [413, 'SPACE_QUOTA_EXCEEDED']
  ])('tells the person at once when the answer is %i', async (status, code) => {
    const edge = restarting(fakeCloud(), () => json({ code, retryable: true }, status), 99);
    const transfer = new SpaceR2Transfer({
      fetchImpl: edge.fetchImpl,
      temporaryRoot: root,
      journalRoot: path.join(root, `journal-refused-${status}`),
      retryDelayMs: 0
    });
    await expect(
      transfer.uploadResult(uploadRequest(), new AbortController().signal)
    ).rejects.toThrow(code);
    expect(edge.asked.get('start')).toHaveLength(1);
  });

  it('gives up in the end', async () => {
    const edge = restarting(fakeCloud(), gatewayDown, 99);
    const transfer = new SpaceR2Transfer({
      fetchImpl: edge.fetchImpl,
      temporaryRoot: root,
      journalRoot: path.join(root, 'journal-long-outage'),
      retryDelayMs: 0
    });
    await expect(
      transfer.uploadResult(uploadRequest(), new AbortController().signal)
    ).rejects.toThrow('STORAGE_UNAVAILABLE');
    expect(edge.asked.get('start')).toHaveLength(7);
  });

  /** A cloud whose third part is answered by `answer` for the first `times` tries. */
  function partAnswered(answer: () => Response, times: number) {
    const cloud = fakeCloud();
    let tries = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const third = new URL(String(input)).searchParams.get('partNumber') === '3';
      if (init?.method === 'PUT' && third && (tries += 1) <= times) return answer();
      return cloud.fetchImpl(input, init);
    }) as typeof fetch;
    const waits: boolean[] = [];
    const upload = (journal: string) =>
      new SpaceR2Transfer({
        fetchImpl,
        temporaryRoot: root,
        journalRoot: path.join(root, journal),
        retryDelayMs: 0
      }).uploadResult(
        uploadRequest({ onWaiting: (waiting: boolean) => waits.push(waiting) }),
        new AbortController().signal
      );
    return { cloud, upload, waits, tries: () => tries };
  }

  it('sends a part again through a pause of the storage, and says that it waits', async () => {
    const part = partAnswered(() => new Response(null, { status: 503 }), 5);
    await expect(part.upload('journal-part-away')).resolves.toMatchObject({ state: 'succeeded' });
    expect(part.tries()).toBe(6);
    expect(part.cloud.state.finalizes).toHaveLength(1);
    // Told once that it waits and once that it goes on, not at every try.
    expect(part.waits).toEqual([true, false]);
  });

  it('does not send a refused part again, and does not call it waiting', async () => {
    const part = partAnswered(() => new Response(null, { status: 404 }), 99);
    await expect(part.upload('journal-part-refused')).rejects.toThrow('STORAGE_UNAVAILABLE');
    expect(part.tries()).toBe(1);
    expect(part.waits).toEqual([]);
  });

  it('says nothing of waiting when the storage answers', async () => {
    const part = partAnswered(gatewayDown, 0);
    await part.upload('journal-part-calm');
    expect(part.waits).toEqual([]);
  });
});

describe('agent R2 output upload (057 T033)', () => {
  it('sends Content-MD5 parts, at most four at once, and finalizes once', async () => {
    const cloud = fakeCloud({ putDelayMs: 20 });
    const transfer = new SpaceR2Transfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: root,
      journalRoot: path.join(root, 'journal-a'),
      threadBudget: () => null,
      retryDelayMs: 0
    });
    const result = await transfer.uploadResult(uploadRequest(), new AbortController().signal);
    expect(result).toMatchObject({ operationId: OPERATION, state: 'succeeded', reused: false });
    expect(cloud.state.starts[0]).toMatchObject({
      outputUploadProtocolVersion: 3,
      bytes: output.length,
      contentId: await contentIdOf(output),
      contentType: 'video/mp4'
    });
    expect([...cloud.state.puts.keys()].sort()).toEqual([1, 2, 3, 4, 5]);
    for (const [partNumber, header] of cloud.state.md5Headers) {
      const start = (partNumber - 1) * 16 * MIB;
      const part = output.subarray(start, Math.min(start + 16 * MIB, output.length));
      expect(header).toBe(createHash('md5').update(part).digest('base64'));
    }
    expect(cloud.state.maxInFlight).toBeGreaterThan(1);
    expect(cloud.state.maxInFlight).toBeLessThanOrEqual(4);
    expect(cloud.state.finalizes).toHaveLength(1);
    expect(cloud.state.finalizes[0]).toMatchObject({ operationId: OPERATION, uploadId: UPLOAD });
  });

  it('hands a re-stitch finding to the finalize, and nothing when there is none', async () => {
    const prep = {
      detectorVersion: 3,
      detectedStartSeconds: 0,
      detectedEndSeconds: 8,
      profile: { width: 720 },
      driveVersion: 'c'.repeat(64)
    };
    const cloud = fakeCloud();
    const transfer = new SpaceR2Transfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: root,
      journalRoot: path.join(root, 'journal-prep'),
      threadBudget: () => null,
      retryDelayMs: 0
    });
    await transfer.uploadResult(
      { ...uploadRequest(), restitchPrep: prep } as Parameters<typeof transfer.uploadResult>[0],
      new AbortController().signal
    );
    expect(cloud.state.finalizes[0]).toMatchObject({ restitchPrep: prep });
    const plain = fakeCloud();
    await new SpaceR2Transfer({
      fetchImpl: plain.fetchImpl,
      temporaryRoot: root,
      journalRoot: path.join(root, 'journal-plain'),
      threadBudget: () => null,
      retryDelayMs: 0
    }).uploadResult(uploadRequest(), new AbortController().signal);
    expect(plain.state.finalizes[0]).not.toHaveProperty('restitchPrep');
  });

  it('keeps a finished output for its poster, so it is not downloaded back (079 US6.3)', async () => {
    const kept: [string, number, string][] = [];
    const cloud = fakeCloud();
    await new SpaceR2Transfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: root,
      journalRoot: path.join(root, 'journal-keep'),
      threadBudget: () => null,
      retryDelayMs: 0,
      sourceCache: {
        placeContent: async () => null,
        keepContent: async (contentId, bytes, file) => {
          kept.push([contentId, bytes, file]);
        }
      }
    }).uploadResult(uploadRequest(), new AbortController().signal);
    expect(kept).toEqual([[await contentIdOf(output), output.length, outputFile]]);
  });

  it('runs one part at a time when the power governor allows one thread', async () => {
    const cloud = fakeCloud();
    const transfer = new SpaceR2Transfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: root,
      journalRoot: path.join(root, 'journal-b'),
      threadBudget: () => 1,
      retryDelayMs: 0
    });
    await transfer.uploadResult(uploadRequest(), new AbortController().signal);
    expect(cloud.state.maxInFlight).toBe(1);
  });

  it('resumes a broken upload from its journal without resending acknowledged parts', async () => {
    const journalRoot = path.join(root, 'journal-c');
    const broken = fakeCloud({ partFailures: part => (part === 3 ? 'network' : 'ok') });
    const first = new SpaceR2Transfer({
      fetchImpl: broken.fetchImpl,
      temporaryRoot: root,
      journalRoot,
      threadBudget: () => 1,
      retryDelayMs: 0
    });
    await expect(first.uploadResult(uploadRequest(), new AbortController().signal)).rejects.toThrow(
      'STORAGE_UNAVAILABLE'
    );
    expect(broken.state.puts.get(3)).toBe(7);
    expect(broken.state.finalizes).toHaveLength(0);

    const healed = fakeCloud();
    const second = new SpaceR2Transfer({
      fetchImpl: healed.fetchImpl,
      temporaryRoot: root,
      journalRoot,
      threadBudget: () => 1,
      retryDelayMs: 0
    });
    await second.uploadResult(uploadRequest(), new AbortController().signal);
    expect([...healed.state.puts.keys()].sort()).toEqual([3, 4, 5]);
    expect(healed.state.signs.flat()).toEqual([3, 4, 5]);
    expect(healed.state.finalizes).toHaveLength(1);
    // A finished upload leaves no journal behind.
    expect(await readdir(journalRoot)).toEqual([]);
  });

  it('stops without finalizing when R2 reports a part that is not its MD5', async () => {
    const cloud = fakeCloud({ wrongEtag: true });
    const transfer = new SpaceR2Transfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: root,
      journalRoot: path.join(root, 'journal-d'),
      threadBudget: () => 1,
      retryDelayMs: 0
    });
    await expect(
      transfer.uploadResult(uploadRequest(), new AbortController().signal)
    ).rejects.toThrow('CHECKSUM_MISMATCH');
    expect(cloud.state.finalizes).toHaveLength(0);
  });
});

describe('agent R2 output upload: parts the space already holds', () => {
  /** A variation: the two leading parts of `output`, then its own bytes. */
  async function variation(name: string, seed: number) {
    const bytes = Buffer.concat([output.subarray(0, 32 * MIB), bytesOf(5 * MIB + 77, seed)]);
    const file = path.join(root, name);
    await writeFile(file, bytes);
    return { file, sizeBytes: bytes.length, contentId: await contentIdOf(bytes), bytes };
  }
  const transferFor = (
    cloud: ReturnType<typeof fakeCloud>,
    name: string,
    arrivingWaitMs?: number
  ) =>
    new SpaceR2Transfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: root,
      journalRoot: path.join(root, name),
      threadBudget: () => null,
      retryDelayMs: 0,
      ...(arrivingWaitMs === undefined ? {} : { arrivingWaitMs })
    });
  /** Another run, at the same time as the one every other test here makes. */
  const SECOND_OPERATION = '05732000-0000-4000-8000-0000000000c2';
  const sendAs = (
    transfer: SpaceR2Transfer,
    operationId: string,
    made: { file: string; sizeBytes: number }
  ) =>
    transfer.uploadResult(
      uploadRequest({ operationId, file: made.file, sizeBytes: made.sizeBytes }),
      new AbortController().signal
    );
  /** The two leading parts of the first output are on their way and stay there until told. */
  const leadingPartsHeld = () => {
    let release = () => {};
    let fail = (_error: Error) => {};
    const held = new Promise<void>((resolve, reject) => {
      release = resolve;
      fail = reject;
    });
    held.catch(() => undefined);
    return {
      release,
      fail,
      hold: (partNumber: number, attempt: number) =>
        attempt === 1 && partNumber < 3 ? held : undefined
    };
  };
  const sortedPuts = (cloud: ReturnType<typeof fakeCloud>) =>
    [...cloud.state.puts.entries()].sort();
  /** The first output has sent its own part and is held on the two leading ones. */
  const bodyOnItsWay = (cloud: ReturnType<typeof fakeCloud>) =>
    vi.waitFor(
      () => {
        expect(cloud.state.puts.size).toBe(3);
        expect(cloud.state.inFlight).toBe(2);
      },
      { timeout: 10_000 }
    );
  /** The second output has begun to send the part that is its own. */
  const ownPartSent = (cloud: ReturnType<typeof fakeCloud>) =>
    vi.waitFor(() => expect(cloud.state.puts.get(3)).toBe(2), { timeout: 10_000 });
  const send = (
    transfer: SpaceR2Transfer,
    made: { file: string; sizeBytes: number },
    onProgress?: (completed: number, total: number) => void
  ) =>
    transfer.uploadResult(
      uploadRequest({ file: made.file, sizeBytes: made.sizeBytes, onProgress }),
      new AbortController().signal
    );

  it('has the storage copy the parts an earlier output of this computer put there', async () => {
    const cloud = fakeCloud({ partCopy: { version: 1, batch: 16 } });
    const transfer = transferFor(cloud, 'journal-copy-a');
    const first = await variation('variation-a1.mp4', 11);
    const second = await variation('variation-a2.mp4', 12);

    await send(transfer, first);
    // Nothing of it was in the space yet: nothing to ask for, three parts sent.
    expect(cloud.state.copies).toEqual([]);
    expect([...cloud.state.puts.entries()].sort()).toEqual([
      [1, 1],
      [2, 1],
      [3, 1]
    ]);

    const progress: [number, number][] = [];
    const result = await send(transfer, second, (completed, total) =>
      progress.push([completed, total])
    );
    expect(result).toMatchObject({ state: 'succeeded' });
    // The two leading parts are named with where the first output holds the same bytes…
    expect(cloud.state.copies).toEqual([
      [
        {
          partNumber: 1,
          md5: md5(second.bytes.subarray(0, 16 * MIB)),
          source: { contentId: first.contentId, offset: 0 }
        },
        {
          partNumber: 2,
          md5: md5(second.bytes.subarray(16 * MIB, 32 * MIB)),
          source: { contentId: first.contentId, offset: 16 * MIB }
        }
      ]
    ]);
    // …and only the part that is this variation's own goes over the link.
    expect([...cloud.state.puts.entries()].sort()).toEqual([
      [1, 1],
      [2, 1],
      [3, 2]
    ]);
    expect(cloud.state.signs.at(-1)).toEqual([3]);
    expect(progress).toEqual([
      [0, 3],
      [2, 3],
      [3, 3]
    ]);
    // What is declared is the whole file, copied parts and all: the server checks it as ever.
    expect(cloud.state.starts[1]).toMatchObject({
      bytes: second.sizeBytes,
      contentId: second.contentId
    });
    expect(cloud.state.finalizes).toHaveLength(2);
  });

  it('uploads a part the storage did not copy, and stops looking for it where it was not', async () => {
    const refusedFrom: string[] = [];
    const cloud = fakeCloud({
      partCopy: { version: 1, batch: 16 },
      // The second part is not where the agent remembers it (say the object was removed).
      copies: part => {
        const copied = !(part.partNumber === 2 && refusedFrom.length === 0);
        if (!copied) refusedFrom.push(part.source.contentId);
        return copied;
      }
    });
    const transfer = transferFor(cloud, 'journal-copy-b');
    const first = await variation('variation-b1.mp4', 21);
    const second = await variation('variation-b2.mp4', 22);
    const third = await variation('variation-b3.mp4', 23);
    await send(transfer, first);
    await send(transfer, second);
    expect(refusedFrom).toEqual([first.contentId]);
    // Part 1 was copied; part 2 was sent together with the variation's own part 3.
    expect([...cloud.state.puts.entries()].sort()).toEqual([
      [1, 1],
      [2, 2],
      [3, 2]
    ]);
    await send(transfer, third);
    // Both leading parts are now looked for in the second output, which does hold them.
    expect(cloud.state.copies.at(-1)!.map(part => part.source)).toEqual([
      { contentId: second.contentId, offset: 0 },
      { contentId: second.contentId, offset: 16 * MIB }
    ]);
    expect([...cloud.state.puts.entries()].sort()).toEqual([
      [1, 1],
      [2, 2],
      [3, 3]
    ]);
  });

  it('asks nothing of a storage that offers no copies, or a version it does not speak', async () => {
    for (const [name, partCopy] of [
      ['journal-copy-c', undefined],
      ['journal-copy-d', { version: 2, batch: 16 }]
    ] as const) {
      const cloud = fakeCloud(partCopy ? { partCopy } : {});
      const transfer = transferFor(cloud, name);
      await send(transfer, await variation(`${name}-1.mp4`, 31));
      await send(transfer, await variation(`${name}-2.mp4`, 32));
      expect(cloud.state.copies).toEqual([]);
      expect([...cloud.state.puts.entries()].sort()).toEqual([
        [1, 2],
        [2, 2],
        [3, 2]
      ]);
    }
  });

  it('loses nothing when the copy call fails: every part is uploaded', async () => {
    const cloud = fakeCloud({ partCopy: { version: 1, batch: 16 }, copyStatus: 503 });
    const transfer = transferFor(cloud, 'journal-copy-e');
    await send(transfer, await variation('variation-e1.mp4', 41));
    const result = await send(transfer, await variation('variation-e2.mp4', 42));
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(cloud.state.copies).toHaveLength(1);
    expect([...cloud.state.puts.entries()].sort()).toEqual([
      [1, 2],
      [2, 2],
      [3, 2]
    ]);
  });

  it('asks in batches of the size the storage names, and never for the output itself', async () => {
    const cloud = fakeCloud({ partCopy: { version: 1, batch: 1 } });
    const transfer = transferFor(cloud, 'journal-copy-f');
    const first = await variation('variation-f1.mp4', 51);
    await send(transfer, first);
    // The same file again: its own key is not a place to copy from.
    await send(transfer, first);
    expect(cloud.state.copies).toEqual([]);
    await send(transfer, await variation('variation-f2.mp4', 52));
    expect(cloud.state.copies.map(batch => batch.map(part => part.partNumber))).toEqual([[1], [2]]);
  });

  it('waits for an output that is still on its way, and has its parts copied', async () => {
    // Three variations are handed over at once: the first is not in the space when the second
    // starts, so there is nothing to copy from yet — but the same body is already on the link.
    const leading = leadingPartsHeld();
    const cloud = fakeCloud({ partCopy: { version: 1, batch: 16 }, hold: leading.hold });
    const transfer = transferFor(cloud, 'journal-copy-g');
    const first = await variation('variation-g1.mp4', 61);
    const second = await variation('variation-g2.mp4', 62);
    const going = sendAs(transfer, OPERATION, first);
    await bodyOnItsWay(cloud);
    const coming = sendAs(transfer, SECOND_OPERATION, second);
    // The second sends what is its own while the first is still sending the body…
    await ownPartSent(cloud);
    expect(cloud.state.signs).toEqual([[1, 2, 3], [3]]);
    expect(cloud.state.copies).toEqual([]);
    expect(cloud.state.finalizes).toEqual([]);
    // …and once the first is in the space, asks for the body to be copied from it.
    leading.release();
    expect(await going).toMatchObject({ state: 'succeeded' });
    expect(await coming).toMatchObject({ state: 'succeeded' });
    expect(cloud.state.copies).toEqual([
      [
        {
          partNumber: 1,
          md5: md5(second.bytes.subarray(0, 16 * MIB)),
          source: { contentId: first.contentId, offset: 0 }
        },
        {
          partNumber: 2,
          md5: md5(second.bytes.subarray(16 * MIB, 32 * MIB)),
          source: { contentId: first.contentId, offset: 16 * MIB }
        }
      ]
    ]);
    expect(sortedPuts(cloud)).toEqual([
      [1, 1],
      [2, 1],
      [3, 2]
    ]);
    expect(cloud.state.signs).toEqual([[1, 2, 3], [3]]);
    expect(cloud.state.finalizes.map(body => body.operationId)).toEqual([
      OPERATION,
      SECOND_OPERATION
    ]);
  });

  it('sends the parts itself when the output it waited for did not arrive', async () => {
    const leading = leadingPartsHeld();
    const cloud = fakeCloud({ partCopy: { version: 1, batch: 16 }, hold: leading.hold });
    const transfer = transferFor(cloud, 'journal-copy-h');
    const going = sendAs(transfer, OPERATION, await variation('variation-h1.mp4', 71));
    going.catch(() => undefined);
    await bodyOnItsWay(cloud);
    const coming = sendAs(transfer, SECOND_OPERATION, await variation('variation-h2.mp4', 72));
    await ownPartSent(cloud);
    leading.fail(new Error('link lost'));
    await expect(going).rejects.toThrow('link lost');
    expect(await coming).toMatchObject({ state: 'succeeded' });
    // Nothing to copy from: no call, and the body went over the link a second time.
    expect(cloud.state.copies).toEqual([]);
    expect(sortedPuts(cloud)).toEqual([
      [1, 2],
      [2, 2],
      [3, 2]
    ]);
    expect(cloud.state.finalizes.map(body => body.operationId)).toEqual([SECOND_OPERATION]);
  });

  it('does not wait longer than it is willing to', async () => {
    const leading = leadingPartsHeld();
    const cloud = fakeCloud({ partCopy: { version: 1, batch: 16 }, hold: leading.hold });
    const transfer = transferFor(cloud, 'journal-copy-i', 30);
    const going = sendAs(transfer, OPERATION, await variation('variation-i1.mp4', 81));
    await bodyOnItsWay(cloud);
    // The first is stuck. The second waits its 30 ms and is in the space before the first.
    const result = await sendAs(
      transfer,
      SECOND_OPERATION,
      await variation('variation-i2.mp4', 82)
    );
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(cloud.state.copies).toEqual([]);
    expect(cloud.state.finalizes.map(body => body.operationId)).toEqual([SECOND_OPERATION]);
    leading.release();
    expect(await going).toMatchObject({ state: 'succeeded' });
    expect(sortedPuts(cloud)).toEqual([
      [1, 2],
      [2, 2],
      [3, 2]
    ]);
  });

  it('waits for nothing where the storage offers no copies', async () => {
    const leading = leadingPartsHeld();
    const cloud = fakeCloud({ hold: leading.hold });
    const transfer = transferFor(cloud, 'journal-copy-j');
    const going = sendAs(transfer, OPERATION, await variation('variation-j1.mp4', 91));
    await bodyOnItsWay(cloud);
    // As before this was written: the second is whole in the space while the first is stuck.
    const result = await sendAs(
      transfer,
      SECOND_OPERATION,
      await variation('variation-j2.mp4', 92)
    );
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(cloud.state.signs).toEqual([
      [1, 2, 3],
      [1, 2, 3]
    ]);
    leading.release();
    await going;
  });
});

describe('agent R2 source download (057 T033)', () => {
  it('retries a real HTTP range when the peer closes before all bytes arrive', async () => {
    const payload = bytesOf(128 * 1024, 1);
    const contentId = await contentIdOf(payload);
    const requests: Array<{ range?: string; encoding?: string }> = [];
    const server = createServer((request, response) => {
      if (request.method === 'POST') {
        request.resume();
        response.setHeader('content-type', 'application/json');
        response.setHeader('connection', 'close');
        response.end(
          JSON.stringify({
            ok: true,
            value: { url: `http://${request.headers.host}/file`, bytes: payload.length, contentId }
          })
        );
        return;
      }
      requests.push({ range: request.headers.range, encoding: request.headers['accept-encoding'] });
      response.writeHead(206, {
        'content-range': `bytes 0-${payload.length - 1}/${payload.length}`,
        'content-length': payload.length,
        connection: 'close'
      });
      if (requests.length === 1) {
        response.write(payload.subarray(0, 64 * 1024), () => response.destroy());
      } else {
        response.end(payload);
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
    const origin = `http://127.0.0.1:${address.port}`;
    try {
      const transfer = new TeamTransferClient({ temporaryRoot: root });
      const downloaded = await transfer.downloadSource(
        {
          operationId: OPERATION,
          transferUrl: `${origin}/functions/v1/space-storage/agent/source`,
          grant: grant('process_input')
        },
        new AbortController().signal
      );
      try {
        expect(requests).toEqual(
          Array(2).fill({
            range: `bytes=0-${payload.length - 1}`,
            encoding: 'identity'
          })
        );
        expect(await readFile(downloaded.file)).toEqual(payload);
      } finally {
        await downloaded.cleanup();
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 15_000);

  it('reads Range pieces from the files host and trades the ticket again on 401', async () => {
    const cloud = fakeCloud({ firstReadExpired: true });
    const transfer = new SpaceR2Transfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: root,
      retryDelayMs: 0
    });
    const downloaded = await transfer.downloadSource(
      { operationId: OPERATION, transferUrl: SOURCE_URL, grant: grant('process_input') },
      new AbortController().signal
    );
    try {
      expect(cloud.state.sourceTrades).toBe(2);
      expect(cloud.state.rangeReads).toBe(1 + 2);
      expect(downloaded.sizeBytes).toBe(source.length);
      expect(downloaded.sourceVersion).toBe(await contentIdOf(source));
      expect(downloaded.sourceChecksum).toBe(md5(source));
      expect((await readFile(downloaded.file)).equals(source)).toBe(true);
    } finally {
      await downloaded.cleanup();
    }
  });

  it('refuses bytes whose content id is not the named one, and keeps nothing', async () => {
    const tampered = Buffer.from(source);
    tampered[5] = (tampered[5]! + 1) % 256;
    const cloud = fakeCloud({ servedSource: tampered });
    const keepContent = vi.fn(async () => undefined);
    const transfer = new SpaceR2Transfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: path.join(root, 'tampered'),
      sourceCache: { placeContent: async () => null, keepContent },
      retryDelayMs: 0
    });
    const failure = await transfer
      .downloadSource(
        { operationId: OPERATION, transferUrl: SOURCE_URL, grant: grant('process_input') },
        new AbortController().signal
      )
      .catch(error => error);
    expect(failure).toBeInstanceOf(TeamSourceIntegrityError);
    expect((failure as TeamSourceIntegrityError).reason).toBe('checksum_mismatch');
    expect(keepContent).not.toHaveBeenCalled();
    expect(await readdir(path.join(root, 'tampered'))).toEqual([]);
  });

  it('reads the same content a second time from the source cache, not the network', async () => {
    const cache = new TeamSourceCache({ root: path.join(root, 'cache') });
    const cloud = fakeCloud();
    const transfer = new SpaceR2Transfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: root,
      sourceCache: cache,
      retryDelayMs: 0
    });
    const first = await transfer.downloadSource(
      { operationId: OPERATION, transferUrl: SOURCE_URL, grant: grant('process_input') },
      new AbortController().signal
    );
    await first.cleanup();
    const reads = cloud.state.rangeReads;
    const second = await transfer.downloadSource(
      { operationId: OPERATION, transferUrl: SOURCE_URL, grant: grant('process_input') },
      new AbortController().signal
    );
    try {
      expect(cloud.state.rangeReads).toBe(reads);
      // The server is still asked: the ticket keeps its authorization in the loop.
      expect(cloud.state.sourceTrades).toBe(2);
      expect((await stat(second.file)).size).toBe(source.length);
      expect(second.sourceChecksum).toBe(md5(source));
    } finally {
      await second.cleanup();
    }
  });
});

describe('TeamTransferClient picks the storage by address (057 T033)', () => {
  it('sends an R2 space through space-storage and never through drive-transfer', async () => {
    const cloud = fakeCloud();
    const client = new TeamTransferClient({ fetchImpl: cloud.fetchImpl, temporaryRoot: root });
    const downloaded = await client.downloadSource(
      { operationId: OPERATION, transferUrl: SOURCE_URL, grant: grant('download_range') },
      new AbortController().signal
    );
    await downloaded.cleanup();
    const paths = (cloud.fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.map(
      call => new URL(String(call[0])).pathname
    );
    expect(paths.some(entry => entry.includes('drive-transfer'))).toBe(false);
    expect(paths[0]).toBe('/functions/v1/space-storage/agent/source');
  });

  /*
   * The transfer the tools run on. Every variation of a catalog is its own run over the same
   * video; the plain client above has no content cache, so each of them downloaded it whole
   * (measured: five catalogs over one 42 MB video read 212 MB).
   */
  it('reads one video once for every run of the tools, and hashes a held copy once', async () => {
    const cloud = fakeCloud();
    const cache = new TeamSourceCache({ root: path.join(root, 'tools-cache') });
    const placed = vi.spyOn(cache, 'placeContent');
    const client = createCachedSpaceTransfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: root,
      sourceCache: cache
    });
    const read = () =>
      client.downloadSource(
        { operationId: OPERATION, transferUrl: SOURCE_URL, grant: grant('process_input') },
        new AbortController().signal
      );
    const first = await read();
    await first.cleanup();
    const reads = cloud.state.rangeReads;
    for (let run = 0; run < 3; run += 1) {
      const next = await read();
      try {
        expect(next.sourceChecksum).toBe(md5(source));
        expect((await readFile(next.file)).equals(source)).toBe(true);
      } finally {
        await next.cleanup();
      }
    }
    expect(cloud.state.rangeReads).toBe(reads);
    // Each run still asks the server: the ticket keeps its authorization in the loop.
    expect(cloud.state.sourceTrades).toBe(4);
    // The checksum comes from the read that verified the held copy, not from a second one.
    expect(await placed.mock.results.at(-1)!.value).toEqual({ md5: md5(source) });
  });

  it('reads a video once when several runs ask for it at the same moment', async () => {
    const cloud = fakeCloud();
    const client = createCachedSpaceTransfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: root,
      sourceCache: new TeamSourceCache({ root: path.join(root, 'tools-cache-together') })
    });
    const read = () =>
      client.downloadSource(
        { operationId: OPERATION, transferUrl: SOURCE_URL, grant: grant('process_input') },
        new AbortController().signal
      );
    // Three variations of one video, handed over together: none of them finds it held yet.
    const together = await Promise.all([read(), read(), read()]);
    try {
      // One read of the 33 MiB (two ranges), not three.
      expect(cloud.state.rangeReads).toBe(2);
      expect(cloud.state.sourceTrades).toBe(3);
      for (const one of together) {
        expect((await readFile(one.file)).equals(source)).toBe(true);
        expect(one.sourceChecksum).toBe(md5(source));
      }
      // Each run has its own workspace: one ending does not take the others' file away.
      expect(new Set(together.map(one => one.workspace)).size).toBe(3);
    } finally {
      for (const one of together) await one.cleanup();
    }
  });

  it('lets a waiting run read for itself when the read it waited for fails', async () => {
    const tampered = Buffer.from(source);
    tampered[9] = (tampered[9]! + 1) % 256;
    let serveBroken = true;
    const cloud = fakeCloud();
    const broken = fakeCloud({ servedSource: tampered });
    // The first run's bytes arrive damaged; whoever reads after it gets the real ones.
    const fetchImpl = ((...call: Parameters<typeof fetch>) => {
      const ranged = new Headers(call[1]?.headers).has('range');
      if (ranged && serveBroken) {
        return broken.fetchImpl(...call).finally(() => {
          if (broken.state.rangeReads >= 2) serveBroken = false;
        });
      }
      return cloud.fetchImpl(...call);
    }) as typeof fetch;
    const client = createCachedSpaceTransfer({
      fetchImpl,
      temporaryRoot: root,
      sourceCache: new TeamSourceCache({ root: path.join(root, 'tools-cache-failed-first') })
    });
    const read = () =>
      client.downloadSource(
        { operationId: OPERATION, transferUrl: SOURCE_URL, grant: grant('process_input') },
        new AbortController().signal
      );
    const settled = await Promise.allSettled([read(), read()]);
    // Whichever of the two became the reader got the damaged bytes and failed its check…
    const failed = settled.filter(one => one.status === 'rejected');
    expect(failed).toHaveLength(1);
    expect((failed[0] as PromiseRejectedResult).reason).toBeInstanceOf(TeamSourceIntegrityError);
    // …and the one that waited did not inherit the failure: it read the video itself.
    const made = settled.find(one => one.status === 'fulfilled');
    if (made?.status !== 'fulfilled') throw new Error('the waiting run did not finish');
    try {
      expect((await readFile(made.value.file)).equals(source)).toBe(true);
      expect(cloud.state.rangeReads).toBe(2);
    } finally {
      await made.value.cleanup();
    }
  });

  it('never hands the tools a held copy whose bytes changed on disk', async () => {
    const cloud = fakeCloud();
    const cache = new TeamSourceCache({ root: path.join(root, 'tools-cache-tampered') });
    const client = createCachedSpaceTransfer({
      fetchImpl: cloud.fetchImpl,
      temporaryRoot: root,
      sourceCache: cache
    });
    const read = () =>
      client.downloadSource(
        { operationId: OPERATION, transferUrl: SOURCE_URL, grant: grant('process_input') },
        new AbortController().signal
      );
    const first = await read();
    await first.cleanup();
    const held = cache.contentPathFor(await contentIdOf(source), source.length);
    const tampered = Buffer.from(source);
    tampered[7] = (tampered[7]! + 1) % 256;
    await writeFile(held, tampered);
    const reads = cloud.state.rangeReads;
    const second = await read();
    try {
      // The copy failed its own identity: it is dropped and the video is read from R2 again.
      expect(cloud.state.rangeReads).toBeGreaterThan(reads);
      expect((await readFile(second.file)).equals(source)).toBe(true);
      expect(second.sourceChecksum).toBe(md5(source));
    } finally {
      await second.cleanup();
    }
  });
});
