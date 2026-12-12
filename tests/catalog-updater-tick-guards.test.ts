import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import {
  DRIVE_HANDBACK_LIMIT,
  DRIVE_HANDBACK_MS,
  DRIVE_HANDBACK_RECLAIMS,
  driveUnavailable,
  handBackDriveClaims,
  readDriveAccess,
  tickStep
} from '../supabase/functions/catalog-updater/tick-guards';
import {
  GROW_COUNT_MAX,
  parseGrowCount,
  runCatalogUpdaterTick,
  type CatalogUpdaterDeps
} from '../supabase/functions/catalog-updater/worker';

/**
 * catalog-flow plan 2.7б/2.7в. A step before the rounds that threw (the publication scheduler,
 * Drive's gate and client, the variant targets, the reconciliation claim) ended the whole
 * per-minute tick: no round opened in any space. And a catalog told to add more than 50 products
 * failed every round on the edge function's own limit, while the database and the page allow
 * 2 500.
 */

const FEED = 'f'.repeat(32);
const SECRET = 's'.repeat(40);

function claimedRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    catalog_material_id: id,
    team_id: 'team',
    attempts: 1,
    update_count: 0,
    product_count: 3,
    source_link: 'https://offer.example.test/?sub=1',
    video_link: 'https://drive.google.com/file/d/video/view?usp=sharing',
    settings_snapshot: {
      title: 'Polo',
      description: 'Knit',
      price: 10,
      imageLink: 'https://img.example.test/a.png'
    },
    drive_file_id: `drive-${id}`,
    resource_key: null,
    credential_id: 'cred',
    ...overrides
  };
}
const feedRow = (id: string) =>
  claimedRow(id, { drive_file_id: null, credential_id: null, feed_id: FEED, feed_revision: 2 });

describe('a step before the rounds', () => {
  it('answers its fallback and logs, instead of throwing', async () => {
    const log = vi.fn();
    await expect(
      tickStep(
        'variant targets',
        async () => Promise.reject(new Error('INVALID_RESPONSE')),
        null,
        log
      )
    ).resolves.toBeNull();
    expect(log).toHaveBeenCalledWith(
      '[catalog-updater] step pending',
      'variant targets INVALID_RESPONSE'
    );
    // A step that throws before it returns a promise is caught the same way.
    await expect(
      tickStep(
        'claim',
        () => {
          throw new TeamFunctionError('DRIVE_UNAVAILABLE');
        },
        [] as unknown[],
        log
      )
    ).resolves.toEqual([]);
    await expect(tickStep('ok', async () => 7, null, log)).resolves.toBe(7);
    expect(log).toHaveBeenCalledTimes(2);
  });
});

describe('Drive access for a tick', () => {
  const env = (values: Record<string, string>) => (name: string) => values[name];
  const pass = () => undefined;

  it('is there with the gate passed and both client values', () => {
    expect(
      readDriveAccess(
        env({
          GOOGLE_CLIENT_ID: 'id',
          GOOGLE_CLIENT_SECRET: 'secret',
          DRIVE_OAUTH_MODE: 'verified'
        }),
        pass
      )
    ).toEqual({
      available: true,
      config: {
        clientId: 'id',
        clientSecret: 'secret',
        oauthMode: 'verified',
        signals: { siteUrl: undefined }
      }
    });
  });

  it('is reported missing, never thrown, when the gate refuses or a client value is absent', () => {
    const refuse = () => {
      throw new TeamFunctionError('OAUTH_APPROVAL_REQUIRED');
    };
    const full = env({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
    expect(readDriveAccess(full, refuse)).toEqual({
      available: false,
      code: 'OAUTH_APPROVAL_REQUIRED'
    });
    expect(readDriveAccess(env({ GOOGLE_CLIENT_ID: 'id' }), pass)).toEqual({
      available: false,
      code: 'DRIVE_UNAVAILABLE'
    });
    expect(readDriveAccess(env({ GOOGLE_CLIENT_SECRET: 'secret' }), pass)).toEqual({
      available: false,
      code: 'DRIVE_UNAVAILABLE'
    });
  });

  it('refuses every Drive call honestly when it is missing', async () => {
    await expect(driveUnavailable()).rejects.toMatchObject({
      code: 'DRIVE_UNAVAILABLE',
      retryable: true
    });
  });
});

describe('claimed rounds without Drive', () => {
  it('hands a Drive catalog back and keeps the R2 and unreadable ones', async () => {
    const defer = vi.fn(async () => true);
    const log = vi.fn();
    const unreadable = { catalog_material_id: 'broken' };
    const kept = await handBackDriveClaims(
      [claimedRow('drive'), feedRow('r2'), unreadable],
      defer,
      log
    );
    expect(kept).toEqual([feedRow('r2'), unreadable]);
    expect(defer).toHaveBeenCalledExactlyOnceWith('drive');
    expect(log).toHaveBeenCalledWith(
      '[catalog-updater] Drive round handed back',
      'drive DRIVE_UNAVAILABLE'
    );
  });

  it('a deferral that fails leaves the lease to run out, nothing recorded', async () => {
    const log = vi.fn();
    await expect(
      handBackDriveClaims([claimedRow('drive')], async () => Promise.reject(new Error('x')), log)
    ).resolves.toEqual([]);
    expect(log).toHaveBeenCalledWith(
      '[catalog-updater] Drive round left to its lease',
      'drive DRIVE_UNAVAILABLE'
    );
  });

  it('waits ten minutes, what the database holds a deferral to', () => {
    expect(DRIVE_HANDBACK_MS).toBe(600_000);
  });

  it('says so when the round has been handed back long enough and its failure is recorded', async () => {
    const log = vi.fn();
    await expect(
      handBackDriveClaims([claimedRow('drive')], async () => 'recorded' as const, log)
    ).resolves.toEqual([]);
    expect(log).toHaveBeenCalledWith(
      '[catalog-updater] Drive round failed: Drive stayed unavailable',
      'drive DRIVE_UNAVAILABLE'
    );
    expect(DRIVE_HANDBACK_LIMIT).toBe(6);
  });
});

describe('the number of products a round adds (2.7в)', () => {
  it('takes anything from 1 to 2 500, what the database and the page allow', () => {
    expect(GROW_COUNT_MAX).toBe(2_500);
    expect(parseGrowCount(null)).toBeNull();
    expect(parseGrowCount(1)).toBe(1);
    expect(parseGrowCount(50)).toBe(50);
    expect(parseGrowCount(51)).toBe(51);
    expect(parseGrowCount(2_500)).toBe(2_500);
  });

  it('refuses an answer that is not such a number', () => {
    for (const broken of [0, -1, 2_501, 2.5, '51', undefined, Number.NaN])
      expect(() => parseGrowCount(broken)).toThrow(TeamFunctionError);
  });

  function growing(count: number) {
    const deps: CatalogUpdaterDeps = {
      workerId: 'worker',
      openRounds: vi.fn(async () => 1),
      claim: vi
        .fn()
        .mockResolvedValueOnce([claimedRow('a', { grow_products: true })])
        .mockResolvedValue([]),
      driveFor: vi.fn(async () => ({
        updateConvertedFile: vi.fn(async (input: { fileId: string }) => ({
          id: input.fileId,
          mimeType: 'application/vnd.google-apps.spreadsheet',
          version: '2',
          trashed: false
        })),
        getFile: vi.fn(async () => ({
          mimeType: 'application/vnd.google-apps.spreadsheet',
          version: '2',
          trashed: false,
          appProperties: {}
        }))
      })) as never,
      // The database's answer, through the edge function's own check.
      readGrowCount: vi.fn(async () => parseGrowCount(count)),
      progress: vi.fn(async () => true),
      beginWrite: vi.fn(async () => true),
      finishWrite: vi.fn(async () => true),
      recordChanges: vi.fn(async () => true),
      complete: vi.fn(async () => true),
      retry: vi.fn(async () => true),
      unknown: vi.fn(async () => true),
      markNeedsReauth: vi.fn(async () => undefined),
      claimRetired: vi.fn(async () => []),
      authorizeCleanup: vi.fn(async () => true),
      forgetCopy: vi.fn(async () => true),
      now: () => 0,
      log: vi.fn()
    };
    return deps;
  }

  it('a round told to add 51 adds 51 instead of failing', async () => {
    const deps = growing(51);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.retry).not.toHaveBeenCalled();
    expect(vi.mocked(deps.beginWrite).mock.calls[0]![1].became.productCount).toBe(54);
  });

  it('a Drive round told to add 2 500 stops at what a Drive catalog holds', async () => {
    const deps = growing(2_500);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.retry).not.toHaveBeenCalled();
    expect(vi.mocked(deps.beginWrite).mock.calls[0]![1].became.productCount).toBe(400);
  });
});

/**
 * The edge function itself, with Deno, the database client and the clock replaced: whatever a
 * step before the rounds throws, the rounds still open; without Drive, a Drive round is handed
 * back and nothing is recorded against it.
 */
describe('the per-minute tick', () => {
  type Answer = { data: unknown; error: { code?: string; message?: string } | null };
  let handler: (request: Request) => Promise<Response>;
  let env: Record<string, string> = {};
  let answers: Record<string, (parameters: Record<string, unknown>) => Answer> = {};
  const calls: Array<[string, Record<string, unknown>]> = [];

  beforeAll(async () => {
    vi.stubGlobal('Deno', {
      env: { get: (name: string) => env[name] },
      serve: (serve: typeof handler) => {
        handler = serve;
      }
    });
    vi.doMock('npm:@supabase/supabase-js@2', () => ({
      createClient: () => ({
        rpc: async (name: string, parameters: Record<string, unknown>) => {
          calls.push([name, parameters]);
          return answers[name]?.(parameters) ?? { data: null, error: null };
        }
      })
    }));
    vi.doMock('npm:aws4fetch@1.0.20', () => ({ AwsClient: class {} }));
    // The Deno entry point (npm: specifiers, the Deno global) is loaded at run time only: a
    // computed specifier keeps the test tree's type check from following it.
    const entry = '../supabase/functions/catalog-updater/index.ts';
    await import(/* @vite-ignore */ entry);
  }, 60_000);
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(() => {
    calls.length = 0;
    env = {
      SUPABASE_URL: 'https://db.example.test',
      SUPABASE_SERVICE_ROLE_KEY: 'service',
      CATALOG_SYNC_SECRET: SECRET,
      // Not production: the per-minute pass runs the scheduler without a writer (io: null).
      SOTY_ENVIRONMENT: 'development',
      DRIVE_OAUTH_MODE: 'testing',
      GOOGLE_CLIENT_ID: 'client',
      GOOGLE_CLIENT_SECRET: 'secret'
    };
    answers = {
      service_open_catalog_updater_rounds: () => ({ data: 1, error: null }),
      service_mark_due_catalog_publications_unsupported: () => ({ data: 0, error: null }),
      service_list_catalog_updater_variant_targets: () => ({ data: [], error: null }),
      service_list_catalog_variant_rounds: () => ({ data: [], error: null })
    };
  });
  const tick = async () =>
    await handler(
      new Request('https://edge.example.test/catalog-updater', {
        method: 'POST',
        headers: { 'x-catalog-sync-secret': SECRET, 'content-type': 'application/json' },
        body: '{}'
      })
    );
  const called = (name: string) => calls.filter(([called]) => called === name);
  const failing = (code: string) => () => ({ data: null, error: { code, message: 'boom' } });

  it('opens the rounds when nothing fails', async () => {
    const answer = await tick();
    expect(answer.status).toBe(200);
    expect(called('service_open_catalog_updater_rounds')).toHaveLength(1);
    expect(called('service_list_catalog_updater_variant_targets')).toHaveLength(1);
    expect((await answer.json()).value).toMatchObject({ drive: 'available', degradedSteps: [] });
  });

  it.each([
    ['the publication scheduler', 'service_mark_due_catalog_publications_unsupported'],
    ['the variant targets', 'service_list_catalog_updater_variant_targets'],
    ['the reconciliation claim (a statement timeout)', 'service_claim_catalog_reconciliations_v2'],
    ['the scheduled video sets preparation', 'service_release_catalog_variant_regulars']
  ])('opens the rounds when %s fails', async (_step, name) => {
    answers[name] = failing('57014');
    const answer = await tick();
    expect(answer.status).toBe(200);
    expect(called(name).length).toBeGreaterThan(0);
    expect(called('service_open_catalog_updater_rounds')).toHaveLength(1);
    expect(called('service_claim_catalog_updater_items').length).toBeGreaterThan(0);
    // 200, yet the answer names what was skipped.
    expect((await answer.json()).value.degradedSteps).toHaveLength(1);
  });

  it('a reconciliation claim answering garbage types does not stop the rounds either', async () => {
    answers.service_claim_catalog_reconciliations_v2 = failing('22P02');
    expect((await tick()).status).toBe(200);
    expect(called('service_open_catalog_updater_rounds')).toHaveLength(1);
  });

  it.each([
    ['the OAuth gate refuses', { DRIVE_OAUTH_MODE: '' }],
    ['Google client id is missing', { GOOGLE_CLIENT_ID: '' }],
    ['Google client secret is missing', { GOOGLE_CLIENT_SECRET: '' }]
  ])(
    'without Drive (%s) the rounds open and a Drive round is handed back',
    async (_why, change) => {
      env = { ...env, ...change };
      let claims = 0;
      answers.service_claim_catalog_updater_items = () => ({
        data: claims++ === 0 ? [claimedRow('drive-catalog')] : [],
        error: null
      });
      answers.service_hand_back_catalog_update = () => ({ data: 'deferred', error: null });
      const answer = await tick();
      expect(answer.status).toBe(200);
      expect(called('service_open_catalog_updater_rounds')).toHaveLength(1);
      const [deferred] = called('service_hand_back_catalog_update');
      expect(deferred?.[1]).toMatchObject({ p_item: 'drive-catalog', p_limit: 6 });
      // Nothing is recorded against the catalog, its credential or its variant rounds.
      for (const never of [
        'service_retry_catalog_update',
        'service_mark_catalog_update_unknown',
        'service_mark_drive_needs_reauth',
        'service_list_catalog_updater_variant_targets',
        'service_release_catalog_variant_regulars',
        'service_claim_retired_restitch_copies',
        'service_claim_orphan_cleanups'
      ])
        expect(called(never)).toEqual([]);
    }
  );
  it('without Drive, a round handed back an hour records DRIVE_UNAVAILABLE as a try', async () => {
    env = { ...env, GOOGLE_CLIENT_ID: '' };
    let claims = 0;
    answers.service_claim_catalog_updater_items = () => ({
      data: claims++ === 0 ? [claimedRow('drive-catalog')] : [],
      error: null
    });
    answers.service_hand_back_catalog_update = () => ({ data: 'exhausted', error: null });
    answers.service_retry_catalog_update = () => ({ data: true, error: null });
    expect((await tick()).status).toBe(200);
    const [retried] = called('service_retry_catalog_update');
    expect(retried?.[1]).toMatchObject({ p_item: 'drive-catalog', p_error: 'DRIVE_UNAVAILABLE' });
  });

  it('without Drive, a claim emptied by hand-backs claims again for the R2 rounds behind it', async () => {
    env = { ...env, GOOGLE_CLIENT_ID: '' };
    const batches = [
      [claimedRow('drive-1'), claimedRow('drive-2'), claimedRow('drive-3')],
      [feedRow('r2-catalog')]
    ];
    answers.service_claim_catalog_updater_items = () => ({
      data: batches.shift() ?? [],
      error: null
    });
    answers.service_hand_back_catalog_update = () => ({ data: 'deferred', error: null });
    expect((await tick()).status).toBe(200);
    expect(called('service_hand_back_catalog_update')).toHaveLength(3);
    expect(called('service_claim_catalog_updater_items').length).toBeGreaterThanOrEqual(2);
    // The R2 round was worked on: its feed was asked for.
    expect(calls.some(([, parameters]) => parameters.p_item === 'r2-catalog')).toBe(true);
  });

  it('without Drive, claims again a few times at most when every claim is Drive rounds', async () => {
    env = { ...env, GOOGLE_CLIENT_ID: '' };
    answers.service_claim_catalog_updater_items = () => ({
      data: [claimedRow(crypto.randomUUID())],
      error: null
    });
    answers.service_hand_back_catalog_update = () => ({ data: 'deferred', error: null });
    expect((await tick()).status).toBe(200);
    // One claim and DRIVE_HANDBACK_RECLAIMS more, then the tick ends: its queue is empty.
    expect(called('service_claim_catalog_updater_items')).toHaveLength(1 + DRIVE_HANDBACK_RECLAIMS);
  });

  it('without Drive, the production writer is not run to block due publications as unsupported', async () => {
    env = { ...env, GOOGLE_CLIENT_SECRET: '' };
    delete env.SOTY_ENVIRONMENT; // production: the targeted writer
    const answer = await tick();
    expect(answer.status).toBe(200);
    expect((await answer.json()).value.drive).toBe('DRIVE_UNAVAILABLE');
    expect(called('service_open_catalog_updater_rounds')).toHaveLength(1);
    for (const never of [
      'service_mark_due_catalog_publications_unsupported',
      'service_claim_catalog_publication_jobs',
      'service_requeue_catalog_publication_cell_jobs'
    ])
      expect(called(never)).toEqual([]);
  });
});
