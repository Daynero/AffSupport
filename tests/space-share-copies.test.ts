import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { stripMediaMetadata } from '../packages/shared/src/media-metadata.js';
import { TeamFunctionError } from '../supabase/functions/_shared/errors.ts';
import {
  runShareCopies,
  SHARE_CHANGED_PARTS_PER_CALL,
  SHARE_PART_BYTES,
  type ShareCopyBucket
} from '../supabase/functions/space-storage-sweeper/share.ts';
import { handleSpaceStorageSweeperRequest } from '../supabase/functions/space-storage-sweeper/sweeper.ts';
import { jpeg, movie, noise, same } from './support/share-media';

/*
 * Making the clean copy of a public link's file, against a bucket that behaves like R2 and a queue
 * that behaves like 20270314100000 (whose own rules `space-share-copies-sql.test.ts` holds).
 */

const TEAM = '11111111-2222-4333-8444-555555555555';
const CONTENT = 'ab'.repeat(32);
const KEY = `t/${TEAM}/o/${CONTENT}`;
const CLEAN = `t/${TEAM}/d/${CONTENT}/9001/clean`;
const md5 = (bytes: Uint8Array) => createHash('md5').update(bytes).digest('hex');
const gone = () => new TeamFunctionError('NOT_FOUND');

function world(original: Uint8Array) {
  const objects = new Map([[KEY, original]]);
  const uploads = new Map<string, Map<number, Uint8Array>>();
  const calls: string[] = [];
  /** Runs before a call; throws to break it, or changes the world meanwhile. */
  let before: (call: string) => void = () => undefined;
  const enter = (call: string) => {
    calls.push(call);
    before(call);
  };
  const upload = (id: string) => {
    const parts = uploads.get(id);
    if (!parts) throw gone();
    return parts;
  };
  const range = (key: string, start: number, end: number) => {
    const object = objects.get(key);
    if (!object || end >= object.length) throw gone();
    return object.slice(start, end + 1);
  };
  const space: ShareCopyBucket = {
    async rangeGet(key, start, end) {
      enter('read');
      if (end - start + 1 > 16 * 1024 * 1024) throw new TeamFunctionError('INVALID_INPUT');
      return range(key, start, end);
    },
    async head(key) {
      const object = objects.get(key);
      return object ? { bytes: object.length, etag: 'e', contentType: null } : null;
    },
    async put(key, bytes) {
      enter('put');
      objects.set(key, bytes.slice());
      return { etag: md5(bytes) };
    },
    async createMultipart() {
      enter('create');
      const id = randomUUID();
      uploads.set(id, new Map());
      return id;
    },
    async copyPart(_key, id, part, source) {
      enter('copyPart');
      if (!objects.has(source.key)) return null;
      const bytes = range(source.key, source.offset, source.offset + source.bytes - 1);
      upload(id).set(part, bytes);
      return { etag: md5(bytes) };
    },
    async putPart(_key, id, part, bytes) {
      enter('putPart');
      upload(id).set(part, bytes.slice());
      return { etag: md5(bytes) };
    },
    async listParts(_key, id) {
      return [...upload(id)]
        .sort(([a], [b]) => a - b)
        .map(([partNumber, bytes]) => ({ partNumber, etag: md5(bytes), bytes: bytes.length }));
    },
    async completeMultipart(key, id, parts) {
      const held = upload(id);
      const all = parts.map(part => held.get(part.partNumber)!);
      if (all.slice(0, -1).some(bytes => bytes.length !== all[0]!.length))
        throw new TeamFunctionError('INVALID_INPUT');
      objects.set(key, new Uint8Array(Buffer.concat(all)));
      uploads.delete(id);
      enter('complete');
      return { etag: 'e' };
    },
    async abortMultipart(_key, id) {
      calls.push('abort');
      uploads.delete(id);
    }
  };

  const file = { state: 'queued', claim: '', upload: null as string | null, tries: 0 };
  const done: { verdict: string; bytes: number | null }[] = [];
  const errors: string[] = [];
  const rpc = async (name: string, p: Record<string, unknown>) => {
    if (name === 'service_claim_space_share_file') {
      if (file.state !== 'queued' || file.claim) return null;
      file.claim = randomUUID();
      return {
        objectId: '22222222-2222-4222-8222-222222222222',
        claimId: file.claim,
        key: KEY,
        bytes: String(original.length),
        contentType: 'video/mp4',
        uploadId: file.upload
      };
    }
    if (file.state !== 'queued' || p.p_claim !== file.claim) return false;
    if (name === 'service_space_share_file_progress') {
      file.upload = p.p_upload as string;
      // The next call has it at once; here the test starts that call.
      if (p.p_more) file.claim = 'later';
      return true;
    }
    if (p.p_error !== null) {
      errors.push(p.p_error as string);
      file.claim = 'later';
      return true;
    }
    done.push({ verdict: p.p_verdict as string, bytes: p.p_bytes as number | null });
    file.state = 'ready';
    return true;
  };
  return {
    objects,
    uploads,
    calls,
    done,
    errors,
    file,
    breakAt(check: (call: string) => void) {
      before = check;
    },
    run(options: { budgetMs?: number; now?: () => number } = {}) {
      if (file.claim === 'later') file.claim = '';
      return runShareCopies({ rpc, space, ...options }, new AbortController().signal);
    }
  };
}
/** Breaks the n-th such call, once. */
const once = (call: string, n: number, what: () => void) => {
  let left = n;
  return (made: string) => {
    if (made === call && --left === 0) what();
  };
};
const down = () => {
  throw new TeamFunctionError('STORAGE_UNAVAILABLE');
};
const isClean = (w: ReturnType<typeof world>, original: Uint8Array) =>
  same(w.objects.get(CLEAN)!, stripMediaMetadata(original).bytes);

/** 25 MB, three parts: metadata in the first two. */
const long = movie(1, 25_000_000);
/** 30 parts, each with a place in it, as an iPhone writes them. */
const everywhere = movie(120, 30 * SHARE_PART_BYTES - 100_000);

describe('the clean copy', () => {
  it('of a photo and of a short video is one object written once', async () => {
    for (const original of [jpeg(300_000), movie(3, 900_000)]) {
      const w = world(original);
      expect(await w.run()).toMatchObject({ ready: 1, copied: 1, failed: 0 });
      expect(isClean(w, original)).toBe(true);
      expect(w.done).toEqual([{ verdict: 'copy', bytes: w.objects.get(CLEAN)!.length }]);
      expect(w.calls.filter(call => call !== 'read')).toEqual(['put']);
      expect(same(w.objects.get(KEY)!, original)).toBe(true);
    }
  });

  it('is not made of a file with nothing to remove', async () => {
    for (const original of [
      stripMediaMetadata(long).bytes,
      stripMediaMetadata(jpeg(9_000)).bytes
    ]) {
      const w = world(original);
      expect(await w.run()).toMatchObject({ ready: 1, copied: 0 });
      expect(w.done).toEqual([{ verdict: 'as_is', bytes: null }]);
      expect(w.objects.has(CLEAN)).toBe(false);
      expect(w.calls.every(call => call === 'read')).toBe(true);
    }
  });

  it('of a long video is copied by R2 itself but for the changed parts', async () => {
    const w = world(long);
    await w.run();
    expect(isClean(w, long)).toBe(true);
    expect(w.calls.filter(call => call === 'putPart')).toHaveLength(2);
    expect(w.calls.filter(call => call === 'copyPart')).toHaveLength(1);
  });

  it('goes on in the next call where a call may do no more', async () => {
    const w = world(everywhere);
    expect(await w.run()).toMatchObject({ continued: 1, ready: 0, failed: 0 });
    expect(w.calls.filter(call => call === 'putPart')).toHaveLength(SHARE_CHANGED_PARTS_PER_CALL);
    expect(w.objects.has(CLEAN)).toBe(false);
    expect(await w.run()).toMatchObject({ ready: 1 });
    expect(w.calls.filter(call => call === 'create')).toHaveLength(1);
    expect(isClean(w, everywhere)).toBe(true);
  });
});

describe('a copy that is broken off', () => {
  it('goes on after a failure with the parts it has', async () => {
    const w = world(everywhere);
    w.breakAt(once('putPart', 10, down));
    expect(await w.run()).toMatchObject({ failed: 1, ready: 0 });
    expect(w.errors).toEqual(['STORAGE_UNAVAILABLE']);
    const held = [...w.uploads.values()][0]!.size;
    expect(held).toBeGreaterThan(0);
    w.calls.length = 0;
    await w.run();
    await w.run();
    expect(w.calls.filter(call => call === 'putPart')).toHaveLength(30 - held);
    expect(isClean(w, everywhere)).toBe(true);
  });

  it('is found whole when only the answer to its last step was lost', async () => {
    const w = world(long);
    w.breakAt(once('complete', 1, down));
    expect(await w.run()).toMatchObject({ failed: 1 });
    w.calls.length = 0;
    expect(await w.run()).toMatchObject({ ready: 1 });
    expect(w.calls.every(call => call === 'read')).toBe(true);
    expect(isClean(w, long)).toBe(true);
  });

  it('begins anew when the bucket dropped the unfinished upload', async () => {
    const w = world(long);
    w.breakAt(once('putPart', 1, down));
    await w.run();
    w.uploads.clear();
    expect(await w.run()).toMatchObject({ ready: 1 });
    expect(isClean(w, long)).toBe(true);
  });

  it('leaves nothing behind when the original is deleted meanwhile', async () => {
    for (const call of ['read', 'create', 'copyPart']) {
      const w = world(long);
      w.breakAt(once(call, 1, () => void w.objects.delete(KEY)));
      expect(await w.run()).toMatchObject({ failed: 1, ready: 0 });
      expect(w.errors).toEqual(['NOT_FOUND']);
      expect(w.uploads.size).toBe(0);
      expect(w.objects.size).toBe(0);
    }
  });

  it('is dropped when the link is closed meanwhile', async () => {
    const early = world(long);
    early.breakAt(once('create', 1, () => void (early.file.state = 'gone')));
    expect(await early.run()).toMatchObject({ dropped: 1, failed: 0 });
    expect(early.uploads.size).toBe(0);
    const half = world(everywhere);
    half.breakAt(once('putPart', 20, () => void (half.file.state = 'gone')));
    expect(await half.run()).toMatchObject({ dropped: 1, failed: 0 });
    expect(half.uploads.size).toBe(0);
    expect(half.done).toEqual([]);
  });

  it('makes some parts even when looking through the file took all the time', async () => {
    const w = world(everywhere);
    // As in a film of many fragments: hundreds of headers, one after another.
    let clock = 0;
    w.breakAt(call => void (call === 'read' && (clock += 30_000)));
    for (const parts of [3, 6]) {
      expect(await w.run({ now: () => clock })).toMatchObject({ continued: 1, failed: 0 });
      expect([...w.uploads.values()][0]!.size).toBe(parts);
    }
    expect(w.errors).toEqual([]);
  });

  it('starts no file when its time is over', async () => {
    const w = world(long);
    expect(await w.run({ budgetMs: 0 })).toMatchObject({ ready: 0, failed: 0 });
    expect(w.calls).toEqual([]);
  });
});

it('has a route of its own behind the scheduler’s secret', async () => {
  const run = async () => {
    throw new Error('not this one');
  };
  const share = async () => ({ ready: 1, copied: 0, continued: 0, dropped: 0, failed: 0 });
  const ask = (authorize: () => Promise<void>) =>
    handleSpaceStorageSweeperRequest(
      new Request('https://f.test', { method: 'POST', body: '{"route":"share"}' }),
      { authorize, run, share }
    );
  expect(await (await ask(async () => undefined)).json()).toMatchObject({ value: { ready: 1 } });
  expect((await ask(() => Promise.reject(new TeamFunctionError('AUTH_REQUIRED')))).status).toBe(
    401
  );
});

it('says nothing of a text file but that it is unknown', async () => {
  const w = world(noise(500));
  await w.run();
  expect(w.done).toEqual([{ verdict: 'unknown', bytes: null }]);
});
