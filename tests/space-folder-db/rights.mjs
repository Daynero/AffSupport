// B4: whose fault a refusal is. The real private.can, the real functions of the web.
import {
  as,
  channelOf,
  db,
  expectation,
  file,
  folder,
  messagesIn,
  mount,
  mountState,
  proof,
  removeMember,
  space
} from './lib.mjs';

const PERSON = 'private.space_folder_person(uuid,uuid)';
// The first draft of the rule: private.can for the four permissions, and one answer for every refusal.
const byCan =
  () => `create or replace function private.space_folder_person(p_team uuid, p_user uuid) returns boolean
  language sql stable security definer set search_path = '' as $$
    select private.can(p_team, 'view', p_user) and private.can(p_team, 'download', p_user)
       and private.can(p_team, 'upload', p_user) and private.can(p_team, 'edit', p_user) $$`;

async function answers(s) {
  const out = {};
  for (const [key, id] of Object.entries(s.people)) {
    out[key] = await db.one('select private.space_folder_allowed($1, $2)', [s.team, id]);
  }
  return out;
}
const differs = (label, expected, actual) => {
  const wrong = Object.keys(expected).filter(key => expected[key] !== actual[key]);
  return wrong.length
    ? `${label}: ${wrong.map(key => `${key} got ${actual[key]}, not ${expected[key]}`).join('; ')}`
    : null;
};
const recheck = s => db.query('select private.space_folder_recheck($1)', [s.team]);

export async function rightsProofs() {
  await proof(
    'B4',
    'a late payment blocks the space and keeps every folder; a lost right takes one folder',
    {
      old: { functions: { [PERSON]: byCan } },
      check: async () => {
        const s = await space({
          members: {
            admin: { role: 'admin' },
            editor: { role: 'editor' },
            demoted: { role: 'editor' },
            stripped: { role: 'editor' },
            removed: { role: 'editor' },
            left: { role: 'editor' },
            disabled: { role: 'editor' },
            viewer: { role: 'viewer' }
          }
        });
        const first = await file(s, 'a.txt');
        const everybody = Object.fromEntries(Object.keys(s.people).map(key => [key, 'ok']));
        let expected = { ...everybody, viewer: 'RIGHT_LOST' };
        let problem = differs('while paid', expected, await answers(s));
        if (problem) return problem;

        const computers = {};
        for (const key of Object.keys(s.people)) computers[key] = await mount(s, s.people[key]);
        if (computers.viewer.kind !== 'refused') return 'a viewer opened the folder';
        delete computers.viewer;
        const states = async () => {
          const out = {};
          for (const [key, computer] of Object.entries(computers))
            out[key] = await mountState(computer);
          return out;
        };
        // Every computer asks for changes, and so learns the name the channel has now.
        const everybodyAsks = async () => {
          for (const computer of Object.values(computers)) {
            await db.query('select public.service_space_folder_changes($1, $2)', [
              computer.hash,
              computer.seq
            ]);
          }
        };
        let mounted = Object.fromEntries(Object.keys(computers).map(key => [key, 'active']));
        problem = differs('after mounting', mounted, await states());
        if (problem) return problem;

        // The tariff ends. Nobody lost a right, so nobody loses the folder, and the channel keeps its name.
        const channel = await channelOf(s);
        await db.query(
          `update public.space_tariffs set ends_on = current_date - 10 where team_id = $1`,
          [s.team]
        );
        const owner = await db.one(`select private.can($1, 'view', $2)`, [s.team, s.owner]);
        if (owner !== false)
          throw new Error('private.can still lets the owner into an unpaid space');
        problem = differs(
          'the tariff ended',
          Object.fromEntries(
            Object.keys(everybody).map(key => [
              key,
              key === 'viewer' ? 'RIGHT_LOST' : 'SPACE_BLOCKED'
            ])
          ),
          await answers(s)
        );
        if (problem) return problem;
        const before = (await messagesIn(channel)).length;
        await db.query('update public.team_materials set name = $2 where id = $1', [
          first,
          'while blocked.txt'
        ]);
        await recheck(s);
        problem = differs('computers of an unpaid space', mounted, await states());
        if (problem) return problem;
        if ((await channelOf(s)) !== channel)
          return 'an unpaid space changed the name of its channel';
        if ((await messagesIn(channel)).length !== before) return 'an unpaid space sent a signal';
        await db.query(
          `update public.space_tariffs set ends_on = current_date + 30 where team_id = $1`,
          [s.team]
        );

        // One person at a time, each through what the web calls. Only that computer closes.
        const losses = {
          demoted: () =>
            as(s.owner, `select * from public.update_membership($1, $2, 'viewer')`, [
              s.team,
              s.people.demoted
            ]),
          stripped: () =>
            as(
              s.owner,
              `select * from public.update_membership($1, $2, null, '{"upload": false}')`,
              [s.team, s.people.stripped]
            ),
          removed: () => removeMember(s, s.people.removed),
          left: () => as(s.people.left, 'select * from public.leave_team($1)', [s.team]),
          disabled: () =>
            db.query(`update public.profiles set account_status = 'blocked' where id = $1`, [
              s.people.disabled
            ])
        };
        for (const [key, lose] of Object.entries(losses)) {
          await everybodyAsks();
          const name = await channelOf(s);
          await lose();
          expected = { ...expected, [key]: 'RIGHT_LOST' };
          mounted = { ...mounted, [key]: 'closed RIGHT_LOST' };
          problem =
            differs(key, expected, await answers(s)) ??
            differs(`${key}, computers`, mounted, await states());
          if (problem) return problem;
          if ((await channelOf(s)) === name)
            return `${key}: the channel kept a name this person knows`;
          const last = (await messagesIn(name)).at(-1);
          if (last?.event !== 'rights' || last.payload.lost?.join() !== computers[key].mountId) {
            return `${key}: the last word in the old channel is ${JSON.stringify(last)}`;
          }
        }

        // A change of role that takes nothing away changes no name.
        const name = await channelOf(s);
        await as(s.owner, `select * from public.update_membership($1, $2, 'admin')`, [
          s.team,
          s.people.editor
        ]);
        if ((await channelOf(s)) !== name) return 'a promotion changed the name of the channel';

        // The switch: our own rollback.
        await everybodyAsks();
        await db.query('select public.service_space_folder_enable($1, false)', [s.team]);
        problem = differs(
          'the switch is off',
          { owner: 'closed FOLDER_OFF', admin: 'closed FOLDER_OFF' },
          await states()
        );
        if (problem) return problem;
        return (await channelOf(s)) === name ? 'the switch kept the name of the channel' : null;
      }
    }
  );

  await proof('B4-ACTOR', 'the owner removes one person, and the folders of the others stay', {
    // private.can answers `false` about anybody but the caller; here the caller is the owner.
    old: { functions: { [PERSON]: byCan } },
    check: async () => {
      const s = await space({
        members: { removed: { role: 'editor' }, stays: { role: 'editor' } }
      });
      const [removed, stays] = [await mount(s, s.people.removed), await mount(s, s.people.stays)];
      await removeMember(s, s.people.removed);
      if ((await mountState(removed)) !== 'closed RIGHT_LOST')
        return 'the removed person kept the folder';
      const other = await mountState(stays);
      return other === 'active' ? null : `the person who stays: ${other}`;
    }
  });

  await expectation(
    'B4-MATRIX',
    'while paid, `ok` is exactly private.can for all four, over roles and overrides',
    async () => {
      const s = await space({ members: { person: { role: 'editor' } } });
      const four = ['view', 'download', 'upload', 'edit'];
      const states = [undefined, true, false];
      const wrong = [];
      let compared = 0;
      for (const role of ['admin', 'editor', 'viewer']) {
        for (let index = 0; index < 81; index += 1) {
          const overrides = {};
          four.forEach((permission, place) => {
            const value = states[Math.floor(index / 3 ** place) % 3];
            if (value !== undefined) overrides[permission] = value;
          });
          await db.query(
            'update public.team_members set base_role = $3, permission_overrides = $4 where team_id = $1 and user_id = $2',
            [s.team, s.people.person, role, overrides]
          );
          const [row] = await db.rows(
            `select private.space_folder_allowed($1, $2) as answer,
                  (select bool_and(private.can($1, p, $2)) from unnest($3::text[]) p) as can`,
            [s.team, s.people.person, four]
          );
          compared += 1;
          if ((row.answer === 'ok') !== row.can || !['ok', 'RIGHT_LOST'].includes(row.answer)) {
            wrong.push(
              `${role} ${JSON.stringify(overrides)}: ${row.answer}, private.can ${row.can}`
            );
          }
        }
      }
      return wrong.length
        ? `${wrong.length} of ${compared} differ: ${wrong.slice(0, 3).join(' | ')}`
        : null;
    }
  );

  await expectation(
    'PRIVILEGES',
    'anon and authenticated hold nothing but the one function of the policy',
    async () => {
      const functions = await db.rows(
        `select p.oid::regprocedure::text as name, r.role from pg_proc p, unnest(array['anon', 'authenticated']) r(role)
        where p.proname like '%space\\_folder%' and p.proname not like 'cascade%' and has_function_privilege(r.role, p.oid, 'execute')`
      );
      const extra = functions.filter(
        row => !(row.role === 'anon' && row.name === 'private.space_folder_channel_open()')
      );
      const tables = await db.rows(
        `select c.oid::regclass::text as name, r.role from pg_class c, unnest(array['anon', 'authenticated']) r(role)
        where c.relname like 'space\\_folder\\_%' and c.relkind = 'r'
          and has_table_privilege(r.role, c.oid, 'select, insert, update, delete, truncate, references, trigger')`
      );
      const policies = await db.rows(
        `select policyname, cmd, roles::text from pg_policies where schemaname = 'realtime' and tablename = 'messages'`
      );
      const covered = await db.one('select private.task_cleanup_coverage_verified()');
      if (extra.length || tables.length) return JSON.stringify({ extra, tables });
      if (policies.length !== 1 || policies[0].cmd !== 'SELECT' || policies[0].roles !== '{anon}') {
        return `policies on realtime.messages: ${JSON.stringify(policies)}`;
      }
      return covered === true ? null : 'private.task_cleanup_coverage_verified() is not true';
    }
  );

  await expectation(
    'SILENT-LOSS',
    'a lost right renames nothing when that person never learned the current name',
    async () => {
      const s = await space({ members: { first: { role: 'editor' }, second: { role: 'editor' } } });
      await mount(s, s.people.first);
      const second = await mount(s, s.people.second);
      await removeMember(s, s.people.first);
      const name = await channelOf(s);
      await removeMember(s, s.people.second);
      if ((await mountState(second)) !== 'closed RIGHT_LOST')
        return 'the second person kept the folder';
      return (await channelOf(s)) === name ? null : 'the channel got a new name for nobody';
    }
  );

  await expectation(
    'SPACE-REMOVED',
    'a removed space closes its folders; one deleted for good leaves no rows',
    async () => {
      const s = await space();
      await file(s, 'a.txt');
      const computer = await mount(s, s.owner);
      const name = await channelOf(s);
      await db.query(`update public.teams set status = 'archived' where id = $1`, [s.team]);
      const state = await mountState(computer);
      if (state !== 'closed RIGHT_LOST') return `an archived space: ${state}`;
      if ((await channelOf(s)) === name) return 'an archived space kept the name of its channel';

      // Only a space without files can be deleted for good; its objects refuse the rest.
      const empty = await space();
      await folder(empty, 'Folder');
      await mount(empty, empty.owner);
      await db.query('delete from public.teams where id = $1', [empty.team]);
      const left = await db.one(
        `select (select count(*) from private.space_folder_streams where team_id = $1)
              + (select count(*) from private.space_folder_entries where team_id = $1)
              + (select count(*) from private.space_folder_commits where team_id = $1)
              + (select count(*) from private.space_folder_flags where team_id = $1)
              + (select count(*) from private.space_folder_mounts where team_id = $1)`,
        [empty.team]
      );
      return Number(left) === 0 ? null : `${left} rows stayed`;
    }
  );
}
