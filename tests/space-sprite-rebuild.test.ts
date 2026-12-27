// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SpaceDerivativeBucket } from '../supabase/functions/space-storage/derivatives';
import {
  claimSpriteRebuild,
  finishSpriteRebuild,
  rebuiltSprites,
  stageSpriteRebuild
} from '../supabase/functions/space-storage/sprite-rebuild';
import {
  rebuildOneSprite,
  type SpriteRebuildDeps
} from '../apps/web/src/team/storage/useSpriteRebuilder';
import {
  forgetRebuiltSprites,
  markSpriteRebuilt,
  spriteRecipeOf
} from '../apps/web/src/team/storage/spriteRecipes';
import type { SpaceSpriteRebuild } from '../apps/web/src/api/space-storage';

/*
 * Owner, 2026-12-05: «нема повної промотки, як на інших відео». R2 videos whose hover frames came
 * out as two pictures (an early browser's ten copies of one frame, or the agent's frames on a
 * held last picture) have them made again by a member's open page, under a lease, and the new
 * sprite lands at recipe 2, under a key no browser has kept.
 */

const id = (n: number) => `05746200-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEAM = id(1);
const ACTOR = id(2);
const OBJECT = id(3);
const CLAIM = id(4);
const MATERIAL = id(5);
const CONTENT = 'c'.repeat(64);
const TOKEN = 'T'.repeat(43);

function webp(width: number, height: number, bytes = 64): Uint8Array {
  const out = new Uint8Array(Math.max(bytes, 30));
  out.set(new TextEncoder().encode('RIFF'), 0);
  out.set(new TextEncoder().encode('WEBPVP8X'), 8);
  out[16] = 10;
  const w = width - 1;
  const h = height - 1;
  out.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff], 24);
  out.set([h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 27);
  return out;
}

const SPRITE = {
  variant: 'sprite' as const,
  contentType: 'image/webp' as const,
  bytes: 64,
  width: 1600,
  height: 360,
  md5: 'a'.repeat(32)
};

function world(answers: Record<string, unknown> = {}) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    if (name in answers) return answers[name];
    if (name === 'service_space_sprite_rebuild_lease')
      return { objectId: OBJECT, claimId: CLAIM, contentId: CONTENT };
    if (name === 'service_finish_space_sprite_rebuild')
      return {
        state: (args.p_input as { outcome: string }).outcome === 'ready' ? 'ready' : 'pending',
        contentId: CONTENT
      };
    throw new Error(`unexpected rpc ${name}`);
  });
  const copies: Array<[string, string]> = [];
  const bucket: SpaceDerivativeBucket = {
    signPut: vi.fn(async key => ({
      url: `https://r2.test/${key}`,
      contentMd5: 'qqqqqqqqqqqqqqqqqqqqqq==',
      expiresAt: '2026-12-06T00:00:00Z'
    })),
    head: vi.fn(async (key: string) =>
      key.includes('/u/') ? { bytes: 64, etag: '"x"', contentType: 'image/webp' } : null
    ),
    rangeGet: vi.fn(async () => webp(1600, 360)),
    copy: vi.fn(async (source: string, target: string) => {
      copies.push([source, target]);
    }),
    remove: vi.fn(async () => undefined)
  };
  const deps = {
    actorId: ACTOR,
    rpc,
    bucket,
    journal: vi.fn(async () => true),
    operationId: 'journal',
    client: { kind: 'web' as const, version: 'test' },
    token: () => TOKEN
  };
  return {
    deps,
    calls,
    copies,
    of: (name: string) => calls.filter(([n]) => n === name).map(([, a]) => a)
  };
}

describe('the server', () => {
  it('leases the next file to the member, with a token only the page holds', async () => {
    const f = world({
      service_claim_space_sprite_rebuild: {
        objectId: OBJECT,
        claimId: CLAIM,
        materialId: MATERIAL,
        name: 'TR_30.mp4',
        contentId: CONTENT,
        contentType: 'video/mp4',
        bytes: '32637091',
        leaseUntil: '2026-12-05T12:10:00Z'
      }
    });
    const { job } = await claimSpriteRebuild({ teamId: TEAM }, f.deps as never);
    expect(job).toMatchObject({ objectId: OBJECT, materialId: MATERIAL, leaseToken: TOKEN });
    const sent = f.of('service_claim_space_sprite_rebuild')[0]!;
    expect(sent.p_actor).toBe(ACTOR);
    expect(sent.p_lease_hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(sent.p_lease_hash).not.toContain(TOKEN);
  });

  it('answers no job when none waits', async () => {
    const f = world({ service_claim_space_sprite_rebuild: null });
    await expect(claimSpriteRebuild({ teamId: TEAM }, f.deps as never)).resolves.toEqual({
      job: null
    });
  });

  it('stages only a sprite, under the lease’s own staging key', async () => {
    const f = world();
    const lease = { teamId: TEAM, objectId: OBJECT, leaseToken: TOKEN };
    const { derivatives } = await stageSpriteRebuild(
      { ...lease, derivative: SPRITE },
      f.deps as never
    );
    expect(derivatives[0]!.url).toBe(`https://r2.test/t/${TEAM}/u/${CLAIM}/sprite`);
    await expect(
      stageSpriteRebuild({ ...lease, derivative: { ...SPRITE, variant: 'tile' } }, f.deps as never)
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('moves a checked sprite to recipe 2 and records it; the old one is not touched', async () => {
    const f = world();
    const answer = await finishSpriteRebuild(
      { teamId: TEAM, objectId: OBJECT, leaseToken: TOKEN, outcome: 'ready', derivative: SPRITE },
      f.deps as never
    );
    expect(answer).toEqual({ state: 'ready', contentId: CONTENT });
    expect(f.copies).toEqual([[`t/${TEAM}/u/${CLAIM}/sprite`, `t/${TEAM}/d/${CONTENT}/2/sprite`]]);
    expect(f.of('service_finish_space_sprite_rebuild')[0]).toMatchObject({
      p_actor: ACTOR,
      p_object: OBJECT,
      p_input: {
        outcome: 'ready',
        derivative: { variant: 'sprite', bytes: 64, width: 1600, height: 360 }
      }
    });
  });

  it('a sprite whose bytes are not what was declared is a failed attempt, not a new sprite', async () => {
    const f = world();
    await finishSpriteRebuild(
      {
        teamId: TEAM,
        objectId: OBJECT,
        leaseToken: TOKEN,
        outcome: 'ready',
        derivative: { ...SPRITE, width: 1500 }
      },
      f.deps as never
    );
    expect(f.copies).toEqual([]);
    expect(f.of('service_finish_space_sprite_rebuild')[0]).toMatchObject({
      p_input: { outcome: 'failed', errorCode: 'DERIVATIVE_REJECTED' }
    });
  });

  it('reads which files have their frames made again', async () => {
    const f = world({ service_space_rebuilt_sprites: [CONTENT, 7] });
    await expect(rebuiltSprites({ teamId: TEAM }, f.deps as never)).resolves.toEqual({
      contentIds: [CONTENT]
    });
  });
});

describe('the page', () => {
  afterEach(() => forgetRebuiltSprites());

  const job: SpaceSpriteRebuild = {
    teamId: TEAM,
    objectId: OBJECT,
    materialId: MATERIAL,
    name: 'TR_30.mp4',
    contentId: CONTENT,
    contentType: 'video/mp4',
    bytes: '5',
    leaseToken: TOKEN,
    leaseUntil: '2026-12-05T12:10:00Z'
  };

  function deps(overrides: Partial<SpriteRebuildDeps> = {}) {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Response(null, { status: 200 })
        : new Response('video', {
            status: 206,
            headers: { 'content-range': 'bytes 0-4/5', 'content-type': 'video/mp4' }
          })
    );
    const value: SpriteRebuildDeps = {
      sourceUrl: vi.fn(async () => 'https://files.test/t/o/source?g=grant'),
      fetch: fetcher as unknown as typeof fetch,
      wait: vi.fn(async () => undefined),
      make: vi.fn(async () => ({
        derivatives: [{ ...SPRITE, blob: new Blob(['sprite']) }],
        media: { durationMs: 1000, width: 1080, height: 1920 },
        unsupported: false
      })),
      stage: vi.fn(async () => [
        {
          variant: 'sprite' as const,
          url: 'https://r2.test/staging',
          contentMd5: 'qqqqqqqqqqqqqqqqqqqqqq==',
          contentType: 'image/webp' as const,
          expiresAt: '2026-12-06T00:00:00Z'
        }
      ]),
      finish: vi.fn(async (_job, outcome) => ({
        state: outcome.outcome === 'ready' ? 'ready' : 'pending'
      })),
      rebuilt: markSpriteRebuilt,
      ...overrides
    };
    return { value, fetcher };
  }

  it('draws the ten frames from the file, hands the sprite in, and asks for it at recipe 2', async () => {
    const d = deps();
    expect(spriteRecipeOf(TEAM, CONTENT)).toBe(1);
    await expect(rebuildOneSprite(job, d.value)).resolves.toBe('ready');
    expect(d.value.make).toHaveBeenCalledWith(expect.objectContaining({ size: 5 }), {
      contentType: 'video/mp4',
      slots: ['sprite']
    });
    const put = d.fetcher.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    expect(put[1]!.headers).toEqual({
      'Content-MD5': 'qqqqqqqqqqqqqqqqqqqqqq==',
      'Content-Type': 'image/webp'
    });
    // What the new frames cover goes with them; this file's maker told none.
    expect(d.value.finish).toHaveBeenCalledWith(job, {
      outcome: 'ready',
      derivative: SPRITE,
      spriteSpanMs: null
    });
    expect(spriteRecipeOf(TEAM, CONTENT)).toBe(2);
  });

  it('a file the browser cannot draw hands the job back with the reason', async () => {
    const d = deps({
      make: vi.fn(async () => ({ derivatives: [], media: null, unsupported: true }))
    });
    await expect(rebuildOneSprite(job, d.value)).resolves.toBe('failed');
    expect(d.value.finish).toHaveBeenCalledWith(job, {
      outcome: 'failed',
      errorCode: 'DERIVATIVE_UNSUPPORTED'
    });
    expect(spriteRecipeOf(TEAM, CONTENT)).toBe(1);
  });

  it('a source the files host refuses is not drawn at all', async () => {
    const d = deps({
      fetch: vi.fn(async () => new Response(null, { status: 401 })) as unknown as typeof fetch
    });
    await expect(rebuildOneSprite(job, d.value)).resolves.toBe('failed');
    expect(d.value.make).not.toHaveBeenCalled();
    expect(d.value.finish).toHaveBeenCalledWith(job, {
      outcome: 'failed',
      errorCode: 'SOURCE_UNAVAILABLE'
    });
    // A refused grant is replaced once before the file is given up.
    expect(d.value.sourceUrl).toHaveBeenCalledTimes(2);
    expect(d.value.sourceUrl).toHaveBeenLastCalledWith(TEAM, MATERIAL, true);
  });

  it('reads the original in ranges past the browser cache, and reads a cut range again', async () => {
    // next, 2026-12-05: one read of the whole file was cut after its 200 («Failed to fetch»).
    let reads = 0;
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return new Response(null, { status: 200 });
      reads += 1;
      if (reads === 1) throw new TypeError('Failed to fetch');
      return new Response('video', { status: 206 });
    });
    const d = deps({ fetch: fetcher as unknown as typeof fetch });
    await expect(rebuildOneSprite(job, d.value)).resolves.toBe('ready');
    const source = fetcher.mock.calls.filter(([, init]) => init?.method !== 'PUT');
    expect(source).toHaveLength(2);
    expect(source[1]![1]).toMatchObject({
      headers: { Range: 'bytes=0-4' },
      cache: 'no-store',
      credentials: 'omit'
    });
    expect(d.value.wait).toHaveBeenCalledWith(1_000);
  });

  it('names the step that failed and says why in the console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const d = deps({
      fetch: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch
    });
    await expect(rebuildOneSprite(job, d.value)).resolves.toBe('failed');
    expect(d.value.finish).toHaveBeenCalledWith(job, {
      outcome: 'failed',
      errorCode: 'SOURCE_READ_FAILED'
    });
    expect(warn).toHaveBeenCalledWith('[sprite-rebuild]', 'SOURCE_READ_FAILED', {
      objectId: OBJECT,
      step: 'SOURCE_READ',
      error: 'TypeError: Failed to fetch'
    });
    const drawing = deps({
      make: vi.fn(async () => {
        throw new Error('decoder gone');
      })
    });
    await rebuildOneSprite(job, drawing.value);
    expect(drawing.value.finish).toHaveBeenCalledWith(job, {
      outcome: 'failed',
      errorCode: 'DRAW_FAILED'
    });
    warn.mockRestore();
  });
});
