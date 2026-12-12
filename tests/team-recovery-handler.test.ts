import {
  claimRestitchJob,
  type UpdaterRestitchDeps
} from '../supabase/functions/drive-ops/updater-restitch';
import { recoveryDigest, recoveryTokenHash } from '../supabase/functions/team-recovery/digest';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import { authorizeCaller } from '../supabase/functions/_shared/auth';
import { describe, expect, it, vi } from 'vitest';
import {
  RECOVERY_PREUPLOAD_FAILURE_CODES,
  RECOVERY_RUN_FAILURE_CODES,
  STITCH_ERROR_CODES
} from '@video-compressor/shared';
import {
  handleRecovery,
  type RecoveryHandlerDeps
} from '../supabase/functions/team-recovery/handler';
import { parseCatalogVariantRecoveryInput } from '../supabase/functions/team-recovery/catalog-video-handler';
const ID = '11111111-1111-4111-8111-111111111111';
const SECRET = 'a'.repeat(43);
function deps(): RecoveryHandlerDeps {
  return {
    user: vi.fn(async () => ID),
    rpc: vi.fn(async () => ({})),
    revoke: vi.fn(async () => {}),
    drive: vi.fn(async () => ({ job: null })),
    token: () => SECRET,
    hash: async () => 'hashed'
  };
}
function request(body: unknown, origin = false) {
  return new Request('https://synthetic.test', {
    method: 'POST',
    headers: {
      'x-team-recovery-credential': SECRET,
      ...(origin ? { origin: 'https://web.test' } : {})
    },
    body: JSON.stringify(
      body && typeof body === 'object' && !Array.isArray(body)
        ? { protocolVersion: 2, ...body }
        : body
    )
  });
}
describe('native recovery protocol', () => {
  it('stamps a rotation with the time this server received it, never one from the body', async () => {
    // Production 2026-12-02: a rotation carried out a minute after it arrived revoked a
    // working delegation. The database can only tell if the server says when it arrived.
    const d = deps();
    vi.mocked(d.rpc).mockResolvedValueOnce({ refresh: SECRET, claim: SECRET });
    const before = Date.now();
    await handleRecovery(
      request({ action: 'rotate', rotationId: ID, receivedAt: '2000-01-01T00:00:00.000Z' }),
      d
    );
    const input = vi.mocked(d.rpc).mock.calls[0]![2];
    expect(input.receivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
    expect(Date.parse(String(input.receivedAt))).toBeGreaterThanOrEqual(before);
    expect(Date.parse(String(input.receivedAt))).toBeLessThanOrEqual(Date.now());
  });
  it('does not rotate for a computer that has already stopped waiting', async () => {
    const d = deps();
    const gone = new AbortController();
    const incoming = new Request('https://synthetic.test', {
      method: 'POST',
      headers: { 'x-team-recovery-credential': SECRET },
      body: JSON.stringify({ protocolVersion: 2, action: 'rotate', rotationId: ID }),
      signal: gone.signal
    });
    // Gone after its body was read and before the database is asked.
    d.hash = async () => {
      gone.abort();
      return 'hashed';
    };
    await expect(handleRecovery(incoming, d)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(d.rpc).not.toHaveBeenCalled();
  });
  it('cuts off oversized native requests before authorization or cloud work', async () => {
    const d = deps();
    const cancel = vi.fn();
    let sent = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (sent) controller.close();
          else {
            sent = true;
            controller.enqueue(new Uint8Array(262145));
          }
        },
        cancel
      },
      { highWaterMark: 0 }
    );
    const init: RequestInit & { duplex: 'half' } = { method: 'POST', body, duplex: 'half' };
    await expect(
      handleRecovery(new Request('https://synthetic.test', init), d)
    ).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(d.user).not.toHaveBeenCalled();
    expect(d.rpc).not.toHaveBeenCalled();
    expect(d.drive).not.toHaveBeenCalled();
  });
  it('fences automatic delegation against a browser actor change before cloud authorization', async () => {
    const d = deps();
    await expect(
      handleRecovery(
        request({
          action: 'delegate',
          teamId: ID,
          installationId: ID,
          automatic: true,
          expectedActorId: '22222222-2222-4222-8222-222222222222',
          ticketDigest: 'a'.repeat(64)
        }),
        d
      )
    ).rejects.toThrow('PERMISSION_DENIED');
    expect(d.rpc).not.toHaveBeenCalled();
    await handleRecovery(
      request({
        action: 'delegate',
        teamId: ID,
        installationId: ID,
        automatic: true,
        expectedActorId: ID,
        ticketDigest: 'a'.repeat(64)
      }),
      d
    );
    expect(d.rpc).toHaveBeenCalledWith(
      'delegate',
      expect.any(String),
      expect.objectContaining({ actorId: ID, automatic: true })
    );
  });
  it('reports the exact native pre-upload failure before returning the job to the queue', async () => {
    const d = deps();
    vi.mocked(d.rpc).mockImplementation(async action => ({
      operationState: action === 'authorize_execute' ? 'running' : 'failed'
    }));
    const failureCode = 'RESTITCH_SCREEN_FETCH_FAILED';
    expect(
      await handleRecovery(
        request({ action: 'settle', operationId: ID, jobId: ID, leaseToken: SECRET, failureCode }),
        d
      )
    ).toEqual({ settled: true, state: 'failed' });
    expect(vi.mocked(d.rpc).mock.calls.map(([action]) => action)).toEqual([
      'authorize_execute',
      'report_failure',
      'settle'
    ]);
    expect(d.drive).toHaveBeenCalledWith('complete', SECRET, {
      jobId: ID,
      leaseToken: SECRET,
      outcome: 'failed',
      errorCode: failureCode
    });
  });
  it('keeps an uncertain upload fenced even when a native failure is reported', async () => {
    const d = deps();
    vi.mocked(d.rpc).mockResolvedValue({ operationState: 'running' });
    expect(
      await handleRecovery(
        request({
          action: 'settle',
          operationId: ID,
          jobId: ID,
          leaseToken: SECRET,
          failureCode: 'RESTITCH_SCREEN_FETCH_FAILED'
        }),
        d
      )
    ).toEqual({ pending: true });
    expect(d.drive).not.toHaveBeenCalled();
  });
  it('rejects unclassified native failure reports without completing the job', async () => {
    const d = deps();
    await expect(
      handleRecovery(
        request({
          action: 'settle',
          operationId: ID,
          jobId: ID,
          leaseToken: SECRET,
          failureCode: 'DRIVE_UNAVAILABLE'
        }),
        d
      )
    ).rejects.toThrow('INVALID_INPUT');
    expect(d.drive).not.toHaveBeenCalled();
  });
  // Beta 2026-12-10: a run that failed on the computer for any reason but a picture was never
  // said to the server, and the space's background work stopped for good (20261231948000).
  it.each(['STITCH_AUDIO_MISMATCH', 'BODY_RECOVERY_VERIFICATION_FAILED', 'UNSUPPORTED_MEDIA'])(
    'closes a run that failed before its upload with %s and returns the job with that code',
    async failureCode => {
      const d = deps();
      vi.mocked(d.rpc).mockImplementation(async action => ({
        operationState: action === 'authorize_execute' ? 'running' : 'failed'
      }));
      expect(
        await handleRecovery(
          request({
            action: 'settle',
            operationId: ID,
            jobId: ID,
            leaseToken: SECRET,
            failureCode
          }),
          d
        )
      ).toEqual({ settled: true, state: 'failed' });
      expect(d.rpc).toHaveBeenCalledWith('report_failure', expect.any(String), {
        operationId: ID,
        jobId: ID,
        failureCode
      });
      expect(d.drive).toHaveBeenCalledWith('complete', SECRET, {
        jobId: ID,
        leaseToken: SECRET,
        outcome: 'failed',
        errorCode: failureCode
      });
    }
  );
  it.each([
    'STORAGE_UNAVAILABLE',
    'PROCESS_FAILED',
    'PROCESS_CANCELED',
    'STITCH_INTERRUPTED',
    'PROCESS_RESULT_UNCERTAIN',
    7
  ])('does not take %s as a verdict on a run', async failureCode => {
    const d = deps();
    await expect(
      handleRecovery(
        request({ action: 'settle', operationId: ID, jobId: ID, leaseToken: SECRET, failureCode }),
        d
      )
    ).rejects.toThrow('INVALID_INPUT');
    expect(vi.mocked(d.rpc).mock.calls.map(([action]) => action)).toEqual(['authorize_execute']);
    expect(d.drive).not.toHaveBeenCalled();
  });
  it('keeps the surroundings out of what a computer may report of a run', () => {
    for (const code of [
      ...RECOVERY_PREUPLOAD_FAILURE_CODES,
      'STITCH_INTERRUPTED',
      'PROCESS_FAILED',
      'PROCESS_CANCELED',
      'PROCESS_TIMEOUT',
      'STORAGE_UNAVAILABLE',
      'DRIVE_UNAVAILABLE',
      'RATE_LIMITED',
      'PERMISSION_DENIED'
    ])
      expect(RECOVERY_RUN_FAILURE_CODES).not.toContain(code);
    expect(new Set(RECOVERY_RUN_FAILURE_CODES).size).toBe(RECOVERY_RUN_FAILURE_CODES.length);
    // Every code of the stitcher is decided: a picture, a verdict on the run, or neither (an
    // interrupted run says nothing of the video). A new one fails here until it is placed —
    // and, placed among the verdicts, until the database takes it (20261231948000).
    const undecided = STITCH_ERROR_CODES.filter(
      code =>
        code !== 'STITCH_INTERRUPTED' &&
        !RECOVERY_PREUPLOAD_FAILURE_CODES.some(picture => picture === code) &&
        !RECOVERY_RUN_FAILURE_CODES.includes(code)
    );
    expect(undecided).toEqual([]);
    // The updater's job keeps the code as its last error, in this shape only.
    expect(RECOVERY_RUN_FAILURE_CODES.filter(code => !/^[A-Z_]{2,64}$/u.test(code))).toEqual([]);
  });
  it.each(['redeem', 'claim', 'checkpoint'])(
    'rejects an older %s producer before consuming a credential',
    async action => {
      const d = deps();
      await expect(
        handleRecovery(
          request({
            action,
            protocolVersion: undefined,
            challengeId: ID,
            requestId: ID,
            operationId: ID,
            jobId: ID
          }),
          d
        )
      ).rejects.toThrow('AGENT_UPDATE_REQUIRED');
      expect(d.rpc).not.toHaveBeenCalled();
      expect(d.drive).not.toHaveBeenCalled();
    }
  );
  it.each([1, '2', null])(
    'does not coerce an unsupported producer version %s',
    async protocolVersion => {
      const d = deps();
      await expect(
        handleRecovery(request({ action: 'claim', protocolVersion, requestId: ID }), d)
      ).rejects.toThrow('AGENT_UPDATE_REQUIRED');
      expect(d.rpc).not.toHaveBeenCalled();
    }
  );

  it('retires a desktop refresh without accepting actor or operation selection from the request', async () => {
    const d = deps();
    await handleRecovery(request({ action: 'disconnect', actorId: 'forged', operationId: ID }), d);
    expect(d.rpc).toHaveBeenCalledWith('disconnect', 'hashed', {});
    expect(d.user).not.toHaveBeenCalled();
    expect(d.drive).not.toHaveBeenCalled();
  });
  it('never consumes a retirement credential from a browser origin', async () => {
    const d = deps();
    await expect(handleRecovery(request({ action: 'disconnect' }, true), d)).rejects.toThrow();
    expect(d.rpc).not.toHaveBeenCalled();
  });

  it('acknowledges a positive execution reservation after authorization', async () => {
    const d = deps();
    vi.mocked(d.rpc).mockImplementation(async action =>
      action === 'checkpoint' ? { executionAllowed: true } : { operationState: 'running' }
    );
    expect(
      await handleRecovery(request({ action: 'checkpoint', operationId: ID, jobId: ID }), d)
    ).toEqual({ executionAllowed: true });
    expect(vi.mocked(d.rpc).mock.calls.map(([action]) => action)).toEqual([
      'authorize_execute',
      'checkpoint'
    ]);
  });
  it.each([false, undefined])(
    'refuses execution without a positive one-time checkpoint receipt: %s',
    async executionAllowed => {
      const d = deps();
      vi.mocked(d.rpc).mockResolvedValue({ executionAllowed });
      await expect(
        handleRecovery(request({ action: 'checkpoint', operationId: ID, jobId: ID }), d)
      ).rejects.toThrow('PROCESS_RESULT_UNCERTAIN');
      expect(d.drive).not.toHaveBeenCalled();
    }
  );
  it('encodes a SHA-256 digest as 32 PostgreSQL bytea bytes', async () => {
    const digest = await recoveryTokenHash(SECRET);
    expect(digest.length).toBe(66);
    expect(digest.slice(0, 2)).toBe(String.fromCharCode(92) + 'x');
    expect(Buffer.from(digest.slice(2), 'hex')).toHaveLength(32);
    expect(recoveryDigest('b'.repeat(64))).toBe(String.fromCharCode(92) + 'x' + 'b'.repeat(64));
  });
  it('rejects credential-bearing browser calls before consuming a credential', async () => {
    const d = deps();
    await expect(
      handleRecovery(request({ action: 'rotate', rotationId: ID }, true), d)
    ).rejects.toThrow();
    expect(d.rpc).not.toHaveBeenCalled();
  });
  it('derives delegation actor from authentication rather than request body', async () => {
    const d = deps();
    await handleRecovery(
      request(
        {
          action: 'delegate',
          teamId: ID,
          installationId: ID,
          ticketDigest: 'b'.repeat(64),
          actorId: 'forged'
        },
        true
      ),
      d
    );
    expect(d.rpc).toHaveBeenCalledWith('delegate', recoveryDigest('b'.repeat(64)), {
      actorId: ID,
      teamId: ID,
      installationId: ID
    });
  });
  it('refuses delegation when bearer authentication resolves no user', async () => {
    const d = deps();
    const getUser = vi.fn(async () => ({ data: { user: null }, error: null }));
    d.user = async request => (await authorizeCaller(request, { auth: { getUser } })).userId;
    const req = request({
      action: 'delegate',
      teamId: ID,
      installationId: ID,
      ticketDigest: 'b'.repeat(64)
    });
    req.headers.set('authorization', 'Bearer synthetic-service-credential-without-user');
    await expect(handleRecovery(req, d)).rejects.toThrow('AUTH_REQUIRED');
    expect(getUser).toHaveBeenCalledWith('synthetic-service-credential-without-user');
    expect(d.rpc).not.toHaveBeenCalled();
    expect(d.revoke).not.toHaveBeenCalled();
  });
  it.each([
    [undefined, 1],
    [1, 1],
    [2, 2],
    [999, 2]
  ])(
    'uses installed recovery executor version %s rather than the server version',
    async (installed, expected) => {
      const d = deps();
      vi.mocked(d.rpc).mockImplementation(async action =>
        action === 'claim' ? { teamId: ID } : {}
      );
      await handleRecovery(
        request({ action: 'claim', requestId: ID, restitchContractVersion: installed }),
        d
      );
      expect(d.drive).toHaveBeenCalledWith('claim', SECRET, {
        teamId: ID,
        restitchContractVersion: expected
      });
    }
  );
  it.each([null, 0, -1, '2', 1.5])(
    'refuses malformed executor capability %s before claim authorization',
    async installed => {
      const d = deps();
      await expect(
        handleRecovery(
          request({ action: 'claim', requestId: ID, restitchContractVersion: installed }),
          d
        )
      ).rejects.toThrow('INVALID_INPUT');
      expect(d.rpc).not.toHaveBeenCalled();
      expect(d.drive).not.toHaveBeenCalled();
    }
  );
  it('does not replay a Drive-screen claim to an executor without its capability', async () => {
    const d = deps();
    vi.mocked(d.rpc).mockResolvedValue({
      replay: { job: { options: { defaults: { sourceMode: 'drive' } } } }
    });
    await expect(handleRecovery(request({ action: 'claim', requestId: ID }), d)).rejects.toThrow(
      'AGENT_UPDATE_REQUIRED'
    );
    expect(d.drive).not.toHaveBeenCalled();
  });
  it('maps a pre-claim unsupported executor to agent setup rather than a page reload', async () => {
    const d = deps();
    vi.mocked(d.rpc).mockImplementation(async action =>
      action === 'claim' ? { teamId: ID } : { job: null, operationCredential: null }
    );
    vi.mocked(d.drive).mockRejectedValue(new TeamFunctionError('RESTITCH_CLIENT_OUTDATED'));
    await expect(
      handleRecovery(request({ action: 'claim', requestId: ID, restitchContractVersion: 1 }), d)
    ).rejects.toThrow('AGENT_UPDATE_REQUIRED');
    expect(vi.mocked(d.rpc).mock.calls.map(([action]) => action)).toEqual([
      'claim',
      'register_claim'
    ]);
  });
  it('runs the actual updater capability refusal before any job lease is taken', async () => {
    const d = deps();
    vi.mocked(d.rpc).mockImplementation(async action =>
      action === 'claim' ? { teamId: ID } : { job: null, operationCredential: null }
    );
    const updater: UpdaterRestitchDeps = {
      rpc: vi.fn(async () => ({ configured: true, sourceMode: 'drive' })),
      startProcess: vi.fn(),
      abandonOperation: vi.fn(),
      hashHex: vi.fn(),
      randomToken: vi.fn(),
      log: vi.fn()
    };
    d.drive = async (_action, _credential, body) => claimRestitchJob(updater, ID, body);
    await expect(handleRecovery(request({ action: 'claim', requestId: ID }), d)).rejects.toThrow(
      'AGENT_UPDATE_REQUIRED'
    );
    expect(updater.rpc).toHaveBeenCalledExactlyOnceWith('service_get_space_restitch_defaults', {
      p_team: ID
    });
    expect(updater.startProcess).not.toHaveBeenCalled();
    expect(updater.randomToken).not.toHaveBeenCalled();
    expect(vi.mocked(d.rpc).mock.calls.map(([action]) => action)).toEqual([
      'claim',
      'register_claim'
    ]);
  });
  it.each(['library', 'drive'])(
    'preserves compatible %s replay without claiming again',
    async mode => {
      const d = deps();
      const replay = { job: { options: { defaults: { sourceMode: mode } } } };
      vi.mocked(d.rpc).mockResolvedValue({ replay });
      expect(
        await handleRecovery(
          request({
            action: 'claim',
            requestId: ID,
            restitchContractVersion: mode === 'drive' ? 2 : 1
          }),
          d
        )
      ).toEqual(replay);
      expect(d.drive).not.toHaveBeenCalled();
    }
  );
  it('returns a durable claim replay without claiming another job', async () => {
    const d = deps();
    vi.mocked(d.rpc).mockResolvedValue({ replay: { job: null } });
    expect(await handleRecovery(request({ action: 'claim', requestId: ID }), d)).toEqual({
      job: null
    });
    expect(d.drive).not.toHaveBeenCalled();
  });
  it('does not settle an operation whose terminal result is unknown', async () => {
    const d = deps();
    vi.mocked(d.rpc).mockResolvedValue({ operationState: 'running' });
    expect(
      await handleRecovery(
        request({ action: 'settle', operationId: ID, jobId: ID, leaseToken: SECRET }),
        d
      )
    ).toEqual({ pending: true });
    expect(d.drive).not.toHaveBeenCalled();
  });
  it('does not release a successful upload before its catalog output receipt is durable', async () => {
    const d = deps();
    vi.mocked(d.rpc).mockResolvedValue({ operationState: 'succeeded', outputRecorded: false });
    expect(
      await handleRecovery(
        request({ action: 'settle', operationId: ID, jobId: ID, leaseToken: SECRET }),
        d
      )
    ).toEqual({ pending: true });
    expect(d.drive).not.toHaveBeenCalled();
  });
  it('uses the authoritative terminal receipt before completing the existing job', async () => {
    const d = deps();
    vi.mocked(d.rpc).mockResolvedValue({ operationState: 'succeeded', outputRecorded: true });
    await handleRecovery(
      request({ action: 'settle', operationId: ID, jobId: ID, leaseToken: SECRET }),
      d
    );
    expect(d.drive).toHaveBeenCalledWith('complete', SECRET, {
      jobId: ID,
      leaseToken: SECRET,
      outcome: 'finalized',
      errorCode: null
    });
    expect(d.rpc).toHaveBeenLastCalledWith('settle', 'hashed', { operationId: ID, jobId: ID });
  });
  it('rejects unknown actions and oversized input without side effects', async () => {
    const d = deps();
    await expect(handleRecovery(request({ action: 'arbitrary' }), d)).rejects.toThrow();
    await expect(
      handleRecovery(request({ action: 'probe', padding: 'x'.repeat(262145) }), d)
    ).rejects.toThrow();
    expect(d.rpc).not.toHaveBeenCalled();
  });
  // 072: a full disk or a Drive refusal closes the variant with its own code.
  it.each(['DISK_FULL', 'NEEDS_REAUTH', 'DRIVE_STORAGE_FULL'])(
    'accepts %s as a variant closure code',
    code => {
      expect(
        parseCatalogVariantRecoveryInput('variant_complete', {
          variantProtocolVersion: 1,
          nativeInstanceId: ID,
          setId: ID,
          index: 0,
          requestId: ID,
          operationId: ID,
          outcome: 'failed',
          failureCode: code
        })
      ).toMatchObject({ outcome: 'failed', failureCode: code });
    }
  );
  // 072: the desktop says why its background work stopped; an older one says nothing.
  it.each([
    [undefined, {}],
    [
      { stage: 'blocked', reason: 'retry_exhausted', code: 'DRIVE_STORAGE_FULL' },
      { localState: { stage: 'blocked', reason: 'retry_exhausted', code: 'DRIVE_STORAGE_FULL' } }
    ],
    [{ stage: 'clear', reason: 'ignored' }, { localState: { stage: 'clear' } }],
    [{ stage: 'blocked', reason: 'retry_exhausted', code: 'a token' }, {}],
    [{ stage: 'blocked', reason: 'Retry', code: 'NEEDS_REAUTH' }, {}],
    [{ stage: 'running' }, {}],
    ['blocked', {}]
  ])('passes a probe local state %j on only in its closed shape', async (state, expected) => {
    const d = deps();
    await handleRecovery(
      request({ action: 'probe', ...(state === undefined ? {} : { localState: state }) }),
      d
    );
    expect(d.rpc).toHaveBeenCalledWith('probe', 'hashed', expected);
  });
});
