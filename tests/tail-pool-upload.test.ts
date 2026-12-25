// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('../apps/web/src/lib/supabase', () => ({
  withFreshSession: <T>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ rpc: vi.fn() })
}));

import {
  TailUploadError,
  uploadTailVideo,
  type TailUploadDeps,
  type TailUploadJob
} from '../apps/web/src/api/tail-pool';
import { TeamApiError } from '../apps/web/src/api/team';

/**
 * 086 follow-up: the page prepares a file, sends its parts straight to R2 and asks the function
 * to complete. A part that fails is tried again; a job that stopped carries on from the parts R2
 * already took; a refusal of the file itself is not repeated.
 */

const MIB = 1024 * 1024;
const VIDEO = {
  id: '08600000-0000-4000-8000-0000000000bb',
  name: 'sea.mp4',
  poster: null,
  durationSeconds: 60,
  width: 1080,
  height: 1920,
  sizeBytes: 40 * MIB,
  issuedCount: 0,
  addedAt: '2026-12-18T10:00:00Z'
};

function harness(options: { putFails?: (part: number, attempt: number) => boolean } = {}) {
  const prepared = new Blob([new Uint8Array(40 * MIB)], { type: 'video/mp4' });
  const routes: string[] = [];
  const puts: number[] = [];
  const attempts = new Map<number, number>();
  const deps: TailUploadDeps = {
    prepare: vi.fn(async (_file, input) => {
      input.onProgress(1);
      return { blob: prepared, poster: null };
    }),
    call: vi.fn(async (route: string, body: Record<string, unknown>) => {
      routes.push(route);
      if (route === 'begin') return { videoId: VIDEO.id, uploadId: 'u-1' } as never;
      if (route === 'parts') {
        const part = (body.parts as { partNumber: number }[])[0]!.partNumber;
        return { parts: [{ url: `https://r2.example/${part}` }] } as never;
      }
      if (route === 'complete') return { video: VIDEO } as never;
      return {} as never;
    }),
    put: vi.fn(async (url: string) => {
      const part = Number(url.split('/').pop());
      const attempt = (attempts.get(part) ?? 0) + 1;
      attempts.set(part, attempt);
      if (options.putFails?.(part, attempt)) return { status: 0, etag: null };
      puts.push(part);
      return { status: 200, etag: `"e${part}"` };
    }),
    md5: vi.fn(async () => '0123456789abcdef0123456789abcdef'),
    wait: vi.fn(async () => undefined)
  };
  return { deps, routes, puts, attempts };
}

const job = (): TailUploadJob => ({ file: new File(['x'], 'sea.mp4', { type: 'video/mp4' }) });
const signal = () => new AbortController().signal;

describe('uploadTailVideo', () => {
  it('prepares, sends every part and completes with the name and poster', async () => {
    const { deps, routes, puts } = harness();
    const stages: string[] = [];
    const video = await uploadTailVideo(job(), {
      signal: signal(),
      onProgress: stage => stages.push(stage),
      deps
    });
    expect(video.id).toBe(VIDEO.id);
    expect(puts.sort()).toEqual([1, 2, 3]);
    expect(routes[0]).toBe('begin');
    expect(routes.at(-1)).toBe('complete');
    expect(deps.call).toHaveBeenLastCalledWith(
      'complete',
      { videoId: VIDEO.id, uploadId: 'u-1', sizeBytes: 40 * MIB, name: 'sea.mp4', poster: null },
      expect.anything()
    );
    expect(stages).toContain('prepare');
    expect(stages).toContain('upload');
    expect(stages.at(-1)).toBe('check');
  });

  it('tries a failed part again', async () => {
    const { deps, attempts } = harness({ putFails: (part, attempt) => part === 2 && attempt < 3 });
    await uploadTailVideo(job(), { signal: signal(), onProgress: () => {}, deps });
    expect(attempts.get(2)).toBe(3);
    expect(deps.wait).toHaveBeenCalledTimes(2);
  });

  it('after giving up, a retry of the same job sends only what R2 did not take', async () => {
    let broken = true;
    const { deps, attempts } = harness({ putFails: part => part === 3 && broken });
    const same = job();
    await expect(
      uploadTailVideo(same, { signal: signal(), onProgress: () => {}, deps })
    ).rejects.toMatchObject({ problem: 'NETWORK' });
    broken = false;
    const before = new Map(attempts);
    await uploadTailVideo(same, { signal: signal(), onProgress: () => {}, deps });
    expect(attempts.get(1)).toBe(before.get(1));
    expect(attempts.get(2)).toBe(before.get(2));
    expect(deps.prepare).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.call).mock.calls.filter(([route]) => route === 'begin')).toHaveLength(1);
  });

  it('does not repeat a file the function refused, and starts it from nothing next time', async () => {
    const { deps } = harness();
    vi.mocked(deps.call).mockImplementation(async (route: string) => {
      if (route === 'begin') return { videoId: VIDEO.id, uploadId: 'u-1' } as never;
      if (route === 'parts') return { parts: [{ url: 'https://r2.example/1' }] } as never;
      throw new TeamApiError('UNSUPPORTED_MEDIA' as never, false);
    });
    const same = job();
    const failure = await uploadTailVideo(same, {
      signal: signal(),
      onProgress: () => {},
      deps
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TailUploadError);
    expect((failure as TailUploadError).problem).toBe('REFUSED');
    expect(vi.mocked(deps.call).mock.calls.filter(([route]) => route === 'complete')).toHaveLength(
      1
    );
    expect(same.upload).toBeUndefined();
  });

  it('names a refusal of the caller', async () => {
    const { deps } = harness();
    vi.mocked(deps.call).mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
    await expect(
      uploadTailVideo(job(), { signal: signal(), onProgress: () => {}, deps })
    ).rejects.toMatchObject({ problem: 'FORBIDDEN' });
  });
});
