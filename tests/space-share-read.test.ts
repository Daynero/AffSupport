import { describe, expect, it } from 'vitest';
import type { SpaceReadBucket } from '../packages/shared/src/team/space-read.js';
import {
  createCachedShareResolver,
  handleSpaceShareRead,
  parseSpaceShareRows,
  SPACE_SHARE_CACHE_MS,
  type SpaceShareFile,
  type SpaceShareTarget
} from '../packages/shared/src/team/space-share-read.js';

const HOST = 'https://files.example.test';
const TEAM = '11111111-2222-4333-8444-555555555555';
const OTHER = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const KEY = `t/${TEAM}/o/${'ab'.repeat(32)}`;
const OTHER_KEY = `t/${OTHER}/o/${'cd'.repeat(32)}`;
const STAGING = `t/${TEAM}/u/0f0f0f0f-1e1e-4d2d-a3c3-4b4b4b4b4b4b`;
const TOKEN = 'A'.repeat(43);
/** A one-pixel GIF with nothing to remove, padded to 100 bytes by its own colour table. */
const BYTES = Uint8Array.from([
  ...new TextEncoder().encode('GIF89a'),
  ...[1, 0, 1, 0, 0x83, 0, 0],
  ...Array.from({ length: 48 }, (_, n) => n),
  ...[0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 22],
  ...Array.from({ length: 22 }, (_, n) => n),
  ...[2, 0x4c, 0x01, 0, 0x3b]
]);

const ready = (patch: Partial<SpaceShareFile> = {}): SpaceShareFile => ({
  state: 'ready',
  teamId: TEAM,
  key: KEY,
  size: 100,
  verdict: 'as_is',
  fileName: 'Відео "1".gif',
  contentType: null,
  ...patch
});

function setup(target: SpaceShareTarget | null = ready(), storedType = 'image/gif') {
  const reads: string[] = [];
  const bucket: SpaceReadBucket = {
    async head(key) {
      reads.push(`head ${key}`);
      return key === KEY
        ? { size: BYTES.length, httpEtag: '"e1"', httpMetadata: { contentType: storedType } }
        : null;
    },
    async get(key, options) {
      reads.push(`get ${key}`);
      if (key !== KEY) return null;
      const range = options?.range;
      const slice = range ? BYTES.slice(range.offset, range.offset + range.length) : BYTES;
      return {
        size: BYTES.length,
        httpEtag: '"e1"',
        httpMetadata: { contentType: storedType },
        body: new Response(slice).body!
      };
    }
  };
  const resolve = async (token: string) => (token === TOKEN ? target : null);
  const call = (path: string, init?: RequestInit) =>
    handleSpaceShareRead(new Request(`${HOST}${path}`, init), { resolve, bucket });
  return { call, reads, bucket };
}

describe('handleSpaceShareRead', () => {
  it('answers 404 for a malformed token without resolving it', async () => {
    const { call, reads } = setup();
    for (const path of [
      '/s/short',
      `/s/${TOKEN}x`,
      `/s/${'!'.repeat(43)}`,
      '/s/',
      `/s/${TOKEN}/x`
    ]) {
      expect((await call(path)).status).toBe(404);
    }
    expect(reads).toEqual([]);
  });

  it('never renders a non-media file: it downloads, sandboxed', async () => {
    for (const type of ['text/html', 'image/svg+xml', 'application/pdf']) {
      const { call } = setup(ready({ fileName: 'page.html' }), type);
      const response = await call(`/s/${TOKEN}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toMatch(/^attachment;/u);
      expect(response.headers.get('content-security-policy')).toContain('sandbox');
    }
  });

  it('answers 404 for an unknown token', async () => {
    const { call } = setup();
    expect((await call(`/s/${'B'.repeat(43)}`)).status).toBe(404);
  });

  it('says in words that the file is gone, in the reader’s language, and never in JSON', async () => {
    const { call } = setup(null);
    const cases: Array<[string | null, string, string]> = [
      [null, 'uk', 'Файл більше не доступний'],
      ['uk-UA,uk;q=0.9,en;q=0.8', 'uk', 'Файл більше не доступний'],
      ['en-US,ru;q=0.5', 'uk', 'Файл більше не доступний'],
      ['en-US,en;q=0.9', 'en', 'This file is no longer available']
    ];
    for (const [accepted, language, title] of cases) {
      const response = await call(
        `/s/${TOKEN}`,
        accepted === null ? undefined : { headers: { 'accept-language': accepted } }
      );
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(response.headers.get('content-language')).toBe(language);
      expect(response.headers.get('vary')).toBe('accept-language');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
      const page = await response.text();
      expect(page).toContain(`<h1>${title}</h1>`);
      expect(page).not.toContain('NOT_FOUND');
      expect(page).not.toContain(TOKEN);
    }
    const head = await call(`/s/${TOKEN}`, { method: 'HEAD' });
    expect(head.status).toBe(404);
    expect(await head.text()).toBe('');
  });

  it('serves the file inline with the right type, no immutable caching', async () => {
    const { call } = setup();
    const response = await call(`/s/${TOKEN}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/gif');
    expect(response.headers.get('content-disposition')).toBe('inline');
    // Opened as a page of its own: a sandboxed (opaque) origin would block the page's own video.
    expect(response.headers.get('content-security-policy')).not.toContain('sandbox');
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).not.toContain('immutable');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
  });

  it('answers a Range with 206 and the slice', async () => {
    const { call } = setup();
    const response = await call(`/s/${TOKEN}`, { headers: { range: 'bytes=10-19' } });
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 10-19/100');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES.slice(10, 20));
    expect((await call(`/s/${TOKEN}`, { headers: { range: 'bytes=500-' } })).status).toBe(416);
  });

  it('is one read of one object, whatever is asked', async () => {
    const { call, reads } = setup();
    for (const init of [{}, { headers: { range: 'bytes=10-19' } }, { method: 'HEAD' }]) {
      reads.length = 0;
      expect((await call(`/s/${TOKEN}`, init)).ok).toBe(true);
      expect(reads).toHaveLength(1);
    }
  });

  it('joins a part only to the same object', async () => {
    const { call } = setup();
    const range = 'bytes=5-9';
    const part = (ifRange: string) =>
      call(`/s/${TOKEN}`, { headers: { range, 'if-range': ifRange } });
    expect((await part('"other"')).status).toBe(200);
    expect((await part('"e1"')).status).toBe(206);
  });

  it('says that a file is being prepared, comes back by itself, and reads nothing', async () => {
    const { call, reads } = setup({ state: 'preparing' });
    const response = await call(`/s/${TOKEN}`);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('5');
    const page = await response.text();
    expect(page).toContain('<h1>Готуємо файл</h1>');
    expect(page).toContain('<meta http-equiv="refresh" content="5">');
    expect((await call(`/s/${TOKEN}`, { method: 'HEAD' })).status).toBe(503);
    const later = await setup({ state: 'later' }).call(`/s/${TOKEN}`);
    expect(later.status).toBe(503);
    expect(await later.text()).not.toContain('refresh');
    expect(reads).toEqual([]);
  });

  it('never gives a file that cannot be cleaned', async () => {
    const { call, reads } = setup(ready({ verdict: 'refused' }));
    for (const init of [{}, { headers: { range: 'bytes=0-9' } }, { method: 'HEAD' }]) {
      const response = await call(`/s/${TOKEN}`, init);
      expect(response.status).toBe(415);
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    }
    expect(reads).toEqual([]);
  });

  it('gives nothing when the stored object is not the one the database knows', async () => {
    expect((await setup(ready({ size: 99 })).call(`/s/${TOKEN}`)).status).toBe(503);
  });

  it('downloads under the file name with ?dl=1, and HEAD has no body', async () => {
    const { call } = setup();
    const response = await call(`/s/${TOKEN}?dl=1`);
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="/u);
    expect(response.headers.get('content-disposition')).toContain("filename*=UTF-8''");
    expect(response.headers.get('content-disposition')).not.toContain('"1"');
    const head = await call(`/s/${TOKEN}`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('100');
    expect(await head.text()).toBe('');
    expect((await call(`/s/${TOKEN}`, { method: 'POST' })).status).toBe(405);
  });

  it('never reads a key outside the team of the link, nor a staging key', async () => {
    for (const key of [OTHER_KEY, STAGING, `${KEY}/../x`, 'anything']) {
      const { call, reads } = setup(ready({ key, fileName: 'a.mp4' }));
      expect((await call(`/s/${TOKEN}`)).status).toBe(404);
      expect(reads).toEqual([]);
    }
  });

  it('answers 503 when the lookup fails', async () => {
    const response = await handleSpaceShareRead(new Request(`${HOST}/s/${TOKEN}`), {
      resolve: async () => {
        throw new Error('down');
      },
      bucket: setup().bucket
    });
    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await response.text()).toContain('<h1>Файл зараз не відкривається</h1>');
  });

  it('honours a path prefix (the beta route)', async () => {
    const response = await handleSpaceShareRead(
      new Request(`${HOST}/functions/v1/space-storage/files/s/${TOKEN}`),
      {
        pathPrefix: '/functions/v1/space-storage/files',
        resolve: async () => ready({ size: 1, fileName: 'a.txt' }),
        bucket: {
          head: async () => ({ size: 1, httpEtag: '"e"' }),
          get: async () => ({ size: 1, httpEtag: '"e"', body: new Response('x').body! })
        }
      }
    );
    expect(response.status).toBe(200);
  });
});

describe('share resolver helpers', () => {
  it('parses one row strictly and treats an empty set as no link', () => {
    expect(parseSpaceShareRows('[]')).toBeNull();
    expect(
      parseSpaceShareRows(
        JSON.stringify([
          {
            team_id: TEAM,
            state: 'ready',
            verdict: 'copy',
            r2_key: KEY,
            file_name: 'a',
            content_type: 'video/mp4',
            byte_size: 5
          }
        ])
      )
    ).toEqual(ready({ verdict: 'copy', size: 5, fileName: 'a', contentType: 'video/mp4' }));
    expect(parseSpaceShareRows('[{"state":"preparing","r2_key":null}]')).toEqual({
      state: 'preparing'
    });
    // The former answer, which does not say that the file was checked.
    expect(() =>
      parseSpaceShareRows(JSON.stringify([{ team_id: TEAM, r2_key: KEY, file_name: 'a' }]))
    ).toThrow();
    expect(() => parseSpaceShareRows('{}')).toThrow();
    expect(() => parseSpaceShareRows('[{"team_id":1}]')).toThrow();
  });

  it('asks again at once about a file that was not ready', async () => {
    const answers: SpaceShareTarget[] = [{ state: 'preparing' }, ready()];
    const resolve = createCachedShareResolver({
      load: async () => answers.shift()!,
      nowMs: () => 0,
      ttlMs: SPACE_SHARE_CACHE_MS
    });
    expect((await resolve(TOKEN))?.state).toBe('preparing');
    expect((await resolve(TOKEN))?.state).toBe('ready');
    expect((await resolve(TOKEN))?.state).toBe('ready');
  });

  it('caches a lookup for the ttl only', async () => {
    let now = 0;
    let loads = 0;
    const resolve = createCachedShareResolver({
      load: async () => {
        loads += 1;
        return null;
      },
      nowMs: () => now,
      ttlMs: SPACE_SHARE_CACHE_MS
    });
    await resolve(TOKEN);
    await resolve(TOKEN);
    expect(loads).toBe(1);
    // A person closed the link and sends word of it: the old address has to be dead by then.
    expect(SPACE_SHARE_CACHE_MS).toBeLessThanOrEqual(5_000);
    now = SPACE_SHARE_CACHE_MS + 1;
    await resolve(TOKEN);
    expect(loads).toBe(2);
  });
});
