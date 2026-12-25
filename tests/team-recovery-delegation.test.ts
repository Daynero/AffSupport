import { readFileSync } from 'node:fs';
import {
  handleRecovery,
  type RecoveryHandlerDeps
} from '../supabase/functions/team-recovery/handler';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import { beforeAll, afterAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';
import {
  RECOVERY_PREUPLOAD_FAILURE_CODES,
  RECOVERY_RUN_FAILURE_CODES
} from '@video-compressor/shared';
const OWNER = '34000000-0000-4000-8000-000000000001';
const ADMIN = '34000000-0000-4000-8000-000000000002';
const INSTALL = '34000000-0000-4000-8000-000000000003';
const ROTATION = '34000000-0000-4000-8000-000000000004';
const REQUEST = '34000000-0000-4000-8000-000000000005';
const H = (n: number) => '\\x' + n.toString(16).padStart(2, '0').repeat(32);
let db: TeamTestDb;
let team: string;
let tariff: string;
async function call(action: string, hash: string | null, input: object = {}) {
  return (
    await db.root<{ r: Record<string, unknown> }>(
      'select public.service_team_recovery($1,$2::text::bytea,$3::jsonb) as r',
      [action, hash, JSON.stringify({ protocolVersion: 2, ...input })]
    )
  )[0]!.r;
}
async function enroll() {
  await db.root('delete from private.team_recovery_delegations');
  await db.root('delete from private.team_recovery_enrollments');
  const challenge = await call('delegate', H(1), {
    actorId: OWNER,
    teamId: team,
    installationId: INSTALL
  });
  await call('redeem', H(1), {
    challengeId: challenge.challengeId,
    refresh: 'a'.repeat(43),
    refreshHash: H(2)
  });
  return challenge;
}
async function rotate() {
  return call('rotate', H(2), {
    rotationId: ROTATION,
    refresh: 'b'.repeat(43),
    refreshHash: H(3),
    claim: 'c'.repeat(43),
    claimHash: H(4)
  });
}
async function expireReplay() {
  await db.root(
    "update private.team_recovery_delegations set rotation_replay_until=clock_timestamp()-interval '1 microsecond'"
  );
}
/** The same rotation sent again after its reply was lost; the server mints fresh handles. */
async function retryRotation(n: number) {
  return call('rotate', H(2), {
    rotationId: ROTATION,
    refresh: 'f'.repeat(43),
    refreshHash: H(n),
    claim: 'g'.repeat(43),
    claimHash: H(n + 1)
  });
}
async function family() {
  return db.root(
    "select '\\x'||encode(previous_hash,'hex') previous,'\\x'||encode(refresh_hash,'hex') current,revoked_at is not null revoked from private.team_recovery_delegations"
  );
}
async function executionFixture() {
  await enroll();
  await rotate();
  await call('claim', H(4), { requestId: REQUEST });
  const operation = (
    await db.root<{ id: string }>(
      "insert into public.team_operations(team_id,actor_id,kind,state,idempotency_key,request_nonce) values($1,$2,'process','pending',gen_random_uuid()::text,gen_random_uuid()::text) returning id",
      [team, OWNER]
    )
  )[0]!.id;
  await call('register_claim', H(4), {
    requestId: REQUEST,
    response: {
      job: { operationId: operation, jobId: REQUEST },
      operationCredential: 'x'.repeat(43)
    },
    operationHash: H(7)
  });
  return operation;
}
async function beginExecution(operation: string, hash = H(7), job = REQUEST) {
  return (
    await db.root<{ r: { executionAllowed: boolean } }>(
      'select public.service_begin_team_recovery_execution($1::text::bytea,$2::jsonb) r',
      [hash, JSON.stringify({ operationId: operation, jobId: job })]
    )
  )[0]!.r;
}
beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'owner@recovery.test' });
  await createUser(db, { id: ADMIN, email: 'admin@recovery.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [ADMIN]);
  tariff = (
    await db.asUser<{ id: string }>(
      ADMIN,
      "select public.admin_grant_space_tariff_once(gen_random_uuid(),jsonb_build_object('email',('owner@recovery.test')::text,'plan',('lead')::text,'endsOn',(private.kyiv_today()+30)::date,'extraSeats',(0)::integer))->>'id' id"
    )
  )[0]!.id;
  team = (
    await db.asUser<{ id: string }>(
      OWNER,
      "select id from public.create_team('Synthetic recovery')"
    )
  )[0]!.id;
}, 60_000);
afterAll(async () => db?.close());
beforeEach(async () => {
  await db.root('delete from private.team_recovery_rate_buckets');
});
describe('scoped background delegation', () => {
  it('recovers an unacknowledged native crash after receipt cleanup only with the same durable ticket', async () => {
    await db.root('delete from private.team_recovery_delegations');
    const input = { actorId: OWNER, teamId: team, installationId: INSTALL, automatic: true };
    const first = await call('delegate', H(61), input);
    const redeemed = await call('redeem', H(61), {
      challengeId: first.challengeId,
      refresh: 'x'.repeat(43),
      refreshHash: H(62)
    });
    await db.root('delete from private.team_recovery_enrollments where id=$1', [first.challengeId]);
    await expect(call('delegate', H(63), input)).rejects.toThrow(/AUTH_REQUIRED/u);
    const restored = await call('delegate', H(61), input);
    expect(restored.challengeId).not.toBe(first.challengeId);
    const retired = async () =>
      db.root(
        'select revoked_at is not null retired from private.team_recovery_delegations where id=$1',
        [redeemed.delegationId]
      );
    expect(await retired()).toEqual([{ retired: false }]);
    await call('redeem', H(61), {
      challengeId: restored.challengeId,
      refresh: 'y'.repeat(43),
      refreshHash: H(64)
    });
    expect(await retired()).toEqual([{ retired: true }]);
    expect(
      await db.root(
        'select count(*)::integer count from private.team_recovery_delegations where revoked_at is null'
      )
    ).toEqual([{ count: 1 }]);
  });

  it('does not renew a wrong-actor or missing delegation; a withdrawn one is set up afresh', async () => {
    await db.root('delete from private.team_recovery_delegations');
    const input = { actorId: OWNER, teamId: team, installationId: INSTALL, automatic: true };
    const first = await call('delegate', H(65), input);
    const redeemed = await call('redeem', H(65), {
      challengeId: first.challengeId,
      refresh: 'x'.repeat(43),
      refreshHash: H(66)
    });
    const renewal = { ...input, renewalDelegationId: redeemed.delegationId };
    await expect(
      call('delegate', H(67), { ...input, renewalDelegationId: ROTATION })
    ).rejects.toThrow(/PERMISSION_DENIED/u);
    await db.root(
      "update private.team_recovery_delegations set expires_at=clock_timestamp()-interval '1 second',revoked_at=clock_timestamp() where id=$1",
      [redeemed.delegationId]
    );
    // Production 2026-11-27: a refused handle's delegation withdrawn by a sign-out used to be
    // refused for good; nothing live stands in the way, so it is a fresh setup.
    expect((await call('delegate', H(68), renewal)).challengeId).toBeTruthy();
    await db.root('delete from private.team_recovery_enrollments');
    await db.root('update private.team_recovery_delegations set revoked_at=null where id=$1', [
      redeemed.delegationId
    ]);
    await expect(call('delegate', H(67), { ...renewal, actorId: ADMIN })).rejects.toThrow(
      /PERMISSION_DENIED/u
    );
    const renewed = await call('delegate', H(67), renewal);
    expect(renewed.challengeId).toBeTruthy();
  });
  // Production 2026-11-24: a desktop that could no longer read its stored handle sat
  // «Soty не бере це завдання» for good, because automatic setup refused to replace the live
  // delegation it had lost. Only the delegation the desktop names may be replaced while live.
  // Production 2026-11-24: a person with two live delegations (the working one and one left by an
  // earlier setup of the same computer) saw «Чекає на комп'ютерний агент» on every catalog round,
  // because a round went to background work only when there was exactly one.
  it('hands catalog work to the live delegation that worked most recently', async () => {
    await db.root('delete from private.team_recovery_delegations');
    await db.root('delete from private.team_recovery_enrollments');
    const OTHER = '34000000-0000-4000-8000-000000000013';
    const live = async (installation: string, hash: number) => {
      const challenge = await call('delegate', H(hash), {
        actorId: OWNER,
        teamId: team,
        installationId: installation
      });
      return call('redeem', H(hash), {
        challengeId: challenge.challengeId,
        refresh: 'q'.repeat(43),
        refreshHash: H(hash + 1)
      });
    };
    const first = await live(INSTALL, 81);
    await live(OTHER, 83);
    const executor = async () =>
      (
        await db.root<{ e: string | null }>('select private.recovery_executor_for($1,$2) e', [
          team,
          OWNER
        ])
      )[0]!.e;
    expect(await executor()).toBe(OTHER);
    await db.root(
      "update private.team_recovery_delegations set last_claim_at=clock_timestamp()+interval '1 second' where id=$1",
      [first.delegationId]
    );
    expect(await executor()).toBe(INSTALL);
    const bodies = await db.root<{ adopt: string; context: string }>(
      `select pg_get_functiondef('public.service_adopt_catalog_variant_round(uuid,uuid,uuid,uuid,uuid)'::regprocedure) adopt,
        pg_get_functiondef('public.service_initial_catalog_video_context_before_foreground(uuid,uuid,uuid,uuid,boolean)'::regprocedure) context`
    );
    expect(bodies[0]!.adopt).toContain('host:=private.recovery_executor_for(p_team,p_actor)');
    expect(bodies[0]!.context).toContain('executor:=private.recovery_executor_for(p_team,p_actor)');
    expect(bodies[0]!.context).not.toContain('count(*)=1');
  });
  it('renews the live delegation a desktop declared lost, and no other live one', async () => {
    await db.root('delete from private.team_recovery_delegations');
    await db.root('delete from private.team_recovery_enrollments');
    const input = { actorId: OWNER, teamId: team, installationId: INSTALL, automatic: true };
    const first = await call('delegate', H(71), input);
    const lost = await call('redeem', H(71), {
      challengeId: first.challengeId,
      refresh: 'x'.repeat(43),
      refreshHash: H(72)
    });
    await expect(call('delegate', H(73), input)).rejects.toThrow(/AUTH_REQUIRED/u);
    const renewed = await call('delegate', H(73), {
      ...input,
      renewalDelegationId: lost.delegationId
    });
    expect(renewed.challengeId).toBeTruthy();
    const fresh = await call('redeem', H(73), {
      challengeId: renewed.challengeId,
      refresh: 'y'.repeat(43),
      refreshHash: H(74)
    });
    expect(
      await db.root(
        'select id, revoked_at is null live from private.team_recovery_delegations order by created_at'
      )
    ).toEqual([
      { id: lost.delegationId, live: false },
      { id: fresh.delegationId, live: true }
    ]);
    // The replaced delegation cannot be named again to displace the new live one.
    await expect(
      call('delegate', H(75), { ...input, renewalDelegationId: lost.delegationId })
    ).rejects.toThrow(/AUTH_REQUIRED/u);
  });
  it('replaces a live delegation nothing has used for fifteen minutes, not a working one', async () => {
    await db.root('delete from private.team_recovery_delegations');
    await db.root('delete from private.team_recovery_enrollments');
    const input = { actorId: OWNER, teamId: team, installationId: INSTALL, automatic: true };
    const first = await call('delegate', H(81), input);
    const stranded = await call('redeem', H(81), {
      challengeId: first.challengeId,
      refresh: 'x'.repeat(43),
      refreshHash: H(82)
    });
    // Production 2026-12-02: rotated on the server, reply lost; the desktop's handle matches
    // nothing and a 1.7.2 desktop asks for setup without naming the delegation.
    const age = async (column: string, minutes: number) =>
      db.root(
        `update private.team_recovery_delegations set ${column}=clock_timestamp()-make_interval(mins=>$2) where id=$1`,
        [stranded.delegationId, minutes]
      );
    await age('created_at', 60 * 24);
    await age('last_rotation_at', 14);
    await age('last_claim_at', 15);
    // Rotated fourteen minutes ago: something may still hold it.
    await expect(call('delegate', H(83), input)).rejects.toThrow(/AUTH_REQUIRED/u);
    await age('last_rotation_at', 16);
    await age('last_probe_at', 1);
    // A probe a minute ago is use too.
    await expect(call('delegate', H(83), input)).rejects.toThrow(/AUTH_REQUIRED/u);
    await age('last_probe_at', 30);
    const renewed = await call('delegate', H(83), input);
    expect(renewed.challengeId).toBeTruthy();
    const fresh = await call('redeem', H(83), {
      challengeId: renewed.challengeId,
      refresh: 'y'.repeat(43),
      refreshHash: H(84)
    });
    expect(
      await db.root(
        'select id, revoked_at is null live from private.team_recovery_delegations order by created_at'
      )
    ).toEqual([
      { id: stranded.delegationId, live: false },
      { id: fresh.delegationId, live: true }
    ]);
    // The fresh delegation was just created: another tab's setup is still refused.
    await expect(call('delegate', H(85), input)).rejects.toThrow(/AUTH_REQUIRED/u);
  });
  it('applies the silent-delegation patch once: a second run changes nothing', async () => {
    const definition = async () =>
      (
        await db.root<{ d: string }>(
          "select pg_get_functiondef('public.service_team_recovery(text,bytea,jsonb)'::regprocedure) d"
        )
      )[0]!.d;
    const before = await definition();
    expect(before.split('silent_delegation').length - 1).toBe(1);
    await db.db.exec(
      readFileSync(
        new URL(
          '../supabase/migrations/20261226870000_recovery_silent_delegation_renewal.sql',
          import.meta.url
        ),
        'utf8'
      )
    );
    expect(await definition()).toBe(before);
  });
  it('replays one setup ticket and its exact Vault redemption without revoking live work', async () => {
    await db.root('delete from private.team_recovery_delegations');
    const input = { actorId: OWNER, teamId: team, installationId: INSTALL, automatic: true };
    const challenge = await call('delegate', H(51), input);
    expect(await call('delegate', H(51), input)).toEqual(challenge);
    const redeemed = await call('redeem', H(51), {
      challengeId: challenge.challengeId,
      refresh: 'z'.repeat(43),
      refreshHash: H(52)
    });
    expect(await call('delegate', H(51), input)).toEqual(challenge);
    expect(
      await call('redeem', H(51), {
        challengeId: challenge.challengeId,
        refresh: 'x'.repeat(43),
        refreshHash: H(53)
      })
    ).toEqual(redeemed);
    await expect(call('delegate', H(54), input)).rejects.toThrow(/AUTH_REQUIRED/u);
    expect(
      await db.root(
        'select count(*)::integer count from private.team_recovery_delegations where revoked_at is null'
      )
    ).toEqual([{ count: 1 }]);
    const receipts = await db.root<{ response_secret_id: string }>(
      'select response_secret_id from private.team_recovery_enrollments where id=$1',
      [challenge.challengeId]
    );
    expect(receipts[0].response_secret_id).toBeTruthy();
    await db.root('delete from private.team_recovery_enrollments where id=$1', [
      challenge.challengeId
    ]);
    expect(
      await db.root('select id from vault.secrets where id=$1', [receipts[0].response_secret_id])
    ).toEqual([]);
  });
  it('never replays a redeemed setup after expiry, a wrong ticket or security revocation', async () => {
    await db.root('delete from private.team_recovery_delegations');
    const input = { actorId: OWNER, teamId: team, installationId: INSTALL, automatic: true };
    const challenge = await call('delegate', H(55), input);
    const redeem = {
      challengeId: challenge.challengeId,
      refresh: 'z'.repeat(43),
      refreshHash: H(56)
    };
    await call('redeem', H(55), redeem);
    await expect(call('redeem', H(57), redeem)).rejects.toThrow(/AUTH_REQUIRED/u);
    await db.root(
      "update private.team_recovery_enrollments set expires_at=clock_timestamp()-interval '1 second' where id=$1",
      [challenge.challengeId]
    );
    await expect(call('redeem', H(55), redeem)).rejects.toThrow(/AUTH_REQUIRED/u);
    await db.root(
      "update private.team_recovery_enrollments set expires_at=clock_timestamp()+interval '1 minute' where id=$1",
      [challenge.challengeId]
    );
    await db.root(
      'update private.team_recovery_delegations set revoked_at=clock_timestamp() where installation_id=$1',
      [INSTALL]
    );
    await expect(call('redeem', H(55), redeem)).rejects.toThrow(/AUTH_REQUIRED/u);
    await expect(call('delegate', H(55), input)).rejects.toThrow(/AUTH_REQUIRED/u);
  });
  // 20270212220000: the new permission first, then the old one is withdrawn.
  describe('new before old', () => {
    const input = { actorId: OWNER, teamId: team, installationId: INSTALL, automatic: true };
    const live = async () =>
      (
        await db.root<{ id: string }>(
          'select id from private.team_recovery_delegations where revoked_at is null'
        )
      ).map(row => row.id);
    const redeem = (hash: number, challengeId: unknown, refresh: number) =>
      call('redeem', H(hash), { challengeId, refresh: 'n'.repeat(43), refreshHash: H(refresh) });
    /** A live delegation in use a minute ago, the state an early renewal starts from. */
    async function working() {
      input.teamId = team;
      await db.root('delete from private.team_recovery_delegations');
      await db.root('delete from private.team_recovery_enrollments');
      const first = await call('delegate', H(91), input);
      const old = await redeem(91, first.challengeId, 92);
      await db.root('update private.team_recovery_delegations set last_probe_at=clock_timestamp()');
      return { first, old, renewal: { ...input, renewalDelegationId: old.delegationId } };
    }

    it('keeps the old one through a cut after delegate, and withdraws it with the redeem', async () => {
      const { first, old, renewal } = await working();
      const challenge = await call('delegate', H(93), renewal);
      expect(await live()).toEqual([old.delegationId]);
      expect(await call('delegate', H(93), renewal)).toEqual(challenge);
      // The old setup's lost reply is still answered while its delegation lives.
      expect((await redeem(91, first.challengeId, 99)).delegationId).toBe(old.delegationId);
      const fresh = await redeem(93, challenge.challengeId, 94);
      expect(await live()).toEqual([fresh.delegationId]);
      expect(await redeem(93, challenge.challengeId, 95)).toEqual(fresh);
      expect(await call('delegate', H(93), renewal)).toEqual(challenge);
      await expect(redeem(91, first.challengeId, 99)).rejects.toThrow(/AUTH_REQUIRED/u);
    });

    it('a redeem that fails leaves the old one live', async () => {
      const { old, renewal } = await working();
      const challenge = await call('delegate', H(93), renewal);
      // A refresh hash already taken: the insert fails after the withdrawal.
      await expect(redeem(93, challenge.challengeId, 92)).rejects.toThrow();
      expect(await live()).toEqual([old.delegationId]);
    });

    it.each(['signed out', 'revoked by hand'])(
      'a ticket is worth nothing once the computer is %s before the redeem',
      async how => {
        const { renewal } = await working();
        const challenge = await call('delegate', H(93), renewal);
        if (how === 'signed out')
          await db.asUser(OWNER, 'select public.retire_team_recovery_installation($1)', [INSTALL]);
        else await db.asUser(OWNER, 'select public.revoke_team_recovery($1,$2)', [team, INSTALL]);
        await expect(redeem(93, challenge.challengeId, 94)).rejects.toThrow(/AUTH_REQUIRED/u);
        expect(await live()).toEqual([]);
      }
    );
  });

  describe('actor-bound retirement', () => {
    it.each(['redeem', 'claim', 'checkpoint'])(
      'fences an older Edge RPC %s without relying on its handler',
      async action => {
        await expect(call(action, H(99), { protocolVersion: undefined })).rejects.toThrow(
          /AGENT_UPDATE_REQUIRED/u
        );
      }
    );

    beforeEach(async () => {
      await db.root('delete from private.team_recovery_rate_buckets where installation_id=$1', [
        INSTALL
      ]);
    });
    afterEach(async () => {
      await db.root('delete from private.team_recovery_rate_buckets where installation_id=$1', [
        INSTALL
      ]);
    });
    it('retires an authenticated actor only on the selected installation, including its unfinished bound work', async () => {
      const operation = await executionFixture();
      const otherInstallation = '34000000-0000-4000-8000-000000000099';
      await db.root(
        `insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash)
        values($1,$2,$3,$4::text::bytea),($1,$5,$6,$7::text::bytea)`,
        [team, OWNER, otherInstallation, H(80), ADMIN, INSTALL, H(81)]
      );
      await db.root(
        `insert into private.team_recovery_enrollments(team_id,actor_id,installation_id,ticket_hash)
        values($1,$2,$3,$4::text::bytea),($1,$5,$3,$6::text::bytea)`,
        [team, OWNER, INSTALL, H(82), ADMIN, H(83)]
      );
      const result = await db.asUser<{ retired: number }>(
        OWNER,
        'select public.retire_team_recovery_installation($1) retired',
        [INSTALL]
      );
      expect(result[0]!.retired).toBe(1);
      const rows = await db.root<{ actor_id: string; installation_id: string; revoked: boolean }>(
        'select actor_id,installation_id,revoked_at is not null revoked from private.team_recovery_delegations'
      );
      expect(
        rows.find(row => row.actor_id === OWNER && row.installation_id === INSTALL)?.revoked
      ).toBe(true);
      expect(
        rows
          .filter(row => row.actor_id !== OWNER || row.installation_id !== INSTALL)
          .every(row => !row.revoked)
      ).toBe(true);
      expect(
        (
          await db.root<{ state: string }>('select state from public.team_operations where id=$1', [
            operation
          ])
        )[0]!.state
      ).toBe('canceled');
      const enrollments = await db.root<{ actor_id: string }>(
        'select actor_id from private.team_recovery_enrollments where consumed_at is null'
      );
      expect(enrollments.some(row => row.actor_id === OWNER)).toBe(false);
      expect(enrollments.some(row => row.actor_id === ADMIN)).toBe(true);
      await expect(
        call('authorize_execute', H(7), { operationId: operation, jobId: REQUEST })
      ).rejects.toThrow(/AUTH_REQUIRED/u);
      const before = await db.root(
        'select id,version,revoked_at from private.team_recovery_delegations order by id'
      );
      await db.asUser(OWNER, 'select public.retire_team_recovery_installation($1)', [INSTALL]);
      expect(
        await db.root(
          'select id,version,revoked_at from private.team_recovery_delegations order by id'
        )
      ).toEqual(before);
    });

    it('preserves a completed process when the installation is retired', async () => {
      const operation = await executionFixture();
      await db.root("update public.team_operations set state='running' where id=$1", [operation]);
      await db.root(
        "update public.team_operations set state='succeeded',finished_at=clock_timestamp() where id=$1",
        [operation]
      );
      await db.asUser(OWNER, 'select public.retire_team_recovery_installation($1)', [INSTALL]);
      expect(
        (
          await db.root<{ state: string }>('select state from public.team_operations where id=$1', [
            operation
          ])
        )[0]!.state
      ).toBe('succeeded');
    });

    it('does not let another authenticated actor retire the installation owner', async () => {
      await enroll();
      expect(
        (
          await db.asUser<{ retired: number }>(
            ADMIN,
            'select public.retire_team_recovery_installation($1) retired',
            [INSTALL]
          )
        )[0]!.retired
      ).toBe(0);
      expect(
        (
          await db.root<{ n: number }>(
            'select count(*)::int n from private.team_recovery_delegations where revoked_at is null'
          )
        )[0]!.n
      ).toBe(1);
    });

    it('keeps the installation retirement helper private and denies anonymous cleanup', async () => {
      const acl = await db.root<{
        anon_allowed: boolean;
        user_allowed: boolean;
        helper_allowed: boolean;
      }>(`select
        has_function_privilege('anon','public.retire_team_recovery_installation(uuid)','EXECUTE') anon_allowed,
        has_function_privilege('authenticated','public.retire_team_recovery_installation(uuid)','EXECUTE') user_allowed,
        has_function_privilege('authenticated','private.retire_team_recovery_delegation(uuid)','EXECUTE') helper_allowed`);
      expect(acl[0]).toEqual({ anon_allowed: false, user_allowed: true, helper_allowed: false });
      await expect(
        db.asUser(OWNER, 'select public.retire_team_recovery_installation(null)')
      ).rejects.toThrow(/INVALID_INPUT/u);
    });

    it('returns the authoritative actor on desktop redeem instead of a supplied actor hint', async () => {
      await db.root('delete from private.team_recovery_delegations');
      await db.root('delete from private.team_recovery_enrollments');
      const challenge = await call('delegate', H(1), {
        actorId: OWNER,
        teamId: team,
        installationId: INSTALL
      });
      const receipt = await call('redeem', H(1), {
        challengeId: challenge.challengeId,
        refresh: 'a'.repeat(43),
        refreshHash: H(2),
        actorId: ADMIN
      });
      expect(receipt.actorId).toBe(OWNER);
    });
    it('retires only the refresh-bound delegation and its unfinished operations', async () => {
      const operation = await executionFixture();
      const unrelated = (
        await db.root<{ id: string }>(
          "insert into public.team_operations(team_id,actor_id,kind,state,idempotency_key,request_nonce) values($1,$2,'process','pending',gen_random_uuid()::text,gen_random_uuid()::text) returning id",
          [team, OWNER]
        )
      )[0]!.id;
      expect(await call('disconnect', H(3), { operationId: unrelated, actorId: ADMIN })).toEqual({
        revoked: true
      });
      const rows = await db.root<{ id: string; state: string }>(
        'select id,state from public.team_operations where id=any($1::uuid[])',
        [[operation, unrelated]]
      );
      expect(rows.find(row => row.id === operation)?.state).toBe('canceled');
      expect(rows.find(row => row.id === unrelated)?.state).toBe('pending');
      await expect(
        call('authorize_execute', H(7), { operationId: operation, jobId: REQUEST })
      ).rejects.toThrow(/AUTH_REQUIRED/u);
    });
    it('accepts the previous refresh only for idempotent retirement after a lost rotation response', async () => {
      await executionFixture();
      expect(await call('disconnect', H(2), {})).toEqual({ revoked: true });
      const before = await db.root(
        'select version,revoked_at from private.team_recovery_delegations'
      );
      expect(await call('disconnect', H(2), {})).toEqual({ revoked: true });
      expect(
        await db.root('select version,revoked_at from private.team_recovery_delegations')
      ).toEqual(before);
      await expect(call('authorize_claim', H(4), {})).rejects.toThrow(/AUTH_REQUIRED/u);
    });
    it('cannot retire any delegation with an unknown refresh hash', async () => {
      await enroll();
      await expect(call('disconnect', H(99), {})).rejects.toThrow(/AUTH_REQUIRED/u);
      expect(
        (
          await db.root<{ n: number }>(
            'select count(*)::int n from private.team_recovery_delegations where revoked_at is null'
          )
        )[0]!.n
      ).toBe(1);
    });
  });

  it.each([
    'RESTITCH_SCREEN_FETCH_FAILED',
    'RESTITCH_SCREEN_UNAVAILABLE',
    'RESTITCH_SCREEN_UNSUPPORTED'
  ])('settles %s only before upload and preserves the execution fence', async failureCode => {
    const operation = await executionFixture();
    await beginExecution(operation);
    await db.root(
      "update public.team_operations set state='running',stage='awaiting_agent' where id=$1",
      [operation]
    );
    const input = {
      operationId: operation,
      jobId: REQUEST,
      failureCode
    };
    expect(await call('report_failure', H(7), input)).toMatchObject({ operationState: 'failed' });
    expect(await call('report_failure', H(7), input)).toMatchObject({ operationState: 'failed' });
    expect((await beginExecution(operation)).executionAllowed).toBe(false);
    expect(
      (
        await db.root<{ code: string }>(
          'select error_code code from public.team_operations where id=$1',
          [operation]
        )
      )[0].code
    ).toBe(input.failureCode);
  });
  it('refuses unclassified reports, wrong credentials and reports without an execution reservation', async () => {
    const operation = await executionFixture();
    await db.root("update public.team_operations set stage='awaiting_agent' where id=$1", [
      operation
    ]);
    const input = {
      operationId: operation,
      jobId: REQUEST,
      failureCode: 'RESTITCH_SCREEN_FETCH_FAILED'
    };
    await expect(call('report_failure', H(4), input)).rejects.toThrow('AUTH_REQUIRED');
    await expect(call('report_failure', H(7), { ...input, jobId: ROTATION })).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    await expect(
      call('report_failure', H(7), { ...input, failureCode: 'DRIVE_UNAVAILABLE' })
    ).rejects.toThrow('INVALID_INPUT');
    expect(await call('report_failure', H(7), input)).toMatchObject({ operationState: 'pending' });
  });
  // Beta 2026-12-10 (20261231948000): the failures of the run itself close it too.
  it.each([
    ['UNSUPPORTED_MEDIA', 'UNSUPPORTED_MEDIA'],
    ['DISK_FULL', 'DISK_FULL'],
    // Outside the operations' vocabulary (public.team_error_codes): closed as PROCESS_FAILED.
    ['STITCH_AUDIO_MISMATCH', 'PROCESS_FAILED'],
    ['BODY_RECOVERY_VERIFICATION_FAILED', 'PROCESS_FAILED']
  ])('closes a run that failed before its upload with %s as %s', async (failureCode, stored) => {
    const operation = await executionFixture();
    await beginExecution(operation);
    await db.root(
      "update public.team_operations set state='running',stage='awaiting_agent' where id=$1",
      [operation]
    );
    const input = { operationId: operation, jobId: REQUEST, failureCode };
    expect(await call('report_failure', H(7), input)).toMatchObject({ operationState: 'failed' });
    expect(await call('report_failure', H(7), input)).toMatchObject({ operationState: 'failed' });
    expect((await beginExecution(operation)).executionAllowed).toBe(false);
    expect(
      await db.root(
        'select state,stage,error_code code,retryable from public.team_operations where id=$1',
        [operation]
      )
    ).toEqual([{ state: 'failed', stage: 'failed', code: stored, retryable: true }]);
  });
  it('does not close a run whose upload began, whatever the computer says of it', async () => {
    const operation = await executionFixture();
    await beginExecution(operation);
    await db.root(
      "update public.team_operations set state='running',stage='uploading' where id=$1",
      [operation]
    );
    expect(
      await call('report_failure', H(7), {
        operationId: operation,
        jobId: REQUEST,
        failureCode: 'STITCH_AUDIO_MISMATCH'
      })
    ).toMatchObject({ operationState: 'running' });
  });
  it('takes exactly the failures a computer may report of a run, and no other', async () => {
    const operation = await executionFixture();
    const answer = async (failureCode: string) => {
      await db.root('delete from private.team_recovery_rate_buckets');
      return call('report_failure', H(7), {
        operationId: operation,
        jobId: REQUEST,
        failureCode
      }).then(
        () => 'taken',
        (error: unknown) => (String(error).includes('INVALID_INPUT') ? 'refused' : String(error))
      );
    };
    const reportable = [...RECOVERY_PREUPLOAD_FAILURE_CODES, ...RECOVERY_RUN_FAILURE_CODES];
    for (const code of reportable) expect([code, await answer(code)]).toEqual([code, 'taken']);
    for (const code of [
      'STORAGE_UNAVAILABLE',
      'DRIVE_UNAVAILABLE',
      'RATE_LIMITED',
      'PROCESS_FAILED',
      'PROCESS_CANCELED',
      'PROCESS_RESULT_UNCERTAIN',
      'STITCH_INTERRUPTED',
      'AUTH_REQUIRED'
    ])
      expect([code, await answer(code)]).toEqual([code, 'refused']);
    // And the database's list holds nothing the shared one does not: the two are one list.
    const migration = readFileSync(
      new URL(
        '../supabase/migrations/20261231948000_recovery_run_failure_report.sql',
        import.meta.url
      ),
      'utf8'
    );
    const list = migration.slice(migration.indexOf('$repl$'), migration.lastIndexOf('$repl$'));
    const written = [
      ...list.slice(list.indexOf('code not in ('), list.indexOf(') then')).matchAll(/'([A-Z_]+)'/gu)
    ].map(match => match[1]!);
    expect([...written].sort()).toEqual([...reportable].sort());
    expect(new Set(written).size).toBe(written.length);
    // Applied a second time, the migration leaves the function as it was.
    const definition = async () =>
      (
        await db.root<{ d: string }>(
          "select md5(pg_get_functiondef('private.service_team_recovery_before_automatic(text,bytea,jsonb)'::regprocedure)) d"
        )
      )[0]!.d;
    const before = await definition();
    await db.db.exec(migration);
    expect(await definition()).toBe(before);
  });
  it('preserves provider results and terminal success instead of accepting a stale screen report', async () => {
    const operation = await executionFixture();
    await beginExecution(operation);
    await db.root(
      "update public.team_operations set state='running',stage='awaiting_agent' where id=$1",
      [operation]
    );
    await db.root(
      "insert into private.team_operation_intents(operation_id,team_id,expected_name,mime_type,expected_size,tool_id,tool_contract_version,provider_result_id) values($1,$2,'out.mp4','video/mp4',16,'restitch',1,'provider-result')",
      [operation, team]
    );
    const input = {
      operationId: operation,
      jobId: REQUEST,
      failureCode: 'RESTITCH_SCREEN_FETCH_FAILED'
    };
    expect(await call('report_failure', H(7), input)).toMatchObject({ operationState: 'running' });
    await db.root(
      "update public.team_operations set state='succeeded',finished_at=clock_timestamp() where id=$1",
      [operation]
    );
    expect(await call('report_failure', H(7), input)).toMatchObject({
      operationState: 'succeeded'
    });
  });
  it.each(['uploading', 'reconcile_required'])(
    'does not accept a screen failure after %s',
    async stage => {
      const operation = await executionFixture();
      await beginExecution(operation);
      await db.root("update public.team_operations set state='running',stage=$2 where id=$1", [
        operation,
        stage
      ]);
      expect(
        await call('report_failure', H(7), {
          operationId: operation,
          jobId: REQUEST,
          failureCode: 'RESTITCH_SCREEN_FETCH_FAILED'
        })
      ).toMatchObject({ operationState: 'running' });
    }
  );
  it('allows only one execution checkpoint for an operation even after the reply is lost', async () => {
    const operation = await executionFixture();
    const begin = async () =>
      (
        await db.root<{ r: { executionAllowed: boolean } }>(
          'select public.service_begin_team_recovery_execution($1::text::bytea,$2::jsonb) r',
          [H(7), JSON.stringify({ operationId: operation, jobId: REQUEST })]
        )
      )[0]!.r;
    expect((await begin()).executionAllowed).toBe(true);
    expect((await begin()).executionAllowed).toBe(false);
    expect((await begin()).executionAllowed).toBe(false);
    await expect(
      call('checkpoint', H(7), { operationId: operation, jobId: REQUEST })
    ).rejects.toThrow(/PROCESS_RESULT_UNCERTAIN/);
    expect(
      (
        await db.root<{ n: number }>(
          'select count(*)::int n from private.team_recovery_execution_fences where operation_id=$1',
          [operation]
        )
      )[0]!.n
    ).toBe(1);
  });
  it.each(['succeeded', 'canceled', 'failed'])(
    'does not authorize a terminal %s operation',
    async state => {
      const operation = await executionFixture();
      await db.root("update public.team_operations set state='running' where id=$1", [operation]);
      await db.root(
        'update public.team_operations set state=$2,finished_at=clock_timestamp() where id=$1',
        [operation, state]
      );
      expect((await beginExecution(operation)).executionAllowed).toBe(false);
    }
  );
  it.each(['audience', 'job', 'expired', 'revoked'])(
    'keeps the %s boundary before reservation',
    async kind => {
      const operation = await executionFixture();
      if (kind === 'expired')
        await db.root(
          "update private.team_recovery_credentials set expires_at=clock_timestamp()-interval '1 second'"
        );
      if (kind === 'revoked')
        await db.root('update private.team_recovery_delegations set revoked_at=clock_timestamp()');
      await expect(
        beginExecution(
          operation,
          kind === 'audience' ? H(4) : H(7),
          kind === 'job' ? ROTATION : REQUEST
        )
      ).rejects.toThrow(/AUTH_REQUIRED|PERMISSION_DENIED/);
      expect(
        (
          await db.root<{ n: number }>(
            'select count(*)::int n from private.team_recovery_execution_fences where operation_id=$1',
            [operation]
          )
        )[0]!.n
      ).toBe(0);
    }
  );
  it('retains the operation fence after execution credentials are reissued', async () => {
    const operation = await executionFixture();
    expect((await beginExecution(operation)).executionAllowed).toBe(true);
    await db.root(
      'insert into private.team_recovery_credentials(hash,delegation_id,version,audience,expires_at,operation_id,job_id,epoch) select $1::text::bytea,delegation_id,version,audience,expires_at,operation_id,job_id,epoch from private.team_recovery_credentials where hash=$2::text::bytea',
      [H(8), H(7)]
    );
    expect((await beginExecution(operation, H(8))).executionAllowed).toBe(false);
    const p = (
      await db.root<{ anon: boolean; authenticated: boolean; core: boolean }>(
        "select has_function_privilege('anon','public.service_begin_team_recovery_execution(bytea,jsonb)','execute') anon,has_function_privilege('authenticated','public.service_begin_team_recovery_execution(bytea,jsonb)','execute') authenticated,has_function_privilege('service_role','private.service_team_recovery_core(text,bytea,jsonb)','execute') core"
      )
    )[0]!;
    expect(p).toEqual({ anon: false, authenticated: false, core: false });
  });
  it('replays the same consumed enrollment and rejects a wrong ticket', async () => {
    const challenge = await enroll();
    await expect(
      call('redeem', H(1), {
        challengeId: challenge.challengeId,
        refresh: 'a'.repeat(43),
        refreshHash: H(2)
      })
    ).resolves.toMatchObject({ actorId: OWNER, refresh: 'a'.repeat(43) });
    const next = await call('delegate', H(1), {
      actorId: OWNER,
      teamId: team,
      installationId: INSTALL
    });
    await expect(
      call('redeem', H(9), {
        challengeId: next.challengeId,
        refresh: 'a'.repeat(43),
        refreshHash: H(2)
      })
    ).rejects.toThrow(/AUTH_REQUIRED/);
  });
  it('replays the same rotation response after a lost reply and rejects cross-audience credentials', async () => {
    await enroll();
    const first = await rotate();
    expect(
      await call('rotate', H(2), {
        rotationId: ROTATION,
        refresh: 'z'.repeat(43),
        refreshHash: H(8),
        claim: 'y'.repeat(43),
        claimHash: H(9)
      })
    ).toEqual(first);
    await expect(call('settle', H(4), { operationId: REQUEST, jobId: REQUEST })).rejects.toThrow(
      /AUTH_REQUIRED/
    );
    await expect(call('claim', H(3), { requestId: REQUEST })).rejects.toThrow(/AUTH_REQUIRED/);
  });
  it('revokes the family when a consumed refresh handle is replayed under a different rotation ID', async () => {
    const reply = await call('rotate', H(2), {
      rotationId: REQUEST,
      refresh: 'd'.repeat(43),
      refreshHash: H(5),
      claim: 'e'.repeat(43),
      claimHash: H(6)
    });
    expect(reply).toEqual({ error: 'AUTH_REQUIRED' });
    await expect(call('claim', H(4), { requestId: REQUEST })).rejects.toThrow(/AUTH_REQUIRED/);
  });
  it.each(['unsupported', 'unknown', 'lost_after_commit', 'lost_before_commit'])(
    'retains truthful broker receipt accounting after %s claim refusal',
    async scenario => {
      await enroll();
      await rotate();
      const d: RecoveryHandlerDeps = {
        user: async () => OWNER,
        revoke: async () => {},
        token: () => 'x'.repeat(43),
        hash: async () => H(4),
        rpc: async (action, _hash, input) => {
          if (action === 'register_claim' && scenario === 'lost_before_commit')
            throw Error('SYNTHETIC_NETWORK');
          const value = await call(action, H(4), input);
          if (action === 'register_claim' && scenario === 'lost_after_commit')
            throw Error('SYNTHETIC_NETWORK');
          return value;
        },
        drive: async () => {
          throw new TeamFunctionError(
            scenario === 'unknown' ? 'DRIVE_UNAVAILABLE' : 'RESTITCH_CLIENT_OUTDATED'
          );
        }
      };
      const request = new Request('https://synthetic.test', {
        method: 'POST',
        headers: { 'x-team-recovery-credential': 'c'.repeat(43) },
        body: JSON.stringify({
          action: 'claim',
          protocolVersion: 2,
          requestId: REQUEST,
          restitchContractVersion: 1
        })
      });
      await expect(handleRecovery(request, d)).rejects.toThrow(
        scenario === 'unknown'
          ? 'DRIVE_UNAVAILABLE'
          : scenario.startsWith('lost_')
            ? 'PROCESS_RESULT_UNCERTAIN'
            : 'AGENT_UPDATE_REQUIRED'
      );
      const expectedPending = scenario === 'unknown' || scenario === 'lost_before_commit';
      const pending = (
        await db.root<{ count: number }>(
          "select count(*)::integer count from private.team_recovery_claim_receipts where state='pending'"
        )
      )[0]!.count;
      expect(pending).toBe(expectedPending ? 1 : 0);
      const replay = await call('claim', H(4), { requestId: REQUEST });
      expect(replay).toEqual(
        expectedPending ? { pending: true } : { replay: { job: null, operationCredential: null } }
      );
      expect(
        (
          await db.root<{ count: number }>(
            "select count(*)::integer count from private.team_recovery_credentials where audience='execute'"
          )
        )[0]!.count
      ).toBe(0);
      if (!expectedPending) {
        await db.root(
          "update private.team_recovery_delegations set last_claim_at=clock_timestamp()-interval '31 seconds'"
        );
        expect(await call('claim', H(4), { requestId: ROTATION })).toMatchObject({ teamId: team });
      }
    }
  );
  it('coalesces a lost claim response and enforces idle claim budgets', async () => {
    await enroll();
    await rotate();
    const context = await call('claim', H(4), { requestId: REQUEST });
    expect(context.teamId).toBe(team);
    expect(await call('claim', H(4), { requestId: REQUEST })).toEqual({ pending: true });
    await call('register_claim', H(4), {
      requestId: REQUEST,
      response: { job: null, operationCredential: null },
      operationHash: H(7)
    });
    expect(await call('claim', H(4), { requestId: REQUEST })).toEqual({
      replay: { job: null, operationCredential: null }
    });
    await expect(call('claim', H(4), { requestId: ROTATION })).rejects.toThrow(/RATE_LIMITED/);
  });
  it('refuses current work after tariff closure and only permits a bounded read-only probe', async () => {
    await db.asUser(
      ADMIN,
      `select public.admin_mutate_space_tariff($1,gen_random_uuid(),(select updated_at from public.space_tariffs where id=$1),'end',jsonb_build_object('now',(true)::boolean))`,
      [tariff]
    );
    await expect(call('authorize_claim', H(4))).rejects.toThrow(/SPACE_BLOCKED/);
    expect((await call('probe', H(3))).allowed).toBe(false);
    await expect(call('probe', H(3))).rejects.toThrow(/RATE_LIMITED/);
    await db.asUser(
      ADMIN,
      `select public.admin_mutate_space_tariff($1,gen_random_uuid(),(select updated_at from public.space_tariffs where id=$1),'extend',jsonb_build_object('months',(1)::integer,'notify',(false)::boolean))`,
      [tariff]
    );
  });
  it('fences operation credentials to the exact operation, job and pause epoch', async () => {
    await enroll();
    await rotate();
    await call('claim', H(4), { requestId: REQUEST });
    const operation = (
      await db.root<{ id: string }>(
        "insert into public.team_operations(team_id,actor_id,kind,state,idempotency_key,request_nonce) values($1,$2,'upload','pending','recovery-scope','recovery-scope') returning id",
        [team, OWNER]
      )
    )[0]!.id;
    await call('register_claim', H(4), {
      requestId: REQUEST,
      response: {
        job: { operationId: operation, jobId: REQUEST },
        operationCredential: 'x'.repeat(43)
      },
      operationHash: H(7)
    });
    expect(
      (await call('authorize_execute', H(7), { operationId: operation, jobId: REQUEST }))
        .operationId
    ).toBe(operation);
    await expect(
      call('authorize_execute', H(7), { operationId: ROTATION, jobId: REQUEST })
    ).rejects.toThrow(/AUTH_REQUIRED/);
    await expect(
      call('authorize_execute', H(7), { operationId: operation, jobId: ROTATION })
    ).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(call('claim', H(7), { requestId: ROTATION })).rejects.toThrow(/AUTH_REQUIRED/);
    await db.asUser(
      ADMIN,
      `select public.admin_mutate_space_tariff($1,gen_random_uuid(),(select updated_at from public.space_tariffs where id=$1),'end',jsonb_build_object('now',(true)::boolean))`,
      [tariff]
    );
    await db.asUser(
      ADMIN,
      `select public.admin_mutate_space_tariff($1,gen_random_uuid(),(select updated_at from public.space_tariffs where id=$1),'extend',jsonb_build_object('months',(1)::integer,'notify',(false)::boolean))`,
      [tariff]
    );
    await expect(
      call('authorize_execute', H(7), { operationId: operation, jobId: REQUEST })
    ).rejects.toThrow(/AUTH_REQUIRED/);
  });
  it('rejects expired credentials and expires replay secrets without deleting unresolved history', async () => {
    await enroll();
    await rotate();
    await db.root(
      "update private.team_recovery_credentials set expires_at=clock_timestamp()-interval '1 second'"
    );
    await expect(call('authorize_claim', H(4))).rejects.toThrow(/AUTH_REQUIRED/);
    await db.root(
      "update private.team_recovery_delegations set rotation_replay_until=clock_timestamp()-interval '1 second'"
    );
    await db.root('select private.sweep_workspace_recovery()');
    expect(
      (
        await db.root<{ n: number }>(
          'select count(*)::int n from private.team_recovery_credentials'
        )
      )[0]!.n
    ).toBe(0);
    expect(
      (
        await db.root<{ n: number }>(
          'select count(*)::int n from private.team_recovery_delegations where rotation_secret_id is not null'
        )
      )[0]!.n
    ).toBe(0);
  });
  it('revokes a removed member during tariff pause and does not revive the handle on re-add', async () => {
    await db.root('delete from private.team_recovery_delegations');
    const member = '34000000-0000-4000-8000-000000000009';
    await createUser(db, { id: member, email: 'member@recovery.test' });
    await db.root(
      "insert into public.team_members(team_id,user_id,base_role) values($1,$2,'editor')",
      [team, member]
    );
    const challenge = await call('delegate', H(10), {
      actorId: member,
      teamId: team,
      installationId: INSTALL
    });
    await call('redeem', H(10), {
      challengeId: challenge.challengeId,
      refresh: 'm'.repeat(43),
      refreshHash: H(11)
    });
    await db.asUser(
      ADMIN,
      `select public.admin_mutate_space_tariff($1,gen_random_uuid(),(select updated_at from public.space_tariffs where id=$1),'end',jsonb_build_object('now',(true)::boolean))`,
      [tariff]
    );
    expect((await call('probe', H(11))).allowed).toBe(false);
    await db.root(
      "update public.team_members set status='removed',removed_at=clock_timestamp() where team_id=$1 and user_id=$2",
      [team, member]
    );
    await db.root(
      "update public.team_members set status='active',removed_at=null where team_id=$1 and user_id=$2",
      [team, member]
    );
    await db.asUser(
      ADMIN,
      `select public.admin_mutate_space_tariff($1,gen_random_uuid(),(select updated_at from public.space_tariffs where id=$1),'extend',jsonb_build_object('months',(1)::integer,'notify',(false)::boolean))`,
      [tariff]
    );
    await expect(call('probe', H(11))).rejects.toThrow(/AUTH_REQUIRED/);
    const next = await call('delegate', H(12), {
      actorId: member,
      teamId: team,
      installationId: INSTALL
    });
    const withdrawn = await call('redeem', H(12), {
      challengeId: next.challengeId,
      refresh: 'n'.repeat(43),
      refreshHash: H(13)
    });
    await db.root(
      `update public.team_members set permission_overrides='{"process":false}'::jsonb where team_id=$1 and user_id=$2`,
      [team, member]
    );
    await db.root(
      "update public.team_members set permission_overrides='{}'::jsonb where team_id=$1 and user_id=$2",
      [team, member]
    );
    await expect(call('probe', H(13))).rejects.toThrow(/AUTH_REQUIRED/);
    // The rights came back, the handle did not: any signed-in page gives a new one by itself,
    // naming the withdrawn delegation (walkBackgroundSpaces.ts).
    const again = await call('delegate', H(14), {
      actorId: member,
      teamId: team,
      installationId: INSTALL,
      automatic: true,
      renewalDelegationId: withdrawn.delegationId
    });
    await call('redeem', H(14), {
      challengeId: again.challengeId,
      refresh: 'p'.repeat(43),
      refreshHash: H(15)
    });
    expect((await call('probe', H(15))).allowed).toBe(true);
  });
  it('keeps service credential issuance unavailable to browser roles', async () => {
    expect(
      await db.root(
        "select has_function_privilege('authenticated','public.service_team_recovery(text,bytea,jsonb)','execute') as browser,has_function_privilege('anon','public.service_team_recovery(text,bytea,jsonb)','execute') as anonymous"
      )
    ).toEqual([{ browser: false, anonymous: false }]);
    await expect(call('anything', H(4))).rejects.toThrow(/INVALID_INPUT/);
  });
  it('rejects expired enrollment without consuming it or issuing a refresh handle', async () => {
    const before = (await db.root<{ t: string }>('select clock_timestamp()::text t'))[0]!.t;
    const challenge = await call('delegate', H(20), {
      actorId: OWNER,
      teamId: team,
      installationId: INSTALL
    });
    expect(
      await db.root(
        `select expires_at between $2::timestamptz+interval '120 seconds'
          and clock_timestamp()+interval '120 seconds' as bounded
         from private.team_recovery_enrollments where id=$1`,
        [challenge.challengeId, before]
      )
    ).toEqual([{ bounded: true }]);
    await db.root(
      "update private.team_recovery_enrollments set expires_at=clock_timestamp()-interval '1 microsecond' where id=$1",
      [challenge.challengeId]
    );
    await expect(
      call('redeem', H(20), {
        challengeId: challenge.challengeId,
        refresh: 'j'.repeat(43),
        refreshHash: H(21)
      })
    ).rejects.toThrow(/AUTH_REQUIRED/);
    expect(
      await db.root(
        'select consumed_at is null as unused from private.team_recovery_enrollments where id=$1',
        [challenge.challengeId]
      )
    ).toEqual([{ unused: true }]);
    expect(
      await db.root(
        'select count(*)::int n from private.team_recovery_delegations where refresh_hash=$1::text::bytea',
        [H(21)]
      )
    ).toEqual([{ n: 0 }]);
  });
  it('rejects enrollment into an unrelated open tenant', async () => {
    const unrelated = (
      await db.asUser<{ id: string }>(ADMIN, "select id from public.create_team('Other tenant')")
    )[0]!.id;
    await expect(
      call('delegate', H(25), {
        actorId: OWNER,
        teamId: unrelated,
        installationId: INSTALL
      })
    ).rejects.toThrow(/PERMISSION_DENIED/);
    expect(
      await db.root(
        'select count(*)::int n from private.team_recovery_enrollments where team_id=$1',
        [unrelated]
      )
    ).toEqual([{ n: 0 }]);
  });
  it('scopes replacement and explicit revocation to the authenticated actor and installation', async () => {
    await enroll();
    const otherInstallation = '34000000-0000-4000-8000-000000000008';
    const other = await call('delegate', H(20), {
      actorId: OWNER,
      teamId: team,
      installationId: otherInstallation
    });
    await call('redeem', H(20), {
      challengeId: other.challengeId,
      refresh: 'j'.repeat(43),
      refreshHash: H(21)
    });
    const replacement = await call('delegate', H(22), {
      actorId: OWNER,
      teamId: team,
      installationId: INSTALL
    });
    await call('redeem', H(22), {
      challengeId: replacement.challengeId,
      refresh: 'k'.repeat(43),
      refreshHash: H(23)
    });
    await expect(call('probe', H(2))).rejects.toThrow(/AUTH_REQUIRED/);
    expect((await call('probe', H(21))).allowed).toBe(true);
    expect((await call('probe', H(23))).allowed).toBe(true);
    await db.asUser(ADMIN, 'select public.revoke_team_recovery($1,$2)', [team, INSTALL]);
    const activeInstallations = () =>
      db.root<{ installation_id: string }>(
        'select installation_id from private.team_recovery_delegations where team_id=$1 and actor_id=$2 and revoked_at is null order by installation_id',
        [team, OWNER]
      );
    expect(await activeInstallations()).toEqual([
      { installation_id: INSTALL },
      { installation_id: otherInstallation }
    ]);
    await db.asUser(OWNER, 'select public.revoke_team_recovery($1,$2)', [team, INSTALL]);
    await expect(call('probe', H(23))).rejects.toThrow(/AUTH_REQUIRED/);
    expect(await activeInstallations()).toEqual([{ installation_id: otherInstallation }]);
  });
  it('bounds replay and claim lifetimes; a lost rotation retried later rotates again', async () => {
    await enroll();
    await rotate();
    expect(
      await db.root(
        `select round(extract(epoch from (delegation.rotation_replay_until-delegation.last_rotation_at)))::int replay_seconds,
          round(extract(epoch from (credential.expires_at-delegation.last_rotation_at)))::int claim_seconds
         from private.team_recovery_delegations delegation
         join private.team_recovery_credentials credential on credential.delegation_id=delegation.id
         where credential.hash=$1::text::bytea`,
        [H(4)]
      )
    ).toEqual([{ replay_seconds: 60, claim_seconds: 300 }]);
    await expireReplay();
    // Production 2026-11-20 (NUTRA (RKS)): the reply was lost while the database was slow and
    // the desktop retried the same rotation 95 s later. Its new credentials were never used, so
    // this is the desktop itself, not a stolen handle: it rotates again from the handle it holds.
    expect(await retryRotation(10)).toMatchObject({
      refresh: 'f'.repeat(43),
      claim: 'g'.repeat(43)
    });
    await expect(call('authorize_claim', H(4))).rejects.toThrow(/AUTH_REQUIRED/);
    await expect(call('probe', H(3))).rejects.toThrow(/AUTH_REQUIRED/);
    expect(await family()).toEqual([{ previous: H(2), current: H(10), revoked: false }]);
  });
  it.each(['52 minutes', '9 days'])(
    'rotates again for a computer that asks %s after its reply was lost',
    async late => {
      // Production 2026-12-22 (3afade60): last claim and probe older than the rotation, the same
      // rotation asked again 52 minutes later — and the delegation was revoked for good.
      await enroll();
      await rotate();
      await expireReplay();
      await db.root(
        `update private.team_recovery_delegations set last_rotation_at=clock_timestamp()-interval '${late}',
          last_claim_at=clock_timestamp()-interval '${late}'-interval '9 hours',
          last_probe_at=clock_timestamp()-interval '${late}'-interval '11 hours'`
      );
      expect(await retryRotation(30)).toMatchObject({ refresh: 'f'.repeat(43) });
      expect(await family()).toEqual([{ previous: H(2), current: H(30), revoked: false }]);
      // The handle whose reply was lost is dead, and the new claim works.
      await expect(call('probe', H(3))).rejects.toThrow(/AUTH_REQUIRED/);
      await expect(call('claim', H(31), { requestId: REQUEST })).resolves.toBeTruthy();
      // Used now: the previous handle once more is a stolen one, however soon.
      await expireReplay();
      expect(await retryRotation(40)).toEqual({ error: 'AUTH_REQUIRED' });
      expect((await family())[0]).toMatchObject({ revoked: true });
    }
  );
  it('refuses a late retry under another rotation ID, or after the delegation ended', async () => {
    const late = "last_rotation_at=clock_timestamp()-interval '52 minutes'";
    await enroll();
    await rotate();
    await expireReplay();
    await db.root(
      `update private.team_recovery_delegations set ${late},rotation_id=gen_random_uuid()`
    );
    expect(await retryRotation(50)).toEqual({ error: 'AUTH_REQUIRED' });
    expect((await family())[0]).toMatchObject({ current: H(3), revoked: true });
    await enroll();
    await rotate();
    await expireReplay();
    await db.root(
      `update private.team_recovery_delegations set ${late},expires_at=clock_timestamp()-interval '1 second'`
    );
    await expect(retryRotation(52)).rejects.toThrow(/AUTH_REQUIRED/);
    expect((await family())[0]).toMatchObject({ current: H(3) });
  });
  it('still revokes a retried rotation whose credentials were used', async () => {
    for (const evidence of ['last_claim_at=clock_timestamp()', 'last_probe_at=clock_timestamp()']) {
      await enroll();
      await rotate();
      await expireReplay();
      await db.root(`update private.team_recovery_delegations set ${evidence}`);
      expect(await retryRotation(20)).toEqual({ error: 'AUTH_REQUIRED' });
      expect(await family()).toEqual([{ previous: H(2), current: H(3), revoked: true }]);
    }
  });
  // Production 2026-12-02 13:17:53: a rotation that stayed on its way to the database for a
  // minute was carried out after the computer had already rotated with its second request.
  // 39 delegations were withdrawn that week, and others lost the handle they held.
  const arrived = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();
  const lateRotation = (extra: Record<string, unknown>) =>
    call('rotate', H(2), {
      rotationId: ROTATION,
      refresh: 'f'.repeat(43),
      refreshHash: H(30),
      claim: 'g'.repeat(43),
      claimHash: H(31),
      ...extra
    });
  it.each([
    ['whose credentials the computer already used', 'last_claim_at=clock_timestamp()'],
    ['whose credentials the computer has not used yet', null]
  ])(
    'refuses an abandoned rotation %s and leaves what the computer holds untouched',
    async (_name, evidence) => {
      await enroll();
      await rotate();
      await expireReplay();
      if (evidence) await db.root(`update private.team_recovery_delegations set ${evidence}`);
      await expect(lateRotation({ receivedAt: arrived(69) })).rejects.toThrow(/RATE_LIMITED/);
      // Not revoked, not rotated again: the handle and the claim the computer received work.
      expect(await family()).toEqual([{ previous: H(2), current: H(3), revoked: false }]);
      await expect(call('authorize_claim', H(4))).resolves.toBeDefined();
      await expect(call('authorize_claim', H(31))).rejects.toThrow(/AUTH_REQUIRED/);
    }
  );
  it('handles a rotation with no arrival stamp exactly as before (older edge function)', async () => {
    await enroll();
    await rotate();
    await expireReplay();
    await db.root('update private.team_recovery_delegations set last_claim_at=clock_timestamp()');
    expect(await lateRotation({})).toEqual({ error: 'AUTH_REQUIRED' });
    expect(await family()).toEqual([{ previous: H(2), current: H(3), revoked: true }]);
    await enroll();
    await rotate();
    await expireReplay();
    expect(await lateRotation({})).toMatchObject({ refresh: 'f'.repeat(43) });
    expect(await family()).toEqual([{ previous: H(2), current: H(30), revoked: false }]);
  });
  it('handles a rotation that arrived a moment ago exactly as before', async () => {
    // A computer that really lost a reply asks again with a fresh request.
    await enroll();
    await rotate();
    await expireReplay();
    expect(await lateRotation({ receivedAt: arrived(2) })).toMatchObject({
      refresh: 'f'.repeat(43)
    });
    expect(await family()).toEqual([{ previous: H(2), current: H(30), revoked: false }]);
    await enroll();
    await rotate();
    await expireReplay();
    await db.root('update private.team_recovery_delegations set last_claim_at=clock_timestamp()');
    expect(await lateRotation({ receivedAt: arrived(2) })).toEqual({ error: 'AUTH_REQUIRED' });
    expect(await family()).toEqual([{ previous: H(2), current: H(3), revoked: true }]);
  });
  it.each([
    ['is not a timestamp', 'yesterday'],
    ['is a number', 1764681473],
    ['lies in the future', new Date(Date.now() + 3_600_000).toISOString()],
    ['is older than any request can wait', new Date(Date.now() - 3_600_000).toISOString()],
    ['carries a time zone the server never writes', '2026-12-02T13:16:17+02:00'],
    ['names a day no month has', '2026-02-30T13:16:17.000Z'],
    ['names a month no year has', '2026-13-02T13:16:17Z'],
    ['names an hour no day has', '2026-12-02T25:16:17.123456Z'],
    ['is empty', ''],
    ['is null', null],
    ['is an object', { at: 'now' }]
  ])('ignores an arrival stamp that %s: the two clocks disagree', async (_name, receivedAt) => {
    await enroll();
    await rotate();
    await expireReplay();
    expect(await lateRotation({ receivedAt })).toMatchObject({ refresh: 'f'.repeat(43) });
    expect(await family()).toEqual([{ previous: H(2), current: H(30), revoked: false }]);
  });
  it('never refuses a rotation that presents the current handle, however long it waited', async () => {
    // Only the two branches that destroy a working delegation are guarded.
    await enroll();
    expect(
      await call('rotate', H(2), {
        rotationId: ROTATION,
        refresh: 'b'.repeat(43),
        refreshHash: H(3),
        claim: 'c'.repeat(43),
        claimHash: H(4),
        receivedAt: arrived(69)
      })
    ).toMatchObject({ refresh: 'b'.repeat(43) });
    expect(await family()).toEqual([{ previous: H(2), current: H(3), revoked: false }]);
  });
  it('answers an abandoned rotation from the cached reply while that reply is still kept', async () => {
    await enroll();
    const first = await rotate();
    expect(await lateRotation({ receivedAt: arrived(45) })).toEqual(first);
    expect(await family()).toEqual([{ previous: H(2), current: H(3), revoked: false }]);
  });
  it('applies the patch once: a second run of the migration changes nothing', async () => {
    const definition = async () =>
      (
        await db.root<{ d: string }>(
          "select pg_get_functiondef('private.service_team_recovery_core(text,bytea,jsonb)'::regprocedure) d"
        )
      )[0]!.d;
    const before = await definition();
    expect(before.split('abandoned_rotation').length - 1).toBe(1);
    await db.db.exec(
      readFileSync(
        new URL(
          '../supabase/migrations/20261226820000_recovery_abandoned_rotation.sql',
          import.meta.url
        ),
        'utf8'
      )
    );
    expect(await definition()).toBe(before);
  });
  it('rejects an expired delegation even while its claim credential is still valid', async () => {
    await enroll();
    await rotate();
    await db.root(
      "update private.team_recovery_delegations set expires_at=clock_timestamp()-interval '1 microsecond' where refresh_hash=$1::text::bytea",
      [H(3)]
    );
    expect(
      await db.root(
        'select expires_at > clock_timestamp() as live from private.team_recovery_credentials where hash=$1::text::bytea',
        [H(4)]
      )
    ).toEqual([{ live: true }]);
    await expect(call('probe', H(3))).rejects.toThrow(/AUTH_REQUIRED/);
    await expect(call('authorize_claim', H(4))).rejects.toThrow(/AUTH_REQUIRED/);
  });
});
