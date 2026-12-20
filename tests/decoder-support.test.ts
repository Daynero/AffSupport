import { describe, expect, it } from 'vitest';
import { decoderUnavailable } from '../apps/agent/src/ffmpeg/decoder-support';

describe('decoderUnavailable', () => {
  it.each([
    'Decoding requested, but no decoder found for: av1',
    "Your platform doesn't support hardware accelerated AV1 decoding.",
    'Error submitting packet to decoder: Function not implemented'
  ])('recognises the FFmpeg line %j as a missing decoder', line => {
    expect(decoderUnavailable(`frame=0\n${line}\nConversion failed!`)).toBe(true);
  });

  it('does not take an ordinary failure for a missing decoder', () => {
    expect(decoderUnavailable('Conversion failed!\nOutput file is empty')).toBe(false);
    expect(decoderUnavailable('')).toBe(false);
  });
});
