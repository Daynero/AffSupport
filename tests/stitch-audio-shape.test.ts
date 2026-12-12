import { describe, expect, it } from 'vitest';
import {
  agreedAudioShape,
  audioDisagreementKinds,
  audioShapeDisagreements,
  audioShapeFromProbe,
  buildAudioShapeProbeArgs,
  isPlainAudioShape,
  sameAudioShape
} from '../apps/agent/src/stitcher/audio-shape.js';

/**
 * The silent re-stitch, in a test.
 *
 * A file came back with the picture cut correctly and no sound anywhere: QuickTime, Safari,
 * Telegram, Finder. FFmpeg read it perfectly, which is why nothing we measured saw it — FFmpeg
 * re-syncs an AAC stream frame by frame, while CoreAudio reads the track's one declared
 * configuration and decodes everything against it. The concat demuxer writes exactly that one
 * configuration, taken from the first input. So AAC-LC silence in front of an HE-AAC body
 * declares LC and then delivers frames that are not, and the player gives up.
 *
 * Measured on the real thing: the HE-AAC body joined this way gave `ExtAudioFileRead failed
 * ('bada')` and 13 s of an 18 s file; the same body re-encoded to AAC-LC decoded all 18 s.
 */

const lc = { codec: 'aac', profile: 'LC', sampleRate: 44100, channels: 2 };

describe('the shapes a copied join is allowed to mix', () => {
  it('asks for exactly the fields a sample description declares', () => {
    const args = buildAudioShapeProbeArgs('/tmp/segment.mp4');
    expect(args).toContain('a:0');
    const entries = args[args.indexOf('-show_entries') + 1] ?? '';
    expect(entries).toContain('profile');
    expect(entries).toContain('codec_name');
    expect(entries).toContain('sample_rate');
    expect(entries).toContain('channels');
  });

  it('reads a stream description ffprobe returned', () => {
    const shape = audioShapeFromProbe({
      streams: [{ codec_name: 'aac', profile: 'HE-AAC', sample_rate: '44100', channels: 2 }]
    });
    expect(shape).toEqual({ codec: 'aac', profile: 'HE-AAC', sampleRate: 44100, channels: 2 });
  });

  it('reports no audio as absent rather than as a shape', () => {
    expect(audioShapeFromProbe({ streams: [] })).toBeNull();
  });

  it('passes parts that agree', () => {
    expect(audioShapeDisagreements([lc, lc, lc])).toEqual([]);
  });

  it('passes a run with no sound anywhere', () => {
    expect(audioShapeDisagreements([null, null, null])).toEqual([]);
  });

  it('catches the AAC profile that produced a silent file', () => {
    const body = { ...lc, profile: 'HE-AAC' };
    // Second in the list: silence, body, silence — the body is what disagrees.
    expect(audioShapeDisagreements([lc, body, lc])).toContain('segment-2-profile');
  });

  it('catches a rate or a channel count that would not survive the join', () => {
    expect(audioShapeDisagreements([lc, { ...lc, sampleRate: 48000 }])).toContain(
      'segment-2-sample-rate'
    );
    expect(audioShapeDisagreements([lc, { ...lc, channels: 1 }])).toContain('segment-2-channels');
  });

  it('catches a part with no sound among parts that have some', () => {
    // The joined track simply stops there, which is the same silence by another route.
    expect(audioShapeDisagreements([lc, null, lc])).toContain('segment-2-audio-presence');
  });

  it('has nothing to compare when there is one part', () => {
    expect(audioShapeDisagreements([{ ...lc, profile: 'HE-AAC' }])).toEqual([]);
  });
});

/**
 * What the parts are given when they disagree (production to 2026-12-10: 77 re-stitches
 * refused with STITCH_AUDIO_MISMATCH). The body decides, and is left alone whenever silence
 * can be cut to fit it.
 */
describe('the one shape disagreeing parts are given', () => {
  const silence = { ...lc, sampleRate: 48000 };

  it('keeps a plain body as it is, whatever the silence was cut as', () => {
    expect(agreedAudioShape(lc, [silence, silence])).toEqual(lc);
    const mono = { ...lc, channels: 1, sampleRate: 22050 };
    expect(agreedAudioShape(mono, [silence])).toEqual(mono);
  });

  it('calls plain only what our silence can be: AAC-LC, mono or stereo, at an AAC rate', () => {
    expect(isPlainAudioShape(lc)).toBe(true);
    expect(isPlainAudioShape({ ...lc, channels: 6 })).toBe(false);
    expect(isPlainAudioShape({ ...lc, profile: 'HE-AAC' })).toBe(false);
    expect(isPlainAudioShape({ ...lc, codec: 'ac3', profile: null })).toBe(false);
    expect(isPlainAudioShape({ ...lc, sampleRate: 44056 })).toBe(false);
    expect(isPlainAudioShape({ ...lc, sampleRate: null })).toBe(false);
    expect(isPlainAudioShape({ ...lc, channels: null })).toBe(false);
  });

  it('brings 5.1 down to stereo at its own rate', () => {
    expect(agreedAudioShape({ ...silence, channels: 6 }, [silence])).toEqual(silence);
  });

  it('rebuilds another codec or object type as AAC-LC, mono staying mono', () => {
    expect(agreedAudioShape({ ...lc, profile: 'HE-AAC' }, [lc])).toEqual(lc);
    expect(
      agreedAudioShape({ codec: 'mp3', profile: null, sampleRate: 44100, channels: 1 }, [lc])
    ).toEqual({ ...lc, channels: 1 });
  });

  it('rebuilds at 48 kHz when the rate is unknown, unusual or above it', () => {
    for (const sampleRate of [null, 44056, 96000])
      expect(agreedAudioShape({ ...lc, channels: 6, sampleRate }, [lc])).toEqual(silence);
  });

  it('gives a body with no sound the shape of the silence beside it', () => {
    expect(agreedAudioShape(null, [null, silence])).toEqual(silence);
    expect(agreedAudioShape(null, [null, null])).toBeNull();
  });

  it('compares shapes field by field, and no sound only with no sound', () => {
    expect(sameAudioShape(lc, { ...lc })).toBe(true);
    expect(sameAudioShape(lc, silence)).toBe(false);
    expect(sameAudioShape(null, null)).toBe(true);
    expect(sameAudioShape(lc, null)).toBe(false);
  });

  it('names what differed for the journal, in closed words and a fixed order', () => {
    expect(audioDisagreementKinds([lc, lc])).toBe('');
    expect(audioDisagreementKinds([silence, { ...lc, channels: 1 }, silence])).toBe(
      'rate+channels'
    );
    expect(audioDisagreementKinds([lc, null, lc])).toBe('presence');
    expect(
      audioDisagreementKinds([lc, { codec: 'ac3', profile: null, sampleRate: 48000, channels: 6 }])
    ).toBe('codec+profile+rate+channels');
  });
});
