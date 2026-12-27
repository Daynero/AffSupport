import { describe, expect, it } from 'vitest';
import {
  frameMs,
  MAX_BURNED_INKS,
  MAX_BURNED_SHADOW,
  MAX_FOUND_SLOTS,
  parseBurnedCaptions,
  parseFoundInserts,
  type FoundInserts
} from '../packages/shared/src/reinsert/index.js';

const good = (): FoundInserts => ({
  version: 2,
  grid: { fps: 29.97, frames: 3000, width: 1080, height: 1920 },
  slots: [
    { start: 30, end: 120 },
    { start: 300, end: 450 }
  ],
  captions: {
    top: 1300,
    bottom: 1400,
    lineTop: 1318,
    lineBottom: 1382,
    kind: 'over',
    inks: [
      [255, 255, 255],
      [255, 238, 0]
    ],
    boxes: [[120, 60, 200]],
    shadow: [0.6, 0.9, 0.5, 0],
    ringLuma: 110
  },
  carry: 'sure',
  doubtful: [1]
});

describe('frameMs', () => {
  it('lands on the frame it names, for the common rates and every frame up to 20000', () => {
    for (const fps of [23.976, 25, 29.97, 30, 59.94, 60]) {
      let bad = -1;
      for (let n = 0; n <= 20000; n++) {
        if (Math.ceil((frameMs({ fps }, n) * fps) / 1000 - 1e-6) !== n) {
          bad = n;
          break;
        }
      }
      expect({ fps, bad }).toEqual({ fps, bad: -1 });
    }
  });
});

describe('parseFoundInserts', () => {
  it('refuses a record of version 1, which lost white words without a sign', () => {
    const { carry, ...old } = good();
    expect(carry).toBe('sure');
    expect(parseFoundInserts({ ...old, version: 1 })).toBeNull();
    expect(parseFoundInserts({ ...good(), version: 1 })).toBeNull();
  });

  it('knows whether the captions carry over, and never calls missing ones sure', () => {
    expect(parseFoundInserts({ ...good(), carry: undefined })).toBeNull();
    expect(parseFoundInserts({ ...good(), carry: 'maybe' })).toBeNull();
    expect(parseFoundInserts({ ...good(), captions: null, carry: 'sure' })).toBeNull();
    expect(parseFoundInserts({ ...good(), captions: null, carry: 'unsure' })?.carry).toBe('unsure');
  });

  it('keeps the light outline of dark letters, and refuses another word for it', () => {
    const light = { ...good().captions!, rim: 'light' as const };
    expect(parseFoundInserts({ ...good(), captions: light })?.captions).toEqual(light);
    expect(parseFoundInserts({ ...good(), captions: { ...light, rim: 'dark' } })).toBeNull();
  });

  it('reads a good record and returns a copy', () => {
    const input = good();
    const parsed = parseFoundInserts(JSON.parse(JSON.stringify(input)));
    expect(parsed).toEqual(input);
    expect(parseFoundInserts(input)).not.toBe(input);
  });

  it('accepts captions of null and a bar without shadow', () => {
    expect(parseFoundInserts({ ...good(), captions: null, carry: 'none' })?.captions).toBeNull();
    const bar = {
      ...good(),
      captions: {
        top: 1700,
        bottom: 1920,
        lineTop: 1700,
        lineBottom: 1920,
        kind: 'bar',
        inks: [],
        boxes: [],
        shadow: [],
        ringLuma: 110
      }
    };
    expect(parseFoundInserts(bar)?.captions?.kind).toBe('bar');
  });

  it('refuses rubbish of every kind', () => {
    for (const junk of [
      undefined,
      null,
      0,
      1,
      NaN,
      '',
      'x',
      true,
      [],
      {},
      [good()],
      () => 1,
      { version: 2 }
    ]) {
      expect(parseFoundInserts(junk)).toBeNull();
    }
  });

  it('refuses a record with a field out of range', () => {
    const cases: ((r: any) => void)[] = [
      r => (r.version = 3),
      r => (r.grid.fps = 0),
      r => (r.grid.fps = 'x'),
      r => (r.grid.fps = Infinity),
      r => (r.grid.frames = 6 * 3600 * 30 + 1),
      r => (r.grid.frames = 0),
      r => (r.grid.width = 0.5),
      r => (r.slots = 'nope'),
      r => (r.slots[0].end = r.slots[0].start),
      r => (r.slots[0].end = 3001),
      r => (r.slots[1].start = 100),
      r => (r.slots[0].start = -1),
      r => (r.slots[0].start = 1.5),
      r =>
        (r.slots = Array.from({ length: MAX_FOUND_SLOTS + 1 }, (_, i) => ({
          start: i,
          end: i + 1
        }))),
      r => (r.captions.kind = 'under'),
      r => (r.captions.top = r.captions.bottom),
      r => (r.captions.bottom = 5000),
      r => (r.captions.inks = Array.from({ length: MAX_BURNED_INKS + 1 }, () => [1, 2, 3])),
      r => (r.captions.inks[0] = [256, 0, 0]),
      r => (r.captions.inks[0] = [1, 2]),
      r => (r.captions.shadow = Array.from({ length: MAX_BURNED_SHADOW + 1 }, () => 0.5)),
      r => (r.captions.shadow[0] = 1.5),
      r => (r.captions.shadow[0] = NaN),
      r => (r.captions.ringLuma = -1),
      r => (r.captions.lineTop = r.captions.top - 1),
      r => (r.captions.lineBottom = r.captions.bottom + 1),
      r => (r.captions.lineBottom = r.captions.lineTop),
      r => delete r.captions.lineTop,
      r => delete r.captions.boxes,
      r => (r.captions.boxes = Array.from({ length: MAX_BURNED_INKS + 1 }, () => [1, 2, 3])),
      r => (r.captions.boxes[0] = [0, 0, 300]),
      r => (r.captions = 'x'),
      r => (r.doubtful = [2]),
      r => (r.doubtful = ['0']),
      r => (r.doubtful = [0, 1, 1])
    ];
    cases.forEach((change, i) => {
      const record = JSON.parse(JSON.stringify(good()));
      change(record);
      expect({ i, parsed: parseFoundInserts(record) }).toEqual({ i, parsed: null });
    });
  });

  it('keeps the limits exactly at their edge', () => {
    const edge = good();
    edge.captions!.inks = Array.from(
      { length: MAX_BURNED_INKS },
      () => [0, 0, 0] as [number, number, number]
    );
    edge.captions!.shadow = Array.from({ length: MAX_BURNED_SHADOW }, () => 1);
    expect(parseFoundInserts(edge)).not.toBeNull();
    const many = good();
    many.grid.frames = MAX_FOUND_SLOTS * 2;
    many.slots = Array.from({ length: MAX_FOUND_SLOTS }, (_, i) => ({
      start: i * 2,
      end: i * 2 + 1
    }));
    many.doubtful = [];
    expect(parseFoundInserts(many)?.slots).toHaveLength(MAX_FOUND_SLOTS);
  });

  it('sorts and de-duplicates the doubtful places', () => {
    const r = { ...good(), doubtful: [1, 0] };
    expect(parseFoundInserts(r)?.doubtful).toEqual([0, 1]);
  });
});

describe('parseBurnedCaptions', () => {
  it('reads a caption style on its own, within the frame height when it is given', () => {
    const style = good().captions;
    expect(parseBurnedCaptions(JSON.parse(JSON.stringify(style)))).toEqual(style);
    expect(parseBurnedCaptions(style, 1920)).toEqual(style);
    expect(parseBurnedCaptions(style, 1390)).toBeNull();
    for (const junk of [undefined, null, 3, 'x', [], {}])
      expect(parseBurnedCaptions(junk)).toBeNull();
  });
});
