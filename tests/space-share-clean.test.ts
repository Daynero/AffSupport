import { describe, expect, it } from 'vitest';
import {
  applyMediaMetadataPatchesToWindow,
  planIsoBmffMetadataPatches,
  stripMediaMetadata,
  type MediaMetadataPatch
} from '../packages/shared/src/media-metadata.js';
import type { SpaceReadBucket } from '../packages/shared/src/team/space-read.js';
import {
  createSharePlanCache,
  planShare,
  SHARE_MAX_IMAGE_BYTES,
  shareLinkRefusal,
  shareStretches,
  type SharePlanCache
} from '../packages/shared/src/team/space-share-clean.js';
import { handleSpaceShareRead } from '../packages/shared/src/team/space-share-read.js';

/*
 * What a public link gives: the bytes «Download» gives (`stripMediaMetadata`, whose own promises
 * `media-metadata-strip.test.ts` holds), whole or in any part, or no file at all.
 */

const TEAM = '11111111-2222-4333-8444-555555555555';
const KEY = `t/${TEAM}/o/${'ab'.repeat(32)}`;
const URL_OF_FILE = `https://files.example.test/s/${'A'.repeat(43)}`;

const text = (value: string) => new TextEncoder().encode(value);
const concat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
const u32 = (...values: number[]) => {
  const out = new Uint8Array(values.length * 4);
  values.forEach((value, n) => new DataView(out.buffer).setUint32(n * 4, value));
  return out;
};
const EBML = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3]);
const contains = (bytes: Uint8Array, needle: string) =>
  Buffer.from(bytes).includes(Buffer.from(needle, 'latin1'));
/** Bytes with no 0xFF among them, so they can stand for a JPEG scan as well. */
const noise = (length: number) =>
  Uint8Array.from({ length }, (_, n) => (n * 7919 + (n >> 8)) % 251);

const box = (type: string, ...body: Uint8Array[]) => {
  const inside = concat(...body);
  return concat(u32(inside.length + 8), text(type), inside);
};
const track = (handler: string, samples: { offset: number; size: number }[]) =>
  box(
    'trak',
    box('tkhd', u32(0, 0xaaaaaaaa, 0xbbbbbbbb, 1, 0, 0)),
    box(
      'mdia',
      box('mdhd', u32(0, 0xaaaaaaaa, 0xbbbbbbbb, 1000, 1000, 0)),
      box('hdlr', u32(0, 0), text(handler), u32(0, 0, 0), text('Phone Handler\0')),
      box(
        'minf',
        box(
          'stbl',
          box('stsz', u32(0, 0, samples.length, ...samples.map(s => s.size))),
          box('stsc', u32(0, 1, 1, 1, 1)),
          box('stco', u32(0, samples.length, ...samples.map(s => s.offset)))
        )
      )
    )
  );

/** A movie whose GPS track lies in `places` pieces all over the media, as a phone writes it. */
function movie(places: number, mediaBytes: number, moovLast = false): Uint8Array {
  const ftyp = box('ftyp', text('isom'), u32(0), text('isom'));
  const media = noise(mediaBytes);
  const gps = text('GPS+50.4501+030.5234/');
  const build = (mediaStart: number) => {
    const samples = Array.from({ length: places }, (_, n) => ({
      offset: mediaStart + Math.floor(((n + 0.5) * mediaBytes) / places),
      size: gps.length
    }));
    for (const sample of samples) media.set(gps, sample.offset - mediaStart);
    return box(
      'moov',
      box('mvhd', u32(0, 0xaaaaaaaa, 0xbbbbbbbb, 1000, 1000)),
      track('vide', [{ offset: mediaStart, size: 100 }]),
      track('meta', samples),
      box('udta', text('iPhone 15 Pro +50.4501'))
    );
  };
  const moovSize = build(0).length;
  const moov = build(ftyp.length + (moovLast ? 0 : moovSize) + 8);
  const mdat = box('mdat', media);
  return moovLast ? concat(ftyp, mdat, moov) : concat(ftyp, moov, mdat);
}

/** What a phone or a 360 camera leaves after the last box: no box at all. */
const trailer = text('SEFHSEFT iPhone +50.4501+030.5234/ Kyiv');

/** Headers without samples, then a fragment after a fragment, with a private box among them. */
function fragmented(fragments: number): Uint8Array {
  const parts = [
    box('ftyp', text('iso5'), u32(0), text('iso5')),
    box('moov', box('mvhd', u32(0, 0xaaaaaaaa, 0xbbbbbbbb, 1000, 1000)), track('vide', []))
  ];
  const media = box('mdat', noise(70_000));
  for (let n = 0; n < fragments; n += 1) {
    parts.push(box('moof', box('mfhd', u32(0, n + 1))), media);
    if (n === 150) parts.push(box('gpsd', text('iPhone +50.4501')));
  }
  return concat(...parts);
}

function jpeg(scanBytes: number): Uint8Array {
  const segment = (marker: number, body: Uint8Array) =>
    concat(Uint8Array.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), body);
  return concat(
    Uint8Array.from([0xff, 0xd8]),
    segment(0xe1, concat(text('Exif\0\0'), text('MM'), u32(0x2a0000), text('iPhone +50.4501'))),
    segment(0xe0, text('JFIF\0\x01\x02\0\0\x01\0\x01\0\0')),
    segment(0xfe, text('comment from Kyiv')),
    segment(0xdb, noise(65)),
    segment(0xda, noise(10)),
    noise(scanBytes),
    Uint8Array.from([0xff, 0xd9]),
    text('SEFH trailer of a phone')
  );
}

function serve(
  bytes: Uint8Array,
  fileName: string,
  options: { type?: string; plans?: SharePlanCache; get?: SpaceReadBucket['get'] } = {}
) {
  const reads: number[] = [];
  const httpMetadata = { contentType: options.type ?? 'application/octet-stream' };
  const meta = { size: bytes.length, httpEtag: '"e1"', httpMetadata };
  const bucket: SpaceReadBucket = {
    head: async () => meta,
    get:
      options.get ??
      (async (_key, read) => {
        const { offset, length } = read?.range ?? { offset: 0, length: bytes.length };
        reads.push(length);
        const slice = bytes.slice(offset, offset + length);
        // In uneven chunks, as a network brings them.
        let at = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (at >= slice.length) return controller.close();
            controller.enqueue(slice.slice(at, at + 50_021));
            at += 50_021;
          }
        });
        return { ...meta, body };
      })
  };
  const call = (headers: Record<string, string> = {}, method = 'GET') =>
    handleSpaceShareRead(new Request(URL_OF_FILE, { headers, method }), {
      resolve: async () => ({ teamId: TEAM, key: KEY, fileName }),
      bucket,
      ...(options.plans ? { plans: options.plans } : {})
    });
  return { call, reads, bucket };
}
const bodyOf = async (response: Response) => new Uint8Array(await response.arrayBuffer());
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

describe('a public link gives the file without its metadata', () => {
  const cases: [string, Uint8Array, string, string][] = [
    ['a movie, headers first', movie(3, 900_000), 'IMG_1.MOV', 'video/quicktime'],
    ['a movie, headers last', movie(3, 900_000, true), 'a.mp4', 'video/mp4'],
    ['a movie with places all over it', movie(40, 12_000_000), 'b.mp4', 'video/mp4'],
    ['a movie with a trailer', concat(movie(3, 900_000), trailer), 'a.mp4', 'video/mp4'],
    ['a movie in fragments', fragmented(300), 'f.mp4', 'video/mp4'],
    ['a photo', jpeg(300_000), 'photo.jpg', 'image/jpeg'],
    ['a small photo', jpeg(500), 'photo.jpg', 'image/jpeg'],
    ['a photo under a name that says nothing', jpeg(300_000), 'photo', 'application/octet-stream']
  ];
  it.each(cases)('%s: whole and in parts', async (_name, original, fileName, type) => {
    const clean = stripMediaMetadata(original);
    expect(clean).toMatchObject({ supported: true, changed: true });
    expect(contains(original, '+50.4501')).toBe(true);
    const plans = createSharePlanCache();
    const { call } = serve(original, fileName, { type, plans });

    const whole = await call();
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-length')).toBe(String(clean.bytes.length));
    expect(whole.headers.get('etag')).toBe('"e1-clean1"');
    const bytes = await bodyOf(whole);
    expect(same(bytes, clean.bytes)).toBe(true);
    for (const gone of ['+50.4501', 'iPhone', 'Kyiv', 'Phone Handler', 'SEFH'])
      expect(contains(bytes, gone), gone).toBe(false);

    const size = clean.bytes.length;
    const head = await call({}, 'HEAD');
    expect(head.headers.get('content-length')).toBe(String(size));
    const ranges = [0, 1, 30, Math.floor(size / 3), Math.floor(size / 2), size - 1];
    for (const from of ranges)
      for (const to of [from, Math.min(size - 1, from + 70_000), size - 1]) {
        const part = await call({ range: `bytes=${from}-${to}` });
        expect(part.status).toBe(206);
        expect(part.headers.get('content-range')).toBe(`bytes ${from}-${to}/${size}`);
        expect(part.headers.get('content-length')).toBe(String(to - from + 1));
        const got = await bodyOf(part);
        expect(same(got, clean.bytes.subarray(from, to + 1)), `${from}-${to}`).toBe(true);
      }
    expect((await call({ range: `bytes=${size}-` })).status).toBe(416);
  });

  /** Bytes of the answer that go through JavaScript, and its separate changed stretches. */
  const throughScript = (plan: Parameters<typeof shareStretches>[0]) => {
    const changed = shareStretches(plan, 0, plan.size).flatMap(part =>
      'data' in part || part.patches.length === 0 ? [] : [part.length]
    );
    return { bytes: changed.reduce((sum, length) => sum + length, 0), stretches: changed.length };
  };

  it('passes a phone’s video by, not through JavaScript', async () => {
    // A record every 0.4 MB, as an iPhone writes them all over the media.
    const bytes = movie(30, 12_000_000);
    const { call, reads, bucket } = serve(bytes, 'long.mov');
    await bodyOf(await call());
    expect(reads.length).toBeLessThanOrEqual(70);
    const object = { key: KEY, size: bytes.length, fileName: 'long.mov', contentType: '' };
    const plan = await planShare(bucket, object);
    if (plan.kind !== 'patches') throw new Error(plan.kind);
    // The first place is near the headers and is read with them; the other 29 stay apart.
    expect(throughScript(plan).bytes).toBeLessThan(256 * 1024);
    expect(throughScript(plan).stretches).toBe(1);
  });

  it.each([
    // Two records a second: four minutes, then a quarter of an hour, then an hour.
    [480, 0],
    [1_800, 0.9],
    [7_200, 1]
  ])('keeps the reads of one answer to %i records under what a Worker may make', (count, share) => {
    const patches = Array.from({ length: count }, (_, n) => ({
      offset: n * 1_400_000 + 9,
      length: 20
    }));
    const plan = { kind: 'patches' as const, size: count * 1_400_000 + 9, patches };
    const parts = shareStretches(plan, 0, plan.size);
    expect(parts.filter(part => !('data' in part)).length).toBeLessThanOrEqual(500);
    expect(
      parts.reduce((sum, part) => sum + ('data' in part ? part.data.length : part.length), 0)
    ).toBe(plan.size);
    expect(throughScript(plan).bytes / plan.size).toBeLessThanOrEqual(share);
  });

  it('plans a movie in hundreds of fragments within its reads, and refuses thousands', async () => {
    const { call, reads } = serve(fragmented(300), 'f.mp4');
    expect((await call({}, 'HEAD')).status).toBe(200);
    expect(reads.length).toBeLessThanOrEqual(310);
    expect((await serve(fragmented(450), 'f.mp4').call({}, 'HEAD')).status).toBe(415);
  });

  it('plans an object once', async () => {
    const plans = createSharePlanCache();
    const { call, reads } = serve(jpeg(300_000), 'photo.jpg', { plans });
    await bodyOf(await call());
    reads.length = 0;
    await call({}, 'HEAD');
    expect(reads).toEqual([]);
  });

  it('does not join a part to a file begun before under another etag', async () => {
    const { call } = serve(jpeg(1000), 'photo.jpg');
    const range = 'bytes=5-9';
    expect((await call({ range, 'if-range': '"e1"' })).status).toBe(200);
    expect((await call({ range, 'if-range': '"e1-clean1"' })).status).toBe(206);
  });
});

describe('what cannot be cleaned is not given', () => {
  const refused: [string, Uint8Array, string, string][] = [
    ['a WebM', text('\x1aEß£ matroska +50.4501'), 'a.webm', 'video/webm'],
    ['a WebM under another name', text('\x1aEß£ matroska'), 'a', 'video/webm'],
    ['a WebM under a name without a kind', concat(EBML, text('matroska +50.4501')), 'a', ''],
    ['an AVI under a document name', text('RIFF1234AVI LIST +50.4501'), 'a.bin', ''],
    ['a photo cut short', jpeg(500).subarray(0, 400), 'a.jpg', 'image/jpeg'],
    ['a camera original', concat(text('II*\0'), noise(200)), 'a.dng', 'image/x-adobe-dng'],
    ['a TIFF under a document name', concat(text('MM\0*'), noise(200)), 'a.bin', ''],
    ['a movie without headers', movie(1, 500).subarray(0, 60), 'a', '']
  ];
  it.each(refused)('%s', async (_name, bytes, fileName, type) => {
    const { call } = serve(bytes, fileName, { type });
    for (const init of [{}, { range: 'bytes=0-9' }] as Record<string, string>[]) {
      const response = await call({ 'accept-language': 'uk', ...init });
      expect(response.status).toBe(415);
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
      const page = await response.text();
      expect(page).toContain('<h1>Цей файл не відкривається за посиланням</h1>');
      expect(page).not.toContain('50.4501');
    }
    expect((await call({}, 'HEAD')).status).toBe(415);
  });

  it('a movie whose headers would not fit in a Worker', async () => {
    const huge = 40 * 1024 * 1024;
    const start = concat(box('ftyp', text('isom'), u32(0)), u32(huge), text('moov'));
    const file = new Uint8Array(start.length - 8 + huge);
    file.set(start);
    expect((await serve(file, 'a.mp4').call()).status).toBe(415);
  });

  it('a picture larger than a Worker can hold', async () => {
    const file = new Uint8Array(SHARE_MAX_IMAGE_BYTES + 1);
    file.set(jpeg(500));
    expect((await serve(file, 'a.jpg').call()).status).toBe(415);
  });

  it('a storage failure is «later», not «never», and never the original', async () => {
    const { call } = serve(jpeg(500), 'a.jpg', { get: async () => null });
    expect((await call()).status).toBe(503);
  });

  it('a read that breaks half-way breaks the transfer', async () => {
    const file = movie(3, 900_000);
    const whole = serve(file, 'a.mp4');
    const plans = createSharePlanCache();
    await bodyOf(await serve(file, 'a.mp4', { plans }).call());
    let left = 1;
    const broken = serve(file, 'a.mp4', {
      plans,
      get: async (_key, read) => {
        left -= 1;
        if (left < 0) throw new Error('down');
        const { offset, length } = read!.range!;
        return {
          size: file.length,
          httpEtag: '"e1"',
          body: new Response(file.slice(offset, offset + length)).body!
        };
      }
    });
    await expect(broken.call().then(bodyOf)).rejects.toThrow();
    expect((await whole.call()).status).toBe(200);
  });
});

describe('a document is given as it is', () => {
  it.each([
    ['a text that begins like a box', text('The wide world of +50.4501'), 'a.txt', 'text/plain'],
    ['an icon', noise(300), 'a.ico', 'image/x-icon'],
    ['a layered original', concat(text('8BPS'), noise(300)), 'a.psd', 'image/vnd.adobe.photoshop'],
    ['an archive', concat(text('PK'), noise(300)), 'a.zip', 'application/zip'],
    ['a sound in Matroska', concat(EBML, noise(300)), 'a.mka', 'audio/x-matroska'],
    ['nothing', new Uint8Array(0), 'a.txt', 'text/plain']
  ])('%s', async (_name, bytes, fileName, type) => {
    const response = await serve(bytes, fileName, { type }).call();
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('"e1"');
    expect(same(await bodyOf(response), bytes)).toBe(true);
  });
});

it('says before the press which files have no link', () => {
  expect(shareLinkRefusal('a.webm', 1)).toBe('format');
  expect(shareLinkRefusal('a.DNG', null)).toBe('format');
  expect(shareLinkRefusal('a.jpg', SHARE_MAX_IMAGE_BYTES + 1)).toBe('size');
  expect(shareLinkRefusal('a.jpg', null)).toBeNull();
  expect(shareLinkRefusal('a.heic', SHARE_MAX_IMAGE_BYTES + 1)).toBeNull();
  expect(shareLinkRefusal('a.mp4', 5e9)).toBeNull();
  expect(shareLinkRefusal('a.pdf', 5e9)).toBeNull();
});

it('forgets old plans instead of growing', () => {
  const plans = createSharePlanCache(1000, 2);
  const refused = { kind: 'refused' } as const;
  plans.set('a', refused);
  plans.set('b', refused);
  expect(plans.get('a')).toBe(refused);
  plans.set('c', refused);
  expect(plans.get('b')).toBeUndefined();
  expect(plans.get('a')).toBe(refused);
  plans.set('big', { kind: 'pieces', size: 2000, pieces: [{ data: new Uint8Array(2000) }] });
  expect(plans.get('big')).toBeUndefined();
});

it('reads only what a range needs', () => {
  const plan = { kind: 'patches', size: 1e9, patches: [{ offset: 10, length: 5 }] } as const;
  expect(shareStretches({ ...plan, patches: [...plan.patches] }, 5e8, 100)).toEqual([
    { from: 5e8, length: 100, patches: [] }
  ]);
});

it('gives overlapping changes as the whole file gets them', () => {
  const original = noise(3_000_000);
  let seed = 7;
  const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
  for (let round = 0; round < 60; round += 1) {
    const patches: MediaMetadataPatch[] = Array.from({ length: 1 + next(30) }, () => {
      const offset = next(original.length - 200_000);
      const length = 1 + next(next(2) ? 200 : 200_000);
      if (next(3)) return { offset, length };
      const data = new Uint8Array(Math.min(length, 60)).fill(1 + next(250));
      return { offset, length: data.length, data };
    });
    const whole = applyMediaMetadataPatchesToWindow(original, 0, patches);
    const from = round % 2 ? next(original.length - 1) : 0;
    const parts = shareStretches(
      { kind: 'patches', size: original.length, patches },
      from,
      original.length - from
    ).map(part =>
      'data' in part
        ? part.data
        : applyMediaMetadataPatchesToWindow(
            original.subarray(part.from, part.from + part.length),
            part.from,
            part.patches
          )
    );
    expect(same(concat(...parts), whole.subarray(from)), `round ${round}`).toBe(true);
  }
});

describe('tables that name the media', () => {
  const ftyp = box('ftyp', text('isom'), u32(0), text('isom'));
  const place = box('uuid', text('+50.4501+030.5234/ iPhone'));
  /** `ftyp`, whatever stands before the headers, the headers, 100 bytes of media, then the tail. */
  const file = (
    tracks: (media: number) => Uint8Array[],
    { before = new Uint8Array(), stated = 108, after = place } = {}
  ) => {
    const build = (media: number) => box('moov', ...tracks(media));
    const media = ftyp.length + before.length + build(0).length + 8;
    const mdat = concat(u32(stated), text('mdat'), noise(100));
    return { bytes: concat(ftyp, before, build(media), mdat, after), media };
  };
  const cleaned = (bytes: Uint8Array) => {
    const result = stripMediaMetadata(bytes);
    expect(result.supported).toBe(true);
    return result.bytes;
  };
  const uniform = (samples: number, offset: number) =>
    box(
      'trak',
      box(
        'mdia',
        box('hdlr', u32(0, 0), text('soun'), u32(0, 0, 0)),
        box(
          'minf',
          box(
            'stbl',
            box('stsz', u32(0, 4, samples)),
            box('stsc', u32(0, 1, 1, samples, 1)),
            box('stco', u32(0, 1, offset))
          )
        )
      )
    );

  it('an hour of uncompressed sound costs no more than a second of it', () => {
    // 172 million samples: one object for each would end the process.
    const { bytes } = file(media => [uniform(172_800_000, media)]);
    const size = 172_800_000 * 4 + bytes.length;
    const plan = planIsoBmffMetadataPatches({
      size,
      read: (offset, length) => {
        const out = new Uint8Array(Math.min(length, size - offset));
        out.set(bytes.subarray(offset, offset + out.length));
        return out;
      }
    });
    expect(plan.supported).toBe(true);
  });

  it('a damaged count is no more than its box holds', () => {
    const { bytes } = file(media => [track('vide', [{ offset: media, size: 100 }])]);
    for (const [name, at] of [
      ['stsz', 12],
      ['stco', 8],
      ['stsc', 8]
    ] as const)
      new DataView(bytes.buffer).setUint32(Buffer.from(bytes).indexOf(name) + at, 0x7fffffff);
    expect(contains(cleaned(bytes), '+50.4501')).toBe(false);
  });

  it('a wrong address does not keep a place that stands before the media', () => {
    const { bytes } = file(
      media => [
        track('vide', [
          { offset: 0, size: 100 },
          { offset: media, size: 100 }
        ])
      ],
      { before: place }
    );
    expect(contains(cleaned(bytes), '+50.4501')).toBe(false);
  });

  it('a picture that looks like an empty box under a header that lies stays whole', () => {
    const { bytes, media } = file(at => [track('vide', [{ offset: at, size: 100 }])], {
      stated: 8,
      after: new Uint8Array()
    });
    bytes.set(concat(u32(8), text('abcd')), media);
    expect(same(cleaned(bytes).subarray(media), bytes.subarray(media))).toBe(true);
  });

  it('an animated picture keeps the box its still one is described in', () => {
    const hdlr = box('hdlr', u32(0, 0), text('pict'), u32(0, 0, 0));
    const none = [box('iinf', new Uint8Array(6)), box('iloc', new Uint8Array(8))];
    const still = box('meta', u32(0), hdlr, ...none);
    const { bytes } = file(at => [track('pict', [{ offset: at, size: 100 }])], { before: still });
    bytes.set(text('avis'), 8);
    const at = ftyp.length;
    const out = cleaned(bytes).subarray(at, at + still.length);
    expect(same(out, still)).toBe(true);

    const tags = file(media => [track('vide', [{ offset: media, size: 100 }])], {
      after: box('meta', u32(0), hdlr, box('ilst', text('+50.4501')))
    });
    tags.bytes.set(text('hevc'), 8);
    expect(contains(cleaned(tags.bytes), '+50.4501')).toBe(false);
  });

  it.each(['pict', 'auxv'])('the frames of an animated picture stay (%s)', handler => {
    const { bytes, media } = file(at => [track(handler, [{ offset: at, size: 100 }])]);
    // In a movie such a track is nobody's frames.
    expect(contains(cleaned(bytes), 'trak')).toBe(false);
    bytes.set(text('avis'), 8);
    const out = cleaned(bytes);
    expect(contains(out, 'trak')).toBe(true);
    expect(same(out.subarray(media, media + 100), bytes.subarray(media, media + 100))).toBe(true);
    expect(contains(out, '+50.4501')).toBe(false);
  });
});
