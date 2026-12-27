import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Who may give whom what in a space. The rule has three parts:
 * nobody changes their own rights, nobody hands out more than they hold,
 * and nobody but the owner stands above the owner.
 */
const id = (n: number) => `70228000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const owner = id(1);
const admin = id(2);
const secondAdmin = id(3);
/** An editor given nothing but "Manage members". */
const steward = id(4);
const secondSteward = id(5);
const editor = id(6);
const viewer = id(7);
const guest = id(8);
const outsider = id(9);

let h: TeamTestDb;
let team: string;
let tokenByte = 1;

async function setMember(user: string, role: string, overrides: Record<string, boolean> = {}) {
  await h.root('delete from public.team_members where team_id=$1 and user_id=$2', [team, user]);
  await h.root(
    'insert into public.team_members(team_id,user_id,base_role,permission_overrides) values($1,$2,$3,$4::jsonb)',
    [team, user, role, JSON.stringify(overrides)]
  );
}
const memberOf = async (user: string) =>
  (
    await h.root<{ base_role: string; permission_overrides: Record<string, boolean> }>(
      "select base_role, permission_overrides from public.team_members where team_id=$1 and user_id=$2 and status='active'",
      [team, user]
    )
  )[0];
const update = (
  actor: string,
  target: string,
  role: string | null,
  overrides: Record<string, boolean> | null = {}
) =>
  h.asUser(actor, 'select * from public.update_membership($1,$2,$3,$4::jsonb)', [
    team,
    target,
    role,
    overrides === null ? null : JSON.stringify(overrides)
  ]);
const remove = (actor: string, target: string) =>
  h.asUser(actor, 'select * from public.remove_member($1,$2)', [team, target]);
const invite = async (actor: string, email: string, role: string) =>
  (
    await h.asUser<{ id: string }>(actor, 'select id from public.create_invitation($1,$2,$3,$4)', [
      team,
      email,
      role,
      Buffer.alloc(32, tokenByte++)
    ])
  )[0].id;
const accept = (user: string, invitation: string) =>
  h.asUser<{ role: string }>(user, 'select role from public.accept_invitation($1)', [invitation]);
const invitationState = async (invitation: string) =>
  (
    await h.root<{ state: string }>('select state from public.team_invitations where id=$1', [
      invitation
    ])
  )[0].state;

beforeAll(async () => {
  h = await createTeamTestDb();
  // The harness hashes to sixteen bytes; an invitation's token is held to SHA-256's thirty-two.
  await h.root(`create or replace function extensions.digest(text, text) returns bytea
    language sql immutable as $$ select sha256(convert_to($1, 'UTF8')) $$`);
  for (const [user, name] of [
    [owner, 'owner'],
    [admin, 'admin'],
    [secondAdmin, 'second-admin'],
    [steward, 'steward'],
    [secondSteward, 'second-steward'],
    [editor, 'editor'],
    [viewer, 'viewer'],
    [guest, 'guest'],
    [outsider, 'outsider']
  ])
    await createUser(h, { id: user, email: `${name}@authority.test` });
  await h.root('insert into public.admin_users(user_id) values($1)', [owner]);
  team = (
    await h.asUser<{ id: string }>(owner, 'select id from public.create_team($1)', ['Authority'])
  )[0].id;
}, 120000);
afterAll(async () => {
  await h?.close();
});
beforeEach(async () => {
  await h.root('delete from public.team_invitations where team_id=$1', [team]);
  await h.root('delete from public.team_members where team_id=$1 and user_id=any($2::uuid[])', [
    team,
    [guest, outsider]
  ]);
  await setMember(admin, 'admin');
  await setMember(secondAdmin, 'admin');
  await setMember(steward, 'editor', { manage_members: true });
  await setMember(secondSteward, 'editor', { manage_members: true });
  await setMember(editor, 'editor');
  await setMember(viewer, 'viewer');
});

describe('own rights', () => {
  it('a member who only manages members cannot make themselves an admin', async () => {
    await expect(update(steward, steward, 'admin')).rejects.toThrow('PERMISSION_DENIED');
    expect(await memberOf(steward)).toEqual({
      base_role: 'editor',
      permission_overrides: { manage_members: true }
    });
  });
  it('nor add a single permission to themselves', async () => {
    await expect(
      update(steward, steward, 'editor', { manage_members: true, delete: true })
    ).rejects.toThrow('PERMISSION_DENIED');
  });
  it('an admin cannot take back what the owner switched off', async () => {
    await setMember(admin, 'admin', { delete: false });
    await expect(update(admin, admin, 'admin', {})).rejects.toThrow('PERMISSION_DENIED');
    expect((await memberOf(admin)).permission_overrides).toEqual({ delete: false });
  });
  it('the owner row stays untouchable, for the owner too', async () => {
    for (const actor of [owner, admin, steward]) {
      await expect(update(actor, owner, 'viewer')).rejects.toThrow('PERMISSION_DENIED');
      await expect(remove(actor, owner)).rejects.toThrow('OWNER_TRANSFER_REQUIRED');
    }
    await expect(
      h.asUser(admin, "select * from public.transfer_ownership($1,$2,'admin')", [team, admin])
    ).rejects.toThrow();
  });
});

describe('giving to others', () => {
  it('cannot give a role or a permission the giver does not hold', async () => {
    await expect(update(steward, viewer, 'admin')).rejects.toThrow('PERMISSION_DENIED');
    await expect(update(steward, viewer, 'viewer', { delete: true })).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    await setMember(admin, 'admin', { delete: false });
    await expect(update(admin, editor, 'admin')).rejects.toThrow('PERMISSION_DENIED');
    await expect(update(admin, editor, 'editor', { delete: true })).rejects.toThrow(
      'PERMISSION_DENIED'
    );
  });
  it('an admin role stripped to an editor is still an admin role', async () => {
    await expect(
      update(steward, viewer, 'admin', { delete: false, manage_metadata: true })
    ).rejects.toThrow('PERMISSION_DENIED');
  });
  it('changing only the role counts the permissions already kept', async () => {
    await setMember(viewer, 'viewer', { delete: true });
    await expect(update(steward, viewer, 'editor', null)).rejects.toThrow('PERMISSION_DENIED');
  });
  it('two people cannot lift each other', async () => {
    await expect(update(steward, secondSteward, 'admin')).rejects.toThrow('PERMISSION_DENIED');
    await expect(update(secondSteward, steward, 'admin')).rejects.toThrow('PERMISSION_DENIED');
    // Each lacks what the other has, so neither can complete the other.
    await setMember(admin, 'admin', { delete: false });
    await setMember(secondAdmin, 'admin', { process: false });
    await expect(update(admin, secondAdmin, 'admin', {})).rejects.toThrow('PERMISSION_DENIED');
    await expect(update(secondAdmin, admin, 'admin', {})).rejects.toThrow('PERMISSION_DENIED');
  });
  it('cannot lower or remove someone who holds more', async () => {
    await expect(update(steward, admin, 'viewer')).rejects.toThrow('PERMISSION_DENIED');
    await expect(remove(steward, admin)).rejects.toThrow('PERMISSION_DENIED');
    expect((await memberOf(admin)).base_role).toBe('admin');
  });
  it('takes away from somebody who holds a permission the giver lacks, and adds nothing', async () => {
    await setMember(admin, 'admin', { process: false });
    await expect(update(admin, editor, 'editor', { delete: true })).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    await update(admin, editor, 'editor', { download: false });
    expect((await memberOf(editor)).permission_overrides).toEqual({ download: false });
    // What was taken away is an addition again while they hold more than the giver.
    await expect(update(admin, editor, 'editor', {})).rejects.toThrow('PERMISSION_DENIED');
    await update(admin, editor, 'viewer');
    expect((await memberOf(editor)).base_role).toBe('viewer');
    await setMember(editor, 'editor');
    await remove(admin, editor);
    expect(await memberOf(editor)).toBeUndefined();
  });
  it('still manages everyone within reach', async () => {
    await update(steward, viewer, 'editor');
    expect((await memberOf(viewer)).base_role).toBe('editor');
    await update(steward, viewer, 'viewer', { download: false });
    expect((await memberOf(viewer)).permission_overrides).toEqual({ download: false });
    await remove(steward, viewer);
    expect(await memberOf(viewer)).toBeUndefined();
    await update(admin, editor, 'admin');
    expect((await memberOf(editor)).base_role).toBe('admin');
    await update(admin, secondAdmin, 'editor');
    expect((await memberOf(secondAdmin)).base_role).toBe('editor');
  });
  it('the owner gives anything to anyone', async () => {
    await update(owner, viewer, 'admin');
    await update(owner, admin, 'viewer', { delete: true });
    expect((await memberOf(viewer)).base_role).toBe('admin');
    expect(await memberOf(admin)).toEqual({
      base_role: 'viewer',
      permission_overrides: { delete: true }
    });
    await remove(owner, viewer);
    expect(await memberOf(viewer)).toBeUndefined();
  });
  it('a member without the permission manages nobody', async () => {
    await expect(update(editor, viewer, 'viewer')).rejects.toThrow('PERMISSION_DENIED');
    await expect(remove(editor, viewer)).rejects.toThrow('PERMISSION_DENIED');
    await expect(invite(editor, 'x@authority.test', 'viewer')).rejects.toThrow('PERMISSION_DENIED');
  });
});

describe('invitations', () => {
  it('cannot invite above the inviter', async () => {
    await expect(invite(steward, 'guest@authority.test', 'admin')).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    await setMember(admin, 'admin', { delete: false });
    await expect(invite(admin, 'guest@authority.test', 'admin')).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    const invitation = await invite(admin, 'guest@authority.test', 'editor');
    expect((await accept(guest, invitation))[0].role).toBe('editor');
  });
  it('an invitation above a lowered inviter is revoked with the lowering', async () => {
    const above = await invite(admin, 'guest@authority.test', 'admin');
    const within = await invite(admin, 'outsider@authority.test', 'editor');
    await update(owner, admin, 'editor', { manage_members: true });
    expect(await invitationState(above)).toBe('revoked');
    expect(await invitationState(within)).toBe('pending');
    await expect(accept(guest, above)).rejects.toThrow('EXPIRED');
    expect((await accept(outsider, within))[0].role).toBe('editor');
  });
  it('an invitation written before the rule does not bring in an admin', async () => {
    const old = await invite(admin, 'guest@authority.test', 'admin');
    await h.root('update public.team_invitations set inviter_id=$2 where id=$1', [old, steward]);
    await expect(accept(guest, old)).rejects.toThrow('EXPIRED');
    expect(await memberOf(guest)).toBeUndefined();
  });
  it('sending again answers for the role, and whoever sends it vouches for it', async () => {
    const invitation = await invite(admin, 'guest@authority.test', 'admin');
    const resend = (actor: string) =>
      h.asUser(actor, 'select id from public.resend_invitation($1,$2)', [
        invitation,
        Buffer.alloc(32, tokenByte++)
      ]);
    await expect(resend(steward)).rejects.toThrow('PERMISSION_DENIED');
    await h.root('update public.team_invitations set inviter_id=$2 where id=$1', [
      invitation,
      steward
    ]);
    await resend(owner);
    expect((await accept(guest, invitation))[0].role).toBe('admin');
  });
  it('accepting twice says they are in, not that it has expired', async () => {
    const invitation = await invite(admin, 'guest@authority.test', 'editor');
    await accept(guest, invitation);
    await expect(accept(guest, invitation)).rejects.toThrow('ALREADY_MEMBER');
  });
  it('cannot withdraw an invitation to a higher role', async () => {
    const revoke = (actor: string, invitation: string) =>
      h.asUser(actor, 'select public.revoke_invitation($1)', [invitation]);
    const above = await invite(admin, 'guest@authority.test', 'admin');
    const within = await invite(admin, 'outsider@authority.test', 'editor');
    await expect(revoke(steward, above)).rejects.toThrow('PERMISSION_DENIED');
    expect(await invitationState(above)).toBe('pending');
    await revoke(steward, within);
    expect(await invitationState(within)).toBe('revoked');
  });
  it('handing the space over revokes what the former owner may no longer give', async () => {
    const transfer = (actor: string, to: string, role: string) =>
      h.asUser(actor, 'select id from public.transfer_ownership($1,$2,$3)', [team, to, role]);
    const invitation = await invite(owner, 'guest@authority.test', 'editor');
    await transfer(owner, admin, 'admin');
    try {
      expect(await invitationState(invitation)).toBe('pending');
      await transfer(admin, owner, 'admin');
      await transfer(owner, admin, 'viewer');
      expect(await invitationState(invitation)).toBe('revoked');
    } finally {
      await transfer(admin, owner, 'admin');
    }
  });
  it('adding a registered person directly follows the same rule', async () => {
    const add = (actor: string, role: string) =>
      h.asUser(null, 'select * from public.service_direct_add_registered_member($1,$2,$3,$4)', [
        actor,
        team,
        'guest@authority.test',
        role
      ]);
    await expect(add(steward, 'admin')).rejects.toThrow('PERMISSION_DENIED');
    await add(steward, 'editor');
    expect((await memberOf(guest)).base_role).toBe('editor');
  });
});

it('members cannot write the membership table past the functions', async () => {
  const rows = await h.root<{ writable: boolean }>(
    `select has_table_privilege('authenticated','public.team_members','insert')
         or has_table_privilege('authenticated','public.team_members','update')
         or has_table_privilege('authenticated','public.team_invitations','insert')
         or has_table_privilege('authenticated','public.team_invitations','update') as writable`
  );
  expect(rows[0].writable).toBe(false);
});

describe('an opened invitation link', () => {
  const read = async (user: string, invitation: string) =>
    (
      await h.asUser<{ state: string; team_id: string | null; team_name: string | null }>(
        user,
        'select * from public.read_linked_invitation($1)',
        [invitation]
      )
    )[0];
  const nothing = { team_id: null, team_name: null };

  it('tells its own person what became of it', async () => {
    const invitation = await invite(admin, 'guest@authority.test', 'editor');
    const space = { team_id: team, team_name: 'Authority' };
    expect(await read(guest, invitation)).toEqual({ state: 'pending', ...space });
    await h.root(
      "update public.team_invitations set created_at=now()-interval '2 days', expires_at=now()-interval '1 day' where id=$1",
      [invitation]
    );
    expect(await read(guest, invitation)).toEqual({ state: 'expired', ...space });
    await h.root(
      "update public.team_invitations set expires_at=now()+interval '1 day' where id=$1",
      [invitation]
    );
    await accept(guest, invitation);
    expect(await read(guest, invitation)).toEqual({ state: 'member', ...space });
    await remove(admin, guest);
    expect(await read(guest, invitation)).toEqual({ state: 'closed', ...space });
  });
  it('above what its inviter may give, it is closed before anybody presses accept', async () => {
    const invitation = await invite(admin, 'guest@authority.test', 'admin');
    await h.root('update public.team_invitations set inviter_id=$2 where id=$1', [
      invitation,
      steward
    ]);
    expect((await read(guest, invitation)).state).toBe('closed');
  });
  it('an account without a confirmed address can neither read, accept nor decline it', async () => {
    const invitation = await invite(admin, 'guest@authority.test', 'editor');
    await h.root('update auth.users set email_confirmed_at=null where id=$1', [outsider]);
    try {
      expect(await read(outsider, invitation)).toEqual({ state: 'other_account', ...nothing });
      await expect(accept(outsider, invitation)).rejects.toThrow('PERMISSION_DENIED');
      await expect(
        h.asUser(outsider, 'select public.decline_invitation($1)', [invitation])
      ).rejects.toThrow('PERMISSION_DENIED');
    } finally {
      await h.root('update auth.users set email_confirmed_at=now() where id=$1', [outsider]);
    }
    expect(await invitationState(invitation)).toBe('pending');
  });
  it('tells anybody else only that it is not theirs', async () => {
    const invitation = await invite(admin, 'guest@authority.test', 'editor');
    expect(await read(outsider, invitation)).toEqual({ state: 'other_account', ...nothing });
    expect(await read(outsider, id(999))).toEqual({ state: 'closed', ...nothing });
  });
  it('is not open to a visitor', async () => {
    const rows = await h.root<{ open: boolean }>(
      "select has_function_privilege('anon','public.read_linked_invitation(uuid)','execute') as open"
    );
    expect(rows[0].open).toBe(false);
  });
});
