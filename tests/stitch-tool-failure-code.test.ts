import { describe, expect, it } from 'vitest';
import { toolFailureCode } from '../apps/agent/src/stitcher/run.js';

/**
 * A stitch step that FFmpeg could not write because the disk filled is DISK_FULL, never
 * `<STAGE>_FAILED`: the second reads as "this file could not be processed" and sends the
 * person after the video, when the cure is free space (production launch, 2026-12-16).
 */
const failed = (stderr: string, spawnErrorCode: string | null = null) => ({
  stderr,
  spawnErrorCode,
  cancelled: false
});

describe('toolFailureCode', () => {
  it.each([
    'av_interleaved_write_frame(): No space left on device',
    '[out#0/mp4] Error writing trailer: No space left on device',
    'Error opening output file /tmp/x/end-a.aac: ENOSPC'
  ])('names a full disk from FFmpeg stderr: %s', stderr => {
    expect(toolFailureCode(failed(stderr), 'SCREEN_MUX')).toBe('DISK_FULL');
  });

  it('names a full disk when the tool could not even start for lack of space', () => {
    expect(toolFailureCode(failed('', 'ENOSPC'), 'SCREEN_SILENCE')).toBe('DISK_FULL');
  });

  it('keeps the stage code for any other failure', () => {
    expect(toolFailureCode(failed('Invalid data found when processing input'), 'SCREEN_MUX')).toBe(
      'SCREEN_MUX_FAILED'
    );
  });

  it('keeps a missing tool and a cancellation as they were', () => {
    expect(toolFailureCode(failed('', 'ENOENT'), 'BODY_JOIN')).toBe('MEDIA_TOOL_UNAVAILABLE');
    expect(
      toolFailureCode(
        { stderr: 'No space left on device', spawnErrorCode: null, cancelled: true },
        'BODY_JOIN'
      )
    ).toBe('STITCH_CANCELLED');
  });
});
