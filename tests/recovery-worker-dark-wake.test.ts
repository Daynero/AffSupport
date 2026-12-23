import { removeTemporaryDirectory } from './support/temp-dir.js';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DARK_WAKE_RECHECK_MS,
  TeamRecoveryWorker
} from '../apps/agent/src/team-bridge/recovery-worker';
import {
  RecoveryJournal,
  type RecoveryRegistration
} from '../apps/agent/src/team-bridge/recovery-journal';
import type {
  RecoverySecrets,
  RecoverySecretStore
} from '../apps/agent/src/platform/recovery-credentials';
import { DarkWakeProbe, isDarkWakeListing } from '../apps/agent/src/power/dark-wake';

/**
 * Production 2026-12-03..12-07: a Mac asleep overnight dark-woke every 30–60 minutes, claimed a
 * catalog set, the server admitted a run, and the Mac slept before the run moved. 307 runs were
 * abandoned after 17 minutes of silence each. Background work now starts nothing in a dark wake.
 */
const ACTOR = '34100000-0000-4000-8000-000000000009';
const TEAM = '34100000-0000-4000-8000-000000000001';
const DELEGATION = '34100000-0000-4000-8000-000000000002';
const INSTALL = '34100000-0000-4000-8000-000000000003';
const REQUEST = '34100000-0000-4000-8000-000000000004';
const dirs: string[] = [];
const workers: TeamRecoveryWorker[] = [];

afterEach(async () => {
  for (const worker of workers.splice(0)) await worker.shutdown();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) await removeTemporaryDirectory(dir);
});

async function fixture(darkWake: () => Promise<boolean>) {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const root = await mkdtemp(path.join(os.tmpdir(), 'soty-recovery-dark-wake-'));
  dirs.push(root);
  const journal = new RecoveryJournal(root);
  const registration: RecoveryRegistration = {
    actorId: ACTOR,
    teamId: TEAM,
    installationId: INSTALL,
    delegationId: DELEGATION,
    endpoint: 'http://127.0.0.1:54321/functions/v1/team-recovery',
    account: 'soty-recovery-dark-wake-test'
  };
  await journal.save({
    registrations: [registration],
    checkpoints: [
      {
        delegationId: DELEGATION,
        requestId: REQUEST,
        operationId: null,
        stage: 'claiming',
        reason: null,
        updatedAt: new Date().toISOString()
      }
    ]
  });
  let data: RecoverySecrets = {
    refresh: 'r'.repeat(43),
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    rotationId: REQUEST,
    claim: 'c'.repeat(43),
    claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    active: null
  };
  const secrets: RecoverySecretStore = {
    read: async () => data,
    write: async (_account, value) => {
      data = { ...value };
    },
    delete: async () => undefined
  };
  const process = {
    process: vi.fn(),
    cancel: vi.fn((_operationId: string) => true),
    busy: vi.fn(() => false)
  };
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify({ ok: true, value: { job: null, operationCredential: null } }), {
        status: 200
      })
  );
  const record = vi.fn();
  const worker = new TeamRecoveryWorker({
    environment: 'beta',
    currentActorId: () => ACTOR,
    journal,
    process,
    secrets,
    fetch: fetcher,
    record,
    darkWake
  });
  workers.push(worker);
  return { worker, fetcher, record, process };
}

const darkWakeRecords = (record: ReturnType<typeof vi.fn>) =>
  record.mock.calls.filter(([code]) => code === 'recovery_dark_wake');

describe('background work in a dark wake', () => {
  it('claims nothing while the Mac is in a dark wake, and claims on the full wake', async () => {
    let dark = true;
    const f = await fixture(async () => dark);
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).not.toHaveBeenCalled();
    // Still dark a while later: rechecked, still nothing asked of the server, one journal line.
    await vi.advanceTimersByTimeAsync(DARK_WAKE_RECHECK_MS * 3);
    await f.worker.idle();
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(darkWakeRecords(f.record)).toEqual([
      ['recovery_dark_wake', { team_id: TEAM, delegation_id: DELEGATION }]
    ]);
    // The person opens the lid: the next recheck claims, without waiting out a 30 s pause.
    dark = false;
    await vi.advanceTimersByTimeAsync(DARK_WAKE_RECHECK_MS);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(f.process.process).not.toHaveBeenCalled();
  });

  it('claims as before when the reading fails', async () => {
    const f = await fixture(async () => {
      throw new Error('ioreg went away');
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(darkWakeRecords(f.record)).toHaveLength(0);
  });

  it('claims as before on a full wake', async () => {
    const f = await fixture(async () => false);
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('a refused handle met in a dark wake', () => {
  it('is not rotated until the full wake', async () => {
    let dark = false;
    const f = await fixture(async () => dark);
    const asked: string[] = [];
    const answer = (code: string) =>
      new Response(JSON.stringify({ ok: false, error: { code } }), { status: 403 });
    f.fetcher.mockImplementation(async (_url, init) => {
      const { action } = JSON.parse(String(init?.body)) as { action: string };
      asked.push(action);
      return answer(asked.length === 1 ? 'SPACE_BLOCKED' : 'AUTH_REQUIRED');
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(asked).toHaveLength(1);
    dark = true;
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    await f.worker.idle();
    expect(asked).toContain('probe');
    expect(asked).not.toContain('rotate');
    dark = false;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await f.worker.idle();
    expect(asked).toContain('rotate');
  });
});

describe('the dark-wake reading', () => {
  const listing = (capabilities: number) =>
    `+-o Root  <class IORegistryEntry>\n  {\n    "System Capabilities" = ${capabilities}\n  }\n`;

  it('reads a wake without graphics as dark and a full wake as awake', () => {
    // Power log: DarkWake … [CDNP] against Wake … [CDNVA].
    expect(isDarkWakeListing(listing(9))).toBe(true);
    expect(isDarkWakeListing(listing(1))).toBe(true);
    expect(isDarkWakeListing(listing(15))).toBe(false);
    expect(isDarkWakeListing(listing(11))).toBe(false);
  });

  it('never reads dark from a listing it does not understand', () => {
    expect(isDarkWakeListing('')).toBe(false);
    expect(isDarkWakeListing(listing(0))).toBe(false);
    expect(isDarkWakeListing('"System Capabilities" = abc')).toBe(false);
  });

  it('answers awake off macOS without probing', async () => {
    const readListing = vi.fn(async () => listing(9));
    const probe = new DarkWakeProbe({ platform: 'win32', readListing });
    expect(await probe.dark()).toBe(false);
    expect(readListing).not.toHaveBeenCalled();
  });

  it('answers awake when the probe fails', async () => {
    const probe = new DarkWakeProbe({
      platform: 'darwin',
      readListing: async () => {
        throw new Error('timeout');
      }
    });
    expect(await probe.dark()).toBe(false);
  });

  it('shares one reading between the spaces that tick together', async () => {
    let now = 1_000;
    const readListing = vi.fn(async () => listing(9));
    const probe = new DarkWakeProbe({ platform: 'darwin', readListing, now: () => now });
    expect(await Promise.all([probe.dark(), probe.dark()])).toEqual([true, true]);
    expect(await probe.dark()).toBe(true);
    expect(readListing).toHaveBeenCalledTimes(1);
    now += 2_000;
    readListing.mockResolvedValue(listing(15));
    expect(await probe.dark()).toBe(false);
    expect(readListing).toHaveBeenCalledTimes(2);
  });
});
