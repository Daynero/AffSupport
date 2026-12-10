import { describe, expect, it, vi } from 'vitest';
import {
  executeLaunchCatalog,
  type LaunchCatalogExecutionDeps
} from '../supabase/functions/drive-ops/launch-catalog';
import { launchConfig, launchSources } from './fixtures/launches';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import { CatalogStepYield } from '../supabase/functions/drive-ops/creative-image-pool';

it.each([1, 2])(
  'keeps the server-accepted image contract %i when creating the child',
  async version => {
    const durable = await import('../supabase/functions/drive-ops/catalog-durable');
    const create = vi.spyOn(durable, 'createDurableProductCatalog').mockResolvedValueOnce({
      outcome: 'created',
      catalog: {} as never,
      videoShared: false
    });
    const rpc = vi.fn(async (name: string) => ({
      error: null,
      data:
        name === 'service_claim_launch_generation'
          ? {
              state: 'running',
              catalogImageContractVersion: version,
              fence: '2',
              config: launchConfig({ method: 'catalog' }),
              sources: launchSources,
              advertisingUrl: 'https://example.invalid/'
            }
          : name === 'service_restore_registered_launch_catalog'
            ? false
            : name === 'service_publish_launch_generation'
              ? { state: 'succeeded' }
              : null
    }));
    try {
      await executeLaunchCatalog(
        {
          service: { rpc },
          catalog: {} as LaunchCatalogExecutionDeps['catalog'],
          driveFor: vi.fn(),
          proveSource: vi.fn(),
          proveCatalog: vi.fn()
        },
        'team',
        'generation',
        'actor'
      );
      const payload = create.mock.calls[0]?.[3];
      expect(payload).toMatchObject({ idempotencyKey: 'launch:generation:catalog' });
      if (version === 2) expect(payload).toHaveProperty('catalogImageContractVersion', 2);
      else expect(payload).not.toHaveProperty('catalogImageContractVersion');
    } finally {
      create.mockRestore();
    }
  }
);

it('settles the exact registered child before mutable-source proof or provider work', async () => {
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
          ? true
          : name === 'service_publish_launch_generation'
            ? { state: 'succeeded' }
            : null
  }));
  const deps: LaunchCatalogExecutionDeps = {
    service: { rpc },
    catalog: {} as LaunchCatalogExecutionDeps['catalog'],
    driveFor: vi.fn(),
    proveSource: vi.fn(),
    proveCatalog: vi.fn()
  };
  expect(await executeLaunchCatalog(deps, 'team', 'generation', 'actor')).toEqual({
    state: 'succeeded'
  });
  expect(rpc.mock.calls.map(([name]) => name)).toEqual([
    'service_claim_launch_generation',
    'service_restore_registered_launch_catalog',
    'service_touch_launch_generation',
    'service_publish_launch_generation'
  ]);
  expect(deps.proveSource).not.toHaveBeenCalled();
  expect(deps.driveFor).not.toHaveBeenCalled();
});

it('refuses an uncertified restitch receipt before planning catalog resources or provider work', async () => {
  const rpc = vi.fn(async (name: string) => ({
    error: null,
    data:
      name === 'service_claim_launch_generation'
        ? {
            state: 'running',
            catalogImageContractVersion: 2,
            fence: '2',
            config: launchConfig({
              method: 'catalog',
              catalog: {
                productCount: 100,
                restitchEnabled: true,
                finalDurationMode: 'custom',
                customFinalDurationSeconds: 120
              }
            }),
            sources: launchSources,
            advertisingUrl: 'https://example.invalid/'
          }
        : name === 'service_restore_registered_launch_catalog'
          ? false
          : name === 'service_launch_restitch_receipt'
            ? { operationId: 'invalid', materialId: 'invalid' }
            : null
  }));
  const deps: LaunchCatalogExecutionDeps = {
    service: { rpc },
    catalog: {} as LaunchCatalogExecutionDeps['catalog'],
    driveFor: vi.fn(),
    proveSource: vi.fn(),
    proveCatalog: vi.fn()
  };
  await expect(executeLaunchCatalog(deps, 'team', 'generation', 'actor')).rejects.toMatchObject({
    code: 'INVALID_RESPONSE'
  });
  expect(rpc.mock.calls.some(([name]) => name === 'service_begin_catalog_intent')).toBe(false);
  expect(deps.driveFor).not.toHaveBeenCalled();
});

it('retries parent publication after a lost reply without recreating an already registered catalog', async () => {
  let publishCalls = 0;
  const rpc = vi.fn(async (name: string) => {
    if (name === 'service_publish_launch_generation') {
      publishCalls++;
      if (publishCalls === 1) throw new Error('lost publication reply');
      return { data: { state: 'succeeded' }, error: null };
    }
    return {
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
            ? true
            : null
    };
  });
  const deps: LaunchCatalogExecutionDeps = {
    service: { rpc },
    catalog: {} as LaunchCatalogExecutionDeps['catalog'],
    driveFor: vi.fn(),
    proveSource: vi.fn(),
    proveCatalog: vi.fn()
  };
  await expect(executeLaunchCatalog(deps, 'team', 'generation', 'actor')).rejects.toMatchObject({
    code: 'LAUNCH_INTERNAL_ERROR'
  });
  await expect(executeLaunchCatalog(deps, 'team', 'generation', 'actor')).resolves.toEqual({
    state: 'succeeded'
  });
  expect(publishCalls).toBe(2);
  expect(deps.proveSource).not.toHaveBeenCalled();
  expect(deps.driveFor).not.toHaveBeenCalled();
  expect(
    rpc.mock.calls.filter(([name]) => name === 'service_restore_registered_launch_catalog')
  ).toHaveLength(2);
});

it('passes the reserved final name through the coordinator binding before attaching the catalog', async () => {
  const durable = await import('../supabase/functions/drive-ops/catalog-durable');
  const create = vi
    .spyOn(durable, 'createDurableProductCatalog')
    .mockImplementationOnce(async deps => {
      expect(await deps.resolveSourceLink?.('creative_v8_catalog')).toBe(
        'https://example.invalid/?sub1=creative_v8_catalog'
      );
      return { outcome: 'created', catalog: {} as never, videoShared: false };
    });
  const rpc = vi.fn(async (name: string) => ({
    error: null,
    data:
      name === 'service_claim_launch_generation'
        ? {
            state: 'running',
            catalogImageContractVersion: 2,
            fence: '2',
            config: launchConfig({
              method: 'catalog',
              originalUrl: 'https://example.invalid/?sub1=old',
              subConfig: { schemaVersion: 1, sub1: ['catalogName'], sub2: [], sub3: [] }
            }),
            sources: {
              ...launchSources,
              schemaVersion: 1,
              agentRowId: launchConfig().agentRowId,
              offerId: launchConfig().offerId,
              buyerId: launchConfig().buyerId,
              materialId: launchConfig().materialId,
              catalogSettingsVersion: null
            },
            advertisingUrl: 'https://example.invalid/?sub1=old'
          }
        : name === 'service_restore_registered_launch_catalog'
          ? false
          : name === 'service_publish_launch_generation'
            ? { state: 'succeeded' }
            : null
  }));
  const deps: LaunchCatalogExecutionDeps = {
    service: { rpc },
    catalog: {} as LaunchCatalogExecutionDeps['catalog'],
    driveFor: vi.fn(),
    proveSource: vi.fn(),
    proveCatalog: vi.fn()
  };
  try {
    await expect(executeLaunchCatalog(deps, 'team', 'generation', 'actor')).resolves.toEqual({
      state: 'succeeded'
    });
    const names = rpc.mock.calls.map(([name]) => name);
    expect(names.indexOf('service_bind_launch_catalog_subs')).toBeLessThan(
      names.indexOf('service_attach_launch_catalog')
    );
    expect(create).toHaveBeenCalledOnce();
  } finally {
    create.mockRestore();
  }
});

it('combines parent progress and child checkpoint into one RPC while retaining both fences', async () => {
  const durable = await import('../supabase/functions/drive-ops/catalog-durable');
  const create = vi
    .spyOn(durable, 'createDurableProductCatalog')
    .mockImplementationOnce(async (_deps, store) => {
      await store.checkpoint(
        {
          id: 'intent',
          variant: 1,
          state: 'planned',
          fence: 'child-fence',
          attempt: 1,
          checkpoint: {},
          result: null,
          operationId: null
        },
        'child-owner',
        'created',
        { providerFileId: 'provider' }
      );
      return { outcome: 'created', catalog: {} as never, videoShared: false };
    });
  const rpc = vi.fn(async (name: string, _params?: Record<string, unknown>) => ({
    error: null,
    data:
      name === 'service_claim_launch_generation'
        ? {
            state: 'running',
            catalogImageContractVersion: 2,
            fence: 'parent-fence',
            config: launchConfig({ method: 'catalog' }),
            sources: launchSources,
            advertisingUrl: 'https://example.invalid/'
          }
        : name === 'service_restore_registered_launch_catalog'
          ? false
          : null
  }));
  try {
    await executeLaunchCatalog(
      {
        service: { rpc },
        catalog: {} as never,
        driveFor: vi.fn(),
        proveSource: vi.fn(),
        proveCatalog: vi.fn()
      },
      'team',
      'generation',
      'actor'
    );
    const combined = rpc.mock.calls.find(
      ([name]) => name === 'service_checkpoint_launch_catalog_intent_v1'
    );
    expect(combined?.[1]).toMatchObject({
      p_generation: 'generation',
      p_launch_fence: 'parent-fence',
      p_fence: 'child-fence',
      p_owner: 'child-owner',
      p_stage: 'catalog_sharing',
      p_checkpoint: { providerFileId: 'provider' }
    });
    expect(rpc.mock.calls.some(([name]) => name === 'service_checkpoint_catalog_intent')).toBe(
      false
    );
    expect(
      rpc.mock.calls.filter(
        ([name, params]) =>
          name === 'service_touch_launch_generation' && params?.p_stage === 'catalog_sharing'
      )
    ).toHaveLength(0);
  } finally {
    create.mockRestore();
  }
});

const claimedCatalog = (name: string) =>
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
      ? true
      : null;
const executionDeps = (rpc: LaunchCatalogExecutionDeps['service']['rpc']) => ({
  service: { rpc },
  catalog: {} as LaunchCatalogExecutionDeps['catalog'],
  driveFor: vi.fn(),
  proveSource: vi.fn(),
  proveCatalog: vi.fn()
});

it('leaves a generation whose lease moved to another executor running instead of stopping it', async () => {
  // Beta 2026-11-11 S9b: the losing executor stamped the winner's generation
  // with LEASE_MISMATCH, so a launch whose catalog was committed read as stopped.
  const rpc = vi.fn(async (name: string) =>
    name === 'service_publish_launch_generation'
      ? { data: null, error: { message: 'LEASE_MISMATCH' } }
      : { data: claimedCatalog(name), error: null }
  );
  await expect(
    executeLaunchCatalog(executionDeps(rpc), 'team', 'generation', 'actor')
  ).resolves.toEqual({ id: 'generation', state: 'running' });
  expect(rpc.mock.calls.map(([name]) => name)).not.toContain('service_interrupt_launch_generation');
});

it('persists a provider cooldown atomically when catalog source verification is rate limited', async () => {
  const rpc = vi.fn(async (name: string) => ({
    data: name === 'service_restore_registered_launch_catalog' ? false : claimedCatalog(name),
    error: null
  }));
  const deps = executionDeps(rpc);
  deps.proveSource.mockRejectedValue(
    new TeamFunctionError('RATE_LIMITED', {
      retryable: true,
      details: { retryAfterMs: 3_600_000 }
    })
  );
  await expect(executeLaunchCatalog(deps, 'team', 'generation', 'actor')).rejects.toMatchObject({
    code: 'RATE_LIMITED',
    details: { retryAfterMs: 3_600_000 }
  });
  expect(rpc).toHaveBeenCalledWith(
    'service_interrupt_launch_generation_with_backoff',
    expect.objectContaining({ p_code: 'RATE_LIMITED', p_retry_after_ms: 3_600_000, p_fence: '2' })
  );
  expect(deps.driveFor).not.toHaveBeenCalled();
});

it('still stops the generation with the real code for any other failure', async () => {
  const rpc = vi.fn(async (name: string) =>
    name === 'service_publish_launch_generation'
      ? { data: null, error: { message: 'NOT_FOUND' } }
      : { data: claimedCatalog(name), error: null }
  );
  await expect(
    executeLaunchCatalog(executionDeps(rpc), 'team', 'generation', 'actor')
  ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(rpc).toHaveBeenCalledWith(
    'service_interrupt_launch_generation',
    expect.objectContaining({ p_code: 'NOT_FOUND' })
  );
});

it('keeps the generation lease alive while a slow step runs and stops beating after it', async () => {
  vi.useFakeTimers();
  try {
    let release!: () => void;
    const slow = new Promise<void>(resolve => (release = resolve));
    const rpc = vi.fn(async (name: string) => {
      if (name === 'service_restore_registered_launch_catalog') await slow;
      return {
        data:
          name === 'service_publish_launch_generation'
            ? { state: 'succeeded' }
            : claimedCatalog(name),
        error: null
      };
    });
    const touches = () =>
      rpc.mock.calls.filter(([name]) => name === 'service_touch_launch_generation').length;
    const run = executeLaunchCatalog(executionDeps(rpc), 'team', 'generation', 'actor');
    await vi.advanceTimersByTimeAsync(130_000);
    expect(touches()).toBe(2);
    expect(rpc).toHaveBeenCalledWith(
      'service_touch_launch_generation',
      expect.objectContaining({ p_generation: 'generation', p_fence: '2', p_stage: 'preparing' })
    );
    release();
    await expect(run).resolves.toEqual({ state: 'succeeded' });
    const settled = touches();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(touches()).toBe(settled);
  } finally {
    vi.useRealTimers();
  }
});

it('hands a generation whose image step yielded straight on instead of stopping it (2026-11-25)', async () => {
  const durable = await import('../supabase/functions/drive-ops/catalog-durable');
  const create = vi
    .spyOn(durable, 'createDurableProductCatalog')
    .mockRejectedValueOnce(new CatalogStepYield());
  const rpc = vi.fn(async (name: string) => ({
    error: null,
    data: name === 'service_restore_registered_launch_catalog' ? false : claimedCatalog(name)
  }));
  try {
    await expect(
      executeLaunchCatalog(executionDeps(rpc), 'team', 'generation', 'actor')
    ).resolves.toEqual({ id: 'generation', state: 'running', yielded: true });
    expect(rpc).toHaveBeenCalledWith(
      'service_yield_launch_generation',
      expect.objectContaining({ p_generation: 'generation', p_fence: '2' })
    );
    const names = rpc.mock.calls.map(([name]) => name);
    expect(names).not.toContain('service_interrupt_launch_generation');
    expect(names).not.toContain('service_interrupt_launch_generation_with_backoff');
  } finally {
    create.mockRestore();
  }
});

describe('a picture pool not ready yet (production 2026-12-10, 20261231949100)', () => {
  const failing = async (
    code: string,
    waited: { data: unknown; error: { message: string } | null }
  ) => {
    const durable = await import('../supabase/functions/drive-ops/catalog-durable');
    const create = vi
      .spyOn(durable, 'createDurableProductCatalog')
      .mockRejectedValueOnce(new TeamFunctionError(code as 'GLOBAL_IMAGE_READINESS_UNKNOWN'));
    const rpc = vi.fn(async (name: string) =>
      name === 'service_wait_launch_generation_for_images'
        ? waited
        : {
            error: null,
            data:
              name === 'service_restore_registered_launch_catalog' ? false : claimedCatalog(name)
          }
    );
    const run = executeLaunchCatalog(executionDeps(rpc), 'team', 'generation', 'actor');
    return { run, rpc, restore: () => create.mockRestore() };
  };

  it.each(['GLOBAL_IMAGE_READINESS_UNKNOWN', 'GLOBAL_IMAGE_ALLOCATION_UNKNOWN'])(
    'waits on %s instead of stopping, and the run ends without an error',
    async code => {
      const { run, rpc, restore } = await failing(code, { data: 'waiting', error: null });
      try {
        await expect(run).resolves.toEqual({
          id: 'generation',
          state: 'interrupted',
          waiting: 'images'
        });
        expect(rpc).toHaveBeenCalledWith(
          'service_wait_launch_generation_for_images',
          expect.objectContaining({
            p_team: 'team',
            p_generation: 'generation',
            p_actor: 'actor',
            p_fence: '2',
            p_code: code
          })
        );
        const names = rpc.mock.calls.map(([name]) => name);
        expect(names).not.toContain('service_interrupt_launch_generation');
        expect(names).not.toContain('service_interrupt_launch_generation_with_backoff');
      } finally {
        restore();
      }
    }
  );

  it('says the pool is unavailable once the wait is over its bound', async () => {
    const { run, rpc, restore } = await failing('GLOBAL_IMAGE_READINESS_UNKNOWN', {
      data: 'stopped',
      error: null
    });
    try {
      await expect(run).rejects.toMatchObject({ code: 'GLOBAL_IMAGE_POOL_UNAVAILABLE' });
      expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
        'service_interrupt_launch_generation'
      );
    } finally {
      restore();
    }
  });

  it('stops as before on a database without the wait', async () => {
    const { run, rpc, restore } = await failing('GLOBAL_IMAGE_READINESS_UNKNOWN', {
      data: null,
      error: { message: 'Could not find the function' }
    });
    try {
      await expect(run).rejects.toMatchObject({ code: 'GLOBAL_IMAGE_READINESS_UNKNOWN' });
      expect(rpc).toHaveBeenCalledWith(
        'service_interrupt_launch_generation',
        expect.objectContaining({ p_code: 'GLOBAL_IMAGE_READINESS_UNKNOWN' })
      );
    } finally {
      restore();
    }
  });

  it('still stops at once on an empty pool', async () => {
    const { run, rpc, restore } = await failing('GLOBAL_IMAGE_POOL_UNAVAILABLE', {
      data: 'waiting',
      error: null
    });
    try {
      await expect(run).rejects.toMatchObject({ code: 'GLOBAL_IMAGE_POOL_UNAVAILABLE' });
      expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
        'service_wait_launch_generation_for_images'
      );
    } finally {
      restore();
    }
  });
});
