import { describe, expect, it } from 'vitest';
import { transcriptionRunErrorCode } from '../apps/agent/src/queue/transcription-queue.js';
import {
  extractFailureCause,
  transcriptionFailureDetail
} from '../apps/agent/src/transcription/diagnostics.js';
import { hasNoAudioTrack, NO_AUDIO_TRACK_MARKER } from '../apps/agent/src/whisper/transcriber.js';
import { transcriptionFailureError } from '../apps/web/src/analytics/errors';
import { describeError } from '../apps/web/src/transcription/errors';

/**
 * Production 2026-12-21: one person's files failed the audio extract four times in a second and
 * nothing said whether they had no sound or were damaged. A file with no audio track is now told
 * so before FFmpeg is asked for it (NO_AUDIO_TRACK), and every other extract failure carries the
 * class of what FFmpeg said, never the text (it names files).
 */
describe('a source with no audio track', () => {
  it('is named only when ffprobe read the file and found no audio stream', () => {
    expect(hasNoAudioTrack({ formatName: 'mov,mp4,m4a,3gp,3g2,mj2', hasAudio: false })).toBe(true);
    expect(hasNoAudioTrack({ formatName: 'mov,mp4,m4a,3gp,3g2,mj2', hasAudio: true })).toBe(false);
    // A probe that failed says nothing about sound: that file goes on to the extract as before.
    expect(hasNoAudioTrack({ formatName: null, hasAudio: false })).toBe(false);
  });

  it('gets its own code from the run, only for an extract', () => {
    const run = (failedStage: 'extract' | 'transcribe' | null, stderr: string) =>
      transcriptionRunErrorCode({ failedStage, spawnErrorCode: null, stderr });
    expect(run('extract', NO_AUDIO_TRACK_MARKER)).toBe('NO_AUDIO_TRACK');
    expect(run('transcribe', NO_AUDIO_TRACK_MARKER)).toBe('TRANSCRIBE_FAILED');
    expect(run('extract', 'moov atom not found')).toBe('AUDIO_EXTRACT_FAILED');
  });
});

describe('the class of an extract failure', () => {
  const cases: Array<[string, string]> = [
    [NO_AUDIO_TRACK_MARKER, 'no_audio_track'],
    ["Stream map '0:a' matches no streams.", 'no_audio_stream'],
    ['[mov,mp4] moov atom not found\n/Users/someone/clip.mov: Invalid data', 'input_moov_missing'],
    [
      'C:\\Users\\someone\\clip.mp4: Invalid data found when processing input',
      'input_invalid_data'
    ],
    ['/Users/someone/clip.mov: No such file or directory', 'input_not_found'],
    ['C:\\clip.mp4: Permission denied', 'input_access_denied'],
    ['Error: Input/output error', 'input_io_error'],
    ['Decoder (codec av1) not found for input stream #0:0', 'decoder_unsupported'],
    ['AUDIO_OUTPUT_INVALID: Error: empty', 'audio_output_invalid']
  ];

  it.each(cases)('reads %j as %s and nothing else of it', (stderr, cause) => {
    expect(extractFailureCause(stderr)).toBe(cause);
    const detail = transcriptionFailureDetail({
      code: 1,
      spawnErrorCode: null,
      stderr,
      failedStage: 'extract'
    });
    expect(detail.cause).toBe(cause);
    expect(JSON.stringify(detail)).not.toMatch(/someone|clip|Users/u);
  });

  it('leaves an extract it cannot read as a plain non-zero exit, and a whisper failure alone', () => {
    expect(
      transcriptionFailureDetail({
        code: 1,
        spawnErrorCode: null,
        stderr: 'something new',
        failedStage: 'extract'
      }).cause
    ).toBe('exit_nonzero');
    // The same words from the recognizer are not an extract failure.
    expect(
      transcriptionFailureDetail({
        code: 1,
        spawnErrorCode: null,
        stderr: 'Invalid data found when processing input',
        failedStage: 'transcribe'
      }).cause
    ).toBe('exit_nonzero');
  });
});

describe('what the web does with it', () => {
  it('reports the code, its stage and the cause, and only a cause of the closed shape', () => {
    expect(
      transcriptionFailureError(
        { status: 'failed', errorCode: 'NO_AUDIO_TRACK', errorCause: 'no_audio_track' },
        'run-1'
      )
    ).toMatchObject({
      error_stage: 'input',
      error_code: 'NO_AUDIO_TRACK',
      error_fingerprint: 'transcription:input:NO_AUDIO_TRACK',
      action_identifier: 'no_audio_track'
    });
    const unsafe = transcriptionFailureError(
      {
        status: 'failed',
        errorCode: 'AUDIO_EXTRACT_FAILED',
        errorCause: '/Users/someone/clip.mov'
      },
      'run-1'
    );
    expect(unsafe).not.toHaveProperty('action_identifier');
    expect(unsafe).toMatchObject({ error_fingerprint: 'transcription:input:AUDIO_EXTRACT_FAILED' });
  });

  it('tells the person the file has no sound', () => {
    const t = ((key: string) => `t:${key}`) as Parameters<typeof describeError>[1];
    expect(describeError('The file has no audio track.', t)).toBe('t:transcriptionErrorNoAudio');
    expect(describeError('The audio track could not be prepared.', t)).toBe(
      't:transcriptionErrorExtract'
    );
  });
});
