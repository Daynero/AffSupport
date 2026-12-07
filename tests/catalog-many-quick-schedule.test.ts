import { describe, expect, it } from 'vitest';
import {
  QUICK_CATALOG_PRODUCTS_IN_FLIGHT,
  drainQuickCatalogs,
  runQuickCatalogRows,
  wakeQuickCatalogs
} from '../supabase/functions/drive-ops/quick-catalogs';
import { ScheduleSim, SimCore } from './support/schedule-sim';

/**
 * perf/catalog-many (2026-12-07): how long a quick catalog batch takes from admission to its
 * last catalog, with the real drain and row runner on a virtual clock.
 *
 * The world, fitted to perf-bench on beta (2f6ac66a): quick-10 (10 × 100 products) 22.5 s,
 * rows 1–8 16–19 s each, rows 9–10 5 s once a lane freed; big-2000 alone 4.5 s.
 * - A row is `ioMs(P)` of waiting (database, R2) and `cpuMs(P)` of CPU, mostly the same whatever
 *   its products. Rows in one isolate share its CPU.
 * - The claim is the SQL claim's model: products-in-flight budget across every invocation, and
 *   (after) the invocation's room and the due rows it left (20261230310000).
 * - Admission starts a following drain (100 s). A hand-off wake is a new invocation 0.5 s later
 *   (at most one per 5 s), a fan-out one too (at most one per second); the per-minute cron runs
 *   a 30 s drain at 30 s, 90 s, …
 * - before: one invocation of 8 lanes, hand-offs through `/launches/recover` (30 s drain).
 *   after: room 2 500 products, fan-out, hand-offs through `/quick-catalogs/drain`; 8 or 3 lanes;
 *   each invocation its own isolate (hosted), or all in one (`shared`: beta's per_worker policy
 *   may serve every request of drive-ops from one worker).
 */
const RPC_MS = 30;
const WAKE_MS = 500;
const cpuMs = (products: number) => 1_900 + products * 0.6;
const ioMs = (products: number) => 2_000 + products * 0.5;
const uuid = (n: number) => `c0790000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEAM = uuid(1);
const ACTOR = uuid(2);
const ATTEMPT = uuid(3);
const VIDEO = uuid(4);

interface Mode {
  budget: number;
  lanes: number;
  after: boolean;
  shared?: boolean;
}
const BEFORE: Mode = { budget: 4_000, lanes: 8, after: false };
const after = (lanes: number, budget = QUICK_CATALOG_PRODUCTS_IN_FLIGHT, shared = false): Mode => ({
  budget,
  lanes,
  after: true,
  shared
});

async function quickBatch(products: number[], mode: Mode) {
  const sim = new ScheduleSim();
  const rows = products.map((count, index) => ({
    ordinal: index + 1,
    products: count,
    state: 'pending' as 'pending' | 'running' | 'ready',
    leaseUntil: 0,
    readyAt: null as number | null
  }));
  const throttle = { handOff: -Infinity, fanOut: -Infinity };
  let live = 0;
  let peak = 0;
  const shared = new SimCore(sim);
  const pending = () => rows.filter(row => row.state === 'pending');
  const inFlight = () =>
    rows
      .filter(row => row.state === 'running' && row.leaseUntil > sim.now)
      .reduce((sum, row) => sum + row.products, 0);

  const service = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      await sim.sleep(RPC_MS);
      if (name === 'service_claim_quick_catalog_rows') {
        const budget = typeof args.p_product_budget === 'number' ? args.p_product_budget : null;
        let flight = budget === null ? 0 : inFlight();
        let room = typeof args.p_room === 'number' ? args.p_room : null;
        let deferred = 0;
        let roomDeferred = 0;
        const claimed: unknown[] = [];
        for (const row of pending()) {
          if (claimed.length >= Number(args.p_limit)) break;
          if (budget !== null && flight > 0 && flight + row.products > budget) {
            deferred++;
            continue;
          }
          if (room !== null && row.products > room) {
            roomDeferred++;
            if (room < 1) break;
            continue;
          }
          if (budget !== null) flight += row.products;
          if (room !== null) room -= row.products;
          row.state = 'running';
          row.leaseUntil = sim.now + 180_000;
          claimed.push({
            attemptId: ATTEMPT,
            ordinal: row.ordinal,
            actorId: ACTOR,
            request: {
              teamId: TEAM,
              videoMaterialId: VIDEO,
              sourceLink: 'https://example.invalid/',
              productCount: row.products,
              idempotencyKey: `product-catalog:${uuid(100 + row.ordinal)}`
            }
          });
        }
        let running = flight;
        let dueLeft = 0;
        for (const row of pending()) {
          running += row.products;
          if (budget === null || running <= budget) dueLeft++;
        }
        return {
          data: mode.after
            ? { rows: claimed, deferred, roomDeferred, dueLeft, nextDueInMs: null }
            : { rows: claimed, deferred, nextDueInMs: null },
          error: null
        };
      }
      if (name === 'service_settle_quick_catalog_row') {
        const row = rows.find(candidate => candidate.ordinal === args.p_ordinal)!;
        row.state = 'ready';
        row.readyAt = sim.now;
        return { data: true, error: null };
      }
      if (name === 'service_wake_quick_catalogs') {
        if (pending().length === 0) return { data: false, error: null };
        const fanOut = args.p_fan_out === true;
        const key = fanOut ? 'fanOut' : 'handOff';
        if (sim.now - throttle[key] < (fanOut ? 1_000 : 5_000)) return { data: false, error: null };
        throttle[key] = sim.now;
        const count = fanOut ? Math.min(4, Math.max(1, Number(args.p_invocations ?? 1))) : 1;
        for (let i = 0; i < count; i++)
          sim.later(WAKE_MS, () => invocation(mode.after ? 100_000 : 30_000));
        return { data: true, error: null };
      }
      throw new Error(`unexpected rpc ${name}`);
    }
  };

  async function invocation(budgetMs: number, attemptId?: string) {
    peak = Math.max(peak, ++live);
    const core = mode.shared ? shared : new SimCore(sim);
    const execute = async (request: { productCount: number }) => {
      await sim.sleep(ioMs(request.productCount));
      await core.run(cpuMs(request.productCount));
      return { catalog: true };
    };
    try {
      const drained = await drainQuickCatalogs(
        slot =>
          runQuickCatalogRows(
            service,
            execute,
            attemptId,
            1,
            mode.budget,
            mode.after ? slot : undefined
          ),
        {
          budgetMs,
          lanes: mode.lanes,
          follow: attemptId !== undefined,
          now: () => sim.now,
          sleep: sim.sleep,
          ...(mode.after
            ? {
                productsPerInvocation: 2_500,
                fanOut: (invocations: number) =>
                  wakeQuickCatalogs(service, { fanOut: true, invocations })
              }
            : {})
        }
      );
      if (drained.unfinished) await wakeQuickCatalogs(service);
    } finally {
      live--;
    }
  }

  sim.later(0, () => invocation(100_000, ATTEMPT));
  sim.every(30_000, 60_000, () => (pending().length > 0 ? invocation(30_000) : undefined));
  const doneAt = await sim.run(() => rows.every(row => row.readyAt !== null), 60 * 60_000);
  return { doneAt: doneAt!, peak };
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1).padStart(5)} s`;
const BATCHES: [string, number[]][] = [
  ['1 × 2 000', [2_000]],
  ['quick-10 10×100', Array(10).fill(100)],
  ['20 × 100', Array(20).fill(100)],
  ['8 × 2 500', Array(8).fill(2_500)],
  ['4×2 500 + 4×300', [2_500, 300, 2_500, 300, 2_500, 300, 2_500, 300]]
];

describe('quick catalog batches on a virtual clock', () => {
  it('reports before and after', async () => {
    const lines = ['batch            before | 8 lanes | 3 lanes | 3 lanes, one isolate (beta)'];
    for (const [label, batch] of BATCHES) {
      const before = await quickBatch(batch, BEFORE);
      const eight = await quickBatch(batch, after(8));
      const three = await quickBatch(batch, after(3));
      const beta = await quickBatch(batch, after(3, QUICK_CATALOG_PRODUCTS_IN_FLIGHT, true));
      lines.push(
        `${label.padEnd(16)} ${seconds(before.doneAt)} | ${seconds(eight.doneAt)} (${eight.peak}) | ${seconds(three.doneAt)} (${three.peak}) | ${seconds(beta.doneAt)}`
      );
    }
    console.log(`[catalog-many] quick catalogs (invocations at once)\n${lines.join('\n')}`);
  });

  it('is fitted to beta: quick-10 before about 22.5 s, 2 000 products alone about 4.5 s', async () => {
    const quick10 = (await quickBatch(Array(10).fill(100), BEFORE)).doneAt;
    expect(quick10).toBeGreaterThan(19_000);
    expect(quick10).toBeLessThan(26_000);
    // perf-bench: 4.5 s to the registered catalog, 6.4 s to the page seeing it.
    expect((await quickBatch([2_000], BEFORE)).doneAt).toBeLessThan(7_000);
  });

  it('one catalog takes as long as before', async () => {
    for (const lanes of [8, 3]) {
      const before = await quickBatch([2_000], BEFORE);
      const now = await quickBatch([2_000], after(lanes));
      expect(now.doneAt).toBeLessThanOrEqual(before.doneAt + 2 * RPC_MS);
    }
  });

  it('rows past the lanes start at once in another invocation, not when a lane frees', async () => {
    const before = await quickBatch(Array(10).fill(100), BEFORE);
    const now = await quickBatch(Array(10).fill(100), after(8));
    expect(now.doneAt).toBeLessThan(before.doneAt - 2_000);
    expect(now.peak).toBe(2);
  });

  it('with separate isolates, N catalogs take about as long as a few', async () => {
    const one = (await quickBatch([100], after(3))).doneAt;
    const ten = await quickBatch(Array(10).fill(100), after(3));
    expect(ten.doneAt).toBeLessThan(2.6 * one);
    // 10 000 products in flight at most: four of 2 500 at a time, two rounds.
    const big = (await quickBatch([2_500], after(3))).doneAt;
    const eightBig = await quickBatch(Array(8).fill(2_500), after(3));
    expect(eightBig.doneAt).toBeLessThan(2.8 * big);
  });

  it('the 10 000 budget runs big rows four at a time, where 4 000 ran them one by one', async () => {
    const lines: string[] = [];
    for (const [label, batch] of BATCHES) {
      const narrow = await quickBatch(batch, after(8, 4_000));
      const wide = await quickBatch(batch, after(8, QUICK_CATALOG_PRODUCTS_IN_FLIGHT));
      lines.push(
        `${label.padEnd(16)} ${seconds(narrow.doneAt)} -> ${seconds(wide.doneAt)} (${(narrow.doneAt / wide.doneAt).toFixed(1)}x)`
      );
      // Small rows never met the budget: nothing changes for them.
      expect(wide.doneAt).toBeLessThanOrEqual(narrow.doneAt);
    }
    console.log(`[catalog-many] products in flight 4 000 -> 10 000\n${lines.join('\n')}`);
    const eightBig = Array(8).fill(2_500);
    const narrow = await quickBatch(eightBig, after(8, 4_000));
    const wide = await quickBatch(eightBig, after(8, QUICK_CATALOG_PRODUCTS_IN_FLIGHT));
    expect(wide.doneAt).toBeLessThan(narrow.doneAt / 2.5);
  });

  it('in one isolate (beta) fan-out costs at most a few percent: the CPU is the CPU', async () => {
    for (const [, batch] of BATCHES) {
      const before = await quickBatch(batch, BEFORE);
      const beta = await quickBatch(batch, after(3, QUICK_CATALOG_PRODUCTS_IN_FLIGHT, true));
      expect(beta.doneAt).toBeLessThanOrEqual(before.doneAt * 1.08);
    }
  });
});
