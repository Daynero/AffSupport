/** Small files with metadata in them, built box by box: what public links have to clean. */

export const text = (value: string) => new TextEncoder().encode(value);
export const concat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
export const u32 = (...values: number[]) => {
  const out = new Uint8Array(values.length * 4);
  values.forEach((value, n) => new DataView(out.buffer).setUint32(n * 4, value));
  return out;
};
export const EBML = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3]);
export const contains = (bytes: Uint8Array, needle: string) =>
  Buffer.from(bytes).includes(Buffer.from(needle, 'latin1'));
/** Bytes with no 0xFF among them, so they can stand for a JPEG scan as well. */
export const noise = (length: number) =>
  Uint8Array.from({ length }, (_, n) => (n * 7919 + (n >> 8)) % 251);

export const box = (type: string, ...body: Uint8Array[]) => {
  const inside = concat(...body);
  return concat(u32(inside.length + 8), text(type), inside);
};
export const track = (handler: string, samples: { offset: number; size: number }[]) =>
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
export function movie(places: number, mediaBytes: number, moovLast = false): Uint8Array {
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
export const trailer = text('SEFHSEFT iPhone +50.4501+030.5234/ Kyiv');

/** Headers without samples, then a fragment after a fragment, with a private box among them. */
export function fragmented(fragments: number, mediaBytes = 70_000): Uint8Array {
  const parts = [
    box('ftyp', text('iso5'), u32(0), text('iso5')),
    box('moov', box('mvhd', u32(0, 0xaaaaaaaa, 0xbbbbbbbb, 1000, 1000)), track('vide', []))
  ];
  const media = box('mdat', noise(mediaBytes));
  for (let n = 0; n < fragments; n += 1) {
    parts.push(box('moof', box('mfhd', u32(0, n + 1))), media);
    if (n === 150) parts.push(box('gpsd', text('iPhone +50.4501')));
  }
  return concat(...parts);
}

export function jpeg(scanBytes: number): Uint8Array {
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

export const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;
