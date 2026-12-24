import { describe, expect, it } from 'vitest';
import {
  applyMediaMetadataPatchesToWindow,
  planIsoBmffMetadataPatches,
  stripMediaMetadata
} from '../packages/shared/src/media-metadata.js';
import {
  isShareRefused,
  planShare,
  type SharePlan
} from '../packages/shared/src/team/space-share-clean.js';
import {
  SHARE_MAX_IMAGE_BYTES,
  shareLinkRefusal
} from '../packages/shared/src/team/space-share-refusal.js';
import {
  box,
  concat,
  contains,
  EBML,
  fragmented,
  jpeg,
  movie,
  noise,
  same,
  text,
  track,
  trailer,
  u32
} from './support/share-media';

/*
 * What a public link gives: the bytes «Download» gives (`stripMediaMetadata`, whose own promises
 * `media-metadata-strip.test.ts` holds), or no file at all. Making the copy and giving it are
 * `space-share-copies.test.ts` and `space-share-read.test.ts`.
 */

const plan = (bytes: Uint8Array, reads: number[] = []) =>
  planShare(async (offset, length) => {
    reads.push(length);
    return bytes.slice(offset, offset + length);
  }, bytes.length);
const applied = (bytes: Uint8Array, made: SharePlan) => {
  if (made.verdict !== 'copy') throw new Error(made.verdict);
  return 'bytes' in made ? made.bytes : applyMediaMetadataPatchesToWindow(bytes, 0, made.patches);
};

describe('a file with metadata gets a clean copy, and only such a file', () => {
  const cases: [string, Uint8Array][] = [
    ['a movie, headers first', movie(3, 900_000)],
    ['a movie, headers last', movie(3, 900_000, true)],
    ['a movie with places all over it', movie(40, 12_000_000)],
    ['a movie with a trailer', concat(movie(3, 900_000), trailer)],
    ['a movie in fragments', fragmented(300)],
    ['a photo', jpeg(300_000)],
    ['a small photo', jpeg(500)]
  ];
  it.each(cases)('%s', async (_name, original) => {
    expect(contains(original, '+50.4501')).toBe(true);
    const clean = applied(original, await plan(original));
    expect(same(clean, stripMediaMetadata(original).bytes)).toBe(true);
    for (const gone of ['+50.4501', 'iPhone', 'Kyiv', 'Phone Handler', 'SEFH'])
      expect(contains(clean, gone), gone).toBe(false);
    // The same file cleaned before («Download», Soty's own output) is given as it is.
    expect(await plan(clean)).toEqual({ verdict: 'as_is' });
  });

  it('reads a small movie in fragments in wide stretches, not one read a fragment', async () => {
    // 160 ms a read on the beta: one per fragment did not fit into the 62 s of a call.
    for (const fragments of [300, 450]) {
      const reads: number[] = [];
      const original = fragmented(fragments);
      const clean = applied(original, await plan(original, reads));
      expect(same(clean, stripMediaMetadata(original).bytes)).toBe(true);
      expect(reads.length).toBeLessThanOrEqual(45);
      expect(reads.reduce((sum, length) => sum + length, 0)).toBeLessThan(33 * 1024 * 1024);
    }
  });

  it('plans a larger movie in fragments within its reads, and refuses thousands', async () => {
    const reads: number[] = [];
    expect((await plan(fragmented(300, 120_000), reads)).verdict).toBe('copy');
    expect(reads.length).toBeLessThanOrEqual(320);
    expect(Math.max(...reads)).toBeLessThan(300 * 1024);
    expect(await plan(fragmented(500))).toEqual({ verdict: 'refused' });
  });

  it('lets a failed read fail: no verdict comes out of it', async () => {
    const down = () => Promise.reject(new Error('down'));
    await expect(planShare(down, 10)).rejects.toThrow('down');
  });
});

describe('what cannot be cleaned is not given', () => {
  const refused: [string, Uint8Array, string, string][] = [
    ['a WebM', concat(EBML, text('matroska +50.4501')), 'a.webm', 'video/webm'],
    ['a video by its type alone', text('\x1aEß£ matroska'), 'a', 'video/webm'],
    ['a WebM under a name without a kind', concat(EBML, text('matroska +50.4501')), 'a', ''],
    ['an AVI under a document name', text('RIFF1234AVI LIST +50.4501'), 'a.bin', ''],
    ['a photo cut short', jpeg(500).subarray(0, 400), 'a.jpg', 'image/jpeg'],
    ['a camera original', concat(text('II*\0'), noise(200)), 'a.dng', 'image/x-adobe-dng'],
    ['a TIFF under a document name', concat(text('MM\0*'), noise(200)), 'a.bin', ''],
    ['a movie without headers', movie(1, 500).subarray(0, 60), 'a', '']
  ];
  it.each(refused)('%s', async (_name, bytes, fileName, type) => {
    expect(isShareRefused((await plan(bytes)).verdict, fileName, type)).toBe(true);
  });

  it('a movie whose headers are too large to look at', async () => {
    const huge = 40 * 1024 * 1024;
    const start = concat(box('ftyp', text('isom'), u32(0)), u32(huge), text('moov'));
    const file = new Uint8Array(start.length - 8 + huge);
    file.set(start);
    expect(await plan(file)).toEqual({ verdict: 'refused' });
  });

  it('a picture too large to hold', async () => {
    const file = new Uint8Array(SHARE_MAX_IMAGE_BYTES + 1);
    file.set(jpeg(500));
    expect(await plan(file)).toEqual({ verdict: 'refused' });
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
    const { verdict } = await plan(bytes);
    expect(verdict).not.toBe('copy');
    expect(isShareRefused(verdict, fileName, type)).toBe(false);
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
