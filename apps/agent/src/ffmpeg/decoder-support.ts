/**
 * Whether FFmpeg's log says it had nothing that could decode the source's video.
 *
 * A file can open, probe and report its codec and still not be decodable by the FFmpeg we
 * bundle. AV1 is the case that was met: FFmpeg's own `av1` decoder only drives hardware, so
 * on a Mac or PC without AV1 hardware every packet fails, the encode exits non-zero with an
 * empty output, and the person was told nothing more than "Error". The three lines below are
 * what FFmpeg 7.1 writes when that happens; each one alone is conclusive.
 */
const NO_USABLE_DECODER = [
  /Decoding requested, but no decoder found for:/,
  /doesn't support hardware accelerated \w+ decoding/,
  /Error submitting packet to decoder: Function not implemented/
];

export function decoderUnavailable(log: string): boolean {
  return NO_USABLE_DECODER.some(pattern => pattern.test(log));
}
