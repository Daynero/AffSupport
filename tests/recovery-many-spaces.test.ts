import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RECOVERY_BUDGET } from '@video-compressor/shared';
import type { RecoverySecrets } from '../apps/agent/src/platform/recovery-credentials';
import {
  RECOVERY_MAX_SPACES,
  RecoveryJournal
} from '../apps/agent/src/team-bridge/recovery-journal';
import { RequestTurns } from '../apps/agent/src/team-bridge/recovery-turns';
import { TeamRecoveryWorker } from '../apps/agent/src/team-bridge/recovery-worker';
import { removeTemporaryDirectory } from './support/temp-dir.js';

// Nothing here is about surviving a power cut; the flush only makes every tick slow.
vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const open: typeof real.open = async (...args) => {
    const handle = await real.open(...args);
    handle.sync = async () => {};
    return handle;
  };
  return { ...real, default: { ...real, open }, open };
});

const ACTOR = '34000000-0000-4000-8000-000000000009';
const INSTALL = '34000000-0000-4000-8000-000000000003';
const ENDPOINT = 'http://127.0.0.1:54321/functions/v1/team-recovery';
const id = (kind: number, n: number) =>
  `${kind}4000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const dirs: string[] = [];
const workers: TeamRecoveryWorker[] = [];
afterEach(async () => {
  for (const worker of workers.splice(0)) await worker.shutdown();
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) await removeTemporaryDirectory(dir);
});

describe('the queue of one computer’s requests', () => {
  function queue(limit = 3) {
    const clock = { now: 1_800_000_000_000 };
    return { clock, turns: new RequestTurns(limit, 60_000, () => clock.now) };
  }
  it('lets everybody through at once up to the limit, then in the order they came', () => {
    const { clock, turns } = queue();
    for (const name of ['a', 'b', 'c']) {
      expect(turns.wait(name)).toBe(0);
      turns.sent(name);
      clock.now += 1_000;
    }
    expect(turns.takeFree('report')).toBe(false);
    expect(turns.wait('d')).toBe(57_000);
    expect(turns.wait('e')).toBe(58_000);
    clock.now += 10_000;
    // Asking again neither loses the place nor takes a second one.
    expect(turns.wait('d')).toBe(47_000);
    expect(turns.wait('f')).toBe(49_000);
  });
  it('lets only as many as the limit go after a sleep, so a wake is not a burst', () => {
    const { clock, turns } = queue();
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    for (const name of names) if (turns.wait(name) === 0) turns.sent(name);
    clock.now += 3_600_000;
    const go = names.filter(name => turns.wait(name) === 0);
    expect(go).toHaveLength(3);
  });
  it('keeps the place of a space that comes back late for its turn', () => {
    const { clock, turns } = queue(1);
    turns.wait('a');
    turns.sent('a');
    expect(turns.wait('b')).toBe(60_000);
    expect(turns.wait('c')).toBe(120_000);
    clock.now += 65_000;
    // Quicker than the one before it, and still behind it.
    expect(turns.wait('c')).toBe(60_000);
    expect(turns.wait('b')).toBe(0);
  });
  it('moves a turn when the request before it was counted later than promised', () => {
    const { clock, turns } = queue(1);
    turns.wait('a');
    const ended = turns.sent('a');
    expect(turns.wait('b')).toBe(60_000);
    clock.now += 7_000;
    ended();
    clock.now += 53_000;
    expect(turns.wait('b')).toBe(7_000);
  });
  it.each([
    ['one quick space among slow ones', 50, (n: number) => (n === 0 ? 0 : 2_500)],
    ['every space slow in its own way', 50, (n: number) => n * 100],
    ['one slow space among quick ones', 20, (n: number) => (n === 0 ? 4_000 : 0)]
  ])('shares the turns fairly: %s', (_name, spaces, late) => {
    const { clock, turns } = queue(12);
    const from = clock.now;
    const due = Array.from({ length: spaces }, (_, n) => from + late(n));
    const asked = due.map(() => [from]);
    const all: number[] = [];
    for (; clock.now < from + 3_600_000; clock.now += 100)
      for (let n = 0; n < spaces; n += 1) {
        if (due[n]! > clock.now) continue;
        const wait = turns.wait(String(n));
        if (wait === 0) {
          turns.sent(String(n));
          asked[n]!.push(clock.now);
          all.push(clock.now);
        }
        due[n] = clock.now + (wait || 30_000) + late(n);
      }
    // The fair share, and a little for those who come late themselves.
    const share = Math.ceil(spaces / 12) * 60_000;
    for (const times of asked) expect(widestGap(times, from, clock.now)).toBeLessThan(share * 1.5);
    all.forEach((at, index) => {
      if (index >= 12) expect(at - all[index - 12]!).toBeGreaterThanOrEqual(60_000);
    });
  });
  it('gives a free turn to one report, not to every one that asks at once', () => {
    const { turns } = queue(2);
    expect(['a', 'b', 'c'].map(name => turns.takeFree(name))).toEqual([true, true, false]);
  });
  it('gives back the turn of a space that is gone', () => {
    const { turns } = queue(1);
    turns.wait('a');
    turns.sent('a');
    expect(turns.wait('b')).toBe(60_000);
    turns.forget('b');
    expect(turns.wait('c')).toBe(60_000);
  });
  it('waits no longer than before when the clock is set back', () => {
    const { clock, turns } = queue();
    for (const name of ['a', 'b', 'c']) {
      turns.wait(name);
      turns.sent(name);
    }
    expect(turns.wait('d')).toBeGreaterThan(0);
    clock.now -= 86_400_000;
    expect(turns.wait('d')).toBe(60_000);
  });
});

/** The server's own limits (service_team_recovery_core), counted as it counts them. */
function limitedServer(spaces: number) {
  const claims = new Map<number, number[]>();
  const probes = new Map<number, number[]>();
  const refused: string[] = [];
  let paused = false;
  let offline = false;
  let latency = 0;
  let ahead = 0;
  const issued: number[] = [];
  const over = (log: Map<number, number[]>, n: number, gap: number, limit: number) => {
    const now = Date.now();
    const recent = [...log.values()].flat().filter(at => at > now - 60_000);
    const own = log.get(n) ?? [];
    if ((own.at(-1) ?? 0) > now - gap || recent.length >= limit) return true;
    log.set(n, [...own, now]);
    return false;
  };
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const n = Number(new Headers(init?.headers).get('x-team-recovery-credential')!.slice(1, 4));
    const answer = (value: unknown) => new Response(JSON.stringify({ ok: true, value }));
    const refuse = (code: string, status: number) => {
      if (code === 'RATE_LIMITED') refused.push(`${body.action}:${n}`);
      return new Response(JSON.stringify({ ok: false, error: { code } }), { status });
    };
    if (offline) throw new TypeError('fetch failed');
    if (latency) await new Promise(resolve => setTimeout(resolve, latency));
    if (body.action === 'probe')
      return over(probes, n, 60_000, RECOVERY_BUDGET.installationProbesPerMinute)
        ? refuse('RATE_LIMITED', 429)
        : answer({ allowed: !paused });
    if (paused) return refuse('SPACE_BLOCKED', 403);
    const key = issued.at(-1);
    if (body.action === 'claim' && key && Date.now() + ahead > key + RECOVERY_BUDGET.credentialMs)
      return refuse('AUTH_REQUIRED', 401);
    if (body.action === 'claim')
      return over(claims, n, 30_000, RECOVERY_BUDGET.installationClaimsPerMinute)
        ? refuse('RATE_LIMITED', 429)
        : answer({ job: null, operationCredential: null });
    if (body.action === 'rotate') {
      const now = Date.now() + ahead;
      issued.push(now);
      return answer({
        refresh: `r${String(n).padStart(3, '0')}`.padEnd(43, 'r'),
        claim: `c${String(n).padStart(3, '0')}`.padEnd(43, 'c'),
        claimExpiresAt: new Date(now + RECOVERY_BUDGET.credentialMs).toISOString()
      });
    }
    return answer({});
  });
  return {
    fetcher,
    refused,
    claims,
    probes,
    all: Array.from({ length: spaces }, (_, n) => n),
    setPaused: (value: boolean) => (paused = value),
    setOffline: (value: boolean) => (offline = value),
    setAhead: (ms: number) => (ahead = ms),
    setLatency: (ms: number) => (latency = ms)
  };
}
async function computer(spaces: number) {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const root = await mkdtemp(path.join(os.tmpdir(), 'soty-many-spaces-'));
  dirs.push(root);
  const journal = new RecoveryJournal(root);
  const server = limitedServer(spaces);
  await journal.save({
    registrations: server.all.map(n => ({
      actorId: ACTOR,
      teamId: id(1, n),
      installationId: INSTALL,
      delegationId: id(2, n),
      endpoint: ENDPOINT,
      account: `soty-recovery-${n}`
    })),
    checkpoints: []
  });
  const vault = new Map<string, RecoverySecrets>();
  for (const n of server.all) {
    const key = String(n).padStart(3, '0');
    vault.set(`soty-recovery-${n}`, {
      refresh: `r${key}`.padEnd(43, 'r'),
      expiresAt: new Date(Date.now() + 20 * 86_400_000).toISOString(),
      rotationId: id(3, n),
      claim: `c${key}`.padEnd(43, 'c'),
      claimExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      active: null
    });
  }
  // Slow parts are played by the fake clock, so nothing may wait for a real disk between them.
  const inMemory = async () => {
    let kept = await journal.load();
    const memory = new RecoveryJournal(root);
    memory.load = async () => structuredClone(kept);
    memory.save = async value => void (kept = structuredClone({ enrollments: [], ...value }));
    return memory;
  };
  const start = async (readMs = 0) => {
    const kept = readMs ? await inMemory() : new RecoveryJournal(root);
    const worker = new TeamRecoveryWorker({
      environment: 'beta',
      currentActorId: () => ACTOR,
      journal: kept,
      process: { process: vi.fn(), cancel: vi.fn(() => true), busy: () => false },
      secrets: {
        read: async account => {
          if (readMs) await new Promise(resolve => setTimeout(resolve, readMs));
          return structuredClone(vault.get(account) ?? null);
        },
        write: async (account, value) => void vault.set(account, structuredClone(value)),
        delete: async account => void vault.delete(account)
      },
      fetch: server.fetcher
    });
    workers.push(worker);
    await worker.load();
    return worker;
  };
  return { server, start, vault };
}
/** Lets the clock run in steps; every tick finishes its journal writes before the next step. */
async function run(worker: TeamRecoveryWorker, ms: number, step = 1_000) {
  for (let done = 0; done < ms; done += step) {
    await vi.advanceTimersByTimeAsync(step);
    await worker.idle();
  }
}
function widestGap(times: number[], from: number, to: number) {
  const points = [from, ...times.filter(at => at >= from && at <= to), to];
  return Math.max(...points.slice(1).map((at, index) => at - points[index]!));
}

describe('a computer of many spaces', () => {
  it.each([
    [6, 35_000],
    [8, 65_000],
    [20, 125_000]
  ])(
    'asks for work in every one of %i spaces, never past the server’s limits',
    async (spaces, atMost) => {
      const { server, start } = await computer(spaces);
      const from = Date.now();
      const worker = await start();
      await run(worker, 6 * 60_000);
      expect(server.refused).toEqual([]);
      for (const n of server.all)
        expect(widestGap(server.claims.get(n) ?? [], from, Date.now())).toBeLessThanOrEqual(atMost);
    },
    30_000
  );
  it('brings every paused space back, though they all ask by the scarcer probe', async () => {
    const { server, start } = await computer(9);
    server.setPaused(true);
    const worker = await start();
    await run(worker, 5 * 60_000);
    server.setPaused(false);
    const back = Date.now();
    await run(worker, 4 * 60_000);
    expect(server.refused).toEqual([]);
    for (const n of server.all)
      expect((server.claims.get(n) ?? []).some(at => at > back)).toBe(true);
  }, 30_000);
  it.each([13, 20])(
    'leaves none of %i spaces out when the credential store and the server are slow',
    async spaces => {
      const { server, start } = await computer(spaces);
      server.setLatency(1_500);
      const from = Date.now();
      const worker = await start(2_500);
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      expect(server.refused).toEqual([]);
      for (const n of server.all)
        expect(widestGap(server.claims.get(n) ?? [], from, Date.now())).toBeLessThanOrEqual(
          180_000
        );
      server.setLatency(0);
      server.setPaused(true);
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      server.setPaused(false);
      const back = Date.now();
      await vi.advanceTimersByTimeAsync(8 * 60_000);
      expect(server.refused).toEqual([]);
      for (const n of server.all)
        expect((server.claims.get(n) ?? []).some(at => at > back)).toBe(true);
      // A tick in progress ends only as the fake clock goes on.
      const closing = worker.shutdown();
      await vi.advanceTimersByTimeAsync(30_000);
      await closing;
    },
    30_000
  );
  it('comes back from an outage without a refusal, though the lost claims are asked again', async () => {
    const { server, start } = await computer(16);
    const worker = await start();
    await run(worker, 90_000);
    server.setOffline(true);
    await run(worker, 4 * 60_000);
    server.setOffline(false);
    const back = Date.now();
    await run(worker, 4 * 60_000);
    expect(server.refused).toEqual([]);
    for (const n of server.all)
      expect((server.claims.get(n) ?? []).some(at => at > back)).toBe(true);
  }, 30_000);
  it('goes on within a minute when the clock is set back three hours', async () => {
    const { server, start } = await computer(1);
    const worker = await start();
    await run(worker, 2_000);
    vi.setSystemTime(Date.now() - 3 * 3_600_000);
    server.claims.clear();
    await run(worker, 62_000);
    expect(server.claims.get(0)?.length).toBeGreaterThan(0);
  });
  it('renews its key in time on a clock three hours behind the server', async () => {
    const { server, start, vault } = await computer(1);
    vault.get('soty-recovery-0')!.claimExpiresAt = null;
    server.setAhead(3 * 3_600_000);
    const from = Date.now();
    await run(await start(), 15 * 60_000);
    expect(widestGap(server.claims.get(0) ?? [], from, Date.now())).toBeLessThanOrEqual(65_000);
  });
  it.each([false, true])(
    'a paused space comes back on time after the clock is set back (restarted: %s)',
    async restarted => {
      const { server, start } = await computer(1);
      server.setPaused(true);
      let worker = await start();
      await run(worker, 2 * 60_000);
      if (restarted) await worker.shutdown();
      vi.setSystemTime(Date.now() - 3 * 3_600_000);
      server.probes.clear();
      server.claims.clear();
      server.setPaused(false);
      if (restarted) worker = await start();
      await run(worker, 5 * 60_000);
      expect(server.claims.get(0)?.length).toBeGreaterThan(0);
    }
  );
  it('goes on after a quick restart as soon as the server allows, without a refusal', async () => {
    const { server, start } = await computer(8);
    const first = await start();
    await run(first, 90_000);
    await first.shutdown();
    await vi.advanceTimersByTimeAsync(3_000);
    const restarted = Date.now();
    const second = await start();
    await run(second, 65_000);
    // The first question used to be refused, and the next one came a minute later.
    expect(server.refused).toEqual([]);
    for (const n of server.all)
      expect((server.claims.get(n) ?? []).some(at => at > restarted)).toBe(true);
  }, 30_000);
  it('one space alone waits only the rest of its thirty seconds after a restart', async () => {
    const { server, start } = await computer(1);
    const first = await start();
    await run(first, 2_000);
    await first.shutdown();
    const second = await start();
    await run(second, 30_000);
    expect(server.refused).toEqual([]);
    expect(server.claims.get(0)).toHaveLength(2);
  });
  it('keeps the journal of the most spaces within its size', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'soty-many-spaces-'));
    dirs.push(root);
    const journal = new RecoveryJournal(root);
    const at = 1_800_000_000_000;
    // Each space with the credential being replaced and a setup, every optional field filled.
    const records = Array.from({ length: 2 * RECOVERY_MAX_SPACES }, (_, n) => n);
    const endpoint = `https://${'p'.repeat(40)}.example.test/functions/v1/team-recovery`;
    const saved = {
      registrations: records.map(n => ({
        actorId: ACTOR,
        revoking: true,
        revocationConfirmed: true,
        teamId: id(1, n),
        installationId: INSTALL,
        delegationId: id(2, n),
        endpoint,
        account: `soty-recovery-${'a'.repeat(64)}`
      })),
      checkpoints: records.map(n => ({
        delegationId: id(2, n),
        requestId: id(3, n),
        operationId: id(4, n),
        stage: 'blocked' as const,
        reason: 'checkpoint_unavailable',
        updatedAt: new Date(at).toISOString(),
        retryEpisodes: Array.from({ length: RECOVERY_BUDGET.episodesPerHour }, () => at),
        retryNotBefore: at,
        serverRetryNotBefore: at,
        probeNotBefore: at,
        rateLimitAction: 'rotate' as const,
        retryAttempt: 6,
        retrySince: at,
        claimedAt: at,
        blockCode: 'A'.repeat(64),
        reportedBlock: 'A'.repeat(64)
      })),
      enrollments: records.slice(0, RECOVERY_MAX_SPACES).map(n => ({
        id: id(5, n),
        actorId: ACTOR,
        teamId: id(1, n),
        installationId: INSTALL,
        endpoint,
        account: `soty-recovery-enrollment-${'a'.repeat(64)}`,
        createdAt: at,
        renewalDelegationId: id(2, n)
      }))
    };
    await journal.save(saved);
    expect(await journal.load()).toEqual(saved);
  });
});
