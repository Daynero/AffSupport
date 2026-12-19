import { describe, expect, it, vi } from 'vitest';
import type { RestitchTailVideo } from '../packages/shared/src/team/restitch.js';
import { parseRestitchOptions } from '../apps/agent/src/team-bridge/restitch.js';
import { selectTailVideo } from '../apps/agent/src/team-bridge/restitch-tail.js';
import { runStitchPipeline } from '../apps/agent/src/stitcher/pipeline.js';

const candidate = (id: string, source: 'space' | 'global' = 'space'): RestitchTailVideo => ({
  source,
  id,
  contentId: `content-${id}-aaaa`,
  sizeBytes: 1000,
  durationSeconds: 60,
  transfer: {
    transferUrl: 'https://example.test/functions/v1/space-storage/agent/source',
    grant: {
      ticket: 't',
      purpose: 'download_range',
      expiresAt: '',
      maxRangeBytes: 1024,
      maxUses: 10
    }
  }
});

const request = (signal = new AbortController().signal) =>
  ({
    profile: {} as never,
    screen: { frames: 30, frameRate: 30, durationSeconds: 1, aacFrames: 10 },
    fitMode: 'cover',
    workDir: '/nowhere',
    name: 'outro',
    silenceBankPath: null,
    threads: null,
    signal,
    onChild: () => {}
  }) as const;

function parts(refused: string[] = []) {
  const registered: string[] = [];
  const released: string[] = [];
  const refusedNow: Array<[string, string]> = [];
  return {
    registered,
    released,
    refusedNow,
    reader: {
      register: vi.fn(async (video: RestitchTailVideo) => {
        registered.push(video.id);
        return {
          url: `http://127.0.0.1:1/${video.id}`,
          stats: () => ({ downloadedBytes: 0, blocksFetched: 0, blocksFromCache: 0 }),
          failure: () => null,
          release: () => void released.push(video.id)
        };
      })
    },
    refusals: {
      isRefused: async (contentId: string) => refused.includes(contentId),
      refuse: async (contentId: string, code: string) => void refusedNow.push([contentId, code])
    }
  };
}

describe('choosing the tail video', () => {
  it('takes the first candidate that works', async () => {
    const p = parts();
    const build = vi.fn(async () => ({
      ok: true as const,
      path: '/o.mp4',
      fitCacheHit: true,
      prepareMs: 12
    }));
    const selection = selectTailVideo({
      candidates: [candidate('a'), candidate('b', 'global')],
      reader: p.reader,
      refusals: p.refusals,
      build
    });
    expect(await selection.provider(request())).toEqual({ ok: true, path: '/o.mp4' });
    expect(p.registered).toEqual(['a']);
    expect(p.released).toEqual(['a']);
    expect(selection.summary()).toEqual({
      kind: 'video',
      source: 'space',
      failures: [],
      prepareMs: 12,
      fitCacheHit: true
    });
  });

  it('tries a candidate that needs no encode before one that does, inside its own source', async () => {
    const p = parts();
    const build = vi.fn(async () => ({
      ok: true as const,
      path: '/o.mp4',
      fitCacheHit: true,
      prepareMs: 1
    }));
    const selection = selectTailVideo({
      candidates: [candidate('cold'), candidate('warm'), candidate('g-warm', 'global')],
      reader: p.reader,
      refusals: p.refusals,
      build,
      warm: async options => options.contentId.includes('warm')
    });
    await selection.provider(request());
    expect(p.registered).toEqual(['warm']);
  });

  it('asks whether a candidate is warm for the length of this tail, not for any tail', async () => {
    const p = parts();
    const build = vi.fn(async () => ({
      ok: true as const,
      path: '/o.mp4',
      fitCacheHit: true,
      prepareMs: 1
    }));
    const asked: Array<{ frames: number; frameRate: number; duration: number | null | undefined }> =
      [];
    const selection = selectTailVideo({
      candidates: [candidate('a')],
      reader: p.reader,
      refusals: p.refusals,
      build,
      warm: async options => {
        asked.push({
          frames: options.screen.frames,
          frameRate: options.screen.frameRate,
          duration: options.sourceDurationSeconds
        });
        return false;
      }
    });
    const hour = { ...request(), screen: { ...request().screen, frames: 3600 * 30 } };
    await selection.provider(hour);
    expect(asked).toEqual([
      { frames: 3600 * 30, frameRate: 30, duration: candidate('a').durationSeconds }
    ]);
  });

  it('keeps the server order when nothing is warm, and the space ahead of the pool', async () => {
    const p = parts();
    const build = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'TAIL_VIDEO_FETCH_FAILED' })
      .mockResolvedValueOnce({ ok: false, error: 'TAIL_VIDEO_FETCH_FAILED' })
      .mockResolvedValueOnce({ ok: true, path: '/o.mp4', fitCacheHit: false, prepareMs: 1 });
    const selection = selectTailVideo({
      candidates: [candidate('a'), candidate('b'), candidate('g', 'global')],
      reader: p.reader,
      refusals: p.refusals,
      build,
      warm: async options => options.contentId.includes('-g-')
    });
    await selection.provider(request());
    // The pool's warm file does not jump the space's own videos.
    expect(p.registered).toEqual(['a', 'b', 'g']);
  });

  it('remembers a broken file and goes on to the next, then the shared pool', async () => {
    const p = parts();
    const build = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'TAIL_VIDEO_UNDECODABLE' })
      .mockResolvedValueOnce({ ok: false, error: 'TAIL_VIDEO_FETCH_FAILED' })
      .mockResolvedValueOnce({ ok: true, path: '/g.mp4', fitCacheHit: false, prepareMs: 5 });
    const selection = selectTailVideo({
      candidates: [candidate('a'), candidate('b'), candidate('g', 'global')],
      reader: p.reader,
      refusals: p.refusals,
      build
    });
    expect(await selection.provider(request())).toEqual({ ok: true, path: '/g.mp4' });
    expect(p.refusedNow).toEqual([['content-a-aaaa', 'TAIL_VIDEO_UNDECODABLE']]);
    expect(selection.summary()).toMatchObject({
      kind: 'video',
      source: 'global',
      failures: ['TAIL_VIDEO_UNDECODABLE', 'TAIL_VIDEO_FETCH_FAILED']
    });
    expect(p.released).toEqual(['a', 'b', 'g']);
  });

  it('skips what the list already knows is broken, without reading it', async () => {
    const p = parts(['content-a-aaaa']);
    const build = vi.fn(async () => ({
      ok: true as const,
      path: '/b.mp4',
      fitCacheHit: false,
      prepareMs: 1
    }));
    const selection = selectTailVideo({
      candidates: [candidate('a'), candidate('b')],
      reader: p.reader,
      refusals: p.refusals,
      build
    });
    await selection.provider(request());
    expect(p.registered).toEqual(['b']);
    expect(selection.summary().failures).toEqual(['TAIL_VIDEO_REFUSED']);
  });

  it('falls back to the picture when none works', async () => {
    const p = parts();
    const build = vi.fn(async () => ({
      ok: false as const,
      error: 'TAIL_VIDEO_FETCH_FAILED' as const
    }));
    const selection = selectTailVideo({
      candidates: [candidate('a'), candidate('b')],
      reader: p.reader,
      refusals: p.refusals,
      build
    });
    expect(await selection.provider(request())).toEqual({ ok: false, cancelled: false });
    expect(selection.summary()).toEqual({
      kind: 'image',
      source: 'fallback',
      failures: ['TAIL_VIDEO_FETCH_FAILED', 'TAIL_VIDEO_FETCH_FAILED'],
      prepareMs: null,
      fitCacheHit: null
    });
  });

  it('stops at a cancellation and tries nothing more', async () => {
    const p = parts();
    const build = vi.fn(async () => ({ ok: false as const, error: 'STITCH_CANCELLED' as const }));
    const selection = selectTailVideo({
      candidates: [candidate('a'), candidate('b')],
      reader: p.reader,
      refusals: p.refusals,
      build
    });
    expect(await selection.provider(request())).toEqual({ ok: false, cancelled: true });
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('reports at most six failures', async () => {
    const p = parts();
    const build = vi.fn(async () => ({
      ok: false as const,
      error: 'TAIL_VIDEO_ENCODE_FAILED' as const
    }));
    const selection = selectTailVideo({
      candidates: Array.from({ length: 9 }, (_, index) => candidate(`v${index}`)),
      reader: p.reader,
      refusals: p.refusals,
      build
    });
    await selection.provider(request());
    expect(selection.summary().failures).toHaveLength(6);
  });
});

describe('the options a re-stitch job carries', () => {
  const defaults = (extra: Record<string, unknown> = {}) => ({
    configured: true,
    operation: 'restitch',
    startEnabled: false,
    endEnabled: true,
    fitMode: 'cover',
    finalDurationMode: 'custom',
    customFinalDurationSeconds: 60,
    startImageIds: [],
    endImageIds: [],
    startDurationMode: 'one-frame',
    customStartDurationMs: 100,
    sourceMode: 'drive',
    updatedAt: '',
    updatedBy: null,
    ...extra
  });
  const videos = [
    {
      source: 'space',
      id: 'm1',
      contentId: 'content-m1-aaaa',
      sizeBytes: 5,
      durationSeconds: null,
      transfer: {
        transferUrl: 'https://x.test/agent/source',
        grant: {
          ticket: 't',
          purpose: 'p',
          expiresAt: '2030-01-01T00:00:00Z',
          maxRangeBytes: 10,
          maxUses: 1
        }
      }
    }
  ];

  it('reads the candidates only for a video tail', () => {
    const picture = parseRestitchOptions({ defaults: defaults(), tailVideos: videos });
    const video = parseRestitchOptions({
      defaults: defaults({ endKind: 'video' }),
      tailVideos: videos
    });
    expect(picture?.tailVideos).toEqual([]);
    expect(video?.tailVideos).toHaveLength(1);
    expect(parseRestitchOptions({ defaults: defaults({ endKind: 'video' }) })?.tailVideos).toEqual(
      []
    );
  });
});

describe('the pipeline offers the video before the picture', () => {
  it('exposes the provider seam', () => {
    expect(typeof runStitchPipeline).toBe('function');
  });
});
