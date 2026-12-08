import { describe, expect, it } from 'vitest';
import {
  runLaunchCatalogRecovery,
  wakeLaunchRecovery
} from '../supabase/functions/drive-ops/launch-recovery';
import { ScheduleSim } from './support/schedule-sim';

/**
 * perf/catalog-many (2026-12-07): how long a bulk launch's catalogs take from acceptance to the
 * last one made, with the real recovery drain on a virtual clock.
 *
 * The world: N Launch catalogs due at once, each `WORK_MS` of work under its generation lease
 * (LAUNCH_BUSY to anyone else), every RPC 30 ms. Acceptance wakes one recovery pass at 0.5 s
 * (`invoke_catalog_updater_worker`); the per-minute cron fires at 30 s, 90 s, …; a wake is a
 * pass 0.5 s later, a fan-out wake refused while six generations run (20261230300000), and a
 * wake held back while another one is on its way: until its pass begins (the authority
 * settlement every pass calls first), at most 10 s (20261230390000). `legacy` is the pass before
 * this change: three listed, made one by one, no wake after.
 */
const WORK_MS = 8_000;
const RPC_MS = 30;
const WAKE_MS = 500;
const id = (n: number) => `72000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEAM = id(9001);
const ACTOR = id(9002);

async function legacyPass(
  service: { rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown }> },
  execute: (teamId: string, generationId: string, actorId: string) => Promise<unknown>
) {
  await service.rpc('service_settle_launch_authority_losses', { p_limit: 3 });
  const { data } = await service.rpc('service_list_launch_catalog_recovery', { p_limit: 3 });
  for (const item of data as { teamId: string; generationId: string; actorId: string }[]) {
    try {
      const outcome = (await execute(item.teamId, item.generationId, item.actorId)) as {
        yielded?: boolean;
      };
      if (outcome?.yielded) break;
    } catch {
      /* pending */
    }
  }
}

async function bulkLaunch(n: number, mode: 'legacy' | 'lanes') {
  const sim = new ScheduleSim();
  const generations = Array.from({ length: n }, (_, index) => ({
    id: id(index + 1),
    leasedUntil: 0,
    finishedAt: null as number | null
  }));
  let lastWake = -Infinity;
  let passStartedAt = -Infinity;
  let passes = 0;
  const due = () => generations.filter(g => g.finishedAt === null && g.leasedUntil <= sim.now);
  const running = () =>
    generations.filter(g => g.finishedAt === null && g.leasedUntil > sim.now).length;
  const service = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      await sim.sleep(RPC_MS);
      if (name === 'service_settle_launch_authority_losses') {
        if (lastWake > passStartedAt) passStartedAt = sim.now;
        return { data: 0, error: null };
      }
      if (name === 'service_list_launch_catalog_recovery')
        return {
          data: due()
            .slice(0, Number(args.p_limit))
            .map(g => ({ teamId: TEAM, generationId: g.id, actorId: ACTOR })),
          error: null
        };
      if (name === 'service_wake_launch_recovery') {
        if (due().length === 0) return { data: false, error: null };
        if (args.p_fan_out === true && running() >= 6) return { data: false, error: null };
        if (sim.now - lastWake < 10_000 && lastWake > passStartedAt)
          return { data: false, error: null };
        lastWake = sim.now;
        sim.later(WAKE_MS, pass);
        return { data: true, error: null };
      }
      throw new Error(`unexpected rpc ${name}`);
    }
  };
  const execute = async (_team: string, generationId: string) => {
    const generation = generations.find(g => g.id === generationId)!;
    await sim.sleep(RPC_MS);
    if (generation.leasedUntil > sim.now) throw new Error('LAUNCH_BUSY');
    generation.leasedUntil = sim.now + 180_000;
    await sim.sleep(WORK_MS);
    generation.finishedAt = sim.now;
    return { state: 'succeeded' };
  };
  async function pass() {
    passes++;
    if (mode === 'legacy') return legacyPass(service, execute);
    const drained = await runLaunchCatalogRecovery(service, execute, {
      now: () => sim.now,
      fanOut: () => wakeLaunchRecovery(service, { fanOut: true })
    });
    if (drained.unfinished) await wakeLaunchRecovery(service);
  }
  sim.later(WAKE_MS, pass);
  sim.every(30_000, 60_000, () => (due().length > 0 ? pass() : undefined));
  const doneAt = await sim.run(() => generations.every(g => g.finishedAt !== null), 30 * 60_000);
  return { doneAt, passes };
}

describe('bulk launch catalogs on a virtual clock', () => {
  it('reports before and after for 1–20 catalogs', async () => {
    const rows: string[] = [];
    for (const n of [1, 3, 6, 12, 20]) {
      const before = await bulkLaunch(n, 'legacy');
      const after = await bulkLaunch(n, 'lanes');
      rows.push(
        `N=${String(n).padStart(2)}  before ${((before.doneAt ?? NaN) / 1000).toFixed(1).padStart(6)} s (${before.passes} passes)  after ${((after.doneAt ?? NaN) / 1000).toFixed(1).padStart(5)} s (${after.passes} passes)`
      );
    }
    console.log(`[catalog-many] bulk launch, ${WORK_MS / 1000} s per catalog\n${rows.join('\n')}`);
  });

  it('makes twelve catalogs in about two catalogs of time, without the minute cron', async () => {
    const { doneAt } = await bulkLaunch(12, 'lanes');
    // Six at a time (two passes of three lanes): two turns of 8 s plus RPCs and two wakes.
    expect(doneAt).not.toBeNull();
    expect(doneAt!).toBeLessThan(2 * WORK_MS + 4_000);
  });

  it('makes one catalog as fast as before', async () => {
    const before = await bulkLaunch(1, 'legacy');
    const after = await bulkLaunch(1, 'lanes');
    expect(after.doneAt!).toBeLessThanOrEqual(before.doneAt! + 2 * RPC_MS);
  });
});
