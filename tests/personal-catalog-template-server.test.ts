import { describe, expect, it, vi } from 'vitest';
import {
  personalCatalogTemplate,
  PERSONAL_CATALOG_TEMPLATE_MAX_BYTES
} from '../supabase/functions/drive-ops/launch-name-templates';
import { generateLaunch } from '../supabase/functions/drive-ops/launches';
import { admitQuickCatalogs } from '../supabase/functions/drive-ops/quick-catalogs';
import { launchConfig, launchSources } from './fixtures/launches';

/*
 * 1.8.2 feedback: in a team the catalog name template was one for all, and everyone wanted their
 * own. A member's own template comes with a launch or a quick catalog batch and is frozen with it
 * in place of the space's (20261231960000). One that is not a catalog template is no template:
 * the space's names the catalog, and the request is not refused for it.
 */

const own = [
  { kind: 'text', text: 'MY_' },
  { kind: 'field', field: 'creative' },
  { kind: 'separator', text: ' ' },
  { kind: 'field', field: 'date', format: 'DD/MM' }
];

describe('the own catalog template', () => {
  it('is read by the same parser as the space’s, keeping only what a block is', () => {
    expect(personalCatalogTemplate(own)).toEqual(own);
    expect(
      personalCatalogTemplate([{ kind: 'field', field: 'creative', note: 'x', format: undefined }])
    ).toEqual([{ kind: 'field', field: 'creative' }]);
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['an empty list', []],
    ['a campaign field', [{ kind: 'field', field: 'budget' }]],
    ['a wrong format', [{ kind: 'field', field: 'creative', format: 'usd' }]],
    ['empty text', [{ kind: 'text', text: '' }]],
    ['too many blocks', Array.from({ length: 101 }, () => ({ kind: 'text', text: 'a' }))],
    ['not a list', { kind: 'text', text: 'a' }]
  ])('is none for %s', (_label, value) => {
    expect(personalCatalogTemplate(value)).toBeNull();
  });

  it('is none past its size limit, which the database checks too', () => {
    const big = Array.from({ length: 40 }, () => ({ kind: 'text', text: 'ж'.repeat(200) }));
    expect(new TextEncoder().encode(JSON.stringify(big)).length).toBeGreaterThan(
      PERSONAL_CATALOG_TEMPLATE_MAX_BYTES
    );
    expect(personalCatalogTemplate(big)).toBeNull();
  });
});

const ACTOR = '75000000-0000-4000-8000-000000000001';
const input = {
  teamId: '75000000-0000-4000-8000-000000000002',
  launchId: '75000000-0000-4000-8000-000000000003',
  expectedVersion: '2',
  requestKey: 'own-template-request'
};
function launch(
  method: 'catalog' | 'other',
  templates: unknown = { version: '4', campaign: null, catalog: null }
) {
  const cfg = launchConfig({ method });
  const service = vi.fn(async (name: string, _args: Record<string, unknown>) => ({
    error: null,
    data:
      name === 'service_launch_sources'
        ? {
            ...launchSources,
            schemaVersion: 1,
            agentRowId: cfg.agentRowId,
            offerId: cfg.offerId,
            buyerId: cfg.buyerId,
            materialId: cfg.materialId,
            catalogSettingsVersion: null
          }
        : name === 'service_accept_launch_generation'
          ? { id: 'generation', fence: '1', state: 'accepted' }
          : name === 'service_publish_launch_generation'
            ? { id: 'generation', state: 'succeeded' }
            : null
  }));
  const deps = {
    caller: {
      rpc: vi.fn(async (name: string) => ({
        error: null,
        data:
          name === 'find_launch_generation'
            ? null
            : { id: input.launchId, version: '2', draft: cfg }
      }))
    },
    service: { rpc: service },
    catalogReady: async () => undefined,
    readNameTemplates: vi.fn(async () => templates as never)
  };
  const preview = () =>
    (
      service.mock.calls.find(([name]) => name === 'service_accept_launch_generation')![1] as {
        p_preview: Record<string, unknown>;
      }
    ).p_preview;
  return { deps, preview };
}

describe('a launch', () => {
  it('freezes the own catalog template with its generation', async () => {
    const f = launch('catalog');
    await generateLaunch(f.deps, { ...input, catalogNameTemplate: own }, ACTOR);
    expect(f.preview()).toMatchObject({ nameTemplateVersion: '4', catalogNameTemplate: own });
  });

  it('is named by the space’s template when the own one is unusable', async () => {
    const f = launch('catalog');
    await generateLaunch(
      f.deps,
      { ...input, catalogNameTemplate: [{ kind: 'field', field: 'budget' }] },
      ACTOR
    );
    expect(f.preview()).toHaveProperty('nameTemplateVersion', '4');
    expect(f.preview()).not.toHaveProperty('catalogNameTemplate');
  });

  it('sends it for a space without saved templates too', async () => {
    const f = launch('catalog', null);
    await generateLaunch(f.deps, { ...input, catalogNameTemplate: own }, ACTOR);
    expect(f.preview()).toMatchObject({ nameTemplateVersion: null, catalogNameTemplate: own });
  });

  it('sends nothing for a launch without a catalog', async () => {
    const f = launch('other');
    await generateLaunch(f.deps, { ...input, catalogNameTemplate: own }, ACTOR);
    expect(f.preview()).not.toHaveProperty('catalogNameTemplate');
  });
});

describe('a quick catalog batch', () => {
  const teamId = 'c0790000-0000-4000-8000-000000000001';
  const attemptKey = 'c0790000-0000-4000-8000-000000000003';
  const row = {
    videoMaterialId: 'c0790000-0000-4000-8000-000000000004',
    sourceLink: 'https://example.invalid/',
    productCount: 10
  };
  const sent = async (catalogNameTemplate: unknown) => {
    const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      data: { attemptKey },
      error: null
    }));
    await admitQuickCatalogs({ rpc }, ACTOR, {
      teamId,
      attemptKey,
      rows: [row, row],
      catalogNameTemplate
    });
    return (rpc.mock.calls[0]![1] as { p_requests: Record<string, unknown>[] }).p_requests;
  };

  it('sends the own template with every row', async () => {
    for (const request of await sent(own)) expect(request.catalogNameTemplate).toEqual(own);
  });

  it('sends none when it is unusable, and the space’s names the catalogs', async () => {
    for (const request of await sent([{ kind: 'text', text: '' }]))
      expect(request).not.toHaveProperty('catalogNameTemplate');
    for (const request of await sent(undefined))
      expect(request).not.toHaveProperty('catalogNameTemplate');
  });
});
