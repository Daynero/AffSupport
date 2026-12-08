import { afterEach, expect, it, vi } from 'vitest';
import {
  productCatalogName,
  type CatalogNameField,
  type LaunchNameBlock
} from '../packages/shared/src/team/launches/name-template';
import {
  freezeLaunchCatalogName,
  launchCatalogName
} from '../supabase/functions/drive-ops/launch-catalog-name';
import {
  executeLaunchCatalog,
  type LaunchCatalogExecutionDeps
} from '../supabase/functions/drive-ops/launch-catalog';
import { launchConfig, launchSources } from './fixtures/launches';

/*
 * Production 2026-12-07 (R2 space): while the launch was made the result said
 * `BD_6+1_v2_catalog`; the member copied it into Meta, and the catalog came out
 * `BD_6+12_v_catalog`. get_launch spelled the early name with the standing pattern; the catalog
 * step rendered the space's template, whose variation stood before its «_v» text. The name is
 * now rendered once, stored, shown from there and given to the catalog.
 */
const runTogether: LaunchNameBlock<CatalogNameField>[] = [
  { kind: 'field', field: 'creative' },
  { kind: 'field', field: 'creativeCount' },
  { kind: 'field', field: 'variant' },
  { kind: 'text', text: '_v' },
  { kind: 'text', text: '_catalog' }
];
const standing: LaunchNameBlock<CatalogNameField>[] = [
  { kind: 'field', field: 'creative' },
  { kind: 'field', field: 'creativeCount' },
  { kind: 'text', text: '_v' },
  { kind: 'field', field: 'variant' },
  { kind: 'text', text: '_catalog' }
];
const input = { fileName: 'BD_6.mp4', variant: 2, creativeCount: 2 };

afterEach(() => vi.restoreAllMocks());

it('renders the standing pattern and a template the same way the catalog step does', () => {
  expect(launchCatalogName(null, input)).toBe('BD_6+1_v2_catalog');
  expect(launchCatalogName(null, input)).toBe(productCatalogName('BD_6.mp4', 2, 1));
  expect(launchCatalogName(standing, input)).toBe('BD_6+1_v2_catalog');
  // Where «+12» came from: «+1» and the variation «2» side by side, «_v» left without a number.
  expect(launchCatalogName(runTogether, input)).toBe('BD_6+12_v_catalog');
  // Ten creatives and one variation would read the same «+91»: the editor now warns of it.
  expect(launchCatalogName(runTogether, { ...input, creativeCount: 10, variant: 1 })).toBe(
    'BD_6+91_v_catalog'
  );
  // A file's name has no «/» and no doubled spaces: the name plan would change it otherwise.
  expect(
    launchCatalogName(
      [
        { kind: 'field', field: 'creative' },
        { kind: 'text', text: ' TR  ' },
        { kind: 'field', field: 'date', format: 'DD/MM' }
      ],
      { ...input, date: '2026-12-07' }
    )
  ).toBe('BD_6 TR 07.12');
});

function service(stored: string | null, fail = false) {
  const rpc = vi.fn(async (name: string, params: Record<string, unknown>) => {
    if (fail) return { data: null, error: { message: 'boom' } };
    if (name === 'service_launch_catalog_name')
      return {
        data: { variant: 2, videoName: 'BD_6.mp4', creativeCount: 2, name: stored },
        error: null
      };
    if (name === 'service_freeze_launch_catalog_name')
      return { data: stored ?? params.p_name, error: null };
    return { data: null, error: null };
  });
  return { rpc };
}
const ids = { teamId: 'team', actorId: 'actor', generationId: 'generation', date: '2026-12-07' };

it('renders the name once with the generation’s frozen template and stores it', async () => {
  const s = service(null);
  const readNameTemplates = vi.fn(async () => ({
    version: '3',
    campaign: null,
    catalog: runTogether
  }));
  expect(await freezeLaunchCatalogName({ service: s, readNameTemplates }, ids)).toEqual({
    variant: 2,
    name: 'BD_6+12_v_catalog'
  });
  expect(readNameTemplates).toHaveBeenCalledWith('team', 'actor', 'generation');
  expect(s.rpc).toHaveBeenLastCalledWith('service_freeze_launch_catalog_name', {
    p_team: 'team',
    p_generation: 'generation',
    p_actor: 'actor',
    p_variant: 2,
    p_name: 'BD_6+12_v_catalog'
  });
});

it('keeps a stored name and never blocks when the server cannot answer', async () => {
  const kept = service('BD_6+1_v2_catalog');
  const readNameTemplates = vi.fn();
  expect(await freezeLaunchCatalogName({ service: kept, readNameTemplates }, ids)).toEqual({
    variant: 2,
    name: 'BD_6+1_v2_catalog'
  });
  expect(readNameTemplates).not.toHaveBeenCalled();
  expect(kept.rpc).toHaveBeenCalledTimes(1);
  expect(await freezeLaunchCatalogName({ service: service(null, true) }, ids)).toBeNull();
  // Without the template reader the template is unknown: nothing is stored.
  const unread = service(null);
  expect(await freezeLaunchCatalogName({ service: unread }, ids)).toBeNull();
  expect(unread.rpc).toHaveBeenCalledTimes(1);
});

it('names the catalog with the name shown during generation, before and after it is done', async () => {
  const durable = await import('../supabase/functions/drive-ops/catalog-durable');
  const create = vi.spyOn(durable, 'createDurableProductCatalog').mockResolvedValueOnce({
    outcome: 'created',
    catalog: {} as never,
    videoShared: false
  });
  const shown = 'BD_6+1_v2_catalog';
  const rpc = vi.fn(async (name: string) => ({
    error: null,
    data:
      name === 'service_claim_launch_generation'
        ? {
            state: 'running',
            catalogImageContractVersion: 2,
            fence: '2',
            config: launchConfig({ method: 'catalog' }),
            sources: launchSources,
            advertisingUrl: 'https://example.invalid/'
          }
        : name === 'service_restore_registered_launch_catalog'
          ? false
          : name === 'service_launch_catalog_name'
            ? { variant: 2, videoName: 'BD_6.mp4', creativeCount: 2, name: shown }
            : name === 'service_publish_launch_generation'
              ? { state: 'succeeded' }
              : null
  }));
  await executeLaunchCatalog(
    {
      service: { rpc },
      catalog: {} as LaunchCatalogExecutionDeps['catalog'],
      driveFor: vi.fn(),
      proveSource: vi.fn(),
      proveCatalog: vi.fn(),
      // The space's template changed since: the stored name still wins.
      readNameTemplates: async () => ({ version: '4', campaign: null, catalog: runTogether })
    },
    'team',
    'generation',
    'actor'
  ).catch(() => undefined);
  const deps = create.mock.calls[0]?.[0];
  expect(deps?.nameForCatalog?.(input)).toBe(shown);
  // A catalog that could not take the reserved number is named by the template as before.
  expect(deps?.nameForCatalog?.({ ...input, variant: 3 })).toBe('BD_6+13_v_catalog');
});
