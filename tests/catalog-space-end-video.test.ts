import { describe, expect, it, vi } from 'vitest';
import { spaceCatalogRequest } from '../supabase/functions/drive-ops/catalog-space-source';
import {
  spaceCatalogVideoAuthority,
  spaceVariantSettings,
  withRestitchTail
} from '../supabase/functions/drive-ops/catalog-space-variants';
import {
  createCatalogInitialVideoPlan,
  type CatalogInitialVideoPlan
} from '../supabase/functions/drive-ops/catalog-video-generation';
import { prepareLaunchCatalogVideoAdmission } from '../supabase/functions/drive-ops/launch-catalog-video';
import { parseCreateProductCatalogRequest } from '../supabase/functions/drive-ops/product-catalog';
import { launchConfig } from './fixtures/launches';
import type { LaunchConfig } from '../packages/shared/src/team/launches';

/**
 * 086: a catalog's variations may end with a video. The dialog's request (`restitchTail`) and a
 * Launch's catalog (`restitchTail`) put `endKind: 'video'` into the settings an R2 space's set
 * freezes; absent changes nothing, byte for byte; `image` takes a video end the space chose out.
 */

const id = (n: number) => '08600000-0000-4000-8000-' + String(n).padStart(12, '0');
const TEAM = id(1);
const VIDEO = id(2);
const ACTOR = id(5);
const INTENT = id(7);
const effective = {
  operation: 'restitch',
  startImageIds: [],
  endImageIds: [],
  fitMode: 'cover',
  startEnabled: true,
  endEnabled: true,
  finalDurationMode: 'random-40-50',
  customFinalDurationSeconds: 2700,
  sourceMode: 'drive',
  builtin: { version: 1, start: true, end: true },
  configured: true,
  updatedAt: null,
  updatedBy: null
};

const request = (overrides: Record<string, unknown> = {}) => ({
  teamId: TEAM,
  videoMaterialId: VIDEO,
  sourceLink: 'https://offer.example.test/?sub=1',
  productCount: 6,
  replacesMaterialId: null,
  idempotencyKey: 'product-catalog:08600000-0000-4000-8000-000000000099',
  catalogVideoProtocolVersion: 1,
  restitchEnabled: true,
  videoVariationCount: 3,
  videoPublication: { mode: 'immediate' },
  restitchDuration: { finalDurationMode: 'custom', customFinalDurationSeconds: 1800 },
  ...overrides
});

describe('the dialog’s request', () => {
  it('carries restitchTail: video into the plan’s preferences', () => {
    const parsed = parseCreateProductCatalogRequest(request({ restitchTail: 'video' }));
    expect(parsed.restitchTail).toBe('video');
    expect(spaceCatalogRequest(parsed).restitchTail).toBe('video');
    const plan = createCatalogInitialVideoPlan(
      parsed as never,
      6,
      Date.parse('2026-12-20T10:00:00Z')
    );
    expect(plan.preferences.restitchTail).toBe('video');
  });

  it('leaves a request without it exactly as it was', () => {
    const parsed = parseCreateProductCatalogRequest(request());
    expect(parsed).not.toHaveProperty('restitchTail');
    expect(spaceCatalogRequest(parsed)).not.toHaveProperty('restitchTail');
  });

  it('takes the explicit picture, and nothing else', () => {
    expect(parseCreateProductCatalogRequest(request({ restitchTail: 'image' })).restitchTail).toBe(
      'image'
    );
    for (const bad of ['audio', 1, null, true])
      expect(() => parseCreateProductCatalogRequest(request({ restitchTail: bad }))).toThrow();
  });

  it('refuses a video end without re-stitching, and without the protocol', () => {
    expect(() =>
      parseCreateProductCatalogRequest(
        request({ restitchEnabled: false, videoVariationCount: 1, restitchTail: 'video' })
      )
    ).toThrow();
    const noProtocol = request({ restitchTail: 'video' }) as Record<string, unknown>;
    for (const key of [
      'catalogVideoProtocolVersion',
      'restitchEnabled',
      'videoVariationCount',
      'videoPublication',
      'restitchDuration'
    ])
      delete noProtocol[key];
    expect(() => parseCreateProductCatalogRequest(noProtocol)).toThrow();
  });
});

describe('the settings a set freezes', () => {
  it('adds endKind only for a video end', () => {
    expect(spaceVariantSettings(effective, undefined, 'video')).toMatchObject({ endKind: 'video' });
    expect(spaceVariantSettings(effective, undefined, undefined)).not.toHaveProperty('endKind');
    expect(spaceVariantSettings(effective, undefined, 'image')).not.toHaveProperty('endKind');
  });

  it('an explicit picture takes the space’s own video end out; absent keeps it', () => {
    const spaceVideo = { ...effective, endKind: 'video' };
    expect(spaceVariantSettings(spaceVideo, undefined, undefined)).toMatchObject({
      endKind: 'video'
    });
    expect(spaceVariantSettings(spaceVideo, undefined, 'image')).not.toHaveProperty('endKind');
  });

  it('a picture end freezes the same bytes as before the feature', () => {
    const before = JSON.stringify(spaceVariantSettings(effective, undefined));
    expect(JSON.stringify(spaceVariantSettings(effective, undefined, 'image'))).toBe(before);
    expect(
      JSON.stringify(withRestitchTail(spaceVariantSettings(effective, undefined)!, undefined))
    ).toBe(before);
  });

  it('is what the space’s authority admits', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const rpc = vi.fn(async (name: string, parameters: Record<string, unknown>) => {
      calls.push([name, parameters]);
      if (name === 'service_space_catalog_variant_defaults') return effective;
      if (name === 'service_restitch_settings_for_end') return effective;
      if (name === 'service_catalog_publication_clock') return Date.now();
      if (name === 'service_admit_space_catalog_variants')
        return {
          setId: parameters.p_set,
          state: 'preparing',
          requestedCount: (parameters.p_requests as string[]).length,
          registeredCount: 0,
          variants: []
        };
      throw new Error(`unexpected rpc ${name}`);
    });
    const admit = async (extra: Record<string, unknown>) => {
      calls.length = 0;
      const plan: CatalogInitialVideoPlan = createCatalogInitialVideoPlan(
        parseCreateProductCatalogRequest(request(extra)) as never,
        6,
        Date.parse('2026-12-20T10:00:00Z')
      );
      const authority = spaceCatalogVideoAuthority({
        rpc,
        teamId: TEAM,
        actorId: ACTOR,
        sourceMaterialId: VIDEO,
        binding: { setId: null } as never
      });
      await authority.prepare({ intentId: INTENT, plan }).catch(() => undefined);
      return calls.find(([name]) => name === 'service_admit_space_catalog_variants')![1];
    };
    const picture = await admit({});
    const video = await admit({ restitchTail: 'video' });
    expect(picture.p_settings).not.toHaveProperty('endKind');
    expect(video.p_settings).toMatchObject({ endKind: 'video' });
    expect(video.p_settings_digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(video.p_settings_digest).not.toBe(picture.p_settings_digest);
  });
});

describe('a Launch’s catalog', () => {
  const catalog = (tail: boolean): LaunchConfig =>
    launchConfig({
      method: 'catalog',
      materialId: VIDEO,
      creativeAlias: 'IN1',
      creativeKind: 'video',
      creatives: [{ materialId: VIDEO, alias: 'IN1', copies: 4, pinned: null }],
      catalog: {
        productCount: 4,
        restitchEnabled: true,
        finalDurationMode: 'custom',
        customFinalDurationSeconds: 60,
        catalogVideoProtocolVersion: 1,
        videoVariationCount: 3,
        videoPublication: { mode: 'immediate' },
        ...(tail ? { restitchTail: 'video' } : {})
      }
    }) as LaunchConfig;
  const rpc = () =>
    vi.fn(async (name: string, _parameters?: Record<string, unknown>) =>
      name === 'service_restitch_settings_for_end'
        ? { data: effective, error: null }
        : name === 'service_catalog_publication_clock'
          ? { data: Date.now(), error: null }
          : { data: null, error: { message: 'unexpected' } }
    );

  it('freezes a video end in an R2 space', async () => {
    const admitted = await prepareLaunchCatalogVideoAdmission(
      { rpc: rpc() },
      { teamId: TEAM, actorId: ACTOR, config: catalog(true), spaceStorage: true }
    );
    expect(admitted.settings).toMatchObject({ endKind: 'video' });
    expect(admitted.plan.preferences.restitchTail).toBe('video');
  });

  it('freezes exactly what it did before for a picture end', async () => {
    const admitted = await prepareLaunchCatalogVideoAdmission(
      { rpc: rpc() },
      { teamId: TEAM, actorId: ACTOR, config: catalog(false), spaceStorage: true }
    );
    expect(admitted.settings).not.toHaveProperty('endKind');
    expect(admitted.plan.preferences).not.toHaveProperty('restitchTail');
  });

  it('makes the picture the Launch chose in a space whose own end is a video', async () => {
    const own = rpc();
    own.mockImplementation(async (name: string) =>
      name === 'service_restitch_settings_for_end'
        ? { data: { ...effective, endKind: 'video' }, error: null }
        : { data: Date.now(), error: null }
    );
    const admitted = await prepareLaunchCatalogVideoAdmission(
      { rpc: own },
      { teamId: TEAM, actorId: ACTOR, config: catalog(false), spaceStorage: true }
    );
    expect(admitted.settings).not.toHaveProperty('endKind');
    // Asked for the picture, so that the pictures behind it are counted too.
    expect(own).toHaveBeenCalledWith('service_restitch_settings_for_end', {
      p_team: TEAM,
      p_actor: ACTOR,
      p_end: 'image'
    });
  });
});
