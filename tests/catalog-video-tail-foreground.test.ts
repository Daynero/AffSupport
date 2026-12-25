import { describe, expect, it, vi } from 'vitest';
import { RESTITCH_TAIL_VIDEO_CAPABILITY } from '@video-compressor/shared';
import { catalogVideoFunctionBase } from '../supabase/functions/_shared/restitch-native.ts';
import { catalogVideoProcessGrants } from '../supabase/functions/drive-ops/catalog-video-process-grants.ts';
import { catalogVideoTailDraw } from '../supabase/functions/drive-ops/catalog-video-tail.ts';
import { parseCatalogVariantRecoveryInput } from '../supabase/functions/team-recovery/catalog-video-handler.ts';

// 086: a fast catalog with the web open takes the foreground path (`variant_process`). It must
// hand the agent the same video-tail candidates the background claim does.
const id = (n: number) => '86000000-0000-4000-8000-' + String(n).padStart(12, '0');
const native = {
  setId: id(1),
  nativeInstanceId: id(5),
  claimHash: 'h',
  protocolVersion: 1 as const
};
const child = { index: 0, requestId: id(10), operationId: id(50) };
const baseSettings = {
  configured: true,
  operation: 'restitch',
  sourceMode: 'drive',
  fitMode: 'cover',
  startDurationMode: 'one-frame',
  customStartDurationMs: 1,
  startEnabled: true,
  endEnabled: true,
  finalDurationMode: 'random-centered',
  finalDurationRangeSeconds: [600, 660],
  customFinalDurationSeconds: 2700
};
function service(settings: Record<string, unknown>) {
  return {
    rpc: vi.fn(async (name: string) => ({
      error: null,
      data:
        name === 'service_authorize_catalog_video_executor'
          ? {
              setId: id(1),
              teamId: id(2),
              actorId: id(3),
              executorId: id(4),
              epoch: 1,
              nativeInstanceId: id(5)
            }
          : name === 'service_read_catalog_video_process_context'
            ? {
                operationId: id(50),
                operationState: 'running',
                teamId: id(2),
                actorId: id(3),
                destinationFolderId: null,
                materialId: id(6),
                sourceVersion: '1',
                settings,
                settingsDigest: 'b'.repeat(64),
                sourceSizeBytes: 1024
              }
            : name === 'service_reserve_catalog_video_grants'
              ? {
                  sourceTicketId: id(70),
                  finalizeTicketId: id(71),
                  expiresAt: '2030-01-01T00:00:00.000Z',
                  acquisition: 0
                }
              : true
    }))
  };
}
const run = (settings: Record<string, unknown>, drawTail?: () => Promise<never>) =>
  catalogVideoProcessGrants(service(settings), native, {
    functionBase: catalogVideoFunctionBase('beta'),
    secret: 'synthetic-server-secret-'.repeat(3),
    drawTail,
    prepareAlias: async () => ({
      rootOperationId: id(50),
      selectionProtocol: 1 as const,
      defaults: { ...settings, finalDurationMode: 'custom' } as never
    })
  })(child);
const draw = { videos: [{ id: 'v' }], failures: 1 };

describe('video tail candidates on the foreground path', () => {
  it('adds candidates only for a video end', async () => {
    const drawTail = vi.fn(async () => draw as never);
    const video = await run({ ...baseSettings, endKind: 'video' }, drawTail);
    expect(drawTail).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: id(2), actorId: id(3) })
    );
    expect(video.options).toMatchObject({
      tailVideos: draw.videos,
      tailDraw: { candidates: 1, failures: 1 }
    });
    drawTail.mockClear();
    const image = await run({ ...baseSettings, endKind: 'image' }, drawTail);
    expect(drawTail).not.toHaveBeenCalled();
    expect(image.options).not.toHaveProperty('tailVideos');
  });

  it('leaves candidates out when the draw throws or none is configured', async () => {
    const failing = await run({ ...baseSettings, endKind: 'video' }, async () => {
      throw new Error('boom');
    });
    expect(failing.options).not.toHaveProperty('tailVideos');
    expect((await run({ ...baseSettings, endKind: 'video' })).options).not.toHaveProperty(
      'tailVideos'
    );
  });

  it('builds a draw only for an agent that said it can cut a video tail', () => {
    const endpoints = { sourceUrl: 'https://x/source', tailUrl: 'https://x/tail' };
    const rpc = service(baseSettings) as never;
    expect(catalogVideoTailDraw(rpc, RESTITCH_TAIL_VIDEO_CAPABILITY, endpoints)).toBeTypeOf(
      'function'
    );
    expect(
      catalogVideoTailDraw(rpc, RESTITCH_TAIL_VIDEO_CAPABILITY - 1, endpoints)
    ).toBeUndefined();
    expect(catalogVideoTailDraw(rpc, undefined, endpoints)).toBeUndefined();
    expect(catalogVideoTailDraw(rpc, RESTITCH_TAIL_VIDEO_CAPABILITY, undefined)).toBeUndefined();
  });

  it('a draw whose rpc fails answers null, never throws', async () => {
    const failing = { rpc: vi.fn(async () => ({ error: { message: 'x' }, data: null })) } as never;
    const drawTail = catalogVideoTailDraw(failing, RESTITCH_TAIL_VIDEO_CAPABILITY, {
      sourceUrl: 'https://x/source',
      tailUrl: 'https://x/tail'
    })!;
    const result = await drawTail({ teamId: id(2), actorId: id(3) });
    expect(result === null || result.videos.length === 0).toBe(true);
  });

  it('the process input keeps tailVideo and no other action does', () => {
    const body = {
      nativeInstanceId: id(5),
      setId: id(1),
      index: 0,
      requestId: id(10),
      operationId: id(50),
      variantProtocolVersion: 1,
      tailVideo: RESTITCH_TAIL_VIDEO_CAPABILITY
    };
    expect(parseCatalogVariantRecoveryInput('variant_process', body)).toMatchObject({
      tailVideo: RESTITCH_TAIL_VIDEO_CAPABILITY
    });
    expect(parseCatalogVariantRecoveryInput('variant_dispatch', body)).not.toHaveProperty(
      'tailVideo'
    );
    expect(
      parseCatalogVariantRecoveryInput('variant_process', { ...body, tailVideo: 'x' })
    ).not.toHaveProperty('tailVideo');
  });
});
