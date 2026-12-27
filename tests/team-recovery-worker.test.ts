import { removeTemporaryDirectory } from './support/temp-dir.js';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { TeamProcessBridge } from '../apps/agent/src/team-bridge/process';
import { TeamOperationEvents } from '../apps/agent/src/team-bridge/events';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RECOVERY_BUDGET } from '@video-compressor/shared';
import {
  CLAIM_AFTER_WORK_MS,
  CLAIM_MIN_GAP_MS,
  PERMISSION_REASK_MS,
  REJECTED_REASK_MS,
  RENEW_BEFORE_MS,
  TeamRecoveryWorker,
  claimDelayAfterWorkMs,
  recoveryEndpoint,
  type RecoveryWorkerOptions
} from '../apps/agent/src/team-bridge/recovery-worker';
import {
  RECOVERY_MAX_SPACES,
  RecoveryJournal,
  type RecoveryRegistration
} from '../apps/agent/src/team-bridge/recovery-journal';
import type {
  RecoverySecrets,
  RecoverySecretStore
} from '../apps/agent/src/platform/recovery-credentials';
import {
  handleRecovery,
  type RecoveryHandlerDeps
} from '../supabase/functions/team-recovery/handler';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
// The worker saves its journal several times a tick, and every save flushes to the platter
// (on macOS, the whole drive cache). Nothing here is about surviving a power cut -- the
// journal's own tests keep the real flush -- and it made each case here take seconds.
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
const TEAM = '34000000-0000-4000-8000-000000000001';
const DELEGATION = '34000000-0000-4000-8000-000000000002';
const INSTALL = '34000000-0000-4000-8000-000000000003';
const REQUEST = '34000000-0000-4000-8000-000000000004';
const OP = '34000000-0000-4000-8000-000000000005';
const JOB = '34000000-0000-4000-8000-000000000006';
const dirs: string[] = [];
const workers: TeamRecoveryWorker[] = [];
function brokerClaim() {
  const grant = {
    ticket: 't'.repeat(43),
    purpose: 'process_input',
    expiresAt: new Date(Date.now() + 300000).toISOString(),
    maxRangeBytes: 1024,
    maxUses: 1
  };
  return {
    operationCredential: 'x'.repeat(43),
    job: {
      jobId: JOB,
      operationId: OP,
      leaseToken: 'l'.repeat(43),
      toolId: 'restitch',
      options: {},
      sourceGrant: grant,
      finalizeGrant: { ...grant, purpose: 'finalize' }
    }
  };
}
afterEach(async () => {
  for (const worker of workers.splice(0)) await worker.shutdown();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) await removeTemporaryDirectory(dir);
});
/**
 * Waits for the thing itself, not for one second of it: the worker writes its journal before
 * it acts, and `vi.waitFor`'s one second ran out on a slow disk while it was still writing. The
 * fake clock does not move here (`waitFor` moved it). The bound, under the runner's own five
 * seconds, only ends a wait that never will, and says what it was for.
 */
async function happens(check: () => void): Promise<void> {
  const givesUp = performance.now() + 4_000;
  for (;;) {
    try {
      return check();
    } catch (failure) {
      if (performance.now() > givesUp) throw failure;
    }
    await vi.advanceTimersByTimeAsync(0);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}
async function fixture(
  stage: 'claiming' | 'running' = 'claiming',
  overrides: Partial<Pick<RecoveryWorkerOptions, 'catalogVariants' | 'allowed'>> = {}
) {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const root = await mkdtemp(path.join(os.tmpdir(), 'soty-recovery-worker-'));
  dirs.push(root);
  const journal = new RecoveryJournal(root);
  const registration: RecoveryRegistration = {
    actorId: ACTOR,
    teamId: TEAM,
    installationId: INSTALL,
    delegationId: DELEGATION,
    endpoint: 'http://127.0.0.1:54321/functions/v1/team-recovery',
    account: 'soty-recovery-test'
  };
  await journal.save({
    registrations: [registration],
    checkpoints: [
      {
        delegationId: DELEGATION,
        requestId: REQUEST,
        operationId: stage === 'running' ? OP : null,
        stage,
        reason: null,
        updatedAt: new Date().toISOString()
      }
    ]
  });
  let data: RecoverySecrets = {
    refresh: 'r'.repeat(43),
    expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
    rotationId: REQUEST,
    claim: 'c'.repeat(43),
    claimExpiresAt: new Date(Date.now() + 300000).toISOString(),
    active: null
  };
  const setupSecrets = new Map<string, RecoverySecrets>();
  const secrets: RecoverySecretStore = {
    read: async account =>
      account.startsWith('soty-recovery-enrollment-') ? (setupSecrets.get(account) ?? null) : data,
    write: async (account, value) => {
      if (account.startsWith('soty-recovery-enrollment-')) setupSecrets.set(account, { ...value });
      else data = { ...value };
    },
    delete: async account => {
      setupSecrets.delete(account);
    }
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
    ...overrides
  });
  workers.push(worker);
  return {
    worker,
    secrets,
    record,
    journal,
    process,
    fetcher,
    setSecrets: (value: RecoverySecrets) => {
      data = value;
    },
    getSecrets: () => data
  };
}
/**
 * The server answering that it cannot do the work right now. The retry budget is spent on
 * answers like this one; a request that got no answer at all waits instead (see «waiting for
 * the Soty server» below), so the budget's own tests must not use a network failure.
 */
const serverUnavailable = () =>
  new Response(JSON.stringify({ ok: false, error: { code: 'DRIVE_UNAVAILABLE' } }), {
    status: 503
  });
describe('background recovery worker', () => {
  it('restores the same secure enrollment ticket after a native crash and expired reply window', async () => {
    const f = await fixture();
    await f.journal.save({ registrations: [], checkpoints: [] });
    await f.worker.load();
    const endpoint = 'http://127.0.0.1:54321/functions/v1/team-recovery';
    const setup = await f.worker.beginAutomatic(TEAM, endpoint, ACTOR);
    if (!('enrollmentId' in setup)) throw new Error('expected enrollment');
    f.fetcher.mockRejectedValueOnce(new Error('lost response'));
    await expect(f.worker.enroll(setup.enrollmentId, REQUEST)).rejects.toThrow(
      'BACKEND_UNREACHABLE'
    );
    const saved = await f.journal.load();
    expect(saved.enrollments).toHaveLength(1);
    expect(JSON.stringify(saved)).not.toContain('ticketDigest');
    await f.worker.shutdown();
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.enrollmentMs + 1);
    const next = new TeamRecoveryWorker({ ...f.worker.options, secrets: f.secrets });
    workers.push(next);
    await next.load();
    expect(await next.beginAutomatic(TEAM, endpoint, ACTOR)).toEqual(setup);
    f.fetcher.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          value: {
            actorId: ACTOR,
            teamId: TEAM,
            installationId: setup.installationId,
            delegationId: DELEGATION,
            refresh: 'r'.repeat(43),
            expiresAt: new Date(Date.now() + 86400000).toISOString()
          }
        })
      )
    );
    await expect(next.enroll(setup.enrollmentId, JOB)).resolves.toMatchObject({ enabled: true });
    expect((await f.journal.load()).enrollments).toBeUndefined();
  });

  it('permits renewal only after the stored current credential has actually expired', async () => {
    const f = await fixture();
    f.setSecrets({ ...f.getSecrets(), expiresAt: new Date(Date.now() - 1).toISOString() });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM).automaticSetup).toBe('eligible');
    const setup = await f.worker.beginAutomatic(
      TEAM,
      'http://127.0.0.1:54321/functions/v1/team-recovery',
      ACTOR
    );
    expect(setup).toMatchObject({ renewalDelegationId: DELEGATION });
    expect(f.fetcher).not.toHaveBeenCalled();
  });

  // Production 2026-11-24 (Windows): the stored handle stopped decrypting after a hard shutdown.
  // Every read failed like a busy store, the worker logged «retry_exhausted» once a minute for
  // hours without one request, and a restart changed nothing.
  it('sets a space up again when its stored handle no longer reads back, without a request or a retry loop', async () => {
    const f = await fixture();
    f.secrets.read = async () => {
      throw new Error('RECOVERY_SECRET_LOST');
    };
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(f.worker.status(TEAM)).toMatchObject({
      automaticSetup: 'eligible',
      state: 'blocked',
      reason: 'needs_agent_setup'
    });
    expect(f.record).toHaveBeenCalledWith(
      'recovery_state',
      expect.objectContaining({ reason: 'needs_agent_setup', error_code: 'RECOVERY_SECRET_LOST' })
    );
    f.record.mockClear();
    await vi.advanceTimersByTimeAsync(REJECTED_REASK_MS - 1000);
    expect(f.record).not.toHaveBeenCalled();
    expect(f.fetcher).not.toHaveBeenCalled();
    const setup = await f.worker.beginAutomatic(
      TEAM,
      'http://127.0.0.1:54321/functions/v1/team-recovery',
      ACTOR
    );
    expect(setup).toMatchObject({ renewalDelegationId: DELEGATION });
  });

  it('treats a missing stored handle as lost and renews its delegation by name', async () => {
    const f = await fixture();
    f.secrets.read = async () => null;
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(f.worker.status(TEAM).automaticSetup).toBe('eligible');
    await expect(
      f.worker.beginAutomatic(TEAM, 'http://127.0.0.1:54321/functions/v1/team-recovery', ACTOR)
    ).resolves.toMatchObject({ renewalDelegationId: DELEGATION });
  });

  it('withdraws a space whose handle is lost instead of parking it as retiring for good', async () => {
    const f = await fixture();
    f.secrets.read = async () => {
      throw new Error('RECOVERY_SECRET_LOST');
    };
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    await expect(f.worker.remove(TEAM)).resolves.toEqual({ disabled: true });
    expect(f.fetcher).not.toHaveBeenCalled();
    expect((await f.journal.load()).registrations).toEqual([]);
    expect(f.worker.status(TEAM).automaticSetup).toBe('eligible');
    expect(f.record).toHaveBeenCalledWith(
      'recovery_retirement',
      expect.objectContaining({ stage: 'server_unknown' })
    );
    expect(f.record).toHaveBeenCalledWith(
      'recovery_retirement',
      expect.objectContaining({ stage: 'local_complete' })
    );
  });

  // Production 2026-11-27: the handle had been refused since a rotation and the page's sign-out
  // withdrew its delegation; every hourly «disconnect» was refused too, and the space stayed
  // «retiring» — the page never set it up again.
  it('withdraws a space whose handle the server no longer knows instead of retrying for good', async () => {
    const f = await fixture();
    await f.worker.load();
    f.fetcher.mockImplementation(
      async () =>
        new Response(JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED' } }), {
          status: 401
        })
    );
    await expect(f.worker.remove(TEAM)).resolves.toEqual({ disabled: true });
    expect(
      f.fetcher.mock.calls.some(call => JSON.parse(String(call[1]?.body)).action === 'disconnect')
    ).toBe(true);
    expect((await f.journal.load()).registrations).toEqual([]);
    expect(f.worker.status(TEAM).automaticSetup).toBe('eligible');
    expect(f.record).toHaveBeenCalledWith(
      'recovery_retirement',
      expect.objectContaining({ stage: 'server_unknown' })
    );
  });

  it('still retries a withdrawal the server could not answer', async () => {
    const f = await fixture();
    await f.worker.load();
    f.fetcher.mockImplementation(
      async () =>
        new Response(JSON.stringify({ ok: false, error: { code: 'DRIVE_UNAVAILABLE' } }), {
          status: 503
        })
    );
    await f.worker.remove(TEAM).catch(() => undefined);
    expect((await f.journal.load()).registrations).toEqual([
      expect.objectContaining({ delegationId: DELEGATION, revoking: true })
    ]);
    // CORE.md R4: the old one leaves in its own time; the space is set up without waiting,
    // and the setup names the credential it replaces.
    expect(f.worker.status(TEAM).automaticSetup).toBe('eligible');
    await expect(
      f.worker.beginAutomatic(TEAM, 'http://127.0.0.1:54321/functions/v1/team-recovery', ACTOR)
    ).resolves.toMatchObject({ renewalDelegationId: DELEGATION });
  });

  // Production 2026-11-27: 23 refused setups left as many tickets in the journal; after the next
  // restart each one without its secret parked the computer as «blocked», which only a setup
  // clears, and the page never sets up a blocked computer.
  it('drops a pending setup whose ticket is gone without parking the computer as blocked', async () => {
    const f = await fixture();
    await f.journal.save({
      ...(await f.journal.load()),
      enrollments: [
        {
          id: '35000000-0000-4000-8000-000000000099',
          teamId: TEAM,
          actorId: ACTOR,
          installationId: INSTALL,
          endpoint: 'http://127.0.0.1:54321/functions/v1/team-recovery',
          account: `soty-recovery-enrollment-${'a'.repeat(64)}`
        }
      ]
    });
    await f.worker.load();
    expect(f.worker.status(TEAM).automaticSetup).not.toBe('blocked');
  });

  it('answers «Відновити» on a lost handle by asking for setup, not by resuming', async () => {
    const f = await fixture();
    await f.journal.save({
      registrations: (await f.journal.load()).registrations,
      checkpoints: [
        {
          delegationId: DELEGATION,
          requestId: REQUEST,
          operationId: null,
          stage: 'blocked',
          reason: 'retry_exhausted',
          updatedAt: new Date().toISOString(),
          retryNotBefore: Date.now() + 3_600_000
        }
      ]
    });
    await f.worker.load();
    f.secrets.read = async () => {
      throw new Error('RECOVERY_SECRET_LOST');
    };
    await expect(f.worker.retry(TEAM)).rejects.toThrow('WRONG_STATE');
    expect(f.worker.status(TEAM)).toMatchObject({
      automaticSetup: 'eligible',
      reason: 'needs_agent_setup'
    });
  });

  it('records why a space keeps failing, so the journal names the cause', async () => {
    const f = await fixture();
    f.secrets.read = async () => {
      throw new Error('AGENT_REQUIRED');
    };
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    for (const delay of [2000, 4000, 8000, 16000, 30000]) {
      await vi.advanceTimersByTimeAsync(delay);
      await f.worker.idle();
    }
    expect(f.record).toHaveBeenCalledWith(
      'recovery_state',
      expect.objectContaining({ reason: 'retry_exhausted', error_code: 'AGENT_REQUIRED' })
    );
    expect(f.worker.status(TEAM).automaticSetup).toBe('ready');
  });

  it('drops a pending setup whose ticket no longer matches instead of failing every space', async () => {
    const f = await fixture();
    const saved = await f.journal.load();
    await f.journal.save({
      ...saved,
      enrollments: [
        {
          id: JOB,
          actorId: ACTOR,
          teamId: TEAM,
          installationId: INSTALL,
          endpoint: 'http://127.0.0.1:54321/functions/v1/team-recovery',
          account: 'soty-recovery-enrollment-' + 'a'.repeat(64)
        }
      ]
    });
    await expect(f.worker.load()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalled();
    expect((await f.journal.load()).enrollments).toBeUndefined();
  });

  it('preserves rotated credentials and held execution when confirmation metadata must be replayed', async () => {
    const f = await fixture();
    await f.journal.save({ registrations: [], checkpoints: [] });
    await f.worker.load();
    const setup = f.worker.begin(TEAM, 'http://127.0.0.1:54321/functions/v1/team-recovery');
    const receipt = {
      actorId: ACTOR,
      teamId: TEAM,
      installationId: setup.installationId,
      delegationId: DELEGATION,
      refresh: 'r'.repeat(43),
      expiresAt: new Date(Date.now() + 86400000).toISOString()
    };
    f.fetcher.mockImplementation(
      async () => new Response(JSON.stringify({ ok: true, value: receipt }))
    );
    vi.spyOn(f.journal, 'save').mockRejectedValueOnce(new Error('disk unavailable'));
    await expect(f.worker.enroll(setup.enrollmentId, REQUEST)).rejects.toThrow('disk unavailable');
    const durable = { ...f.getSecrets(), refresh: 'z'.repeat(43), active: brokerClaim() };
    f.setSecrets(durable);
    await expect(f.worker.enroll(setup.enrollmentId, REQUEST)).resolves.toMatchObject({
      enabled: true
    });
    expect(f.getSecrets()).toEqual(durable);
  });

  it('coalesces automatic setup and native confirmation across tabs without replacing live ownership', async () => {
    const f = await fixture();
    await f.journal.save({ registrations: [], checkpoints: [] });
    await f.worker.load();
    const endpoint = 'http://127.0.0.1:54321/functions/v1/team-recovery';
    const first = await f.worker.beginAutomatic(TEAM, endpoint, ACTOR);
    if (!('enrollmentId' in first)) throw new Error('expected new enrollment');
    expect(await f.worker.beginAutomatic(TEAM, endpoint, ACTOR)).toEqual(first);
    expect(f.worker.status(TEAM).automaticSetup).toBe('pending');
    let respond!: (value: Response) => void;
    f.fetcher.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          respond = resolve;
        })
    );
    const left = f.worker.enroll(first.enrollmentId, REQUEST);
    const right = f.worker.enroll(first.enrollmentId, REQUEST);
    await happens(() => expect(f.fetcher).toHaveBeenCalledOnce());
    respond(
      new Response(
        JSON.stringify({
          ok: true,
          value: {
            actorId: ACTOR,
            teamId: TEAM,
            installationId: first.installationId,
            delegationId: DELEGATION,
            refresh: 'r'.repeat(43),
            expiresAt: new Date(Date.now() + 86400000).toISOString()
          }
        })
      )
    );
    await expect(left).resolves.toEqual({ enabled: true, installationId: first.installationId });
    await expect(right).resolves.toEqual({ enabled: true, installationId: first.installationId });
    await expect(f.worker.enroll(first.enrollmentId, REQUEST)).resolves.toMatchObject({
      enabled: true
    });
    expect(f.fetcher).toHaveBeenCalledOnce();
    expect(await f.worker.beginAutomatic(TEAM, endpoint, ACTOR)).toEqual({
      enabled: true,
      installationId: first.installationId
    });
    expect((await f.journal.load()).registrations).toHaveLength(1);
  });

  it('reuses the native enrollment after a lost redeem response and refuses a different challenge', async () => {
    const f = await fixture();
    await f.journal.save({ registrations: [], checkpoints: [] });
    await f.worker.load();
    const setup = f.worker.begin(TEAM, 'http://127.0.0.1:54321/functions/v1/team-recovery');
    f.fetcher.mockRejectedValueOnce(new Error('network'));
    await expect(f.worker.enroll(setup.enrollmentId, REQUEST)).rejects.toThrow(
      'BACKEND_UNREACHABLE'
    );
    await expect(f.worker.enroll(setup.enrollmentId, OP)).rejects.toThrow('INVALID_INPUT');
    f.fetcher.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          value: {
            actorId: ACTOR,
            teamId: TEAM,
            installationId: setup.installationId,
            delegationId: DELEGATION,
            refresh: 'r'.repeat(43),
            expiresAt: new Date(Date.now() + 86400000).toISOString()
          }
        })
      )
    );
    await expect(f.worker.enroll(setup.enrollmentId, REQUEST)).resolves.toMatchObject({
      enabled: true
    });
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(
      f.fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).challengeId)
    ).toEqual([REQUEST, REQUEST]);
  });

  it('refuses an automatic setup for a person who is signing out or for a different actor', async () => {
    const f = await fixture();
    await f.worker.load();
    const endpoint = 'http://127.0.0.1:54321/functions/v1/team-recovery';
    await expect(f.worker.beginAutomatic(TEAM, endpoint, OP)).rejects.toThrow('PERMISSION_DENIED');
    await f.worker.prepareActorChange(null);
    expect(f.worker.status(TEAM).automaticSetup).toBe('retiring');
    await expect(f.worker.beginAutomatic(TEAM, endpoint, ACTOR)).rejects.toThrow(
      'PERMISSION_DENIED'
    );
  });

  it('automatically resumes legacy retry exhaustion without episode history after its persisted deadline', async () => {
    const f = await fixture();
    const saved = await f.journal.load();
    saved.checkpoints[0] = {
      ...saved.checkpoints[0],
      stage: 'blocked',
      reason: 'retry_exhausted',
      retryNotBefore: Date.now() + 120000
    };
    await f.journal.save(saved);
    f.fetcher.mockImplementation(
      async (_url, init) =>
        new Response(
          JSON.stringify({
            ok: true,
            value:
              JSON.parse(String(init?.body)).action === 'probe' ? { allowed: true } : { job: null }
          })
        )
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(119999);
    await f.worker.idle();
    expect(f.fetcher).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
    expect(f.fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).action)).toEqual([
      'probe',
      'claim'
    ]);
    expect(f.process.process).not.toHaveBeenCalled();
  });

  it('waits out a limited resume probe without spending a retry episode, even across restart', async () => {
    const f = await fixture();
    const saved = await f.journal.load();
    saved.checkpoints[0] = {
      ...saved.checkpoints[0]!,
      stage: 'blocked',
      reason: 'checkpoint_unavailable',
      retryAttempt: 5,
      retrySince: Date.now() - 120_000
    };
    await f.journal.save(saved);
    f.fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED' } }), {
        status: 429,
        headers: { 'retry-after': '90' }
      })
    );
    f.fetcher.mockImplementation(
      async (_url, init) =>
        new Response(
          JSON.stringify({
            ok: true,
            value:
              JSON.parse(String(init?.body)).action === 'probe' ? { allowed: true } : { job: null }
          })
        )
    );
    // The one-shot response takes precedence over the default implementation.
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM).reason).toBe('checkpoint_unavailable');
    expect((await f.journal.load()).checkpoints[0]).toMatchObject({ retryAttempt: 5 });
    expect(f.record).toHaveBeenCalledWith(
      'recovery_state',
      expect.objectContaining({
        stage: 'waiting',
        reason: 'rate_limited_probe',
        error_code: 'RATE_LIMITED',
        delegation_id: DELEGATION,
        request_id: REQUEST
      })
    );
    await f.worker.shutdown();
    const restarted = new TeamRecoveryWorker(f.worker.options);
    workers.push(restarted);
    await restarted.load();
    await vi.advanceTimersByTimeAsync(89_999);
    await restarted.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await restarted.idle();
    expect(f.worker.options.record).toHaveBeenCalledWith(
      'recovery_state',
      expect.objectContaining({
        stage: 'resumed',
        reason: 'rate_limited_probe',
        delegation_id: DELEGATION
      })
    );
    expect(restarted.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
    expect(f.fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).action)).toEqual([
      'probe',
      'probe',
      'claim'
    ]);
  });

  it('uses one resume probe when a blocked checkpoint also waits for the space', async () => {
    const f = await fixture();
    const saved = await f.journal.load();
    saved.checkpoints[0] = {
      ...saved.checkpoints[0]!,
      stage: 'blocked',
      reason: 'checkpoint_unavailable'
    };
    await f.journal.save(saved);
    f.fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: { code: 'SPACE_BLOCKED' } }), { status: 403 })
    );
    f.fetcher.mockImplementation(
      async (_url, init) =>
        new Response(
          JSON.stringify({
            ok: true,
            value:
              JSON.parse(String(init?.body)).action === 'probe' ? { allowed: true } : { job: null }
          })
        )
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    await vi.advanceTimersByTimeAsync(60_000);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    await f.worker.idle();
    expect(f.fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).action)).toEqual([
      'probe',
      'probe',
      'claim'
    ]);
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
  });

  it('does not park a rate-limited claim even when the hourly failure budget is spent', async () => {
    const f = await fixture();
    const saved = await f.journal.load();
    saved.checkpoints[0] = {
      ...saved.checkpoints[0]!,
      retryEpisodes: Array.from({ length: RECOVERY_BUDGET.episodesPerHour }, () => Date.now())
    };
    await f.journal.save(saved);
    f.fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED' } }), { status: 429 })
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'claiming', reason: null });
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(61_000);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
    expect(f.fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).action)).toEqual([
      'claim',
      'claim'
    ]);
  });

  it('keeps a next probe after hourly retry exhaustion without a native restart', async () => {
    const f = await fixture();
    const saved = await f.journal.load();
    saved.checkpoints[0] = {
      ...saved.checkpoints[0],
      retryEpisodes: Array.from({ length: RECOVERY_BUDGET.episodesPerHour }, () => Date.now())
    };
    await f.journal.save(saved);
    f.fetcher.mockResolvedValueOnce(serverUnavailable());
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM).reason).toBe('retry_exhausted');
    f.fetcher.mockImplementation(async (_url, init) => {
      const action = JSON.parse(String(init?.body)).action;
      return new Response(
        JSON.stringify({
          ok: true,
          value:
            action === 'probe'
              ? { allowed: true }
              : action === 'rotate'
                ? {
                    refresh: 'r'.repeat(43),
                    claim: 'c'.repeat(43),
                    claimExpiresAt: new Date(Date.now() + 300000).toISOString()
                  }
                : { job: null }
        })
      );
    });
    await vi.advanceTimersByTimeAsync(3599999);
    await f.worker.idle();
    // 072: the failed claim, then one report of the hour-long pause to the server.
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(f.fetcher.mock.calls[1]![1]?.body))).toMatchObject({
      action: 'probe',
      localState: { stage: 'blocked', reason: 'retry_exhausted', code: 'DRIVE_UNAVAILABLE' }
    });
    await vi.advanceTimersByTimeAsync(1);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
  });

  it.each(['INVALID_INPUT', 'INVALID_RESPONSE', 'AGENT_UPDATE_REQUIRED'])(
    'keeps claiming siblings after a specific set returns %s',
    async code => {
      const f = await fixture('claiming', { catalogVariants: { nativeInstanceId: INSTALL } });
      let claims = 0;
      f.fetcher.mockImplementation(async (_url, init) => {
        const action = JSON.parse(String(init?.body)).action;
        if (action === 'variant_claim')
          return new Response(
            JSON.stringify({ ok: true, value: { setId: ++claims === 1 ? JOB : null } })
          );
        if (action === 'variant_load')
          return new Response(JSON.stringify({ ok: false, error: { code } }), { status: 409 });
        return new Response(JSON.stringify({ ok: true, value: { job: null } }));
      });
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      expect(f.worker.status(TEAM)).toMatchObject({ automaticSetup: 'ready', state: 'settled' });
      await vi.advanceTimersByTimeAsync(30000);
      await f.worker.idle();
      expect(claims).toBe(2);
      expect(f.process.process).not.toHaveBeenCalled();
    }
  );
  it('retains the original dispatch credential for closure-only bookkeeping after rights and current credentials change', async () => {
    let allowed = true,
      release!: () => void;
    const wait = new Promise<void>(resolve => {
      release = resolve;
    });
    const protectedProcess = vi.fn<
      NonNullable<NonNullable<RecoveryWorkerOptions['catalogVariants']>['protectedProcess']>
    >(async (request, _enroll, _signal, _authorize, complete) => {
      await wait;
      expect((_signal.reason as Error).message).toBe('PERMISSION_DENIED');
      const closed = await complete('failed', 'RESTITCH_NO_SCREENS');
      expect(closed.kind).toBe('terminal');
      throw Error('RESTITCH_NO_SCREENS');
    });
    const f = await fixture('claiming', {
      allowed: () => allowed,
      catalogVariants: { nativeInstanceId: INSTALL, protectedProcess }
    });
    let snapshot = {
      setId: JOB,
      revision: 0,
      children: [
        {
          index: 0,
          requestId: REQUEST,
          operationId: null as string | null,
          state: 'queued',
          outputId: null
        }
      ]
    };
    const completionHeaders: string[] = [];
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      let value: unknown;
      if (body.action === 'variant_claim') value = { setId: JOB };
      else if (body.action === 'variant_load') value = snapshot;
      else if (body.action === 'variant_save') {
        snapshot = body.snapshot;
        value = { saved: true };
      } else if (body.action === 'variant_reconcile') value = { kind: 'absent' };
      else if (body.action === 'variant_admit') value = { operationId: OP };
      else if (body.action === 'variant_dispatch') value = { executionAllowed: true };
      else if (body.action === 'variant_process')
        value = {
          state: 'running',
          agentContractVersion: 1,
          ...brokerClaim().job,
          transferUrl: 'http://127.0.0.1:54321/functions/v1/drive-transfer/range',
          cloudBaseUrl: 'http://127.0.0.1:54321/functions/v1/drive-ops'
        };
      else if (body.action === 'variant_complete') {
        completionHeaders.push(new Headers(init?.headers).get('x-team-recovery-credential') ?? '');
        value = { kind: 'terminal', operationId: OP, state: 'failed' };
      } else throw Error('unexpected private test action');
      return new Response(JSON.stringify({ ok: true, value }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await happens(() => expect(protectedProcess).toHaveBeenCalledOnce());
    f.getSecrets().claim = 'n'.repeat(43);
    allowed = false;
    await f.worker.prepareActorChange(null);
    release();
    await f.worker.idle();
    expect(completionHeaders).toEqual(['c'.repeat(43)]);
    expect(f.process.process).not.toHaveBeenCalled();
  });

  // 072: a full Drive or a connection to renew is no blip. The variant is closed with its own
  // code, the worker pauses (no rebuild of videos Drive will refuse again), tells the server
  // why, and tells it again when the work goes on.
  it.each([
    ['DRIVE_STORAGE_FULL', 3_600_000],
    ['NEEDS_REAUTH', 15 * 60_000]
  ])('pauses on %s, reports it and clears it once work goes on', async (code, pause) => {
    const protectedProcess = vi.fn<
      NonNullable<NonNullable<RecoveryWorkerOptions['catalogVariants']>['protectedProcess']>
    >(async (_request, _enroll, _signal, _authorize, complete) => {
      await complete('failed', code);
      throw Error(code);
    });
    const f = await fixture('claiming', {
      catalogVariants: { nativeInstanceId: INSTALL, protectedProcess }
    });
    let snapshot = {
      setId: JOB,
      revision: 0,
      children: [
        {
          index: 0,
          requestId: REQUEST,
          operationId: null as string | null,
          state: 'queued',
          outputId: null
        }
      ]
    };
    let sets = 0;
    const bodies: Array<Record<string, unknown>> = [];
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      let value: unknown;
      if (body.action === 'variant_claim') value = { setId: sets++ === 0 ? JOB : null };
      else if (body.action === 'variant_load') value = snapshot;
      else if (body.action === 'variant_save') {
        snapshot = body.snapshot;
        value = { saved: true };
      } else if (body.action === 'variant_reconcile') value = { kind: 'absent' };
      else if (body.action === 'variant_admit') value = { operationId: OP };
      else if (body.action === 'variant_dispatch') value = { executionAllowed: true };
      else if (body.action === 'variant_process')
        value = {
          state: 'running',
          agentContractVersion: 1,
          ...brokerClaim().job,
          transferUrl: 'http://127.0.0.1:54321/functions/v1/drive-transfer/range',
          cloudBaseUrl: 'http://127.0.0.1:54321/functions/v1/drive-ops'
        };
      else if (body.action === 'variant_complete')
        value = { kind: 'terminal', operationId: OP, state: 'failed' };
      else if (body.action === 'probe') value = { allowed: true };
      else if (body.action === 'rotate')
        value = {
          refresh: 'r'.repeat(43),
          claim: 'c'.repeat(43),
          claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString()
        };
      else if (body.action === 'claim') value = { job: null };
      else throw Error('unexpected private test action ' + body.action);
      return new Response(JSON.stringify({ ok: true, value }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await happens(() => expect(protectedProcess).toHaveBeenCalledOnce());
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'blocked', reason: 'retry_exhausted' });
    const probes = () => bodies.filter(body => body.action === 'probe');
    expect(probes()).toEqual([
      expect.objectContaining({
        localState: { stage: 'blocked', reason: 'retry_exhausted', code }
      })
    ]);
    const checkpoint = (await f.journal.load()).checkpoints[0];
    expect(checkpoint).toMatchObject({ blockCode: code, reportedBlock: code });
    // No new work, no rebuild, before the pause ends.
    const claimsBefore = bodies.filter(body => body.action === 'variant_claim').length;
    await vi.advanceTimersByTimeAsync(pause - 1_000);
    await f.worker.idle();
    expect(bodies.filter(body => body.action === 'variant_claim')).toHaveLength(claimsBefore);
    expect(protectedProcess).toHaveBeenCalledOnce();
    // The pause ends: the resume probe carries the state, work goes on, the server is told.
    for (let step = 0; step < 10; step++) {
      await vi.advanceTimersByTimeAsync(30_000);
      await f.worker.idle();
    }
    expect(f.worker.status(TEAM).state).toBe('settled');
    expect(probes().at(-1)).toMatchObject({ localState: { stage: 'clear' } });
    expect((await f.journal.load()).checkpoints[0]?.reportedBlock).toBeUndefined();
  });

  it('a user stop confirmed by the server settles the set and claims next work without parking', async () => {
    // Beta 2026-11-11, set 95a121a2: «Зупинити» right after acceptance made the
    // admission refuse; the worker parked as checkpoint_unavailable for 78 s.
    const f = await fixture('claiming', {
      catalogVariants: { nativeInstanceId: INSTALL, protectedProcess: vi.fn() }
    });
    let snapshot = {
      setId: JOB,
      revision: 0,
      children: [
        {
          index: 0,
          requestId: REQUEST,
          operationId: null as string | null,
          state: 'queued',
          outputId: null
        }
      ]
    };
    let claims = 0;
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      let value: unknown;
      if (body.action === 'variant_claim') value = { setId: claims++ === 0 ? JOB : null };
      else if (body.action === 'variant_load') value = snapshot;
      else if (body.action === 'variant_save') {
        snapshot = body.snapshot;
        value = { saved: true };
      } else if (body.action === 'variant_reconcile') value = { kind: 'absent' };
      else if (body.action === 'variant_admit')
        return new Response(JSON.stringify({ ok: false, error: { code: 'WRONG_STATE' } }), {
          status: 409
        });
      else if (body.action === 'variant_heartbeat') {
        expect(body.probe).toBe(true);
        value = { continue: false, registered: false, reason: 'canceled' };
      } else if (body.action === 'claim') value = { job: null };
      else throw Error('unexpected private test action ' + body.action);
      return new Response(JSON.stringify({ ok: true, value }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await happens(() => expect(claims).toBeGreaterThanOrEqual(2));
    await f.worker.idle();
    const checkpoint = (await f.journal.load()).checkpoints[0];
    expect(checkpoint?.stage).not.toBe('blocked');
    expect(checkpoint?.reason ?? null).not.toBe('checkpoint_unavailable');
  });

  it('resends a durable screen failure after restart without executing the operation', async () => {
    const f = await fixture('running');
    f.setSecrets({
      ...f.getSecrets(),
      active: { ...brokerClaim(), failureCode: 'RESTITCH_SCREEN_FETCH_FAILED' }
    });
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.action === 'settle') expect(body.failureCode).toBe('RESTITCH_SCREEN_FETCH_FAILED');
      return new Response(
        JSON.stringify({
          ok: true,
          value: body.action === 'settle' ? { settled: true } : { job: null }
        })
      );
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.process.process).not.toHaveBeenCalled();
    expect(f.getSecrets().active).toBeNull();
  });
  it('reports a quiescent screen fetch failure before settling, without replaying native work', async () => {
    const f = await fixture();
    f.process.process.mockRejectedValue(new Error('RESTITCH_SCREEN_FETCH_FAILED'));
    const actions: string[] = [];
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      actions.push(body.action);
      if (body.action === 'settle') {
        expect(body.failureCode).toBe('RESTITCH_SCREEN_FETCH_FAILED');
        expect(f.getSecrets().active).toMatchObject({ failureCode: body.failureCode });
      }
      const value =
        body.action === 'claim' ? brokerClaim() : { settled: true, executionAllowed: true };
      return new Response(JSON.stringify({ ok: true, value }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(actions).toEqual(['claim', 'checkpoint', 'settle']);
    expect(f.process.process).toHaveBeenCalledOnce();
    expect(f.getSecrets().active).toBeNull();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled' });
  });
  it.each([
    [undefined, 'drive-transfer/range', 'drive-ops'],
    ['r2', 'space-storage/agent/source', 'space-storage']
  ])(
    '057 T106: a job of storage %s reads and writes through %s',
    async (workspaceStorage, transfer, cloud) => {
      const f = await fixture();
      f.fetcher.mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        const claimed = brokerClaim();
        const value =
          body.action === 'claim'
            ? {
                ...claimed,
                job: { ...claimed.job, ...(workspaceStorage ? { workspaceStorage } : {}) }
              }
            : { settled: true, executionAllowed: true };
        return new Response(JSON.stringify({ ok: true, value }));
      });
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      expect(vi.mocked(f.process.process).mock.calls[0]![0]).toMatchObject({
        operationId: OP,
        transferUrl: `http://127.0.0.1:54321/functions/v1/${transfer}`,
        cloudBaseUrl: `http://127.0.0.1:54321/functions/v1/${cloud}`
      });
    }
  );
  it.each([
    [undefined, 'http://yvvvignywfmbdgkcxtfk.supabase.co/functions/v1/drive-transfer/range'],
    ['r2', 'http://127.0.0.1:54321/functions/v1/space-storage/agent/source']
  ])(
    'production 2026-12-10: a job of storage %s fetches its pictures from %s',
    async (workspaceStorage, expected) => {
      const f = await fixture();
      const sent =
        workspaceStorage === 'r2'
          ? 'http://yvvvignywfmbdgkcxtfk.supabase.co/functions/v1/space-storage/agent/source'
          : expected;
      const grant = {
        ticket: 's'.repeat(43),
        purpose: 'download_range',
        expiresAt: new Date(Date.now() + 300000).toISOString(),
        maxRangeBytes: 1024,
        maxUses: 4
      };
      const screens = [
        { slot: 'start', materialId: JOB, transfer: { transferUrl: sent, grant } },
        { slot: 'end', materialId: OP, transfer: null }
      ];
      f.fetcher.mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        const claimed = brokerClaim();
        const value =
          body.action === 'claim'
            ? {
                ...claimed,
                job: {
                  ...claimed.job,
                  options: { screens, teamId: TEAM },
                  ...(workspaceStorage ? { workspaceStorage } : {})
                }
              }
            : { settled: true, executionAllowed: true };
        return new Response(JSON.stringify({ ok: true, value }));
      });
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      expect(vi.mocked(f.process.process).mock.calls[0]![0].options).toMatchObject({
        teamId: TEAM,
        screens: [
          { slot: 'start', materialId: JOB, transfer: { transferUrl: expected, grant } },
          { slot: 'end', materialId: OP, transfer: null }
        ]
      });
    }
  );
  it('blocks a rewound accepted checkpoint when the server already reserved execution', async () => {
    const f = await fixture();
    const saved = await f.journal.load();
    saved.checkpoints[0] = { ...saved.checkpoints[0], stage: 'accepted', operationId: OP };
    await f.journal.save(saved);
    f.setSecrets({ ...f.getSecrets(), active: brokerClaim() });
    f.fetcher.mockResolvedValue(
      new Response(JSON.stringify({ ok: false, error: { code: 'PROCESS_RESULT_UNCERTAIN' } }), {
        status: 409
      })
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.process.process).not.toHaveBeenCalled();
    expect(f.worker.status(TEAM)).toMatchObject({
      state: 'blocked',
      reason: 'checkpoint_unavailable'
    });
    await vi.advanceTimersByTimeAsync(3600000);
    await f.worker.idle();
    // checkpoint_unavailable resumes on its own (1.4.3), but only through the
    // settle path of the held grant and within the hourly episode budget: the
    // process itself never runs a second time.
    expect(f.process.process).not.toHaveBeenCalled();
    expect(f.fetcher.mock.calls.length).toBeLessThanOrEqual(
      1 + 2 * RECOVERY_BUDGET.episodesPerHour
    );
    for (const [, init] of f.fetcher.mock.calls)
      expect(['checkpoint', 'probe', 'settle']).toContain(JSON.parse(String(init?.body)).action);
  });
  it('resumes a claim the server reported as pending without an explicit retry', async () => {
    // 1.4.3: one interrupted claim parked the worker for good, and every later
    // manager round of this computer waited in «Очікуємо підготовку відео…».
    const f = await fixture();
    let claims = 0;
    f.fetcher.mockImplementation(async (_url, options) => {
      const action = JSON.parse(String(options?.body)).action;
      if (action === 'probe')
        return new Response(JSON.stringify({ ok: true, value: { allowed: true } }));
      claims += 1;
      return new Response(
        JSON.stringify({
          ok: true,
          value: claims === 1 ? { pending: true } : { job: null, operationCredential: null }
        })
      );
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({
      state: 'blocked',
      reason: 'checkpoint_unavailable'
    });
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.probeMs);
    await f.worker.idle();
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.probeMs);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
    expect(f.process.process).not.toHaveBeenCalled();
  });
  it('waits as long for a claim as for an admission', async () => {
    // Production 2026-12-17: a busy platform answered claims in nearly ten seconds; the agent
    // dropped them at ten as BACKEND_UNREACHABLE while the server finished them.
    const f = await fixture();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const limits: number[] = [];
    f.fetcher.mockImplementation(async (_url, options) => {
      const action = JSON.parse(String(options?.body)).action;
      if (action === 'claim') limits.push(timeout.mock.calls.at(-1)![0]);
      return new Response(
        JSON.stringify({
          ok: true,
          value: action === 'probe' ? { allowed: true } : { job: null, operationCredential: null }
        })
      );
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(limits).toEqual([RECOVERY_BUDGET.admitRequestMs]);
    timeout.mockRestore();
  });
  it('asks again within seconds for a claim it stopped waiting for and the server holds', async () => {
    // Production 2026-12-17: the claim timed out, the same claim asked again read as pending,
    // and the space's background work then sat out a probe's minute (three minutes in all).
    const f = await fixture();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const at: number[] = [];
    f.fetcher.mockImplementation(async (_url, options) => {
      const action = JSON.parse(String(options?.body)).action;
      if (action === 'probe')
        return new Response(JSON.stringify({ ok: true, value: { allowed: true } }));
      at.push(Date.now());
      if (at.length === 1) throw new DOMException('timed out', 'TimeoutError');
      return new Response(
        JSON.stringify({
          ok: true,
          value: at.length === 2 ? { pending: true } : { job: null, operationCredential: null }
        })
      );
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(5_000);
      await f.worker.idle();
    }
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    expect(gaps).toEqual([RECOVERY_BUDGET.backendWaitMs[0], RECOVERY_BUDGET.backendWaitMs[0]]);
  });
  it('keeps self-healing on a widening schedule within the hourly budget', async () => {
    // Owner QA 2026-11-15: three tries in four minutes spent the whole hour, so a
    // short outage parked a bulk launch for an hour. Tries are now spaced 1, 2, 4,
    // 8 and then 15 minutes apart, within the hourly cap.
    const f = await fixture();
    const at: number[] = [];
    f.fetcher.mockImplementation(async (_url, options) => {
      const action = JSON.parse(String(options?.body)).action;
      if (action === 'claim') at.push(Date.now());
      return new Response(
        JSON.stringify({
          ok: true,
          value:
            action === 'probe'
              ? { allowed: true }
              : action === 'rotate'
                ? {
                    refresh: 'r'.repeat(43),
                    claim: 'c'.repeat(43),
                    claimExpiresAt: new Date(Date.now() + 300000).toISOString()
                  }
                : { pending: true }
        })
      );
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    for (let i = 0; i < 60; i += 1) {
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.probeMs);
      await f.worker.idle();
    }
    expect(at.length).toBeGreaterThan(4);
    expect(at.length).toBeLessThanOrEqual(1 + RECOVERY_BUDGET.episodesPerHour);
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    // Never a burst: each pause is at least as long as the one before, up to the cap.
    for (let i = 1; i < gaps.length; i += 1)
      expect(gaps[i]!).toBeGreaterThanOrEqual(
        Math.min(gaps[i - 1]!, RECOVERY_BUDGET.episodeBackoffMaxMs)
      );
    expect(Math.max(...gaps)).toBeLessThanOrEqual(
      RECOVERY_BUDGET.episodeBackoffMaxMs + 2 * RECOVERY_BUDGET.probeMs
    );
    expect(f.worker.status(TEAM)).toMatchObject({
      state: 'blocked',
      reason: 'checkpoint_unavailable'
    });
    expect(f.process.process).not.toHaveBeenCalled();
  });
  it('refuses production targets from a beta installation', () => {
    expect(() =>
      recoveryEndpoint('https://example.supabase.co/functions/v1/team-recovery', 'beta')
    ).toThrow();
    expect(() =>
      recoveryEndpoint('https://user:secret@example.test/functions/v1/team-recovery', 'production')
    ).toThrow();
  });
  it('quarantines corrupt metadata and lets the page set the space up without replaying work', async () => {
    const f = await fixture();
    await writeFile(path.join(f.journal.root, 'recovery.json'), '{truncated');
    await expect(f.worker.load()).rejects.toThrow('INVALID_RESPONSE');
    // CORE.md row 18: the first open page sets it up by itself.
    expect(f.worker.status(TEAM)).toMatchObject({ enabled: false, automaticSetup: 'eligible' });
    expect(
      f.worker.begin(TEAM, 'http://127.0.0.1:54321/functions/v1/team-recovery').ticketDigest
    ).toMatch(/^[0-9a-f]{64}$/u);
    expect(f.process.process).not.toHaveBeenCalled();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it('keeps idle claims at one per 30 seconds and does not spin', async () => {
    const f = await fixture();
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(f.fetcher.mock.calls[0][1]?.body)).restitchContractVersion).toBe(2);
    // 057: the claim says which workspace contract this agent speaks (R2 work needs 3).
    expect(JSON.parse(String(f.fetcher.mock.calls[0][1]?.body)).teamWorkspaceContractVersion).toBe(
      3
    );
    // Production 2026-12-05: it keeps the job it holds outside its credential, so it may take a
    // spare as large as a space's whole re-stitch settings.
    expect(JSON.parse(String(f.fetcher.mock.calls[0][1]?.body)).claimStoreVersion).toBe(2);
    await vi.advanceTimersByTimeAsync(29000);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(f.process.process).not.toHaveBeenCalled();
    expect(f.record).toHaveBeenCalledTimes(1);
    expect(f.record).toHaveBeenCalledWith('recovery_empty_claim', {
      team_id: TEAM,
      request_id: expect.any(String),
      delegation_id: expect.any(String)
    });
  });
  it('waits for the delegation claim window after work, then returns to the idle pace', async () => {
    const f = await fixture();
    let queued = 2;
    const claims: number[] = [];
    const finish: (() => void)[] = [];
    f.process.process.mockImplementation(
      () =>
        new Promise(resolve => {
          finish.push(() =>
            resolve({ operationId: OP, state: 'succeeded', materialId: JOB, reused: false })
          );
        })
    );
    const settled: number[] = [];
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.action !== 'claim') {
        if (body.action === 'settle') settled.push(Date.now());
        return new Response(JSON.stringify({ ok: true, value: { pending: false } }));
      }
      // Match service_team_recovery's per-delegation 30-second limit.
      if (claims.length && Date.now() - claims.at(-1)! < RECOVERY_BUDGET.claimMs)
        return new Response(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED' } }), {
          status: 429
        });
      claims.push(Date.now());
      const value = queued-- > 0 ? brokerClaim() : { job: null, operationCredential: null };
      return new Response(JSON.stringify({ ok: true, value }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await happens(() => expect(finish).toHaveLength(1));
    // Twenty seconds of work on the first job.
    await vi.advanceTimersByTimeAsync(20_000);
    finish[0]!();
    await f.worker.idle();
    expect(claims).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs - 20_000 - 1);
    await f.worker.idle();
    expect(claims).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await happens(() => expect(finish).toHaveLength(2));
    // The work spent twenty seconds, so only the remaining ten seconds are needed.
    expect(settled).toHaveLength(1);
    expect(claims[1]! - settled[0]!).toBe(RECOVERY_BUDGET.claimMs - 20_000);
    await vi.advanceTimersByTimeAsync(20_000);
    finish[1]!();
    await f.worker.idle();
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs - 20_000);
    await f.worker.idle();
    // The queue is empty now: that answer is followed at the idle pace again.
    expect(claims).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs - 1);
    await f.worker.idle();
    expect(claims).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await f.worker.idle();
    expect(claims).toHaveLength(4);
  });
  it('never claims faster than the server budget for one computer, however quickly a job ends', async () => {
    const f = await fixture();
    const claims: number[] = [];
    f.process.process.mockResolvedValue({
      operationId: OP,
      state: 'succeeded',
      materialId: JOB,
      reused: false
    });
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.action === 'claim') claims.push(Date.now());
      const value = body.action === 'claim' ? brokerClaim() : { pending: false };
      return new Response(JSON.stringify({ ok: true, value }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    for (let step = 0; step < 6; step += 1) {
      await vi.advanceTimersByTimeAsync(CLAIM_MIN_GAP_MS);
      await f.worker.idle();
    }
    // Jobs that end the instant they begin: one claim per gap, twelve a minute at the most.
    expect(claims.length).toBeGreaterThan(1);
    expect(claims.length).toBeLessThanOrEqual(7);
    for (let index = 1; index < claims.length; index += 1)
      expect(claims[index]! - claims[index - 1]!).toBeGreaterThanOrEqual(CLAIM_MIN_GAP_MS);
    expect(CLAIM_MIN_GAP_MS * RECOVERY_BUDGET.installationClaimsPerMinute).toBeGreaterThanOrEqual(
      60_000
    );
    // The arithmetic itself: half a second after real work, the rest of the gap after none,
    // and never longer than the idle pace.
    expect(claimDelayAfterWorkMs(20_000)).toBe(CLAIM_MIN_GAP_MS - 20_000);
    expect(claimDelayAfterWorkMs(0)).toBe(CLAIM_MIN_GAP_MS);
    expect(claimDelayAfterWorkMs(CLAIM_MIN_GAP_MS - 100)).toBe(CLAIM_AFTER_WORK_MS);
    expect(claimDelayAfterWorkMs(-60_000)).toBe(CLAIM_MIN_GAP_MS);
  });
  it('keeps the idle pace after a job that could not begin, so a failing queue is not run in a burst', async () => {
    const f = await fixture();
    const claims: number[] = [];
    f.process.process.mockRejectedValue(new Error('RESTITCH_SCREEN_FETCH_FAILED'));
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.action === 'claim') claims.push(Date.now());
      const value =
        body.action === 'claim' ? brokerClaim() : { settled: true, executionAllowed: true };
      return new Response(JSON.stringify({ ok: true, value }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(claims).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs - 1);
    await f.worker.idle();
    expect(claims).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await f.worker.idle();
    expect(claims).toHaveLength(2);
  });
  it('samples empty claims at most once per five minutes without credentials', async () => {
    const f = await fixture();
    f.setSecrets({
      ...f.getSecrets(),
      claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString()
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.record.mock.calls.filter(([code]) => code === 'recovery_empty_claim')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(270_000);
    await f.worker.idle();
    expect(f.record.mock.calls.filter(([code]) => code === 'recovery_empty_claim')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_000);
    await f.worker.idle();
    expect(f.record.mock.calls.filter(([code]) => code === 'recovery_empty_claim')).toHaveLength(2);
    expect(JSON.stringify(f.record.mock.calls)).not.toContain('x'.repeat(43));
    expect(f.process.process).not.toHaveBeenCalled();
  });
  it('does not start a late claim after explicit disable', async () => {
    const f = await fixture();
    let resolveClaim!: (value: Response) => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    f.fetcher.mockImplementation((_url, init) => {
      if (JSON.parse(String(init?.body)).action === 'disconnect')
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, value: { revoked: true } }))
        );
      entered();
      return new Promise(resolve => {
        resolveClaim = resolve;
      });
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await started;
    const removal = f.worker.remove(TEAM);
    const grant = {
      ticket: 't'.repeat(43),
      purpose: 'process_input',
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      maxRangeBytes: 1024,
      maxUses: 1
    };
    resolveClaim(
      new Response(
        JSON.stringify({
          ok: true,
          value: {
            operationCredential: 'x'.repeat(43),
            job: {
              jobId: JOB,
              operationId: OP,
              leaseToken: 'l'.repeat(43),
              toolId: 'restitch',
              options: {},
              sourceGrant: grant,
              finalizeGrant: { ...grant, purpose: 'finalize' }
            }
          }
        })
      )
    );
    await removal;
    await f.worker.idle();
    expect(f.process.process).not.toHaveBeenCalled();
    expect(f.worker.status(TEAM).enabled).toBe(false);
  });
  it('executes a broker claim through the native bridge and settles only after its output receipt', async () => {
    const f = await fixture();
    const delegate = vi.fn(async () => ({
      file: '/synthetic/output.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 6
    }));
    const cleanup = vi.fn(async () => undefined);
    const uploadResult = vi.fn(async () => ({
      operationId: OP,
      state: 'succeeded' as const,
      materialId: JOB,
      reused: false
    }));
    const bridge = new TeamProcessBridge({
      events: new TeamOperationEvents(),
      delegates: { restitch: delegate },
      transfer: {
        downloadSource: vi.fn(async () => ({
          workspace: '/synthetic',
          file: '/synthetic/source.mp4',
          sizeBytes: 6,
          sourceVersion: '7',
          sourceChecksum: null,
          cleanup
        })),
        uploadResult
      }
    });
    f.process.process.mockImplementation(request => bridge.process(request));
    const grant = {
      ticket: 't'.repeat(43),
      purpose: 'process_input',
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      maxRangeBytes: 1024,
      maxUses: 8
    };
    const actions: string[] = [];
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      actions.push(body.action);
      if (body.action === 'settle') expect(uploadResult).toHaveBeenCalledOnce();
      const value =
        body.action === 'claim'
          ? {
              operationCredential: 'x'.repeat(43),
              job: {
                jobId: JOB,
                operationId: OP,
                leaseToken: 'l'.repeat(43),
                toolId: 'restitch',
                options: { mode: 'optimal', prepared: { stale: true } },
                sourceGrant: grant,
                finalizeGrant: { ...grant, purpose: 'finalize' }
              }
            }
          : { pending: false };
      return new Response(JSON.stringify({ ok: true, value }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(actions).toEqual(['claim', 'checkpoint', 'settle']);
    expect(f.process.process).toHaveBeenCalledWith(
      expect.objectContaining({ options: { mode: 'optimal', prepared: null } })
    );
    expect(delegate).toHaveBeenCalledOnce();
    expect(uploadResult).toHaveBeenCalledOnce();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(f.getSecrets().active).toBeNull();
    expect((await f.journal.load()).checkpoints[0]).toMatchObject({
      operationId: OP,
      stage: 'settled'
    });
    expect(JSON.stringify(f.record.mock.calls)).not.toContain('x'.repeat(43));
  });
  it.each([
    ['transient', 'DRIVE_UNAVAILABLE', false],
    ['stalled', 'DRIVE_UNAVAILABLE', true],
    ['refused', 'LEASE_MISMATCH', true]
  ] as const)(
    'a %s heartbeat failure cancels the run only when definitive or after 90 s without success',
    async (mode, code, cancels) => {
      const f = await fixture();
      let finish!: () => void;
      f.process.process.mockImplementation(
        () =>
          new Promise(resolve => {
            finish = () =>
              resolve({ operationId: OP, state: 'succeeded', materialId: JOB, reused: false });
          })
      );
      let heartbeats = 0;
      f.fetcher.mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (body.action === 'heartbeat') {
          heartbeats++;
          if (mode !== 'transient' || heartbeats <= 2)
            return new Response(JSON.stringify({ ok: false, error: { code } }), { status: 503 });
          return new Response(JSON.stringify({ ok: true, value: { cancel: false } }));
        }
        const value = body.action === 'claim' ? brokerClaim() : { pending: false };
        return new Response(JSON.stringify({ ok: true, value }));
      });
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await happens(() => expect(f.process.process).toHaveBeenCalledOnce());
      // First heartbeat at 30 s fails; a refusal stops at once, a transport
      // failure is retried 10 s later.
      await vi.advanceTimersByTimeAsync(30_000);
      if (mode === 'refused') await happens(() => expect(f.process.cancel).toHaveBeenCalled());
      else expect(f.process.cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(55_000);
      expect(f.process.cancel.mock.calls.length > 0).toBe(mode === 'refused');
      await vi.advanceTimersByTimeAsync(10_000);
      if (cancels) await happens(() => expect(f.process.cancel).toHaveBeenCalled());
      else expect(f.process.cancel).not.toHaveBeenCalled();
      if (mode === 'transient') expect(heartbeats).toBeGreaterThanOrEqual(3);
      finish();
      await f.worker.idle();
    }
  );
  it('a heartbeat answered after the run is over is the last one', async () => {
    // Production, 2026-12-27: the settle closed the job's key while a heartbeat was on its way.
    // Its AUTH_REQUIRED armed a retry nothing could clear any more, and the computer asked with
    // the dead key every ten seconds until Soty was restarted or the person signed out.
    const f = await fixture();
    let finish!: () => void;
    f.process.process.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = () =>
            resolve({ operationId: OP, state: 'succeeded', materialId: JOB, reused: false });
        })
    );
    let refuse!: () => void;
    let claims = 0;
    let heartbeats = 0;
    let settles = 0;
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.action === 'heartbeat') {
        heartbeats++;
        const refused = () =>
          new Response(JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED' } }), {
            status: 401
          });
        if (heartbeats > 1) return refused();
        return new Promise<Response>(resolve => {
          refuse = () => resolve(refused());
        });
      }
      if (body.action === 'settle') settles++;
      const value =
        body.action === 'claim'
          ? claims++ === 0
            ? brokerClaim()
            : { job: null, operationCredential: null }
          : { pending: false };
      return new Response(JSON.stringify({ ok: true, value }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await happens(() => expect(f.process.process).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.heartbeatMs);
    await happens(() => expect(heartbeats).toBe(1));
    finish();
    await happens(() => expect(settles).toBe(1));
    refuse();
    await f.worker.idle();
    await vi.advanceTimersByTimeAsync(60_000);
    await f.worker.idle();
    expect(heartbeats).toBe(1);
    expect(f.process.cancel).not.toHaveBeenCalled();
    // The space itself goes on asking for work.
    expect(claims).toBeGreaterThan(1);
  });
  it('does not replay an uncertain operation after restart', async () => {
    const f = await fixture('running');
    const grant = {
      ticket: 't'.repeat(43),
      purpose: 'process_input',
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      maxRangeBytes: 1024,
      maxUses: 1
    };
    f.setSecrets({
      ...f.getSecrets(),
      active: {
        operationCredential: 'x'.repeat(43),
        job: {
          jobId: JOB,
          operationId: OP,
          leaseToken: 'l'.repeat(43),
          toolId: 'restitch',
          options: {},
          sourceGrant: grant,
          finalizeGrant: { ...grant, purpose: 'finalize' }
        }
      }
    });
    f.fetcher.mockResolvedValue(
      new Response(JSON.stringify({ ok: true, value: { pending: true } }), { status: 200 })
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.process.process).not.toHaveBeenCalled();
    expect(f.worker.status(TEAM)).toMatchObject({
      state: 'blocked',
      reason: 'checkpoint_unavailable'
    });
  });
  it('lets the person retry a claim the server reported as still pending', async () => {
    // An interrupted server claim answers {pending:true}; the worker parks as
    // checkpoint_unavailable and must accept an explicit retry (1.4.3).
    const f = await fixture();
    f.fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, value: { pending: true } }), { status: 200 })
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({
      state: 'blocked',
      reason: 'checkpoint_unavailable'
    });
    await expect(f.worker.retry(TEAM)).resolves.toEqual({ retrying: true });
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
    expect(f.process.process).not.toHaveBeenCalled();
  });
  it('honors every Retry-After, however long, without ever parking the space', async () => {
    const f = await fixture();
    f.fetcher.mockImplementation(
      async () =>
        new Response(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED' } }), {
          status: 429,
          headers: { 'retry-after': '120' }
        })
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    await vi.advanceTimersByTimeAsync(119000);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    f.fetcher.mockImplementation(
      async () =>
        new Response(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED' } }), {
          status: 429,
          headers: { 'retry-after': '601' }
        })
    );
    await vi.advanceTimersByTimeAsync(120000);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(3);
    // CORE.md row 9: a limit is a pause, not a verdict; it spends no episode.
    expect(f.worker.status(TEAM)).toMatchObject({
      automaticSetup: 'ready',
      errorCode: 'RATE_LIMITED'
    });
    expect(f.worker.status(TEAM).state).not.toBe('blocked');
    await vi.advanceTimersByTimeAsync(600_000);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1_000);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(4);
  });
  it.each(['seconds', 'http-date'])(
    'retains %s Retry-After across restart without issuing an early claim',
    async headerKind => {
      const f = await fixture();
      f.fetcher.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED' } }), {
          status: 429,
          headers: {
            'retry-after':
              headerKind === 'seconds' ? '120' : new Date(Date.now() + 120000).toUTCString()
          }
        })
      );
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      expect(f.fetcher).toHaveBeenCalledOnce();
      const deadline =
        headerKind === 'seconds'
          ? Date.now() + 120000
          : Math.floor(Date.now() / 1000) * 1000 + 120000;
      const kept = (await f.journal.load()).checkpoints[0]!;
      expect(kept).toMatchObject({ retryNotBefore: deadline, serverRetryNotBefore: deadline });
      // The server's own limit spends nothing of the retry budget (CORE.md row 9).
      expect(kept).not.toHaveProperty('retryAttempt');
      expect(kept).not.toHaveProperty('retryEpisodes');
      await f.worker.shutdown();
      const restarted = new TeamRecoveryWorker(f.worker.options);
      workers.push(restarted);
      await restarted.load();
      await vi.advanceTimersByTimeAsync(0);
      await restarted.idle();
      expect(f.fetcher).toHaveBeenCalledOnce();
      const remaining = (await f.journal.load()).checkpoints[0].retryNotBefore! - Date.now();
      await vi.advanceTimersByTimeAsync(remaining - 1);
      await restarted.idle();
      expect(f.fetcher).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      await restarted.idle();
      expect(f.fetcher).toHaveBeenCalledTimes(2);
      expect(
        f.fetcher.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).requestId)
      ).toEqual([REQUEST, REQUEST]);
    }
  );
  it('conservatively retains an unclassified legacy retry deadline on explicit retry', async () => {
    const f = await fixture();
    const saved = await f.journal.load();
    saved.checkpoints[0] = {
      ...saved.checkpoints[0],
      stage: 'blocked',
      reason: 'retry_exhausted',
      retryNotBefore: Date.now() + 120000,
      retryEpisodes: [Date.now()]
    };
    await f.journal.save(saved);
    await f.worker.load();
    await f.worker.retry(TEAM);
    await vi.advanceTimersByTimeAsync(119999);
    await f.worker.idle();
    expect(f.fetcher).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledOnce();
    expect(JSON.parse(String(f.fetcher.mock.calls[0][1]?.body)).requestId).toBe(REQUEST);
  });
  it('lets an unreadable job go when new work resumes the space, instead of refusing it', async () => {
    const f = await fixture();
    f.setSecrets({ ...f.getSecrets(), active: { kept: 'by another build' } });
    const saved = await f.journal.load();
    saved.checkpoints[0] = {
      ...saved.checkpoints[0],
      stage: 'blocked',
      reason: 'retry_exhausted',
      retryEpisodes: [Date.now()]
    };
    await f.journal.save(saved);
    await f.worker.load();
    await expect(f.worker.retry(TEAM)).resolves.toEqual({ retrying: true });
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.getSecrets().active).toBeNull();
    expect(f.process.process).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    await f.worker.idle();
    expect(
      f.fetcher.mock.calls.some(([, o]) => JSON.parse(String(o?.body)).action === 'claim')
    ).toBe(true);
  });
  it('retains the jittered retry delay across restart', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const f = await fixture();
    f.fetcher.mockResolvedValueOnce(serverUnavailable());
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    await f.worker.shutdown();
    const restarted = new TeamRecoveryWorker(f.worker.options);
    workers.push(restarted);
    await restarted.load();
    await vi.advanceTimersByTimeAsync(0);
    await restarted.idle();
    expect(f.fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1999);
    await restarted.idle();
    expect(f.fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await restarted.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(2);
  });
  it('does not let explicit retry bypass the server Retry-After deadline', async () => {
    const f = await fixture();
    f.setSecrets({
      ...f.getSecrets(),
      claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString()
    });
    f.fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED' } }), {
        status: 429,
        headers: { 'retry-after': '601' }
      })
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    // Nothing is parked, so there is nothing to retry: the worker comes back by itself.
    await expect(f.worker.retry(TEAM)).rejects.toThrow('WRONG_STATE');
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(600999);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(f.fetcher.mock.calls[1][1]?.body)).action).toBe('claim');
  });
  it('does not claim another operation while the existing process bridge is busy', async () => {
    const f = await fixture();
    f.process.busy.mockReturnValue(true);
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).not.toHaveBeenCalled();
    f.process.busy.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(30000);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledOnce();
  });
  it('persists the three-episode ceiling and probes only once per recovery episode', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const f = await fixture();
    f.fetcher.mockImplementation(async (_url, options) => {
      const action = JSON.parse(String(options?.body)).action;
      if (action === 'probe')
        return new Response(JSON.stringify({ ok: true, value: { allowed: true } }));
      if (action === 'rotate')
        return new Response(
          JSON.stringify({
            ok: true,
            value: {
              refresh: 'r'.repeat(43),
              claim: 'c'.repeat(43),
              claimExpiresAt: new Date(Date.now() + 300000).toISOString()
            }
          })
        );
      return serverUnavailable();
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    for (let episode = 0; episode < 3; episode++) {
      for (const delay of [2000, 4000, 8000, 16000, 30000]) {
        await vi.advanceTimersByTimeAsync(delay);
        await f.worker.idle();
      }
      if (episode < 2) {
        await vi.advanceTimersByTimeAsync(60000);
        await f.worker.idle();
      }
    }
    const actions = () => f.fetcher.mock.calls.map(([, o]) => JSON.parse(String(o?.body)).action);
    expect(actions().filter(a => a === 'claim')).toHaveLength(18);
    expect(actions().filter(a => a === 'probe')).toHaveLength(2);
    expect((await f.journal.load()).checkpoints[0].retryEpisodes).toHaveLength(3);
    // Within the hour the budget holds, across a restart too.
    const count = f.fetcher.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60000);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(count);
    await f.worker.shutdown();
    const restarted = new TeamRecoveryWorker(f.worker.options);
    workers.push(restarted);
    await restarted.load();
    await vi.advanceTimersByTimeAsync(0);
    await restarted.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(count);
    expect(restarted.status(TEAM)).toMatchObject({ state: 'blocked', reason: 'retry_exhausted' });
    // Once the oldest episode leaves the hour, it resumes on its own with the
    // same request instead of staying parked until someone presses «Відновити».
    await vi.advanceTimersByTimeAsync(3600000);
    await restarted.idle();
    expect(f.fetcher.mock.calls.length).toBeGreaterThan(count);
    const claimIds = f.fetcher.mock.calls
      .map(([, o]) => JSON.parse(String(o?.body)))
      .filter(body => body.action === 'claim')
      .map(body => body.requestId);
    expect(claimIds.length).toBeGreaterThan(18);
    expect(new Set(claimIds)).toEqual(new Set([REQUEST]));
  });
  it('stops retrying after one bounded transient episode and preserves the request ID', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const f = await fixture();
    f.fetcher.mockImplementation(async () => serverUnavailable());
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    for (const delay of [2000, 4000, 8000, 16000, 30000]) {
      await vi.advanceTimersByTimeAsync(delay);
      await f.worker.idle();
    }
    expect(f.fetcher).toHaveBeenCalledTimes(6);
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'blocked', reason: 'retry_exhausted' });
    const requestIds = f.fetcher.mock.calls.map(
      ([, options]) => JSON.parse(String(options?.body)).requestId
    );
    expect(new Set(requestIds)).toEqual(new Set([REQUEST]));
    f.fetcher.mockImplementation(
      async () => new Response(JSON.stringify({ ok: true, value: { job: null } }))
    );
    await f.worker.retry(TEAM);
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
    expect(f.process.process).not.toHaveBeenCalled();
  });
  it.each(['succeeded', 'canceled', 'failed'])(
    'settles authoritative %s after restart without executing the operation again',
    async operationState => {
      const f = await fixture('running');
      f.setSecrets({ ...f.getSecrets(), active: brokerClaim() });
      const rpc = vi.fn(async (action: string) => {
        if (action === 'authorize_execute') return { operationState, outputRecorded: true };
        if (action === 'settle') return {};
        if (action === 'claim') return { replay: { job: null } };
        throw new Error('unexpected recovery action');
      });
      const drive = vi.fn(async () => ({}));
      const protocol: RecoveryHandlerDeps = {
        user: vi.fn(async () => TEAM),
        rpc,
        drive,
        revoke: vi.fn(async () => undefined),
        token: () => 'z'.repeat(43),
        hash: async () => 'synthetic-digest'
      };
      f.fetcher.mockImplementation(async (url, init) => {
        const value = await handleRecovery(new Request(String(url), init), protocol);
        return new Response(JSON.stringify({ ok: true, value }));
      });
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      expect(f.process.process).not.toHaveBeenCalled();
      expect(drive).toHaveBeenCalledExactlyOnceWith('complete', 'x'.repeat(43), {
        jobId: JOB,
        leaseToken: 'l'.repeat(43),
        outcome: operationState === 'succeeded' ? 'finalized' : 'failed',
        errorCode: operationState === 'succeeded' ? null : 'PROCESS_FAILED'
      });
      expect(f.getSecrets().active).toBeNull();
      await f.worker.shutdown();
      const restarted = new TeamRecoveryWorker(f.worker.options);
      workers.push(restarted);
      await restarted.load();
      await vi.advanceTimersByTimeAsync(0);
      await restarted.idle();
      expect(f.process.process).not.toHaveBeenCalled();
      expect(drive).toHaveBeenCalledOnce();
      expect(rpc.mock.calls.filter(([action]) => action === 'settle')).toHaveLength(1);
      expect((await f.journal.load()).checkpoints[0]).toMatchObject({
        stage: 'settled',
        reason: null
      });
    }
  );
  // Beta r2 2026-12-08 (20261231720000): the server settled the run, the reply never came back
  // (BACKEND_UNREACHABLE), and the settle asked again with the same credential was refused
  // AUTH_REQUIRED — the space parked for an hour as «потрібне налаштування». The database now
  // answers the repeat as the first settle; this installed agent reads that answer as settled.
  it.each([
    ['answered again (20261231720000)', true],
    ['refused AUTH_REQUIRED (before)', false]
  ] as const)('a settle whose reply was lost, asked again and %s', async (_name, replay) => {
    const f = await fixture('running');
    f.setSecrets({ ...f.getSecrets(), active: brokerClaim() });
    let settled = false;
    const rpc = vi.fn(async (action: string) => {
      if (action === 'authorize_execute') {
        // The first settle closed the credential; only its replay record answers now.
        if (settled && !replay) throw new TeamFunctionError('AUTH_REQUIRED');
        return { operationState: 'succeeded', outputRecorded: true };
      }
      if (action === 'settle') {
        settled = true;
        return { operationState: 'succeeded', outputRecorded: true };
      }
      if (action === 'claim') return { replay: { job: null } };
      throw new Error(`unexpected recovery action ${action}`);
    });
    // A second complete finds no lease (service_complete_restitch_job answers false).
    const drive = vi.fn(async (_step: string, ..._args: unknown[]) => ({
      recorded: drive.mock.calls.length === 1
    }));
    const protocol: RecoveryHandlerDeps = {
      user: vi.fn(async () => TEAM),
      rpc,
      drive,
      revoke: vi.fn(async () => undefined),
      token: () => 'z'.repeat(43),
      hash: async () => 'synthetic-digest'
    };
    const settles: string[] = [];
    f.fetcher.mockImplementation(async (url, init) => {
      const action = JSON.parse(String(init?.body)).action;
      let value: unknown;
      try {
        value = await handleRecovery(new Request(String(url), init), protocol);
      } catch (error) {
        if (!(error instanceof TeamFunctionError)) throw error;
        if (action === 'settle') settles.push(error.code);
        return new Response(JSON.stringify({ ok: false, error: { code: error.code } }), {
          status: 401
        });
      }
      if (action === 'settle') {
        settles.push('answered');
        // The server carried out the first settle; its reply is lost on the way back.
        if (settles.length === 1) throw new TypeError('fetch failed');
      }
      return new Response(JSON.stringify({ ok: true, value }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.record).toHaveBeenCalledWith(
      'recovery_state',
      expect.objectContaining({ reason: 'backend_unreachable' })
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await f.worker.idle();
    expect(f.process.process).not.toHaveBeenCalled();
    if (replay) {
      expect(settles).toEqual(['answered', 'answered']);
      expect(f.getSecrets().active).toBeNull();
      expect(f.worker.status(TEAM).state).not.toBe('blocked');
      // Settled, and the space went on to its next claim.
      expect((await f.journal.load()).checkpoints[0]).toMatchObject({
        stage: 'settled',
        reason: null
      });
      expect(rpc.mock.calls.filter(([action]) => action === 'claim').length).toBeGreaterThan(0);
      // The repeat completed the job again, which finds no lease and records nothing.
      expect(drive.mock.calls.filter(([step]) => step === 'complete')).toHaveLength(2);
      expect(f.record).not.toHaveBeenCalledWith(
        'recovery_state',
        expect.objectContaining({ reason: 'needs_agent_setup' })
      );
    } else {
      // Before that migration the repeat was refused, and the worker read the refusal as the
      // delegation's: «needs setup» for an hour, and again every hour. The key is the job's own
      // (2026-12-10): the job is given up, the space is not parked and claims on.
      expect(settles).toEqual(['answered', 'AUTH_REQUIRED']);
      expect(f.getSecrets().active).toBeNull();
      expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
      expect(f.record).not.toHaveBeenCalledWith(
        'recovery_state',
        expect.objectContaining({ reason: 'needs_agent_setup' })
      );
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs);
      await f.worker.idle();
      expect(rpc.mock.calls.filter(([action]) => action === 'claim').length).toBeGreaterThan(0);
      expect(settles).toEqual(['answered', 'AUTH_REQUIRED']);
    }
  });
  // Production 2026-11-24: a full Google storage refused the upload of one video, and the worker
  // parked the whole space as «permission revoked» — «У вас немає дозволу», for good.
  it.each(['DRIVE_STORAGE_FULL', 'PERMISSION_DENIED'])(
    'keeps background work alive when Drive refuses one video with %s',
    async code => {
      const f = await fixture();
      f.process.process.mockRejectedValue(new Error(code));
      const actions: string[] = [];
      f.fetcher.mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        actions.push(body.action);
        const claims = actions.filter(action => action === 'claim').length;
        const value =
          body.action === 'claim'
            ? claims === 1
              ? brokerClaim()
              : { job: null, operationCredential: null }
            : { pending: false };
        return new Response(JSON.stringify({ ok: true, value }));
      });
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      expect(f.process.process).toHaveBeenCalledOnce();
      expect(f.worker.status(TEAM)).not.toMatchObject({ reason: 'permission_revoked' });
      expect(f.worker.status(TEAM).automaticSetup).toBe('ready');
      await vi.advanceTimersByTimeAsync(5_000);
      await f.worker.idle();
      // The held claim is settled, never run again.
      expect(actions).toContain('settle');
      expect(f.process.process).toHaveBeenCalledOnce();
      expect(f.record).not.toHaveBeenCalledWith(
        'recovery_state',
        expect.objectContaining({ reason: 'permission_revoked' })
      );
    }
  );
  // CORE.md rows 2, 13, 23, 24: no refusal is the last word, and none is asked about in a burst.
  it.each([
    ['AUTH_REQUIRED', REJECTED_REASK_MS],
    ['PERMISSION_DENIED', PERMISSION_REASK_MS],
    ['INVALID_INPUT', REJECTED_REASK_MS],
    ['AGENT_UPDATE_REQUIRED', REJECTED_REASK_MS]
  ])(
    'pauses on %s, asks again by itself, also after a restart, and works once it is lifted',
    async (code, reask) => {
      const f = await fixture();
      let refused = true;
      f.fetcher.mockImplementation(async () =>
        refused
          ? new Response(JSON.stringify({ ok: false, error: { code } }), { status: 403 })
          : new Response(JSON.stringify({ ok: true, value: { allowed: true, job: null } }))
      );
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      const reason = code === 'PERMISSION_DENIED' ? 'permission_revoked' : 'needs_agent_setup';
      expect(f.worker.status(TEAM)).toMatchObject({
        state: 'blocked',
        reason,
        // Only a refused credential is the page's to renew; the rest is the worker's to wait out.
        automaticSetup: code === 'AUTH_REQUIRED' ? 'eligible' : 'ready'
      });
      expect(f.record).toHaveBeenCalledWith(
        'recovery_state',
        expect.objectContaining({ team_id: TEAM, stage: 'blocked', reason, error_code: code })
      );
      const first = f.fetcher.mock.calls.length;
      await vi.advanceTimersByTimeAsync(reask - 1_000);
      await f.worker.idle();
      // 072: the two verdicts the server did not give about the person are reported to it once.
      const reported = code === 'INVALID_INPUT' || code === 'AGENT_UPDATE_REQUIRED' ? 1 : 0;
      expect(f.fetcher.mock.calls.length - first).toBeLessThanOrEqual(reported);
      await f.worker.shutdown();
      const restarted = new TeamRecoveryWorker(f.worker.options);
      workers.push(restarted);
      await restarted.load();
      expect(restarted.status(TEAM).automaticSetup).toBe(
        code === 'AUTH_REQUIRED' ? 'eligible' : 'ready'
      );
      refused = false;
      await vi.advanceTimersByTimeAsync(2 * REJECTED_REASK_MS);
      await restarted.idle();
      expect(restarted.status(TEAM)).toMatchObject({ reason: null, automaticSetup: 'ready' });
      expect(restarted.status(TEAM).state).not.toBe('blocked');
      expect(f.process.process).not.toHaveBeenCalled();
    }
  );
  describe('a rotation whose reply was lost, met by the probe that resumes the space', () => {
    /** The server rotated «r…» already: it knows that handle only as the previous one. */
    function rotatedServer(f: Awaited<ReturnType<typeof fixture>>, ended = false) {
      const asked: Array<{ action: string; credential: string; rotationId?: string }> = [];
      const fresh = 'n'.repeat(43);
      f.fetcher.mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { action: string; rotationId?: string };
        const credential = String(
          (init?.headers as Record<string, string>)['x-team-recovery-credential']
        );
        asked.push({
          action: body.action,
          credential,
          ...(body.rotationId ? { rotationId: body.rotationId } : {})
        });
        const repeated =
          !ended &&
          body.action === 'rotate' &&
          credential === 'r'.repeat(43) &&
          body.rotationId === REQUEST;
        const known = !ended && (credential === fresh || credential === 'k'.repeat(43));
        if (!repeated && !known)
          return new Response(JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED' } }), {
            status: 401
          });
        const value = repeated
          ? {
              refresh: fresh,
              claim: 'k'.repeat(43),
              claimExpiresAt: new Date(Date.now() + 300_000).toISOString()
            }
          : { allowed: true, job: null, operationCredential: null };
        return new Response(JSON.stringify({ ok: true, value }));
      });
      return asked;
    }
    async function parked(f: Awaited<ReturnType<typeof fixture>>) {
      const journal = await f.journal.load();
      await f.journal.save({
        ...journal,
        checkpoints: journal.checkpoints.map(checkpoint => ({
          ...checkpoint,
          stage: 'blocked' as const,
          reason: 'retry_exhausted' as const
        }))
      });
    }

    it('asks for the same rotation again and works on, with nobody at the page', async () => {
      const f = await fixture();
      await parked(f);
      const asked = rotatedServer(f);
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.probeMs + CLAIM_MIN_GAP_MS);
      await f.worker.idle();
      expect(asked.slice(0, 2)).toEqual([
        { action: 'probe', credential: 'r'.repeat(43) },
        { action: 'rotate', credential: 'r'.repeat(43), rotationId: REQUEST }
      ]);
      expect(asked.slice(2).map(call => call.action)).toContain('claim');
      expect(f.getSecrets()).toMatchObject({ refresh: 'n'.repeat(43), claim: 'k'.repeat(43) });
      expect(f.getSecrets().rotationId).not.toBe(REQUEST);
      expect(f.worker.status(TEAM)).toMatchObject({ automaticSetup: 'ready', reason: null });
      expect(f.record).toHaveBeenCalledWith(
        'recovery_state',
        expect.objectContaining({ stage: 'resumed', reason: 'lost_rotation_repeated' })
      );
      expect(f.record).not.toHaveBeenCalledWith(
        'recovery_state',
        expect.objectContaining({ reason: 'needs_agent_setup' })
      );
    });

    it('asks again after a pause of the space too', async () => {
      const f = await fixture();
      f.fetcher.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: { code: 'SPACE_BLOCKED' } }), {
          status: 403
        })
      );
      const asked = rotatedServer(f);
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      expect(f.fetcher).toHaveBeenCalledTimes(1);
      expect(asked).toEqual([]);
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.probeMs + CLAIM_MIN_GAP_MS);
      await f.worker.idle();
      expect(asked.slice(0, 2)).toEqual([
        { action: 'probe', credential: 'r'.repeat(43) },
        { action: 'rotate', credential: 'r'.repeat(43), rotationId: REQUEST }
      ]);
      expect(asked.slice(2).map(call => call.action)).toContain('claim');
      expect(f.worker.status(TEAM)).toMatchObject({ automaticSetup: 'ready', reason: null });
    });

    it('heals a space an older Soty had already given up on for this', async () => {
      const f = await fixture();
      await parked(f);
      const asked = rotatedServer(f, true);
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.probeMs);
      await f.worker.idle();
      expect(asked.map(call => call.action)).toEqual(['probe', 'rotate']);
      expect(f.worker.status(TEAM)).toMatchObject({
        automaticSetup: 'eligible',
        reason: 'needs_agent_setup'
      });
      rotatedServer(f);
      await vi.advanceTimersByTimeAsync(REJECTED_REASK_MS + RECOVERY_BUDGET.probeMs);
      await f.worker.idle();
      expect(f.worker.status(TEAM)).toMatchObject({ automaticSetup: 'ready', reason: null });
    });

    it('keeps the refusal of a delegation that really ended, once an hour', async () => {
      const f = await fixture();
      await parked(f);
      const asked = rotatedServer(f, true);
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.probeMs + REJECTED_REASK_MS / 2);
      await f.worker.idle();
      expect(asked.map(call => call.action)).toEqual(['probe', 'rotate']);
      expect(f.worker.status(TEAM)).toMatchObject({
        state: 'blocked',
        reason: 'needs_agent_setup',
        automaticSetup: 'eligible'
      });
    });
  });
  it('resumes a space on its own once the server takes the refused credential again', async () => {
    const f = await fixture();
    f.fetcher
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED' } }), {
          status: 401
        })
      )
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true, value: { allowed: true, job: null } }))
      );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({
      state: 'blocked',
      reason: 'needs_agent_setup',
      automaticSetup: 'eligible'
    });
    // The page may set it up again now, renewing the refused delegation by name (production
    // 2026-11-27: as a new delegation the server refused it while the refused one stayed live).
    const setup = await f.worker.beginAutomatic(
      TEAM,
      'http://127.0.0.1:54321/functions/v1/team-recovery',
      ACTOR
    );
    expect(setup).toMatchObject({ renewalDelegationId: DELEGATION });
    // Nobody did: an hour later the worker asks the server itself, and the space runs again.
    await vi.advanceTimersByTimeAsync(REJECTED_REASK_MS);
    await f.worker.idle();
    expect(f.worker.status(TEAM).reason).not.toBe('needs_agent_setup');
    expect(f.worker.status(TEAM).automaticSetup).not.toBe('blocked');
  });
  it('retries a claim answered INVALID_RESPONSE instead of parking the space for good', async () => {
    const f = await fixture();
    f.fetcher
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: { code: 'INVALID_RESPONSE' } }), {
          status: 500
        })
      )
      .mockResolvedValue(new Response(JSON.stringify({ ok: true, value: { job: null } })));
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM).reason).not.toBe('needs_agent_setup');
    expect(f.worker.status(TEAM).automaticSetup).not.toBe('blocked');
    await vi.advanceTimersByTimeAsync(3_600_000);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
    expect(f.process.process).not.toHaveBeenCalled();
  });
  it('keeps working on the old permission when its renewal breaks off half-way (CORE.md R4, #10, #25)', async () => {
    const f = await fixture();
    f.setSecrets({
      ...f.getSecrets(),
      expiresAt: new Date(Date.now() + RENEW_BEFORE_MS - 60_000).toISOString()
    });
    const actions: string[] = [];
    f.fetcher.mockImplementation(async (_url, init) => {
      const action = String(JSON.parse(String(init?.body)).action);
      actions.push(action);
      if (action === 'redeem') throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ ok: true, value: { allowed: true, job: null } }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    // Soon to run out: the page may renew it, and meanwhile it works.
    expect(f.worker.status(TEAM)).toMatchObject({ enabled: true, automaticSetup: 'eligible' });
    const setup = await f.worker.beginAutomatic(
      TEAM,
      'http://127.0.0.1:54321/functions/v1/team-recovery',
      ACTOR
    );
    if (!('enrollmentId' in setup)) throw new Error('expected a renewal');
    expect(setup.renewalDelegationId).toBe(DELEGATION);
    await expect(f.worker.enroll(setup.enrollmentId, REQUEST)).rejects.toThrow();
    expect(actions).toContain('redeem');
    expect(actions).not.toContain('disconnect');
    expect((await f.journal.load()).registrations).toEqual([
      expect.objectContaining({ delegationId: DELEGATION })
    ]);
    const before = actions.filter(action => action === 'claim').length;
    await vi.advanceTimersByTimeAsync(120_000);
    await f.worker.idle();
    expect(actions.filter(action => action === 'claim').length).toBeGreaterThan(before);
    expect(actions).not.toContain('disconnect');
  });
  /** A credential soon to run out, and a server that answers `answer(action)`. */
  async function soonRenewed(answer: (action: string, body: Record<string, unknown>) => unknown) {
    const f = await fixture();
    f.setSecrets({
      ...f.getSecrets(),
      expiresAt: new Date(Date.now() + RENEW_BEFORE_MS - 60_000).toISOString()
    });
    const actions: string[] = [];
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      actions.push(String(body.action));
      const value = await answer(String(body.action), body);
      return new Response(JSON.stringify({ ok: true, value: value ?? { job: null } }));
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    const setup = () =>
      f.worker.beginAutomatic(TEAM, 'http://127.0.0.1:54321/functions/v1/team-recovery', ACTOR);
    return { ...f, actions, setup };
  }
  const claims = (actions: string[]) => actions.filter(action => action === 'claim').length;

  // The redeem withdraws the old credential at once: a job taken between the two was cut off, and
  // its operation hung until the lease lapsed (review, 2026-12-23).
  it('takes no new work on a credential that is being renewed', async () => {
    const f = await soonRenewed(() => null);
    const before = claims(f.actions);
    expect(before).toBeGreaterThan(0);
    const setup = await f.setup();
    expect(setup).toMatchObject({ renewalDelegationId: DELEGATION });
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.enrollmentMs - 1_000);
    await f.worker.idle();
    expect(claims(f.actions)).toBe(before);
    // The page was closed: the hold ends by itself, and the old credential works on.
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs + 2_000);
    await f.worker.idle();
    expect(claims(f.actions)).toBeGreaterThan(before);
  });
  it('starts no renewal over a request the old credential has in flight', async () => {
    let answerClaim: (() => void) | null = null;
    let hang = false;
    const f = await soonRenewed(action =>
      action === 'claim' && hang
        ? new Promise(resolve => {
            answerClaim = () => resolve({ job: null });
          })
        : null
    );
    hang = true;
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs + 1_000);
    // The tick reads and writes its journal on a real disk before it asks.
    await vi.waitFor(() => expect(answerClaim).not.toBeNull(), { timeout: 5_000 });
    // The page is told the space works, and starts nothing over the request.
    await expect(f.setup()).resolves.toMatchObject({ enabled: true });
    expect(f.actions).not.toContain('redeem');
    hang = false;
    answerClaim!();
    await f.worker.idle();
    await expect(f.setup()).resolves.toMatchObject({ renewalDelegationId: DELEGATION });
  });
  it('frees the places of setups an outage cut short once their tickets are too old', async () => {
    const f = await fixture();
    await f.journal.save({ registrations: [], checkpoints: [] });
    await f.worker.load();
    const endpoint = 'http://127.0.0.1:54321/functions/v1/team-recovery';
    const space = (n: number) => `4${String(n).padStart(7, '0')}-0000-4000-8000-000000000001`;
    const last = space(RECOVERY_MAX_SPACES + 1);
    for (let n = 1; n <= RECOVERY_MAX_SPACES; n += 1)
      await f.worker.beginAutomatic(space(n), endpoint, ACTOR);
    await expect(f.worker.beginAutomatic(last, endpoint, ACTOR)).rejects.toThrow('WRONG_STATE');
    await vi.advanceTimersByTimeAsync(17 * 60_000);
    await expect(f.worker.beginAutomatic(last, endpoint, ACTOR)).resolves.toMatchObject({
      enrollmentId: expect.any(String)
    });
    expect((await f.journal.load()).enrollments).toHaveLength(1);
  });
  it('waits as long as a gateway without a JSON answer asks', async () => {
    const f = await fixture();
    f.fetcher.mockImplementation(
      async () =>
        new Response('<html>busy</html>', { status: 503, headers: { 'retry-after': '90' } })
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    const asked = f.fetcher.mock.calls.length;
    await vi.advanceTimersByTimeAsync(85_000);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(asked);
    await vi.advanceTimersByTimeAsync(10_000);
    await f.worker.idle();
    expect(f.fetcher.mock.calls.length).toBeGreaterThan(asked);
  });
  it('asks for the same refused set of variations more and more rarely, never stopping', async () => {
    const f = await fixture('claiming', { catalogVariants: { nativeInstanceId: INSTALL } });
    f.setSecrets({
      ...f.getSecrets(),
      claimExpiresAt: new Date(Date.now() + 3 * 3_600_000).toISOString()
    });
    let taken = 0;
    f.fetcher.mockImplementation(async (_url, init) => {
      const action = JSON.parse(String(init?.body)).action;
      if (action === 'variant_claim') {
        taken += 1;
        return new Response(JSON.stringify({ ok: true, value: { setId: JOB } }));
      }
      if (action === 'variant_load')
        return new Response(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND' } }), {
          status: 404
        });
      return new Response(JSON.stringify({ ok: true, value: { job: null } }));
    });
    const pass = async (ms: number) => {
      for (let gone = 0; gone < ms; gone += 10_000) {
        await vi.advanceTimersByTimeAsync(10_000);
        await f.worker.idle();
      }
    };
    await f.worker.load();
    await pass(3_600_000);
    // Twice a minute would be 120; doubling to ten minutes is about ten.
    expect(taken).toBeGreaterThan(5);
    expect(taken).toBeLessThan(16);
    const hour = taken;
    await pass(1_300_000);
    expect(taken).toBeGreaterThan(hour);
  });
  it('lets the app update while a space is blocked, but not while work is claimed', async () => {
    const f = await fixture();
    f.fetcher.mockImplementation(
      async () =>
        new Response(JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED' } }), {
          status: 403
        })
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'blocked' });
    await expect(f.worker.flushForUpdate()).resolves.toBeUndefined();

    const claimed = await fixture('running');
    claimed.fetcher.mockImplementation(() => new Promise<Response>(() => {}));
    await claimed.worker.load();
    await expect(claimed.worker.flushForUpdate()).rejects.toThrow('APP_UPDATE_BUSY');
  });
  it('lets the app update while a claim waits out a transient failure', async () => {
    const f = await fixture();
    f.fetcher.mockImplementation(
      async () =>
        new Response(JSON.stringify({ ok: false, error: { code: 'DRIVE_UNAVAILABLE' } }), {
          status: 503
        })
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'claiming' });
    const resume = f.worker.pauseForUpdate();
    await expect(f.worker.flushForUpdate()).resolves.toBeUndefined();
    resume();
  });
  it('resumes a space an older build parked as needs_agent_setup', async () => {
    const f = await fixture();
    const saved = await f.journal.load();
    await f.journal.save({
      ...saved,
      checkpoints: saved.checkpoints.map(c => ({
        ...c,
        stage: 'blocked' as const,
        reason: 'needs_agent_setup'
      }))
    });
    f.fetcher.mockImplementation(
      async (_url, init) =>
        new Response(
          JSON.stringify({
            ok: true,
            value:
              JSON.parse(String(init?.body)).action === 'probe' ? { allowed: true } : { job: null }
          })
        )
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    // No warning while it waits: the space is not blocked any more.
    expect(f.worker.status(TEAM).automaticSetup).toBe('ready');
    await vi.advanceTimersByTimeAsync(3_600_000);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({
      automaticSetup: 'ready',
      state: 'settled',
      reason: null
    });
  });
  it('cancels active work before removing its durable registration and never restores it', async () => {
    const f = await fixture();
    const order: string[] = [];
    const cleanup = vi.fn(async () => undefined);
    const uploadResult = vi.fn();
    let entered!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    const bridge = new TeamProcessBridge({
      events: new TeamOperationEvents(),
      transfer: {
        downloadSource: vi.fn(async () => ({
          workspace: '/synthetic',
          file: '/synthetic/source.mp4',
          sizeBytes: 6,
          sourceVersion: '7',
          sourceChecksum: null,
          cleanup
        })),
        uploadResult
      },
      delegates: {
        restitch: input =>
          new Promise<never>((_resolve, reject) => {
            input.pausable(paused => {
              order.push(paused ? 'hold' : 'resume');
              return true;
            });
            input.signal.addEventListener(
              'abort',
              () => {
                order.push('abort');
                reject(input.signal.reason);
              },
              { once: true }
            );
            entered();
          })
      }
    });
    f.process.process.mockImplementation(request => bridge.process(request));
    f.process.cancel.mockImplementation(id => bridge.cancel(id));
    f.fetcher.mockImplementation(async (_url, init) => {
      const action = JSON.parse(String(init?.body)).action;
      return new Response(
        JSON.stringify({
          ok: true,
          value:
            action === 'claim' ? brokerClaim() : action === 'disconnect' ? { revoked: true } : {}
        })
      );
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await started;
    expect(bridge.setPaused(OP, true)).toBe('ok');
    await expect(f.worker.remove(TEAM)).resolves.toEqual({ disabled: true });
    expect(f.process.cancel).toHaveBeenCalledExactlyOnceWith(OP);
    expect(order).toEqual(['hold', 'resume', 'abort']);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(uploadResult).not.toHaveBeenCalled();
    expect(await f.journal.load()).toEqual({ registrations: [], checkpoints: [] });
    const count = f.fetcher.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(f.fetcher).toHaveBeenCalledTimes(count);
    await f.worker.shutdown();
    const restarted = new TeamRecoveryWorker(f.worker.options);
    workers.push(restarted);
    await restarted.load();
    await vi.advanceTimersByTimeAsync(0);
    await restarted.idle();
    expect(restarted.status(TEAM).enabled).toBe(false);
    expect(f.process.process).toHaveBeenCalledOnce();
    expect(f.fetcher).toHaveBeenCalledTimes(count);
  });
});

// Production 2026-11-26..12-03: every miss of Soty's own server read DRIVE_UNAVAILABLE and was
// an episode of the retry budget — 263 of 316 exhausted requests. A laptop that slept or lost
// Wi-Fi sat out the hour, and the server gave its admitted work up as silent meanwhile.
/**
 * Beta 2026-12-10 (and production, same code): one 503 from the storage at the start of an upload
 * stopped a space's background work for good. The run ended on the computer, nothing closed it on
 * the server, the computer kept the job and asked to settle it («pending») until the job's key
 * lapsed after five minutes; the refusal that followed was read as the delegation's — «needs
 * setup», the same refused settle once an hour, nothing claimed again.
 */
describe('a held job the server will not settle', () => {
  const r2Claim = () => {
    const claimed = brokerClaim();
    return { ...claimed, job: { ...claimed.job, workspaceStorage: 'r2' } };
  };
  /** What the process bridge throws for a run that failed: its code, and whether an upload began. */
  const runFailure = (code: string, uploadStarted: boolean) =>
    Object.assign(new Error(code), { uploadStarted });
  /**
   * A server that answers each action from a table (a string is a refusal with that code) and
   * keeps what it was asked. The claim key is renewed whenever asked, which is not about these
   * tests and is left out of what they count.
   */
  function server(
    f: Awaited<ReturnType<typeof fixture>>,
    answers: Record<string, (body: Record<string, unknown>, asked: number) => unknown>
  ) {
    const bodies: Array<Record<string, unknown>> = [];
    const unexpected: string[] = [];
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const action = String(body.action);
      if (action === 'rotate' && !answers.rotate)
        return new Response(
          JSON.stringify({
            ok: true,
            value: {
              refresh: 'r'.repeat(43),
              claim: 'c'.repeat(43),
              claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString()
            }
          })
        );
      bodies.push(body);
      const asked = bodies.filter(item => item.action === action).length;
      const answer = answers[action];
      if (!answer) unexpected.push(action);
      const value = answer ? answer(body, asked) : 'INVALID_RESPONSE';
      if (typeof value === 'string')
        return new Response(JSON.stringify({ ok: false, error: { code: value } }), {
          status: value === 'AUTH_REQUIRED' ? 401 : 400
        });
      return new Response(JSON.stringify({ ok: true, value }));
    });
    return {
      bodies,
      unexpected,
      actions: () => bodies.map(body => body.action),
      of: (action: string) => bodies.filter(body => body.action === action)
    };
  }
  const nothing = { job: null, operationCredential: null };
  const released = (code: string) =>
    expect.objectContaining({ team_id: TEAM, operation_id: OP, error_code: code });
  /**
   * Lets the worker's clock run on in steps: a tick writes its journal to the disk, which the
   * fake clock does not wait for, so each step lets the tick it started end before the next.
   */
  async function pass(f: Awaited<ReturnType<typeof fixture>>, steps: number, step: number) {
    for (let done = 0; done < steps; done++) {
      await vi.advanceTimersByTimeAsync(step);
      await f.worker.idle();
    }
  }

  it('gives up a job whose key the server refuses and claims on, instead of asking for setup', async () => {
    const f = await fixture('running');
    f.setSecrets({ ...f.getSecrets(), active: brokerClaim() });
    const s = server(f, { settle: () => 'AUTH_REQUIRED', claim: () => nothing });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(s.actions()).toEqual(['settle']);
    expect(f.getSecrets().active).toBeNull();
    expect(f.worker.status(TEAM)).toMatchObject({
      state: 'settled',
      reason: null,
      automaticSetup: 'ready'
    });
    expect(f.record).toHaveBeenCalledWith('recovery_claim_released', released('AUTH_REQUIRED'));
    expect(f.record).not.toHaveBeenCalledWith(
      'recovery_state',
      expect.objectContaining({ reason: 'needs_agent_setup' })
    );
    // The next claim at the idle pace; the refused settle is never asked again.
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs);
    await f.worker.idle();
    expect(s.actions()).toEqual(['settle', 'claim']);
    // Two hours on: it used to ask the refused settle again every hour, and nothing else.
    await pass(f, 12, 10 * 60_000);
    expect(s.of('settle')).toHaveLength(1);
    expect(s.of('claim')).toHaveLength(13);
    expect(s.unexpected).toEqual([]);
    expect(f.process.process).not.toHaveBeenCalled();
    expect((await f.journal.load()).checkpoints[0]).toMatchObject({ stage: 'settled' });
  });

  it('frees a space an older build parked on a dead job key, once its pause has passed', async () => {
    const f = await fixture('running');
    f.setSecrets({ ...f.getSecrets(), active: brokerClaim() });
    const saved = await f.journal.load();
    await f.journal.save({
      ...saved,
      checkpoints: saved.checkpoints.map(c => ({
        ...c,
        stage: 'blocked' as const,
        reason: 'needs_agent_setup',
        retryNotBefore: Date.now() + 40 * 60_000
      }))
    });
    const s = server(f, {
      probe: () => ({ allowed: true }),
      settle: () => 'AUTH_REQUIRED',
      claim: () => nothing
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(39 * 60_000);
    await f.worker.idle();
    expect(s.actions()).toEqual([]);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    await f.worker.idle();
    expect(s.actions()).toEqual(['probe', 'settle']);
    expect(f.getSecrets().active).toBeNull();
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs);
    await f.worker.idle();
    expect(s.actions()).toEqual(['probe', 'settle', 'claim']);
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', automaticSetup: 'ready' });
    await pass(f, 12, 10 * 60_000);
    expect(s.of('settle')).toHaveLength(1);
    expect(s.of('claim')).toHaveLength(13);
    expect(s.unexpected).toEqual([]);
    expect(f.process.process).not.toHaveBeenCalled();
  });

  it('gives up a job whose key is refused before its run began', async () => {
    const f = await fixture();
    f.setSecrets({ ...f.getSecrets(), active: brokerClaim() });
    const s = server(f, { checkpoint: () => 'AUTH_REQUIRED', claim: () => nothing });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(s.actions()).toEqual(['checkpoint']);
    expect(f.getSecrets().active).toBeNull();
    expect(f.record).toHaveBeenCalledWith('recovery_claim_released', released('AUTH_REQUIRED'));
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs);
    await f.worker.idle();
    expect(s.actions()).toEqual(['checkpoint', 'claim']);
    expect(f.process.process).not.toHaveBeenCalled();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', automaticSetup: 'ready' });
  });

  it('still parks a space whose delegation the server refuses, after giving the job up', async () => {
    const f = await fixture('running');
    f.setSecrets({ ...f.getSecrets(), active: brokerClaim() });
    const s = server(f, { settle: () => 'AUTH_REQUIRED', claim: () => 'AUTH_REQUIRED' });
    await f.worker.load();
    await pass(f, 1, 0);
    expect(s.actions()).toEqual(['settle']);
    await pass(f, 1, RECOVERY_BUDGET.claimMs);
    expect(s.actions()).toEqual(['settle', 'claim']);
    expect(f.worker.status(TEAM)).toMatchObject({
      state: 'blocked',
      reason: 'needs_agent_setup',
      automaticSetup: 'eligible'
    });
  });

  it.each([
    ['the storage did not answer the upload', 'STORAGE_UNAVAILABLE', true],
    ['the source could not be read', 'STORAGE_UNAVAILABLE', false],
    ['the run was stopped', 'PROCESS_CANCELED', false],
    ['nothing classified the failure', 'PROCESS_FAILED', false],
    ['the stitcher failed after the upload began', 'STITCH_VERIFICATION_FAILED', true]
  ])(
    'gives up an R2 job at once when %s and the server still holds its run open',
    async (_name, code, uploadStarted) => {
      const f = await fixture();
      f.process.process.mockRejectedValue(runFailure(code, uploadStarted));
      const s = server(f, {
        claim: (_body, asked) => (asked === 1 ? r2Claim() : nothing),
        checkpoint: () => ({ executionAllowed: true }),
        settle: () => ({ pending: true })
      });
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      // Asked once, without a verdict of its own: the server may already hold a result.
      expect(s.actions()).toEqual(['claim', 'checkpoint', 'settle']);
      expect(s.of('settle')[0]).not.toHaveProperty('failureCode');
      expect(f.getSecrets().active).toBeNull();
      expect(f.record).toHaveBeenCalledWith('recovery_claim_released', released(code));
      expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', automaticSetup: 'ready' });
      // The idle pace, so the lapsed lease closes the run by the next claims; never run again.
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs - 1);
      await f.worker.idle();
      expect(s.of('claim')).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await f.worker.idle();
      expect(s.actions()).toEqual(['claim', 'checkpoint', 'settle', 'claim']);
      expect(f.process.process).toHaveBeenCalledOnce();
    }
  );

  it('settles an R2 job whose run failed here when the server already holds its outcome', async () => {
    const f = await fixture();
    f.process.process.mockRejectedValue(runFailure('STORAGE_UNAVAILABLE', true));
    const s = server(f, {
      claim: (_body, asked) => (asked === 1 ? r2Claim() : nothing),
      checkpoint: () => ({ executionAllowed: true }),
      settle: () => ({ settled: true, state: 'succeeded' })
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(s.actions()).toEqual(['claim', 'checkpoint', 'settle']);
    expect(f.getSecrets().active).toBeNull();
    expect(f.record).not.toHaveBeenCalledWith('recovery_claim_released', expect.anything());
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled' });
  });

  it.each([
    ['Drive', 'STITCH_AUDIO_MISMATCH', brokerClaim],
    ['R2', 'STITCH_AUDIO_MISMATCH', r2Claim],
    ['R2', 'BODY_RECOVERY_VERIFICATION_FAILED', r2Claim],
    ['Drive', 'DISK_FULL', brokerClaim]
  ] as const)(
    'tells the server why a %s job could not be made (%s) before any upload',
    async (_storage, code, claim) => {
      const f = await fixture();
      f.process.process.mockRejectedValue(runFailure(code, false));
      const s = server(f, {
        claim: (_body, asked) => (asked === 1 ? claim() : nothing),
        checkpoint: () => ({ executionAllowed: true }),
        settle: body => {
          // Written down before it is said, so a lost reply never runs the job again.
          expect(f.getSecrets().active).toMatchObject({
            ended: { code, beforeUpload: true }
          });
          expect(f.getSecrets().active).not.toHaveProperty('failureCode');
          return body.failureCode === code ? { settled: true, state: 'failed' } : 'INVALID_INPUT';
        }
      });
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      expect(s.actions()).toEqual(['claim', 'checkpoint', 'settle']);
      expect(s.of('settle')[0]).toMatchObject({ failureCode: code, operationId: OP, jobId: JOB });
      expect(f.getSecrets().active).toBeNull();
      expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', automaticSetup: 'ready' });
      expect(f.record).not.toHaveBeenCalledWith('recovery_claim_released', expect.anything());
      // A queue of jobs that fail the same way is not run through in a burst.
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs - 1);
      await f.worker.idle();
      expect(s.of('claim')).toHaveLength(1);
      expect(f.process.process).toHaveBeenCalledOnce();
    }
  );

  it('says the same after a restart, from what it wrote down, without running the job', async () => {
    const f = await fixture('running');
    f.setSecrets({
      ...f.getSecrets(),
      active: { ...r2Claim(), ended: { code: 'STITCH_JOIN_FAILED', beforeUpload: true } }
    });
    const s = server(f, {
      settle: () => ({ settled: true, state: 'failed' }),
      claim: () => nothing
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(s.of('settle')).toEqual([
      expect.objectContaining({ failureCode: 'STITCH_JOIN_FAILED' })
    ]);
    expect(f.getSecrets().active).toBeNull();
    expect(f.process.process).not.toHaveBeenCalled();
  });

  it.each([
    ['R2', r2Claim],
    ['Drive', brokerClaim]
  ] as const)(
    'settles a %s job without the code on a server that does not take it yet',
    async (storage, claim) => {
      const f = await fixture();
      f.process.process.mockRejectedValue(runFailure('STITCH_AUDIO_MISMATCH', false));
      const s = server(f, {
        claim: (_body, asked) => (asked === 1 ? claim() : nothing),
        checkpoint: () => ({ executionAllowed: true }),
        probe: () => ({ allowed: true }),
        // The server of before 20261231948000: three picture codes only.
        settle: body => (body.failureCode ? 'INVALID_INPUT' : { pending: true })
      });
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      expect(s.actions()).toEqual(['claim', 'checkpoint', 'settle', 'settle']);
      expect(s.of('settle').map(body => body.failureCode)).toEqual([
        'STITCH_AUDIO_MISMATCH',
        undefined
      ]);
      // Never parked as a computer that needs setup, which is what INVALID_INPUT does.
      expect(f.record).not.toHaveBeenCalledWith(
        'recovery_state',
        expect.objectContaining({ reason: 'needs_agent_setup' })
      );
      expect(f.process.process).toHaveBeenCalledOnce();
      if (storage === 'R2') {
        expect(f.getSecrets().active).toBeNull();
        expect(f.record).toHaveBeenCalledWith(
          'recovery_claim_released',
          released('STITCH_AUDIO_MISMATCH')
        );
        expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled' });
        return;
      }
      // Drive: the server alone can look for what the run left, so the job is kept and asked
      // about again — without the code this server refuses.
      expect(f.getSecrets().active).toMatchObject({
        ended: { code: 'STITCH_AUDIO_MISMATCH', beforeUpload: true, unreported: true }
      });
      expect(f.worker.status(TEAM)).toMatchObject({
        state: 'blocked',
        reason: 'checkpoint_unavailable'
      });
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.probeMs * 2);
      await f.worker.idle();
      expect(s.of('settle').length).toBeGreaterThan(2);
      expect(
        s
          .of('settle')
          .slice(2)
          .every(body => body.failureCode === undefined)
      ).toBe(true);
      expect(f.process.process).toHaveBeenCalledOnce();
    }
  );

  it.each([
    ['the storage did not answer', 'DRIVE_UNAVAILABLE', false],
    ['the stitcher failed after the upload began', 'STITCH_VERIFICATION_FAILED', true]
  ])(
    'keeps a Drive job when %s, and gives it up only once its key is refused',
    async (_name, code, uploadStarted) => {
      const f = await fixture();
      f.process.process.mockRejectedValue(runFailure(code, uploadStarted));
      let keyLives = true;
      const s = server(f, {
        claim: (_body, asked) => (asked === 1 ? brokerClaim() : nothing),
        checkpoint: () => ({ executionAllowed: true }),
        probe: () => ({ allowed: true }),
        settle: () => (keyLives ? { pending: true } : 'AUTH_REQUIRED')
      });
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      // What the upload left on Drive is the server's to find: the job stays, as before.
      expect(f.getSecrets().active).toMatchObject({ operationCredential: 'x'.repeat(43) });
      expect(f.getSecrets().active).not.toHaveProperty('ended');
      expect(f.record).not.toHaveBeenCalledWith('recovery_claim_released', expect.anything());
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await f.worker.idle();
      expect(s.of('settle').length).toBeGreaterThan(0);
      expect(s.of('settle').every(body => body.failureCode === undefined)).toBe(true);
      expect(f.getSecrets().active).not.toBeNull();
      keyLives = false;
      await vi.advanceTimersByTimeAsync(3_600_000);
      await f.worker.idle();
      expect(f.getSecrets().active).toBeNull();
      expect(f.record).toHaveBeenCalledWith('recovery_claim_released', released('AUTH_REQUIRED'));
      expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', automaticSetup: 'ready' });
      expect(f.process.process).toHaveBeenCalledOnce();
    }
  );

  it.each(['PROCESS_RESULT_UNCERTAIN', 'AGENT_UPDATE_REQUIRED', 'INVALID_INPUT'])(
    'never gives up an R2 job whose run ended with %s',
    async code => {
      const f = await fixture();
      f.process.process.mockRejectedValue(runFailure(code, false));
      const s = server(f, {
        claim: (_body, asked) => (asked === 1 ? r2Claim() : nothing),
        checkpoint: () => ({ executionAllowed: true }),
        probe: () => ({ allowed: true }),
        settle: () => ({ pending: true })
      });
      await f.worker.load();
      await vi.advanceTimersByTimeAsync(0);
      await f.worker.idle();
      expect(s.of('settle')).toEqual([]);
      expect(f.getSecrets().active).toMatchObject({ operationCredential: 'x'.repeat(43) });
      expect(f.record).not.toHaveBeenCalledWith('recovery_claim_released', expect.anything());
      expect(f.worker.status(TEAM)).toMatchObject({ state: 'blocked' });
    }
  );
});

/** A computer of many spaces, and a space withdrawn when a person asks. */
describe('setting a space up again on a computer of many spaces', () => {
  const ENDPOINT = 'http://127.0.0.1:54321/functions/v1/team-recovery';
  const space = (n: number) => `34000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
  async function sixSpaces() {
    const f = await fixture();
    const saved = await f.journal.load();
    const first = saved.registrations[0]!;
    await f.journal.save({
      registrations: [
        first,
        ...[1, 2, 3, 4, 5].map(n => ({
          ...first,
          teamId: space(n),
          delegationId: space(50 + n),
          account: 'soty-recovery-test-' + n
        }))
      ],
      checkpoints: saved.checkpoints
    });
    return f;
  }

  it('renews any of six spaces, one after another, and takes a seventh', async () => {
    const f = await sixSpaces();
    let installationId = '';
    // Every space of this computer is refused by the server: each asks for setup again.
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.action === 'redeem')
        return new Response(
          JSON.stringify({
            ok: true,
            value: {
              actorId: ACTOR,
              teamId: TEAM,
              installationId,
              delegationId: space(90),
              refresh: 'n'.repeat(43),
              expiresAt: new Date(Date.now() + 86_400_000).toISOString()
            }
          })
        );
      return new Response(JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED' } }), {
        status: 401
      });
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM).automaticSetup).toBe('eligible');
    const setup = await f.worker.beginAutomatic(TEAM, ENDPOINT, ACTOR);
    if (!('enrollmentId' in setup)) throw new Error('expected a renewal');
    expect(setup.renewalDelegationId).toBe(DELEGATION);
    installationId = setup.installationId;
    await expect(f.worker.enroll(setup.enrollmentId, REQUEST)).resolves.toMatchObject({
      enabled: true
    });
    const next = await f.worker.beginAutomatic(space(1), ENDPOINT, ACTOR);
    expect(next).toMatchObject({ renewalDelegationId: space(51) });
    // A seventh space used to be refused for good, and nobody was told.
    await expect(f.worker.beginAutomatic(space(9), ENDPOINT, ACTOR)).resolves.toMatchObject({
      enrollmentId: expect.any(String)
    });
  });

  it('withdraws a space at once when asked, whatever pause the worker set itself', async () => {
    const f = await fixture();
    const actions: string[] = [];
    f.fetcher.mockImplementation(async (_url, init) => {
      const action = String(JSON.parse(String(init?.body)).action);
      actions.push(action);
      return action === 'disconnect'
        ? new Response(JSON.stringify({ ok: true, value: { revoked: true } }))
        : new Response(JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED' } }), {
            status: 401
          });
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    // Refused: asked again in an hour. «Налаштувати заново» does not wait that hour out.
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'blocked', reason: 'needs_agent_setup' });
    await expect(f.worker.remove(TEAM)).resolves.toEqual({ disabled: true });
    expect(actions).toEqual(['claim', 'disconnect']);
    expect((await f.journal.load()).registrations).toEqual([]);
    expect(f.worker.status(TEAM)).toMatchObject({ enabled: false, automaticSetup: 'eligible' });
  });

  it('still waits out a pause the server asked for before it withdraws a space', async () => {
    const f = await fixture();
    f.setSecrets({
      ...f.getSecrets(),
      claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString()
    });
    const actions: string[] = [];
    f.fetcher.mockImplementation(async (_url, init) => {
      const action = String(JSON.parse(String(init?.body)).action);
      actions.push(action);
      return action === 'disconnect'
        ? new Response(JSON.stringify({ ok: true, value: { revoked: true } }))
        : new Response(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED' } }), {
            status: 429,
            headers: { 'retry-after': '601' }
          });
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    await f.worker.remove(TEAM);
    expect(actions).toEqual(['claim']);
    // The withdrawal waits; the next setup does not (CORE.md R4).
    expect(f.worker.status(TEAM).automaticSetup).toBe('eligible');
    await vi.advanceTimersByTimeAsync(600_999);
    await f.worker.idle();
    expect(actions).toEqual(['claim']);
    await vi.advanceTimersByTimeAsync(1);
    await f.worker.idle();
    expect(actions).toEqual(['claim', 'disconnect']);
    expect((await f.journal.load()).registrations).toEqual([]);
  });
});

describe('nothing stops the space for good (CORE.md)', () => {
  const endpoint = 'http://127.0.0.1:54321/functions/v1/team-recovery';
  /** Timers are fake and the journal's disk is not: let each step's writes land before the next. */
  const pass = async (worker: TeamRecoveryWorker, ms: number, steps = 10) => {
    for (let step = 0; step < steps; step += 1) {
      await vi.advanceTimersByTimeAsync(ms / steps);
      await new Promise(resolve => setImmediate(resolve));
      await worker.idle();
    }
  };

  it('sets the space up again when a sign-out did not finish', async () => {
    const f = await fixture();
    await f.worker.load();
    await f.worker.prepareActorChange(null);
    await expect(f.worker.beginAutomatic(TEAM, endpoint, ACTOR)).rejects.toThrow();
    // The person is still signed in a minute later: the sign-out failed half-way.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.worker.status(TEAM).automaticSetup).toBe('eligible');
  });

  it('never writes an empty journal over one it could not read', async () => {
    const f = await fixture();
    const before = await f.journal.load();
    const read = vi.spyOn(f.journal, 'load').mockRejectedValue(new Error('AGENT_REQUIRED'));
    const write = vi.spyOn(f.journal, 'save');
    await f.worker.load().catch(() => undefined);
    await expect(f.worker.remove(TEAM)).rejects.toThrow('AGENT_REQUIRED');
    await f.worker.prepareActorChange(ACTOR);
    await f.worker.shutdown();
    expect(write).not.toHaveBeenCalled();
    read.mockRestore();
    expect((await f.journal.load()).registrations).toEqual(before.registrations);
  });

  it('withdraws the space of a person who signed out before the journal could be read', async () => {
    const f = await fixture();
    const read = vi.spyOn(f.journal, 'load').mockRejectedValue(new Error('AGENT_REQUIRED'));
    await f.worker.load().catch(() => undefined);
    await f.worker.prepareActorChange(null);
    read.mockRestore();
    f.fetcher.mockImplementation(
      async () => new Response(JSON.stringify({ ok: true, value: { revoked: true } }))
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await happens(() => expect(f.fetcher).toHaveBeenCalled());
    await f.worker.idle();
    expect(f.fetcher.mock.calls.map(call => JSON.parse(String(call[1]?.body)).action)).toEqual([
      'disconnect'
    ]);
    expect((await f.journal.load()).registrations).toEqual([]);
  });

  it('takes a new ticket once the old one was refused for longer than the server guards it', async () => {
    const f = await fixture();
    await f.journal.save({ registrations: [], checkpoints: [] });
    await f.worker.load();
    const first = await f.worker.beginAutomatic(TEAM, endpoint, ACTOR);
    f.fetcher.mockImplementation(
      async () =>
        new Response(JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED' } }), {
          status: 401
        })
    );
    if (!('enrollmentId' in first)) throw new Error('no ticket');
    await expect(f.worker.enroll(first.enrollmentId, REQUEST)).rejects.toThrow('AUTH_REQUIRED');
    // Within the server's guard the same ticket is asked again: its reply may only be lost.
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(await f.worker.beginAutomatic(TEAM, endpoint, ACTOR)).toMatchObject({
      ticketDigest: first.ticketDigest
    });
    await vi.advanceTimersByTimeAsync(60_000);
    const next = await f.worker.beginAutomatic(TEAM, endpoint, ACTOR);
    expect(next).toMatchObject({ enrollmentId: expect.any(String) });
    expect((next as typeof first).ticketDigest).not.toBe(first.ticketDigest);
    expect((await f.journal.load()).enrollments).toHaveLength(1);
  });

  it.each(['running', 'blocked'] as const)(
    'drops a held job it cannot read (%s) and goes on to the next one without running it',
    async stage => {
      const f = await fixture();
      f.setSecrets({
        ...f.getSecrets(),
        active: { kept: 'by another build' },
        claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString()
      });
      const saved = await f.journal.load();
      saved.checkpoints[0] = {
        ...saved.checkpoints[0]!,
        stage,
        operationId: OP,
        ...(stage === 'blocked'
          ? { reason: 'retry_exhausted' as const, retryNotBefore: Date.now() + 1_000 }
          : {})
      };
      await f.journal.save(saved);
      f.fetcher.mockImplementation(
        async () => new Response(JSON.stringify({ ok: true, value: { allowed: true, job: null } }))
      );
      await f.worker.load();
      await pass(f.worker, 10 * 60_000, 20);
      expect(f.getSecrets().active).toBeNull();
      expect(f.process.process).not.toHaveBeenCalled();
      expect(
        f.fetcher.mock.calls.some(call => JSON.parse(String(call[1]?.body)).action === 'claim')
      ).toBe(true);
      expect(f.worker.status(TEAM)).toMatchObject({ automaticSetup: 'ready', reason: null });
    }
  );
});

describe('waiting for the Soty server', () => {
  const idleClaim = () =>
    new Response(JSON.stringify({ ok: true, value: { job: null, operationCredential: null } }), {
      status: 200
    });
  /** The server back and answering every action: a rotation when asked, otherwise no work. */
  const online: typeof fetch = async (_url, init) => {
    const action = JSON.parse(String(init?.body)).action;
    return new Response(
      JSON.stringify({
        ok: true,
        value:
          action === 'rotate'
            ? {
                refresh: 'r'.repeat(43),
                claim: 'c'.repeat(43),
                claimExpiresAt: new Date(Date.now() + 300000).toISOString()
              }
            : action === 'probe'
              ? { allowed: true }
              : { job: null, operationCredential: null }
      })
    );
  };
  const states = (f: Awaited<ReturnType<typeof fixture>>) =>
    f.record.mock.calls
      .filter(([code]) => code === 'recovery_state')
      .map(([, props]) => props as Record<string, unknown>);

  it('asks again with a growing pause and never spends the retry budget or parks the space', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const f = await fixture();
    f.fetcher.mockRejectedValue(new TypeError('fetch failed'));
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    let calls = 1;
    // Far more failures than an hour's eight episodes: the last pause repeats.
    const pauses = [
      ...RECOVERY_BUDGET.backendWaitMs,
      ...Array.from({ length: 12 }, () => RECOVERY_BUDGET.backendWaitMs.at(-1)!)
    ];
    for (const pause of pauses) {
      await vi.advanceTimersByTimeAsync(pause - 1);
      await f.worker.idle();
      expect(f.fetcher).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      await f.worker.idle();
      expect(f.fetcher).toHaveBeenCalledTimes((calls += 1));
      expect(f.worker.status(TEAM)).toMatchObject({ state: 'claiming', reason: null });
    }
    expect(Math.max(...RECOVERY_BUDGET.backendWaitMs)).toBeLessThanOrEqual(120_000);
    const saved = (await f.journal.load()).checkpoints[0]!;
    expect(saved.stage).toBe('claiming');
    expect(saved.retryEpisodes ?? []).toEqual([]);
    // Said once per outage, with its honest name; never as Drive.
    expect(states(f)).toEqual([
      expect.objectContaining({
        stage: 'waiting',
        reason: 'backend_unreachable',
        error_code: 'BACKEND_UNREACHABLE'
      })
    ]);
    // The network is back: the very next attempt works, and says how long the wait was.
    // (The wait outlived the claim credential, so that attempt rotates first.)
    f.fetcher.mockImplementation(online);
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.backendWaitMs.at(-1)!);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
    expect(states(f).at(-1)).toMatchObject({
      stage: 'resumed',
      reason: 'backend_reachable',
      waited: 'under_1h'
    });
    expect(states(f).filter(state => state.stage === 'resumed')).toHaveLength(1);
    // A later outage is a new one: it starts from the shortest pause and is said again.
    f.fetcher.mockRejectedValue(new TypeError('fetch failed'));
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs);
    await f.worker.idle();
    const before = f.fetcher.mock.calls.length;
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.backendWaitMs[0]!);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(before + 1);
    expect(states(f).filter(state => state.stage === 'waiting')).toHaveLength(2);
  });

  it('spreads the retries of a wake so computers do not ask in step', async () => {
    const f = await fixture();
    f.fetcher.mockRejectedValue(new TypeError('fetch failed'));
    const first = RECOVERY_BUDGET.backendWaitMs[0]!;
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    await vi.advanceTimersByTimeAsync(first * 0.8 - 1);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a gateway page', () => new Response('<html>502 Bad Gateway</html>', { status: 502 })],
    ['an answer without a code', () => new Response('{"message":"boot error"}', { status: 500 })],
    ['a timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))]
  ])('reads %s as the server not reached, not as Drive', async (_name, answer) => {
    const f = await fixture();
    f.fetcher.mockImplementation(async () => answer());
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(states(f)).toEqual([
      expect.objectContaining({ stage: 'waiting', error_code: 'BACKEND_UNREACHABLE' })
    ]);
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'claiming', reason: null });
  });

  it('does not park a space whose hourly budget is already spent', async () => {
    const f = await fixture();
    const saved = await f.journal.load();
    saved.checkpoints[0] = {
      ...saved.checkpoints[0]!,
      retryEpisodes: Array.from({ length: RECOVERY_BUDGET.episodesPerHour }, () => Date.now())
    };
    await f.journal.save(saved);
    f.fetcher.mockRejectedValueOnce(new TypeError('fetch failed'));
    f.fetcher.mockImplementation(async () => idleClaim());
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'claiming', reason: null });
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.backendWaitMs[0]! * 1.2);
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
  });

  it('still spends the budget on a failure the server itself answered', async () => {
    const f = await fixture();
    f.fetcher.mockImplementation(
      async () =>
        new Response(JSON.stringify({ ok: false, error: { code: 'DRIVE_UNAVAILABLE' } }), {
          status: 503
        })
    );
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    for (const delay of RECOVERY_BUDGET.retryMs) {
      await vi.advanceTimersByTimeAsync(delay);
      await f.worker.idle();
    }
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'blocked', reason: 'retry_exhausted' });
    expect(states(f).some(state => state.stage === 'waiting')).toBe(false);
  });

  it('never sends its own reading to the server as the code of a block', async () => {
    const f = await fixture();
    const saved = await f.journal.load();
    saved.checkpoints[0] = {
      ...saved.checkpoints[0]!,
      stage: 'blocked',
      reason: 'retry_exhausted',
      blockCode: 'BACKEND_UNREACHABLE'
    };
    await f.journal.save(saved);
    f.fetcher.mockImplementation(
      async (_url, init) =>
        new Response(
          JSON.stringify({
            ok: true,
            value:
              JSON.parse(String(init?.body)).action === 'probe' ? { allowed: true } : { job: null }
          })
        )
    );
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    const probe = f.fetcher.mock.calls
      .map(([, init]) => JSON.parse(String(init?.body)))
      .find(body => body.action === 'probe');
    expect(probe.localState).toEqual({
      stage: 'blocked',
      reason: 'retry_exhausted',
      code: 'DRIVE_UNAVAILABLE'
    });
  });

  it('asks again after an attempt whose own failure handling failed', async () => {
    // A journal that could not be written used to end the delegation's schedule for good:
    // nothing asked again until the app restarted.
    const f = await fixture();
    f.fetcher.mockImplementation(async () => idleClaim());
    await f.worker.load();
    const save = vi.spyOn(f.journal, 'save').mockRejectedValue(new Error('EIO'));
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).not.toHaveBeenCalled();
    save.mockRestore();
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.probeMs);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalled();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
  });
});

describe('one tick per space', () => {
  /** Requests answered by hand, with the most that were ever unanswered at once. */
  function byHand(f: Awaited<ReturnType<typeof fixture>>) {
    const waiting: Array<(response: Response) => void> = [];
    let most = 0;
    f.fetcher.mockImplementation(
      () =>
        new Promise<Response>(resolve => {
          const settle = (response: Response) => {
            waiting.splice(waiting.indexOf(settle), 1);
            resolve(response);
          };
          waiting.push(settle);
          most = Math.max(most, waiting.length);
        })
    );
    return {
      answer: (response: Response) => waiting[0]?.(response),
      unanswered: () => waiting.length,
      most: () => most
    };
  }
  const nothingToDo = () =>
    new Response(JSON.stringify({ ok: true, value: { job: null, operationCredential: null } }));

  it('keeps a released update hold from starting a second tick beside a running one', async () => {
    // Two ticks would each read their own copy of the handle; rotating apart is how a
    // computer presents a handle the server has already replaced.
    const f = await fixture();
    const requests = byHand(f);
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await happens(() => expect(f.fetcher).toHaveBeenCalledOnce());
    const resume = f.worker.pauseForUpdate();
    resume();
    // Well inside the request's own timeout: the first one is simply still unanswered.
    await vi.advanceTimersByTimeAsync(1_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(f.fetcher).toHaveBeenCalledOnce();
    expect(f.worker.busyForUpdate()).toBe(true);
    requests.answer(nothingToDo());
    await f.worker.idle();
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'settled', reason: null });
    // The running tick arranged its own next claim; the kept request adds none of its own.
    await vi.advanceTimersByTimeAsync(0);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(f.fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs * 2);
    await happens(() => expect(f.fetcher).toHaveBeenCalledTimes(2));
    expect(requests.most()).toBe(1);
    // Nothing is left unanswered for the teardown to wait on.
    requests.answer(nothingToDo());
    await f.worker.idle();
  });

  it('never has two requests of one space unanswered, however often the hold is released', async () => {
    const f = await fixture();
    const requests = byHand(f);
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await happens(() => expect(f.fetcher).toHaveBeenCalledOnce());
    for (let round = 0; round < 5; round += 1) {
      f.worker.pauseForUpdate()();
      await vi.advanceTimersByTimeAsync(200);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(requests.unanswered()).toBe(1);
      requests.answer(nothingToDo());
      await f.worker.idle();
      // The next request is the tick's own next claim, after it — never one beside it.
      await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs * 2);
      await happens(() => expect(requests.unanswered()).toBe(1));
    }
    expect(requests.most()).toBe(1);
    requests.answer(nothingToDo());
    await f.worker.idle();
  });

  it('drops the kept request when the space is gone by the time the tick ends', async () => {
    const f = await fixture();
    const requests = byHand(f);
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await happens(() => expect(f.fetcher).toHaveBeenCalledOnce());
    f.worker.pauseForUpdate()();
    await vi.advanceTimersByTimeAsync(0);
    // The app is closing: what was kept must not start anything afterwards.
    const closing = f.worker.shutdown();
    requests.answer(nothingToDo());
    await closing;
    await vi.advanceTimersByTimeAsync(RECOVERY_BUDGET.claimMs * 2);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(f.fetcher).toHaveBeenCalledOnce();
  });

  const asked = (f: Awaited<ReturnType<typeof fixture>>) =>
    f.fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).action as string);
  const renewed = () =>
    new Response(
      JSON.stringify({
        ok: true,
        value: {
          refresh: 'r'.repeat(43),
          claim: 'c'.repeat(43),
          claimExpiresAt: new Date(Date.now() + 300000).toISOString()
        }
      })
    );

  it('ends a tick that an update hold overtook before it asks for new work', async () => {
    // The hold stops timers. A tick already past its timer had none to stop: it went on from
    // renewing its credential to a claim, and the update then waited for work taken under it.
    const f = await fixture();
    const requests = byHand(f);
    // A claim credential about to run out: the tick renews it first, and is overtaken there.
    f.setSecrets({
      ...f.getSecrets(),
      claimExpiresAt: new Date(Date.now() + 30_000).toISOString()
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledOnce());
    expect(asked(f)).toEqual(['rotate']);
    const resume = f.worker.pauseForUpdate();
    requests.answer(renewed());
    // The tick ends without a claim, so the update has nothing of this space to wait for.
    await vi.waitFor(() => expect(f.worker.busyForUpdate()).toBe(false));
    expect(asked(f)).toEqual(['rotate']);
    await expect(f.worker.flushForUpdate()).resolves.toBeUndefined();
    // Released, the space asks at once -- with the credential the overtaken tick renewed.
    resume();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(2));
    expect(asked(f)).toEqual(['rotate', 'claim']);
    requests.answer(nothingToDo());
    await f.worker.idle();
  });

  it('asks for no job after a set of variations that an update hold came in', async () => {
    const f = await fixture('claiming', { catalogVariants: { nativeInstanceId: INSTALL } });
    const requests = byHand(f);
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledOnce());
    expect(asked(f)).toEqual(['variant_claim']);
    const resume = f.worker.pauseForUpdate();
    requests.answer(new Response(JSON.stringify({ ok: true, value: { setId: null } })));
    await vi.waitFor(() => expect(f.worker.busyForUpdate()).toBe(false));
    expect(asked(f)).toEqual(['variant_claim']);
    resume();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(2));
    requests.answer(new Response(JSON.stringify({ ok: true, value: { setId: null } })));
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(3));
    expect(asked(f)).toEqual(['variant_claim', 'variant_claim', 'claim']);
    requests.answer(nothingToDo());
    await f.worker.idle();
  });

  it('goes on with a job it already holds when an update hold overtakes the tick', async () => {
    // Work the server has handed this computer is not new: the update waits for it.
    const f = await fixture();
    const requests = byHand(f);
    f.setSecrets({
      ...f.getSecrets(),
      claimExpiresAt: new Date(Date.now() + 30_000).toISOString(),
      active: brokerClaim()
    });
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledOnce());
    f.worker.pauseForUpdate();
    requests.answer(renewed());
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(2));
    // No claim: the held job is taken up where it was, and holds the update.
    expect(asked(f)).toEqual(['rotate', 'checkpoint']);
    expect(f.worker.busyForUpdate()).toBe(true);
    expect(f.worker.status(TEAM)).toMatchObject({ state: 'accepted' });
    // The app is closing: nothing is left unanswered for the teardown to wait on.
    const closing = f.worker.shutdown();
    requests.answer(serverUnavailable());
    await closing;
  });
});

describe('native app update scheduler quiescence', () => {
  it('does not start a restored recovery tick until its owning update hold resumes', async () => {
    const f = await fixture();
    const resume = f.worker.pauseForUpdate();
    await f.worker.load();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(f.worker.busyForUpdate()).toBe(false);
    resume();
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.idle();
    expect(f.fetcher).toHaveBeenCalled();
  });
});
