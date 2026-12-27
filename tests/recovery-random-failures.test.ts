import { createHash, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TeamRecoveryWorker,
  type RecoveryWorkerOptions
} from '../apps/agent/src/team-bridge/recovery-worker';
import type { RecoveryJournal } from '../apps/agent/src/team-bridge/recovery-journal';
import type {
  RecoverySecrets,
  RecoverySecretStore
} from '../apps/agent/src/platform/recovery-credentials';

/*
 * The invariant of CORE.md: Soty runs and the person is signed in — the space's work goes on.
 * A computer, a page and the server's credential rules are put through random failures: lost
 * requests, lost replies, limits, server errors, a disk and a key store that refuse, crashes,
 * sleep, a credential withdrawn from outside. Whatever happened, once it is over the work goes
 * on without anybody pressing anything.
 *
 * RECOVERY_SEEDS=2000 runs the long version (in the cloud); a failure names its seed.
 */
const SEEDS = Number(process.env.RECOVERY_SEEDS ?? 40);
const FIRST_SEED = Number(process.env.RECOVERY_FIRST_SEED ?? 1);
const ACTOR = '34000000-0000-4000-8000-000000000009';
const TEAM = '34000000-0000-4000-8000-000000000001';
const ENDPOINT = 'http://127.0.0.1:54321/functions/v1/team-recovery';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function random(seed: number) {
  let a = seed * 0x9e3779b1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const token = () => (randomUUID() + randomUUID()).replaceAll('-', '').slice(0, 43);

class Refused extends Error {}

/** The server's rules for one computer's credentials: rotation, replay, renewal, setup. */
class Server {
  delegations: Array<{
    id: string;
    refresh: string;
    previous: string | null;
    rotationId: string | null;
    replayUntil: number;
    claim: string | null;
    claimUntil: number;
    usedAt: number;
    revoked: boolean;
    ticketDigest: string;
    redeemed: Record<string, unknown> | null;
  }> = [];
  challenges = new Map<string, string>();
  claims: number[] = [];
  /** How long a rotation whose reply was lost may be asked again. */
  constructor(readonly replayMs: number) {}
  live() {
    return this.delegations.filter(d => !d.revoked && d.redeemed);
  }
  delegate(ticketDigest: string, renewal?: string): string {
    const others = this.live().filter(d => d.id !== renewal && d.ticketDigest !== ticketDigest);
    if (others.some(d => Date.now() - d.usedAt < 15 * MINUTE)) throw new Refused('AUTH_REQUIRED');
    const known = [...this.challenges].find(([, value]) => value === ticketDigest);
    if (known) return known[0];
    const id = randomUUID();
    this.challenges.set(id, ticketDigest);
    return id;
  }
  answer(action: string, credential: string, body: Record<string, unknown>) {
    const now = Date.now();
    if (action === 'redeem') {
      const ticketDigest = this.challenges.get(String(body.challengeId));
      if (ticketDigest !== digest(credential)) throw new Refused('AUTH_REQUIRED');
      const done = this.delegations.find(d => d.ticketDigest === ticketDigest);
      if (done?.revoked) throw new Refused('AUTH_REQUIRED');
      if (done) return done.redeemed!;
      const refresh = token();
      const delegation = {
        id: randomUUID(),
        refresh,
        previous: null,
        rotationId: null,
        replayUntil: 0,
        claim: null,
        claimUntil: 0,
        usedAt: now,
        revoked: false,
        ticketDigest: ticketDigest!,
        redeemed: null as Record<string, unknown> | null
      };
      delegation.redeemed = {
        actorId: ACTOR,
        teamId: TEAM,
        installationId: this.installationId,
        delegationId: delegation.id,
        refresh,
        expiresAt: new Date(now + 30 * 24 * HOUR).toISOString()
      };
      for (const old of this.delegations) old.revoked = true;
      this.delegations.push(delegation);
      return delegation.redeemed;
    }
    if (action === 'rotate') {
      const lost = this.delegations.find(
        d => !d.revoked && d.previous === credential && d.rotationId === body.rotationId
      );
      if (lost && now > lost.replayUntil) {
        lost.revoked = true;
        throw new Refused('AUTH_REQUIRED');
      }
      const d = lost ?? this.delegations.find(d => !d.revoked && d.refresh === credential);
      if (!d) throw new Refused('AUTH_REQUIRED');
      if (!lost) {
        d.previous = d.refresh;
        d.refresh = token();
        d.rotationId = String(body.rotationId);
        d.replayUntil = now + this.replayMs;
        d.claim = token();
        d.claimUntil = now + 5 * MINUTE;
      }
      d.claimUntil = Math.max(d.claimUntil, now + 5 * MINUTE);
      d.usedAt = now;
      return {
        refresh: d.refresh,
        claim: d.claim,
        claimExpiresAt: new Date(d.claimUntil).toISOString()
      };
    }
    if (action === 'claim') {
      const d = this.live().find(d => d.claim === credential && d.claimUntil > now);
      if (!d) throw new Refused('AUTH_REQUIRED');
      d.usedAt = now;
      d.previous = null;
      this.claims.push(now);
      return { job: null, operationCredential: null };
    }
    const d = this.live().find(d => d.refresh === credential);
    if (!d) throw new Refused('AUTH_REQUIRED');
    d.usedAt = now;
    if (action === 'disconnect') {
      d.revoked = true;
      return { revoked: true };
    }
    return { allowed: true };
  }
  installationId = '';
}

/** One computer: a disk, a key store and the Soty process that may die at any moment. */
class Computer {
  worker!: TeamRecoveryWorker;
  disk: string = JSON.stringify({ registrations: [], checkpoints: [], enrollments: [] });
  keys = new Map<string, string>();
  journalSaves = 0;
  #alive = { value: false };
  /** Chance of a failure per operation while things go wrong. */
  trouble = 0;
  constructor(
    readonly server: Server,
    readonly rnd: () => number
  ) {}
  #fails(share = 1) {
    return this.rnd() < this.trouble * share;
  }
  start() {
    const alive = { value: true };
    this.#alive = alive;
    const guard = () => {
      if (!alive.value) throw new Error('AGENT_REQUIRED');
    };
    const journal = {
      load: async () => {
        guard();
        if (this.#fails(0.5)) throw new Error('AGENT_REQUIRED');
        return JSON.parse(this.disk);
      },
      save: async (value: unknown) => {
        guard();
        if (this.#fails(0.2)) throw new Error('AGENT_REQUIRED');
        this.journalSaves += 1;
        this.disk = JSON.stringify(value);
      },
      quarantine: async () => undefined
    } as unknown as RecoveryJournal;
    const secrets: RecoverySecretStore = {
      read: async account => {
        guard();
        if (this.#fails(0.2)) throw new Error('AGENT_REQUIRED');
        const value = this.keys.get(account);
        return value ? (JSON.parse(value) as RecoverySecrets) : null;
      },
      write: async (account, value) => {
        guard();
        if (this.#fails(0.2)) throw new Error('AGENT_REQUIRED');
        this.keys.set(account, JSON.stringify(value));
      },
      delete: async account => {
        guard();
        if (this.#fails(0.2)) throw new Error('AGENT_REQUIRED');
        this.keys.delete(account);
      }
    };
    const fetcher = (async (_url: unknown, init?: RequestInit) => {
      guard();
      if (this.#fails()) throw new TypeError('fetch failed');
      if (this.#fails(0.3))
        return this.#refusal(429, 'RATE_LIMITED', String(1 + Math.floor(this.rnd() * 900)));
      if (this.#fails(0.3)) return this.#refusal(503, 'DRIVE_UNAVAILABLE');
      if (this.#fails(0.1)) return this.#refusal(403, 'PERMISSION_DENIED');
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const credential = String(
        (init?.headers as Record<string, string>)['x-team-recovery-credential']
      );
      let response: Response;
      try {
        const value = this.server.answer(String(body.action), credential, body);
        response = new Response(JSON.stringify({ ok: true, value }));
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        response = this.#refusal(401, error.message);
      }
      // The server did it and the reply was lost on the way.
      if (this.#fails()) throw new TypeError('fetch failed');
      guard();
      return response;
    }) as typeof fetch;
    this.worker = new TeamRecoveryWorker({
      environment: 'beta',
      currentActorId: () => ACTOR,
      journal,
      secrets,
      process: { process: vi.fn(), cancel: vi.fn(() => true), busy: () => false },
      fetch: fetcher
    } as unknown as RecoveryWorkerOptions);
    void this.worker.load().catch(() => undefined);
  }
  #refusal(status: number, code: string, retryAfter?: string) {
    return new Response(JSON.stringify({ ok: false, error: { code } }), {
      status,
      ...(retryAfter ? { headers: { 'retry-after': retryAfter } } : {})
    });
  }
  /** The process dies: nothing it still has in hand reaches the disk or the server. */
  async crash() {
    this.#alive.value = false;
    await this.worker.shutdown().catch(() => undefined);
  }
  /** What every open page of the space does by itself, once a minute. */
  async page() {
    const status = this.worker.status(TEAM);
    if (status.automaticSetup !== 'eligible' && status.automaticSetup !== 'pending') return;
    try {
      const receipt = await this.worker.beginAutomatic(TEAM, ENDPOINT, ACTOR);
      if (!('enrollmentId' in receipt)) return;
      this.server.installationId = receipt.installationId;
      if (this.#fails()) return;
      const challenge = this.server.delegate(
        receipt.ticketDigest,
        (receipt as { renewalDelegationId?: string }).renewalDelegationId
      );
      if (this.#fails()) return;
      await this.worker.enroll(receipt.enrollmentId, challenge);
    } catch {
      // The page asks again a minute later.
    }
  }
}

const computers: Computer[] = [];
function computer(seed: number, replayMs = 30 * MINUTE) {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const made = new Computer(new Server(replayMs), random(seed));
  computers.push(made);
  made.start();
  return made;
}
async function live(c: Computer, ms: number, page = true) {
  for (let passed = 0; passed < ms; passed += MINUTE) {
    await vi.advanceTimersByTimeAsync(MINUTE);
    if (page) {
      // A page's own request may wait on the worker's timers; the clock goes on meanwhile.
      const done = c.page();
      await vi.advanceTimersByTimeAsync(0);
      await done;
    }
  }
}
afterEach(async () => {
  for (const c of computers.splice(0)) await c.crash();
  vi.useRealTimers();
});

describe('background work under failures', () => {
  // Production 2026-12-22 (alexaff): the reply to a rotation was lost at 22:11, the same rotation
  // was asked again at 23:04, the server withdrew the permission, and nobody restored it.
  it('goes on after a lost rotation reply asked again 52 minutes later', async () => {
    const c = computer(1);
    await live(c, 10 * MINUTE);
    const before = c.server.live()[0]!;
    // The rotation is carried out, its reply never arrives, and the computer sleeps.
    const answer = c.server.answer.bind(c.server);
    const lose = vi.spyOn(c.server, 'answer').mockImplementation((action, credential, body) => {
      const value = answer(action, credential, body);
      if (action === 'rotate') throw new TypeError('fetch failed');
      return value;
    });
    for (let i = 0; i < 10 && before.previous === null; i += 1) await live(c, MINUTE, false);
    expect(before.previous).not.toBeNull();
    await c.crash();
    lose.mockRestore();
    vi.setSystemTime(Date.now() + 52 * MINUTE);
    c.start();
    await live(c, 5 * MINUTE);
    expect(before.revoked).toBe(true);
    expect(c.worker.status(TEAM)).toMatchObject({ enabled: true, automaticSetup: 'ready' });
    expect(c.server.live()).toHaveLength(1);
    expect(c.server.claims.at(-1)).toBeGreaterThan(Date.now() - 3 * MINUTE);
  });

  const seeds = Array.from({ length: SEEDS }, (_, i) => FIRST_SEED + i);
  it.each(seeds)('works again by itself after random failures, seed %i', async seed => {
    const c = computer(seed);
    const rnd = random(seed + 1_000_003);
    await live(c, 3 * MINUTE);
    c.trouble = 0.1 + rnd() * 0.5;
    for (let step = 0; step < 12; step += 1) {
      await live(c, Math.ceil(rnd() * 20) * MINUTE, rnd() < 0.6);
      const event = rnd();
      if (event < 0.3) {
        await c.crash();
        c.start();
      } else if (event < 0.45) {
        // The lid is closed: the clock moves, nothing runs.
        vi.setSystemTime(Date.now() + Math.ceil(rnd() * 180) * MINUTE);
      } else if (event < 0.55) {
        for (const d of c.server.delegations) d.revoked = true;
      } else if (event < 0.6) c.keys.clear();
    }
    c.trouble = 0;
    // The longest pause of one kind is an hour (CORE.md, R2).
    await live(c, 2 * HOUR);
    const status = c.worker.status(TEAM);
    expect(status, JSON.stringify(status)).toMatchObject({
      enabled: true,
      automaticSetup: 'ready',
      reason: null
    });
    expect(c.server.live()).toHaveLength(1);
    expect(c.server.claims.filter(at => at > Date.now() - 30 * MINUTE).length).toBeGreaterThan(5);
    // Nothing old is left behind to fill the journal up.
    expect(JSON.parse(c.disk).registrations).toHaveLength(1);
  });
});
