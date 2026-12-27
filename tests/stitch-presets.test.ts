import { describe, expect, it } from 'vitest';
import type { SourceProfile, StitchScreenSegmentPlan } from '../packages/shared/src/stitcher.js';
import {
  StitchArgumentError,
  buildBodyRemuxArgs,
  buildBodySilenceArgs,
  buildBodySoundArgs,
  buildConcatArgs,
  buildHeadReencodeArgs,
  buildRemovalCopyArgs,
  buildScreenVideoArgs,
  buildSegmentMuxArgs,
  buildSilenceBankArgs,
  buildSilenceSliceArgs,
  buildTailVideoFitArgs,
  concatListContents,
  h264ProfileArgs
} from '../apps/agent/src/ffmpeg/stitch-presets.js';

/**
 * The argument builders are where every measured finding in research.md turns into a flag.
 * They are pure, so the findings can be pinned without running FFmpeg — and pinning them is
 * the point: each of these flags was arrived at by watching the alternative fail.
 */

const profile: SourceProfile = {
  path: '/videos/creative.mp4',
  sizeBytes: 7_356_009,
  modifiedAtMs: 1_700_000_000_000,
  container: 'mov,mp4,m4a,3gp,3g2,mj2',
  videoCodec: 'h264',
  profile: 'High',
  level: 32,
  width: 1080,
  height: 1080,
  pixelFormat: 'yuv420p',
  colorRange: 'tv',
  frameRate: 30,
  variableFrameRate: false,
  videoTimescale: 15360,
  durationSeconds: 50.033333,
  hasAudio: true,
  audioCodec: 'aac',
  audioSampleRate: 48000,
  audioChannels: 2,
  audioBitrateKbps: 96,
  keyframeTimes: [0, 8.333333, 16.666667, 25]
};

const endScreen: StitchScreenSegmentPlan = {
  frames: 45,
  frameRate: 1,
  durationSeconds: 45,
  aacFrames: 2109
};

const startScreen: StitchScreenSegmentPlan = {
  frames: 2,
  frameRate: 30,
  durationSeconds: 2 / 30,
  aacFrames: 3
};

/** The value that follows a flag, so assertions read as pairs rather than as indexes. */
function valueAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.lastIndexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

describe('screen segments carry the body’s own parameters (D5)', () => {
  const args = buildScreenVideoArgs({
    imagePath: '/photos/a.jpg',
    output: '/tmp/screen.mp4',
    profile,
    screen: endScreen,
    fitMode: 'cover'
  });

  it('renders at the body’s frame size and pixel format', () => {
    const filter = valueAfter(args, '-vf') ?? '';
    expect(filter).toContain('1080:1080');
    expect(filter).toContain('format=yuv420p');
  });

  it('turns the picture upright itself and tells FFmpeg not to (030)', () => {
    // Autorotation is off on every screen, so a phone photo stands the same way on every build.
    expect(args).toContain('-noautorotate');
    expect(valueAfter(args, '-display_rotation')).toBe('0');
    expect(
      valueAfter(args, '-vf')?.startsWith('sidedata=mode=delete:type=DISPLAYMATRIX,scale=')
    ).toBe(true);
    const turned = buildScreenVideoArgs({
      imagePath: '/photos/phone.jpg',
      output: '/tmp/screen.mp4',
      profile,
      screen: endScreen,
      fitMode: 'cover',
      orientation: 6
    });
    expect(valueAfter(turned, '-vf')).toContain('transpose=1,scale=');
  });

  it('converts the photo out of JPEG full range, in the filter and on the encoder', () => {
    expect(valueAfter(args, '-vf')).toContain('in_range=full:out_range=tv');
    expect(valueAfter(args, '-color_range')).toBe('tv');
  });

  it('copies the body’s timescale rather than a house number', () => {
    expect(valueAfter(args, '-video_track_timescale')).toBe('15360');
    expect(
      valueAfter(
        buildScreenVideoArgs({
          imagePath: '/photos/a.jpg',
          output: '/tmp/screen.mp4',
          profile: { ...profile, videoTimescale: 12800 },
          screen: endScreen,
          fitMode: 'cover'
        }),
        '-video_track_timescale'
      )
    ).toBe('12800');
  });

  it('keeps the body’s H.264 profile, and only when it is one that can be asked for', () => {
    expect(valueAfter(args, '-profile:v')).toBe('high');
    // ffprobe reports names x264 does not accept; passing one through is an invalid
    // argument, and FFmpeg exits before encoding anything.
    expect(h264ProfileArgs('Constrained Baseline')).toEqual(['-profile:v', 'baseline']);
    expect(h264ProfileArgs('High 4:4:4 Predictive')).toEqual([]);
    expect(h264ProfileArgs(null)).toEqual([]);
  });

  it('encodes the long end screen at one picture per second (D2)', () => {
    expect(valueAfter(args, '-framerate')).toBe('1');
    expect(valueAfter(args, '-t')).toBe('45');
    expect(args).toContain('-loop');
  });

  it('carries no audio — silence is added at the mux (D4)', () => {
    expect(args).toContain('-an');
  });

  it('encodes without B-frames, so a 1 fps screen cannot reorder into the body', () => {
    // At one frame a second the decode-order lag a B-frame introduces is measured in
    // seconds; the measured symptom was a video track ending two seconds before its audio.
    expect(valueAfter(args, '-bf')).toBe('0');
  });

  it('never runs through a shell: every argument is its own array entry', () => {
    expect(args.every(argument => typeof argument === 'string')).toBe(true);
    expect(args.some(argument => argument.includes(' && ') || argument.includes('|'))).toBe(false);
  });
});

describe('the start screen', () => {
  it('is encoded at the body\u2019s own frame rate, for at least two samples (D3)', () => {
    const args = buildScreenVideoArgs({
      imagePath: '/photos/a.jpg',
      output: '/tmp/intro.mp4',
      profile,
      screen: startScreen,
      fitMode: 'contain'
    });
    expect(valueAfter(args, '-framerate')).toBe('30');
    expect(valueAfter(args, '-vf')).toContain('pad=1080:1080');
    expect(Number(valueAfter(args, '-t'))).toBeCloseTo(2 / 30, 6);
  });
});

describe('the guards research.md paid for', () => {
  it('refuses a looped image shorter than one frame period (D8)', () => {
    expect(() =>
      buildScreenVideoArgs({
        imagePath: '/photos/a.jpg',
        output: '/tmp/screen.mp4',
        profile,
        screen: { frames: 2, frameRate: 1, durationSeconds: 0.042667, aacFrames: 2 },
        fitMode: 'cover'
      })
    ).toThrow(StitchArgumentError);
  });

  it('refuses a single-sample screen (D3)', () => {
    expect(() =>
      buildScreenVideoArgs({
        imagePath: '/photos/a.jpg',
        output: '/tmp/screen.mp4',
        profile,
        screen: { frames: 1, frameRate: 1, durationSeconds: 1, aacFrames: 47 },
        fitMode: 'cover'
      })
    ).toThrow(StitchArgumentError);
  });

  it('accepts the short end screen that falls back to the body frame rate', () => {
    expect(() =>
      buildScreenVideoArgs({
        imagePath: '/photos/a.jpg',
        output: '/tmp/screen.mp4',
        profile,
        screen: { frames: 30, frameRate: 30, durationSeconds: 1, aacFrames: 47 },
        fitMode: 'cover'
      })
    ).not.toThrow();
  });
});

describe('silence (D4)', () => {
  it('builds the bank as raw ADTS, which carries no priming edit list', () => {
    const args = buildSilenceBankArgs({
      output: '/support/silence-48000-2.aac',
      sampleRate: 48000,
      channels: 2,
      bitrateKbps: 96,
      seconds: 60
    });
    expect(valueAfter(args, '-f')).toBe('adts');
    expect(valueAfter(args, '-i')).toContain('anullsrc=r=48000:cl=stereo');
    expect(valueAfter(args, '-t')).toBe('60');
  });

  it('slices by exact frame count, never by a duration', () => {
    const args = buildSilenceSliceArgs({
      bankPath: '/support/silence-48000-2.aac',
      aacFrames: 2109,
      output: '/tmp/silence.aac'
    });
    expect(valueAfter(args, '-frames:a')).toBe('2109');
    expect(args).not.toContain('-t');
    expect(valueAfter(args, '-c')).toBe('copy');
  });

  it('refuses to slice nothing', () => {
    expect(() =>
      buildSilenceSliceArgs({ bankPath: '/bank.aac', aacFrames: 0, output: '/tmp/s.aac' })
    ).toThrow(StitchArgumentError);
  });
});

describe('muxing a segment', () => {
  it('copies both tracks and zeroes the timestamps', () => {
    const args = buildSegmentMuxArgs({
      videoPath: '/tmp/screen.mp4',
      audioPath: '/tmp/silence.aac',
      output: '/tmp/segment.mp4',
      videoTimescale: 15360
    });
    expect(valueAfter(args, '-c')).toBe('copy');
    expect(valueAfter(args, '-avoid_negative_ts')).toBe('make_zero');
    // A movie timescale we choose. Left to FFmpeg it becomes the tracks' common multiple —
    // 180,633,600 for a held screen against 44.1 kHz — the duration then needs 64 bits, and
    // CoreAudio truncates the edit list it writes: a forty-minute film reads as five seconds
    // of valid audio and the track is refused outright.
    expect(valueAfter(args, '-movie_timescale')).toBe('1000');
    expect(valueAfter(args, '-muxdelay')).toBe('0');
    expect(valueAfter(args, '-video_track_timescale')).toBe('15360');
  });

  it('produces a video-only segment when the source has no audio', () => {
    const args = buildSegmentMuxArgs({
      videoPath: '/tmp/screen.mp4',
      audioPath: null,
      output: '/tmp/segment.mp4',
      videoTimescale: 15360
    });
    expect(args.filter(argument => argument === '-i')).toHaveLength(1);
  });
});

describe('preparing the body (D6)', () => {
  it('copies the streams and normalises the timestamps', () => {
    const args = buildBodyRemuxArgs({
      input: '/videos/creative.mp4',
      output: '/cache/body.mp4',
      startSeconds: 0,
      endSeconds: 20.033333,
      videoTimescale: 15360,
      frameRate: 30
    });
    // The picture is copied; the sound is not, and deliberately. The screen's silence is
    // AAC-LC, a phone-shot creative is often HE-AAC, and two AAC configurations in one track
    // is a file CoreAudio refuses outright.
    expect(valueAfter(args, '-c:v')).toBe('copy');
    expect(valueAfter(args, '-c:a')).toBe('aac');
    expect(valueAfter(args, '-avoid_negative_ts')).toBe('make_zero');
    expect(valueAfter(args, '-movie_timescale')).toBe('1000');
    // A length rather than an end time: with input seeking FFmpeg reads `-to` from the seek
    // point, which once produced a body twice as long as promised.
    expect(valueAfter(args, '-t')).toBe('20.033333');
    expect(args).not.toContain('-to');
  });

  it('cuts the picture by count and leaves the sound to the length when nothing is fitted', () => {
    const args = buildBodyRemuxArgs({
      input: '/videos/creative.mp4',
      output: '/cache/body.mp4',
      startSeconds: 3.23737,
      endSeconds: 101.154037,
      videoTimescale: 15360,
      frameRate: 60
    });
    expect(valueAfter(args, '-frames:v')).toBe('5875');
    expect(args).not.toContain('-af');
    expect(args).not.toContain('-bsf:v');
  });

  it('fits the sound with silence past the cut and still copies exactly the same pictures', () => {
    const args = buildBodyRemuxArgs({
      input: '/videos/creative.mp4',
      output: '/cache/tail.mp4',
      startSeconds: 3.23737,
      endSeconds: 101.154037,
      videoTimescale: 15360,
      frameRate: 60,
      audioSeconds: 97.966667
    });
    expect(valueAfter(args, '-c:v')).toBe('copy');
    // `-frames:v` would end the sound where the picture's last packet ends (FFmpeg stops the
    // other streams of an output with the counted one), so the silence would never be written.
    expect(args).not.toContain('-frames:v');
    // Zero for every kept packet: a negative value drops packets at random.
    expect(valueAfter(args, '-bsf:v')).toBe('noise=drop=floor(n/5875)');
    // The source's sound only up to the cut — never the old end card's — then silence.
    expect(valueAfter(args, '-af')).toBe(
      'aresample=async=1:first_pts=0,atrim=end=97.916667,apad=whole_dur=97.966667'
    );
    // The length bounds the sound now; the picture is bounded by its count.
    expect(valueAfter(args, '-t')).toBe('97.966667');
  });

  it('cuts a sound that is the longer one instead of padding it', () => {
    const args = buildBodyRemuxArgs({
      input: '/videos/creative.mp4',
      output: '/cache/tail.mp4',
      startSeconds: 0,
      endSeconds: 20,
      videoTimescale: 15360,
      frameRate: 30,
      audioSeconds: 19.9
    });
    expect(valueAfter(args, '-af')).toBe(
      'aresample=async=1:first_pts=0,atrim=end=19.9,apad=whole_dur=19.9'
    );
    // Never shorter than the range: the picture still needs all of its packets read.
    expect(valueAfter(args, '-t')).toBe('20');
    expect(valueAfter(args, '-bsf:v')).toBe('noise=drop=floor(n/600)');
  });

  it('refuses a fitted sound it cannot make', () => {
    const base = {
      input: '/videos/creative.mp4',
      output: '/cache/tail.mp4',
      startSeconds: 0,
      endSeconds: 20,
      videoTimescale: 15360
    };
    expect(() => buildBodyRemuxArgs({ ...base, frameRate: 30, audioSeconds: 0 })).toThrow(
      StitchArgumentError
    );
    // Without a frame rate the picture cannot be counted, and `-t` would then cut it too.
    expect(() => buildBodyRemuxArgs({ ...base, frameRate: 0, audioSeconds: 20.05 })).toThrow(
      StitchArgumentError
    );
  });

  it('omits an -ss of zero rather than seeking to the start', () => {
    const args = buildBodyRemuxArgs({
      input: '/videos/creative.mp4',
      output: '/cache/body.mp4',
      startSeconds: 0,
      endSeconds: 20,
      videoTimescale: 15360,
      frameRate: 30
    });
    expect(args).not.toContain('-ss');
  });

  it("announces the source's own level on everything it encodes", () => {
    const args = buildHeadReencodeArgs({
      input: '/videos/creative.mp4',
      output: '/cache/head.mp4',
      startSeconds: 0.033333,
      endSeconds: 8.333333,
      profile: { ...profile, level: 40 }
    });
    /* One track, one decoder requirement. x264 picks a level to suit its own small job — 3.2
       against the source's 4.0 — and a track that changes level halfway through is a track a
       strict player may have allocated the wrong buffers for. */
    expect(valueAfter(args, '-level:v')).toBe('40');
  });

  it('cuts the picture by counting pictures, not by length alone', () => {
    const args = buildBodyRemuxArgs({
      input: '/videos/creative.mp4',
      output: '/cache/body.mp4',
      startSeconds: 0.033333,
      endSeconds: 113.067,
      videoTimescale: 15360,
      frameRate: 30
    });
    // A length alone lets the frames that trail in presentation order come along — four to
    // six of them, which on a body that ends where an old photo card begins is that card
    // showing in front of the new screen.
    expect(valueAfter(args, '-frames:v')).toBe('3391');
    expect(valueAfter(args, '-t')).toBe('113.033667');
  });

  it('rebuilds only the head, and only up to the next keyframe', () => {
    const args = buildHeadReencodeArgs({
      input: '/videos/creative.mp4',
      output: '/cache/head.mp4',
      startSeconds: 0.033333,
      endSeconds: 8.333333,
      profile
    });
    expect(valueAfter(args, '-ss')).toBe('0.033333');
    expect(valueAfter(args, '-t')).toBe('8.3');
    expect(args).not.toContain('-to');
    expect(valueAfter(args, '-c:v')).toBe('libx264');
    /* The sound is rebuilt here too, and it has to be: this head is joined to a tail whose
       audio is AAC-LC, and copying leaves it as whatever the source was. One track with two
       AAC configurations is a body CoreAudio refuses — measured on sixteen seconds as
       `ExtAudioFileRead failed ('bada')`, with FFmpeg reading it perfectly throughout. */
    expect(valueAfter(args, '-c:a')).toBe('aac');
    expect(valueAfter(args, '-video_track_timescale')).toBe('15360');
    expect(valueAfter(args, '-movie_timescale')).toBe('1000');
  });

  it('gives the head and the tail the same sound, so the two can be copied into one track', () => {
    const range = { startSeconds: 0, endSeconds: 8, videoTimescale: 15360 };
    const head = buildHeadReencodeArgs({
      input: '/videos/creative.mp4',
      output: '/cache/head.mp4',
      ...range,
      profile
    });
    const tail = buildBodyRemuxArgs({
      input: '/videos/creative.mp4',
      output: '/cache/tail.mp4',
      ...range,
      frameRate: 30,
      audioBitrateKbps: profile.audioBitrateKbps
    });
    // Not "both happen to say aac": the same codec, the same rate, the same everything the
    // sample description carries — because the join writes only one of them.
    expect(valueAfter(head, '-c:a')).toBe(valueAfter(tail, '-c:a'));
    expect(valueAfter(head, '-b:a')).toBe(valueAfter(tail, '-b:a'));
  });
});

describe('joining (D1)', () => {
  it('uses the concat demuxer and copies, straight into MP4', () => {
    const args = buildConcatArgs({ listPath: '/tmp/list.txt', output: '/out/result.mp4' });
    expect(valueAfter(args, '-f')).toBe('concat');
    expect(valueAfter(args, '-safe')).toBe('0');
    expect(valueAfter(args, '-c')).toBe('copy');
    expect(valueAfter(args, '-movflags')).toBe('+faststart');
    // The MPEG-TS intermediate route measured 21 decode errors and a wrong duration.
    expect(args.join(' ')).not.toContain('mpegts');
  });

  it('groups a second of each track to a chunk only when asked', () => {
    const plain = buildConcatArgs({ listPath: '/tmp/list.txt', output: '/out/body.mp4' });
    expect(plain).not.toContain('-chunk_duration');
    const shipped = buildConcatArgs({
      listPath: '/tmp/list.txt',
      output: '/out/result.mp4',
      groupSamples: true
    });
    // Microseconds, and a muxer option: it has to stand after the input and before the output.
    expect(valueAfter(shipped, '-chunk_duration')).toBe('1000000');
    expect(shipped.indexOf('-chunk_duration')).toBeGreaterThan(shipped.indexOf('-i'));
    expect(shipped.at(-1)).toBe('/out/result.mp4');
    expect(valueAfter(shipped, '-movflags')).toBe('+faststart');
  });

  // Release 1.8.1 is what every computer runs today, and a file of a new layout is to be seen in
  // Facebook before it ships. These are its two commands as it wrote them, letter for letter.
  it("joins with release 1.8.1's arguments unless grouping is asked for", () => {
    expect(
      buildConcatArgs({ listPath: '/w/segments.txt', output: '/w/result.mp4', progress: true })
    ).toEqual([
      '-hide_banner',
      '-nostdin',
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      '/w/segments.txt',
      '-map',
      '0',
      '-c',
      'copy',
      '-movie_timescale',
      '1000',
      '-movflags',
      '+faststart',
      '-progress',
      'pipe:1',
      '-nostats',
      '/w/result.mp4'
    ]);
    expect(
      buildConcatArgs({
        listPath: '/w/segments.txt',
        output: '/w/result.mp4',
        progress: true,
        groupSamples: false
      })
    ).toEqual(
      buildConcatArgs({ listPath: '/w/segments.txt', output: '/w/result.mp4', progress: true })
    );
  });

  it("copies a body out with release 1.8.1's arguments unless grouping is asked for", () => {
    const released = [
      '-hide_banner',
      '-nostdin',
      '-y',
      '-i',
      '/w/body.mp4',
      '-map',
      '0',
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      '-progress',
      'pipe:1',
      '-nostats',
      '/w/result.mp4'
    ];
    expect(
      buildRemovalCopyArgs({ input: '/w/body.mp4', output: '/w/result.mp4', progress: true })
    ).toEqual(released);
    const grouped = buildRemovalCopyArgs({
      input: '/w/body.mp4',
      output: '/w/result.mp4',
      progress: true,
      groupSamples: true
    });
    // Asked for, the grouping is the only difference, and it stands before the output's flags.
    expect(grouped.filter(arg => arg !== '-chunk_duration' && arg !== '1000000')).toEqual(released);
    expect(valueAfter(grouped, '-chunk_duration')).toBe('1000000');
    expect(grouped.indexOf('-chunk_duration')).toBeLessThan(grouped.indexOf('-movflags'));
  });

  it('writes a list whose quoting survives a path with a quote in it', () => {
    const contents = concatListContents(["/tmp/it's here/intro.mp4", '/tmp/body.mp4']);
    expect(contents.split('\n')[0]).toBe("file '/tmp/it'\\''s here/intro.mp4'");
    expect(contents.trimEnd().split('\n')).toHaveLength(2);
  });

  it('can keep the next segment behind the last presented body packet', () => {
    expect(concatListContents(['/tmp/body.mp4', '/tmp/screen.mp4'], [108.409896, null])).toBe(
      "file '/tmp/body.mp4'\nduration 108.409896\nfile '/tmp/screen.mp4'\n"
    );
    expect(() => concatListContents(['/tmp/body.mp4'], [0])).toThrow(StitchArgumentError);
  });

  it('refuses an empty join', () => {
    expect(() => concatListContents([])).toThrow(StitchArgumentError);
  });
});

/**
 * A body whose sound cannot share a track with our silence is written again beside itself
 * (`audio-normalize.ts`). Its picture is what the join was measured for, so nothing here may
 * touch it or bound it.
 */
describe('a body given another sound', () => {
  const sound = {
    input: '/work/prepared-body.mp4',
    output: '/work/prepared-body-sound.mp4',
    sampleRate: 48000,
    channels: 2,
    audioBitrateKbps: 96,
    videoTimescale: 15360
  };
  const valueOf = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it('rebuilds the sound as AAC-LC at the agreed shape and copies the picture', () => {
    const args = buildBodySoundArgs(sound);
    expect(valueOf(args, '-c:v')).toBe('copy');
    expect(valueOf(args, '-c:a')).toBe('aac');
    expect(valueOf(args, '-profile:a')).toBe('aac_low');
    expect(valueOf(args, '-ar')).toBe('48000');
    expect(valueOf(args, '-ac')).toBe('2');
    // The two streams the join carries, and no others.
    expect(args.filter(arg => arg === '-map')).toHaveLength(2);
    expect(args).toContain('0:v:0');
    expect(args).toContain('0:a:0');
    // Muxed like every other body, so the picture lands where the first copy put it.
    expect(valueOf(args, '-video_track_timescale')).toBe('15360');
    expect(valueOf(args, '-movie_timescale')).toBe('1000');
    expect(valueOf(args, '-avoid_negative_ts')).toBe('make_zero');
    expect(args.at(-1)).toBe(sound.output);
    expect(args).not.toContain('-af');
    // Nothing that would also be a limit on the copied picture.
    expect(args).not.toContain('-t');
    expect(args).not.toContain('-shortest');
  });

  it('drops the frame of encoder delay a body of ours opens with, when asked', () => {
    const args = buildBodySoundArgs({ ...sound, skipSamples: 1024 });
    expect(valueOf(args, '-af')).toBe('atrim=start_sample=1024');
    expect(() => buildBodySoundArgs({ ...sound, skipSamples: -1 })).toThrow(StitchArgumentError);
  });

  it('keeps mono mono and makes anything else stereo', () => {
    expect(valueOf(buildBodySoundArgs({ ...sound, channels: 1 }), '-ac')).toBe('1');
    expect(valueOf(buildBodySoundArgs({ ...sound, channels: 6 }), '-ac')).toBe('2');
  });

  it('gives a silent body silence of a stated length, measured at its source', () => {
    const args = buildBodySilenceArgs({ ...sound, channels: 1, sampleRate: 44100, seconds: 6.5 });
    expect(args).toContain('anullsrc=r=44100:cl=mono:d=6.5');
    expect(args).toContain('1:a:0');
    expect(valueOf(args, '-c:v')).toBe('copy');
    expect(args).not.toContain('-t');
    expect(args).not.toContain('-shortest');
    expect(() => buildBodySilenceArgs({ ...sound, seconds: 0 })).toThrow(StitchArgumentError);
  });
});

describe('a video as the tail', () => {
  const args = buildTailVideoFitArgs({
    input: '/pool/tail.mp4',
    output: '/cache/fitted.mp4.part',
    target: {
      width: 1080,
      height: 1920,
      frameRate: 30,
      pixelFormat: 'yuv420p',
      colorRange: 'tv',
      videoTimescale: 15360,
      profile: 'High',
      level: 50
    },
    fitMode: 'cover',
    coverSeconds: 900
  });

  it('makes every sync sample an IDR frame, so a seek behind the body decodes', () => {
    // A scene cut closer to the last keyframe than x264's default minimum interval is a plain
    // I frame that the mp4 still lists as a sync sample; seeking to one gave garbage (19.12).
    expect(valueAfter(args, '-keyint_min')).toBe('1');
    expect(valueAfter(args, '-g')).toBe('60');
    expect(valueAfter(args, '-bf')).toBe('0');
  });
});
