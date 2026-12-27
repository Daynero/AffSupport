import { describe, expect, it } from 'vitest';
import {
  parseReinsertFindRequest,
  parseReinsertLabels,
  REINSERT_FRAME_MAX_CHARS,
  REINSERT_LABELS_SCHEMA,
  REINSERT_MAX_FRAMES,
  reinsertFindPrice,
  reinsertFrameLabel,
  reinsertUserMessage
} from '@video-compressor/shared';

const frames = [
  { n: 0, jpeg: 'AAAA' },
  { n: 5, jpeg: 'BBBB==' }
];
const body = { durationMs: 40_000, frames };

describe('reinsert labels', () => {
  const answer = (list: unknown[]) => ({ presenter: 'a woman in a kitchen', frames: list });

  it('gives one label per asked number, in the order asked', () => {
    expect(
      parseReinsertLabels(
        answer([
          { n: 5, kind: 'insert' },
          { n: 0, kind: 'main' }
        ]),
        [0, 5]
      )
    ).toEqual({
      presenter: 'a woman in a kitchen',
      labels: [
        { n: 0, kind: 'main' },
        { n: 5, kind: 'insert' }
      ]
    });
  });

  it('refuses a missing, repeated, unasked or unknown label', () => {
    expect(parseReinsertLabels(answer([{ n: 0, kind: 'main' }]), [0, 5])).toBeNull();
    expect(
      parseReinsertLabels(
        answer([
          { n: 0, kind: 'main' },
          { n: 0, kind: 'card' }
        ]),
        [0]
      )
    ).toBeNull();
    expect(
      parseReinsertLabels(
        answer([
          { n: 0, kind: 'main' },
          { n: 9, kind: 'main' }
        ]),
        [0]
      )
    ).toBeNull();
    expect(parseReinsertLabels(answer([{ n: 0, kind: 'b-roll' }]), [0])).toBeNull();
    expect(parseReinsertLabels({ frames: [] }, [])).toBeNull();
    expect(parseReinsertLabels(null, [0])).toBeNull();
  });

  it('names a frame by its own number and asks for a strict schema', () => {
    expect(reinsertFrameLabel(17)).toBe('Frame 17');
    expect(reinsertUserMessage()).toBe('Label every frame.');
    expect(REINSERT_LABELS_SCHEMA.additionalProperties).toBe(false);
  });
});

describe('reinsert request', () => {
  it('takes a bounded body', () => {
    expect(parseReinsertFindRequest(body)).toEqual(body);
  });

  it('refuses what is outside the bounds', () => {
    const bad = [
      null,
      [],
      { ...body, durationMs: 0 },
      { ...body, durationMs: 1.5 },
      { ...body, durationMs: 6 * 3_600_000 + 1 },
      { ...body, frames: [] },
      {
        ...body,
        frames: Array.from({ length: REINSERT_MAX_FRAMES + 1 }, (_, n) => ({ n, jpeg: 'AA' }))
      },
      { ...body, frames: [frames[0], frames[0]] },
      { ...body, frames: [{ n: -1, jpeg: 'AA' }] },
      { ...body, frames: [{ n: 100_001, jpeg: 'AA' }] },
      { ...body, frames: [{ n: 1.5, jpeg: 'AA' }] },
      { ...body, frames: [{ n: 1, jpeg: 'data:image/jpeg;base64,AA' }] },
      { ...body, frames: [{ n: 1, jpeg: '' }] },
      { ...body, frames: [{ n: 1, jpeg: 'A'.repeat(REINSERT_FRAME_MAX_CHARS + 1) }] }
    ];
    for (const one of bad) expect(parseReinsertFindRequest(one)).toBeNull();
    expect(
      parseReinsertFindRequest({
        ...body,
        frames: Array.from({ length: REINSERT_MAX_FRAMES }, (_, n) => ({ n, jpeg: 'AA' }))
      })
    ).not.toBeNull();
  });

  it('charges one credit for the pictures and one per started minute', () => {
    expect(reinsertFindPrice(1)).toBe(2);
    expect(reinsertFindPrice(60_000)).toBe(2);
    expect(reinsertFindPrice(60_001)).toBe(3);
    expect(reinsertFindPrice(40_000)).toBe(2);
  });
});
