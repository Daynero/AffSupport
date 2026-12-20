import { expect, it, vi } from 'vitest';
import {
  admitQuickCatalogs,
  drainQuickCatalogs,
  QUICK_CATALOG_PRODUCTS_IN_FLIGHT,
  QUICK_CATALOG_PRODUCTS_PER_REQUEST,
  runQuickCatalogRows,
  wakeQuickCatalogs,
  type QuickCatalogClaimSlot
} from '../supabase/functions/drive-ops/quick-catalogs';
import { catalogNameFromSnapshot } from '../supabase/functions/drive-ops/product-catalog';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';

const teamId = 'c0790000-0000-4000-8000-000000000001';
const actorId = 'c0790000-0000-4000-8000-000000000002';
const attemptKey = 'c0790000-0000-4000-8000-000000000003';
const request = {
  teamId,
  videoMaterialId: 'c0790000-0000-4000-8000-000000000004',
  sourceLink: 'https://example.invalid/',
  productCount: 100
};

it('admits catalog requests without an account or offer and lets SQL assign child keys', async () => {
  const rpc = vi.fn(async () => ({ data: { attemptKey }, error: null }));
  await admitQuickCatalogs({ rpc }, actorId, { teamId, attemptKey, rows: [request] });
  expect(rpc).toHaveBeenCalledWith('service_admit_quick_catalogs', {
    p_team: teamId,
    p_actor: actorId,
    p_attempt_key: attemptKey,
    p_requests: [expect.objectContaining(request)]
  });
  const args = rpc.mock.calls[0] as unknown as [string, { p_requests: Record<string, unknown>[] }];
  expect(args[1].p_requests[0]).not.toHaveProperty('idempotencyKey');
});

it('refuses a batch of more than 50 000 products together before asking the database', async () => {
  const rpc = vi.fn(async () => ({ data: { attemptKey }, error: null }));
  const rows = (catalogs: number, productCount: number) =>
    Array.from({ length: catalogs }, () => ({ ...request, productCount }));
  await expect(
    admitQuickCatalogs({ rpc }, actorId, { teamId, attemptKey, rows: rows(21, 2_500) })
  ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(
    admitQuickCatalogs({ rpc }, actorId, { teamId, attemptKey, rows: rows(100, 501) })
  ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  expect(rpc).not.toHaveBeenCalled();
  await admitQuickCatalogs({ rpc }, actorId, { teamId, attemptKey, rows: rows(20, 2_500) });
  expect(rpc).toHaveBeenCalledTimes(1);
});

it('settles each durable row independently after execution', async () => {
  const key = `product-catalog:${attemptKey}`;
  const row = { actorId, attemptId: attemptKey, request: { ...request, idempotencyKey: key } };
  const rpc = vi.fn(async (name: string) => ({
    data:
      name === 'service_claim_quick_catalog_rows'
        ? [
            { ...row, ordinal: 1 },
            { ...row, ordinal: 2 }
          ]
        : true,
    error: null
  }));
  const execute = vi.fn(async () => undefined);
  await expect(runQuickCatalogRows({ rpc }, execute)).resolves.toEqual({
    claimed: 2,
    deferred: 0,
    roomDeferred: 0,
    nextDueInMs: null,
    products: 200,
    settled: 2,
    rows: [
      { key: `${attemptKey}:1`, open: false },
      { key: `${attemptKey}:2`, open: false }
    ]
  });
  expect(execute).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: key }), actorId);
  expect(rpc).toHaveBeenCalledWith(
    'service_settle_quick_catalog_row',
    expect.objectContaining({ p_attempt: attemptKey, p_ordinal: 2 })
  );
});

it('puts a row back in line when the picture pool says «not now», and ends one that says «never»', async () => {
  const key = `product-catalog:${attemptKey}`;
  const row = { actorId, attemptId: attemptKey, request: { ...request, idempotencyKey: key } };
  const rpc = vi.fn(async (name: string) => ({
    data:
      name === 'service_claim_quick_catalog_rows'
        ? [1, 2, 3].map(ordinal => ({ ...row, ordinal }))
        : true,
    error: null
  }));
  const codes = [
    'GLOBAL_IMAGE_READINESS_UNKNOWN',
    'INVALID_RESPONSE',
    'PERMISSION_DENIED'
  ] as const;
  const execute = vi.fn(async (parsed: { idempotencyKey?: string }) => {
    void parsed;
    throw new TeamFunctionError(codes[execute.mock.calls.length - 1]!);
  });
  const result = await runQuickCatalogRows({ rpc }, execute);
  expect(result.rows.map(r => r.open)).toEqual([true, true, false]);
  const settles = rpc.mock.calls
    .filter(([name]) => name === 'service_settle_quick_catalog_row')
    .map(call => (call as unknown as [string, { p_code: string; p_retry: boolean }])[1]);
  expect(settles.map(s => [s.p_code, s.p_retry])).toEqual([
    ['GLOBAL_IMAGE_READINESS_UNKNOWN', true],
    ['INVALID_RESPONSE', true],
    ['PERMISSION_DENIED', false]
  ]);
});

it('keeps the update choice through admission and a second parse, and refuses a bad one (091)', async () => {
  const updateProfile = { growProducts: true, growCount: null, updateInterval: '1w' };
  const rpc = vi.fn(async () => ({ data: { attemptKey }, error: null }));
  await admitQuickCatalogs({ rpc }, actorId, {
    teamId,
    attemptKey,
    rows: [{ ...request, updateProfile }]
  });
  const args = rpc.mock.calls[0] as unknown as [string, { p_requests: Record<string, unknown>[] }];
  expect(args[1].p_requests[0]).toMatchObject({ updateProfile });
  // The stored request is parsed again by the worker and keeps the choice.
  const claim = vi.fn(async (name: string) => ({
    data:
      name === 'service_claim_quick_catalog_rows'
        ? [
            {
              actorId,
              attemptId: attemptKey,
              ordinal: 1,
              request: {
                ...args[1].p_requests[0],
                idempotencyKey: `product-catalog:${attemptKey}`,
                nameSnapshot: {
                  date: '2026-12-01',
                  catalog: [{ kind: 'field', field: 'offer' }]
                }
              }
            }
          ]
        : true,
    error: null
  }));
  let seen: unknown;
  await runQuickCatalogRows({ rpc: claim }, async parsed => {
    seen = parsed.updateProfile;
  });
  expect(seen).toEqual(updateProfile);
  await expect(
    admitQuickCatalogs({ rpc }, actorId, {
      teamId,
      attemptKey,
      rows: [{ ...request, updateProfile: { growCount: 2501 } }]
    })
  ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
});

it('names each catalog from the accepted row, without an offer in quick mode', async () => {
  const rpc = vi.fn(async (name: string) => ({
    data:
      name === 'service_claim_quick_catalog_rows'
        ? [
            {
              actorId,
              attemptId: attemptKey,
              ordinal: 3,
              request: {
                ...request,
                idempotencyKey: `product-catalog:${attemptKey}`,
                nameSnapshot: {
                  date: '2026-12-01',
                  catalog: [
                    { kind: 'field', field: 'offer' },
                    { kind: 'separator', text: '-' },
                    { kind: 'field', field: 'ordinal' },
                    { kind: 'separator', text: '-' },
                    { kind: 'field', field: 'creative' },
                    { kind: 'field', field: 'creativeCount' }
                  ]
                }
              }
            }
          ]
        : true,
    error: null
  }));
  let generated: string | undefined;
  await runQuickCatalogRows({ rpc }, async request => {
    // Frozen with the request, so a resume or a read that finishes it names it the same.
    expect(request.nameTemplate).toMatchObject({ date: '2026-12-01', ordinal: 3 });
    generated = catalogNameFromSnapshot(request.nameTemplate!, {
      fileName: 'Clip.mp4',
      variant: 2,
      creativeCount: 3
    });
  });
  expect(generated).toBe('3-Clip+2');
});

it('waits for re-stitched variations without spending a claim, and reports their progress', async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    return {
      data:
        name === 'service_claim_quick_catalog_rows'
          ? [
              {
                actorId,
                attemptId: attemptKey,
                ordinal: 1,
                request: { ...request, idempotencyKey: `product-catalog:${attemptKey}` }
              }
            ]
          : true,
      error: null
    };
  });
  await runQuickCatalogRows({ rpc }, async () => ({
    outcome: 'preparing_video',
    catalogIntentId: attemptKey,
    videoSetId: attemptKey,
    requestedCount: 2,
    registeredCount: 1,
    state: 'preparing'
  }));
  expect(
    calls.find(([name]) => name === 'service_note_quick_catalog_row_progress')?.[1]
  ).toMatchObject({ p_done: 1, p_total: 2 });
  expect(calls.find(([name]) => name === 'service_settle_quick_catalog_row')?.[1]).toMatchObject({
    p_code: null,
    p_yield: true
  });
});

it('ends a row whose variation is out of runs, and still waits for a set not proven yet', async () => {
  const settled = async (outcome: Record<string, unknown>) => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push([name, args]);
      return {
        data:
          name === 'service_claim_quick_catalog_rows'
            ? [
                {
                  actorId,
                  attemptId: attemptKey,
                  ordinal: 1,
                  request: { ...request, idempotencyKey: `product-catalog:${attemptKey}` }
                }
              ]
            : true,
        error: null
      };
    });
    const result = await runQuickCatalogRows({ rpc }, async () => ({
      outcome: 'preparing_video',
      catalogIntentId: attemptKey,
      videoSetId: attemptKey,
      requestedCount: 1,
      registeredCount: 0,
      ...outcome
    }));
    return {
      open: result.rows[0]!.open,
      settle: calls.find(([name]) => name === 'service_settle_quick_catalog_row')![1]
    };
  };
  // An R2 set says so itself: a variation used its three runs. The row used to come back
  // every fifteen seconds for ever — «re-stitching: 0 of 1» (perf-bench, 2026-12-07).
  const failed = await settled({ state: 'unknown', variantsFailed: true });
  expect(failed.open).toBe(false);
  expect(failed.settle).toMatchObject({ p_code: 'PROCESS_FAILED', p_retry: false });
  expect(failed.settle).not.toHaveProperty('p_yield');
  // A Drive set's `unknown` is "cannot be proven yet": waited for, as it always was.
  const unproven = await settled({ state: 'unknown' });
  expect(unproven.open).toBe(true);
  expect(unproven.settle).toMatchObject({ p_code: null, p_yield: true });
});

it('claims as many rows at a time as it is asked for', async () => {
  const rpc = vi.fn(async (name: string) => ({
    data: name === 'service_claim_quick_catalog_rows' ? [] : true,
    error: null
  }));
  await runQuickCatalogRows({ rpc }, vi.fn(), attemptKey, 1);
  expect(rpc).toHaveBeenCalledWith('service_claim_quick_catalog_rows', {
    p_owner: expect.any(String),
    p_limit: 1,
    p_attempt: attemptKey,
    p_product_budget: QUICK_CATALOG_PRODUCTS_IN_FLIGHT
  });
});

it('reads the budgeted answer and the old one alike, and says how many rows were held back', async () => {
  const budgeted = vi.fn(async (name: string) => ({
    data: name === 'service_claim_quick_catalog_rows' ? { rows: [], deferred: 2 } : true,
    error: null
  }));
  expect(await runQuickCatalogRows({ rpc: budgeted }, vi.fn(), attemptKey, 1)).toMatchObject({
    claimed: 0,
    deferred: 2
  });
  // An answer from before migration 20261229100000: a bare array, nothing held back.
  const old = vi.fn(async (name: string) => ({
    data: name === 'service_claim_quick_catalog_rows' ? [] : true,
    error: null
  }));
  expect(await runQuickCatalogRows({ rpc: old }, vi.fn(), attemptKey, 1)).toMatchObject({
    claimed: 0,
    deferred: 0
  });
});

it('reports a row that stopped to wait as still open', async () => {
  const key = `product-catalog:${attemptKey}`;
  const rpc = vi.fn(async (name: string) => ({
    data:
      name === 'service_claim_quick_catalog_rows'
        ? [
            {
              actorId,
              attemptId: attemptKey,
              ordinal: 3,
              request: { ...request, idempotencyKey: key }
            }
          ]
        : true,
    error: null
  }));
  const result = await runQuickCatalogRows({ rpc }, async () => ({
    outcome: 'preparing_video',
    state: 'preparing',
    registeredCount: 1,
    requestedCount: 3
  }));
  expect(result.rows).toEqual([{ key: `${attemptKey}:3`, open: true }]);
});

/**
 * The drain (owner, 2026-12-05: «дуже довго створення»): every row of a batch, several at a time,
 * not three passes of four and the rest a minute later.
 */
function fakeQueue(total: number, options: { waitOnce?: Set<number> } = {}) {
  const due = Array.from({ length: total }, (_, index) => index + 1);
  const made: number[] = [];
  let clock = 0;
  let inFlight = 0;
  let peak = 0;
  const waited = new Set<number>();
  const pass = async () => {
    const ordinal = due.shift();
    if (ordinal === undefined) return { claimed: 0, rows: [] };
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await Promise.resolve();
    inFlight -= 1;
    if (options.waitOnce?.has(ordinal) && !waited.has(ordinal)) {
      waited.add(ordinal);
      // Back in the queue, due once a second has passed.
      setTimeoutLike(() => due.push(ordinal), 1_000);
      return { claimed: 1, rows: [{ key: String(ordinal), open: true }] };
    }
    made.push(ordinal);
    return { claimed: 1, rows: [{ key: String(ordinal), open: false }] };
  };
  const timers: { at: number; run: () => void }[] = [];
  const setTimeoutLike = (run: () => void, ms: number) => timers.push({ at: clock + ms, run });
  const sleep = async (ms: number) => {
    clock += ms;
    const ready = timers.filter(timer => timer.at <= clock);
    timers.splice(0, timers.length, ...timers.filter(timer => timer.at > clock));
    for (const timer of ready) timer.run();
  };
  return { pass, made, peak: () => peak, now: () => clock, sleep };
}

it('makes every row of a large batch in one go, several at a time', async () => {
  const queue = fakeQueue(40);
  const result = await drainQuickCatalogs(queue.pass, {
    lanes: 8,
    now: queue.now,
    sleep: queue.sleep
  });
  expect(result.claimed).toBe(40);
  expect(queue.made).toHaveLength(40);
  expect(queue.peak()).toBe(8);
});

it('keeps asking for a row that stopped to wait, when following its batch', async () => {
  const queue = fakeQueue(3, { waitOnce: new Set([2]) });
  await drainQuickCatalogs(queue.pass, {
    lanes: 2,
    follow: true,
    idleMs: 500,
    now: queue.now,
    sleep: queue.sleep
  });
  expect([...queue.made].sort()).toEqual([1, 2, 3]);
});

it('a cron pass leaves a waiting row to the next one instead of waiting for it', async () => {
  const queue = fakeQueue(2, { waitOnce: new Set([1]) });
  await drainQuickCatalogs(queue.pass, { lanes: 2, now: queue.now, sleep: queue.sleep });
  expect(queue.made).toEqual([2]);
});

it('stops within its budget, and when nothing comes back for a while', async () => {
  let clock = 0;
  const pass = vi.fn(async () => ({ claimed: 0, rows: [{ key: 'x', open: true }] }));
  await drainQuickCatalogs(pass, {
    lanes: 1,
    follow: true,
    idleMs: 1_000,
    quietMs: 5_000,
    now: () => clock,
    sleep: async ms => {
      clock += ms;
    }
  });
  expect(clock).toBeLessThanOrEqual(5_000);
  pass.mockClear();
  clock = 0;
  const drained = await drainQuickCatalogs(
    async () => {
      clock += 400;
      return { claimed: 1, rows: [] };
    },
    { lanes: 1, budgetMs: 2_000, now: () => clock }
  );
  // No claim in the budget's last stretch (here its last third); the rest is handed on.
  expect(clock).toBe(1_600);
  expect(drained.unfinished).toBe(true);
});

/**
 * next 20f6405e, 8 × 2 500 (2026-12-05): rows 1–6 ready by 85 s, row 7 from 85 to 280 s, row 8
 * to 290 s. A row must not start at the edge of a request, and what a drain leaves goes on in
 * the next request at once.
 */
it('claims no row in the last 15 s of its budget and says it left work', async () => {
  let clock = 0;
  const started: number[] = [];
  const drained = await drainQuickCatalogs(
    async () => {
      started.push(clock);
      clock += 12_000;
      return { claimed: 1, products: 2_500, rows: [] };
    },
    { lanes: 1, budgetMs: 100_000, productsPerRequest: 1_000_000, now: () => clock }
  );
  expect(Math.max(...started)).toBeLessThan(85_000);
  expect(clock).toBeLessThanOrEqual(100_000);
  expect(drained.unfinished).toBe(true);
});

it('makes at most its share of products in one request, then hands on', async () => {
  let clock = 0;
  const pass = vi.fn(async () => {
    clock += 12_000;
    return { claimed: 1, products: 2_500, rows: [] };
  });
  const drained = await drainQuickCatalogs(pass, {
    lanes: 1,
    budgetMs: 1_000_000,
    now: () => clock
  });
  expect(pass).toHaveBeenCalledTimes(QUICK_CATALOG_PRODUCTS_PER_REQUEST / 2_500);
  expect(drained).toEqual({ claimed: 3, unfinished: true });
});

it('waits for a row due again in seconds, in a cron pass too, instead of leaving it', async () => {
  let clock = 0;
  const answers = [
    { claimed: 0, nextDueInMs: 3_000, rows: [] },
    { claimed: 1, products: 100, rows: [{ key: 'a:1', open: false }] },
    { claimed: 0, nextDueInMs: null, rows: [] }
  ];
  const drained = await drainQuickCatalogs(async () => answers.shift()!, {
    lanes: 1,
    now: () => clock,
    sleep: async ms => {
      clock += ms;
    }
  });
  expect(drained).toEqual({ claimed: 1, unfinished: false });
  expect(clock).toBe(3_000);
});

it('a row due after its last claim is handed on, not waited for', async () => {
  let clock = 0;
  const drained = await drainQuickCatalogs(
    async () => ({ claimed: 0, nextDueInMs: 25_000, rows: [] }),
    { lanes: 1, budgetMs: 30_000, now: () => clock, sleep: async ms => void (clock += ms) }
  );
  expect(drained).toEqual({ claimed: 0, unfinished: true });
  expect(clock).toBe(0);
});

it('reports the products it made and when the next waiting row is due', async () => {
  const rpc = vi.fn(async (name: string) => ({
    data:
      name === 'service_claim_quick_catalog_rows'
        ? {
            rows: [
              {
                actorId,
                attemptId: attemptKey,
                ordinal: 1,
                request: { ...request, productCount: 2_500 }
              }
            ],
            deferred: 0,
            nextDueInMs: 4_200
          }
        : true,
    error: null
  }));
  expect(
    await runQuickCatalogRows(
      { rpc },
      vi.fn(async () => ({}))
    )
  ).toMatchObject({
    claimed: 1,
    products: 2_500,
    nextDueInMs: 4_200
  });
});

it('a wake that fails is only a missed shortcut: the minute cron stays', async () => {
  const failing = vi.fn(async () => ({ data: null, error: { message: 'boom' } }));
  await expect(wakeQuickCatalogs({ rpc: failing })).resolves.toBe(false);
  const woken = vi.fn(async () => ({ data: true, error: null }));
  await expect(wakeQuickCatalogs({ rpc: woken })).resolves.toBe(true);
  expect(woken).toHaveBeenCalledWith('service_wake_quick_catalogs', {});
});

/**
 * The products budget (owner, 2026-12-05: «abc роби, базу не збільшуємо»), as the claim function
 * keeps it: a row is taken while the products in flight plus its own fit, a row larger than the
 * budget only alone, and rows held back are counted so their lane waits instead of leaving.
 */
function budgetQueue(products: number[], budget: number) {
  const due = products.map((count, index) => ({ ordinal: index + 1, count }));
  const made: number[] = [];
  let clock = 0;
  let inFlight = 0;
  let rowsInFlight = 0;
  let peakProducts = 0;
  let peakRows = 0;
  let bigTogether = false;
  const sleep = async (ms: number) => {
    clock += ms;
    await Promise.resolve();
  };
  const pass = async () => {
    let deferred = 0;
    const index = due.findIndex(row => {
      const fits = inFlight === 0 || inFlight + row.count <= budget;
      if (!fits) deferred += 1;
      return fits;
    });
    if (index < 0) return { claimed: 0, deferred, rows: [] };
    const [row] = due.splice(index, 1);
    deferred = due.filter(rest => inFlight + row!.count + rest.count > budget).length;
    if (row!.count >= 2_000 && inFlight >= 2_000) bigTogether = true;
    inFlight += row!.count;
    rowsInFlight += 1;
    peakProducts = Math.max(peakProducts, inFlight);
    peakRows = Math.max(peakRows, rowsInFlight);
    // Work takes time by its size: a 2 500-product row many turns, a 100 one a single turn.
    for (let turn = 0; turn < Math.ceil(row!.count / 100); turn += 1) await sleep(10);
    inFlight -= row!.count;
    rowsInFlight -= 1;
    made.push(row!.ordinal);
    return { claimed: 1, deferred, rows: [{ key: String(row!.ordinal), open: false }] };
  };
  return {
    pass,
    made,
    now: () => clock,
    sleep,
    peaks: () => ({ products: peakProducts, rows: peakRows, bigTogether })
  };
}

it('runs a 2 500-product row beside small ones but never beside another, and makes every row', async () => {
  const queue = budgetQueue([2_500, 2_500, 100, 100, 100, 100, 100, 100, 2_500], 4_000);
  await drainQuickCatalogs(queue.pass, {
    lanes: 8,
    idleMs: 5,
    budgetMs: 1_000_000,
    now: queue.now,
    sleep: queue.sleep
  });
  expect([...queue.made].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const peaks = queue.peaks();
  expect(peaks.bigTogether).toBe(false);
  expect(peaks.products).toBeLessThanOrEqual(4_000);
  // The small rows did not wait for the big ones: several ran beside one.
  expect(peaks.rows).toBeGreaterThan(2);
});

it('small rows still get every lane', async () => {
  const queue = budgetQueue(
    Array.from({ length: 16 }, () => 100),
    4_000
  );
  await drainQuickCatalogs(queue.pass, {
    lanes: 8,
    idleMs: 5,
    budgetMs: 1_000_000,
    now: queue.now,
    sleep: queue.sleep
  });
  expect(queue.made).toHaveLength(16);
  expect(queue.peaks().rows).toBe(8);
});

it('a row larger than the budget still runs, alone', async () => {
  const queue = budgetQueue([5_000, 100], 4_000);
  await drainQuickCatalogs(queue.pass, {
    lanes: 2,
    idleMs: 5,
    budgetMs: 1_000_000,
    now: queue.now,
    sleep: queue.sleep
  });
  expect(queue.made).toEqual([1, 2]);
  expect(queue.peaks().rows).toBe(1);
});

it('names a catalog whose template dates it DD/MM without a slash, which no file may have', () => {
  // Beta, 2026-12-05: «05/12 clip QA» failed every catalog of the space with INVALID_INPUT.
  expect(
    catalogNameFromSnapshot(
      {
        catalog: [
          { kind: 'field', field: 'date', format: 'DD/MM' },
          { kind: 'separator', text: ' ' },
          { kind: 'field', field: 'creative' },
          { kind: 'text', text: ' A/B' }
        ],
        date: '2026-12-05',
        ordinal: 1
      },
      { fileName: 'clip.mp4', variant: 2, creativeCount: 1 }
    )
  ).toBe('05.12 clip A.B');
});

/** perf/catalog-many (2026-12-07): rows past an invocation's lanes or room go to another one. */
it('hands due rows past its lanes to another invocation as the last lane takes a row', async () => {
  const run = async (due: number) => {
    let left = due;
    const fanOut = vi.fn(async () => true);
    await drainQuickCatalogs(
      async (slot: QuickCatalogClaimSlot) => {
        const took = await slot.turn(async () => {
          if (left === 0) return 0;
          left -= 1;
          slot.claimed(100, 1, left);
          return 1;
        });
        if (!took) return { claimed: 0, rows: [] };
        await new Promise(resolve => setTimeout(resolve, 5));
        return { claimed: 1, products: 100, rows: [] };
      },
      { lanes: 2, fanOut }
    );
    return fanOut.mock.calls.length;
  };
  // Lane 2 takes row 2 of 4: both lanes busy, two due — one wake (then the 2 s throttle).
  expect(await run(4)).toBe(1);
  // Two rows, two lanes: nothing is left over.
  expect(await run(2)).toBe(0);
});

it('a row too big for what the invocation holds wakes another invocation', async () => {
  let clock = 0;
  const fanOut = vi.fn(async () => true);
  const answers = [
    { claimed: 0, roomDeferred: 1, rows: [] },
    { claimed: 0, rows: [] }
  ];
  await drainQuickCatalogs(async () => answers.shift() ?? { claimed: 0, rows: [] }, {
    lanes: 1,
    fanOut,
    now: () => clock,
    sleep: async ms => void (clock += ms)
  });
  expect(fanOut).toHaveBeenCalledTimes(1);
});

it('renews the lease of a row while it is made, and stops when the row is done', async () => {
  vi.useFakeTimers();
  try {
    const key = `product-catalog:${attemptKey}`;
    const names: string[] = [];
    const rpc = vi.fn(async (name: string) => {
      names.push(name);
      return {
        data:
          name === 'service_claim_quick_catalog_rows'
            ? [
                {
                  actorId,
                  attemptId: attemptKey,
                  ordinal: 1,
                  request: { ...request, idempotencyKey: key }
                }
              ]
            : true,
        error: null
      };
    });
    let finish = () => undefined as void;
    const execute = vi.fn(
      () =>
        new Promise(resolve => {
          finish = () => resolve(undefined);
        })
    );
    const renewals = () => names.filter(name => name === 'service_renew_quick_catalog_row').length;
    const run = runQuickCatalogRows({ rpc }, execute);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(renewals()).toBe(2);
    finish();
    await run;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(renewals()).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

it('claims without room from a database that does not have it yet, and asks once', async () => {
  const calls: Record<string, unknown>[] = [];
  const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => {
    calls.push(args);
    return 'p_room' in args
      ? { data: null, error: { code: 'PGRST202', message: 'no function' } }
      : { data: { rows: [], deferred: 0 }, error: null };
  });
  const slot: QuickCatalogClaimSlot = {
    turn: claim => claim(),
    room: () => 500,
    claimed: () => undefined
  };
  await runQuickCatalogRows({ rpc }, vi.fn(), attemptKey, 1, 10_000, slot);
  await runQuickCatalogRows({ rpc }, vi.fn(), attemptKey, 1, 10_000, slot);
  expect(calls.map(args => 'p_room' in args)).toEqual([true, false, false]);
});
