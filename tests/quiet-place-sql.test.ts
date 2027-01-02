import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { restoreClock, startClockAt } from './support/clock';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';
import { trialWorld } from './support/team-trial';

/**
 * A space moved into a team without a word (20270504110000) keeps every screen it had. Not a list of the
 * answers somebody thought of: every read a signed-in person may ask of the server with a space in hand, or
 * with nothing, is asked before the move and after it, as the owner and as a member, and compared whole.
 */

const GB = 1_000_000_000;
const VERSION = 1;
let db: TeamTestDb;
const { person, space, value, asPerson, count, refusal } = trialWorld(() => db, 21_000);
const at = (day: string) => startClockAt(`${day}T10:00:00Z`);
const plain = async <T = unknown>(sql: string, args: unknown[] = []) => {
  await db.root('set session_replication_role = replica');
  try {
    return await db.root<T>(sql, args);
  } finally {
    await db.root('set session_replication_role = origin');
  }
};
const put = async (sql: string, args: unknown[]) => (await plain<{ v: string }>(sql, args))[0]!.v;

const tariff = (team: string, owner: string, ends: string, code: string, extra = 0) =>
  db.root(
    `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on, source, claimed_at, bound_at, extra_seats)
     select u.email, u.id, $1, $3, $4::date, 'manual', now(), now(), $5 from auth.users as u where u.id = $2`,
    [team, owner, code, ends, extra]
  );
const pilot = (user: string, gb: number) =>
  db.root(
    'insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces) values ($1, $2, 5)',
    [user, gb * GB]
  );
const hire = (team: string, user: string) =>
  db.root(
    `insert into public.team_members (team_id, user_id, base_role, joined_at) values ($1, $2, 'editor', now())`,
    [team, user]
  );

let made = 0;
/** A folder of inserts that is given, and a picture, as the uploads leave them. */
async function shelf(team: string, owner: string, name: string) {
  const folder = (parent: string | null, title: string) =>
    put(
      `insert into public.team_materials (team_id, parent_folder_id, name, kind, lifecycle)
       values ($1, $2, $3, 'folder', 'active') returning id as v`,
      [team, parent, title]
    );
  const file = async (parent: string, title: string, kind: 'video' | 'image') => {
    made += 1;
    const content = made.toString(16).padStart(64, '0');
    const type = kind === 'video' ? 'video/mp4' : 'image/png';
    const object = await put(
      `insert into public.space_objects (team_id, kind, content_id, byte_size, content_type, r2_key, state, duration_ms, md5)
       values ($1, 'original', $2, 1000, $3, $4, 'committed', 4000, $5) returning id as v`,
      [team, content, type, `t/${team}/o/${content}`, content.slice(32)]
    );
    if (kind === 'video')
      await plain(
        `insert into public.space_objects
           (team_id, kind, content_id, byte_size, content_type, r2_key, state, derivative_of, variant, recipe_version)
         values ($1, 'derivative', $2, 100, 'image/webp', $3, 'committed', $4, 'sprite', 2)`,
        [team, content, `t/${team}/d/${content}/2/sprite`, object]
      );
    const id = await put(
      `insert into public.team_materials
         (team_id, parent_folder_id, name, kind, category, mime_type, size_bytes, lifecycle, space_object_id)
       values ($1, $2, $3, 'file', $4, $5, 1000, 'active', $6) returning id as v`,
      [team, parent, title, kind, type, object]
    );
    return { id, content };
  };
  const root = await folder(null, `${name} root`);
  await plain('update public.teams set storage_root_material_id = $2 where id = $1', [team, root]);
  const inserts = await folder(root, `${name} inserts`);
  const clip = await file(inserts, `${name}.mp4`, 'video');
  const picture = await file(root, `${name}.png`, 'image');
  await value('public.service_space_clip_looks_save($1, $2, $3::jsonb)', [
    team,
    VERSION,
    JSON.stringify([
      {
        contentId: clip.content,
        look: { shows: name, action: 'y', subject: 'z', tags: ['a'], text: '', sure: 0.9 }
      }
    ])
  ]);
  await asPerson(owner, 'public.add_space_insert_roots($1, $2)', [team, [inserts]]);
  await asPerson(owner, 'public.refresh_space_inserts($1, $2)', [team, VERSION]);
  return picture.id;
}

/** Every read of the server a person may ask with one space in hand, or with nothing. */
let reads: { call: string; spaced: boolean }[];
/** The ones that write what they have seen, and what the server counts for itself. */
const MORE = ['get_team_tariff', 'get_my_space_access', 'list_team_invitations'];
const COUNTED = [
  'private.space_capacity_bytes($1)',
  'private.team_seat_limit($1)',
  'private.team_seats_used($1)',
  'private.team_workspace_allowed($1)',
  'private.space_gives_inserts($1)',
  'private.restitch_crew($1)',
  'private.space_inserts_left($1)'
];
const OF_PERSON = ['private.ai_daily_grant($1)', 'private.knowledge_reward_cells($1)'];
/** The minute and the second of the asking itself. */
const SECONDS = /(?<="\d{4}-\d\d-\d\dT\d\d):[^"]*/g;

type Screens = Record<string, string>;
async function screens(teams: string[], viewers: Record<string, string>): Promise<Screens> {
  const seen: Screens = {};
  const ask = async (user: string, key: string, sql: string, args: unknown[]) => {
    const said = await db
      .asUser<{ v: unknown }>(user, sql, args)
      .then(rows => JSON.stringify(rows[0]?.v ?? null))
      .catch((error: Error) => `! ${error.message}`);
    seen[key] = said.replace(SECONDS, '');
  };
  for (const [who, user] of Object.entries(viewers)) {
    for (const call of OF_PERSON) await ask(user, `${who} ${call}`, `select ${call} as v`, [user]);
    for (const read of reads)
      for (const [i, team] of (read.spaced ? teams : ['']).entries())
        await ask(
          user,
          `${who} ${read.call}${read.spaced ? ` #${i}` : ''}`,
          `select coalesce(jsonb_agg(to_jsonb(x)), '[]') as v from public.${read.call}${read.spaced ? '($1)' : '()'} as x`,
          read.spaced ? [team] : []
        );
    for (const [i, team] of teams.entries()) {
      for (const call of COUNTED) await ask(user, `${call} #${i}`, `select ${call} as v`, [team]);
      await ask(user, `${who} review #${i}`, 'select public.space_inserts_review($1, 1) as v', [
        team
      ]);
      await ask(
        user,
        `${who} quote #${i}`,
        `select public.billing_quote($1, 'plan', 'lead', 3, 0, 0, 'month', null) as v`,
        [team]
      );
    }
  }
  return seen;
}
const changed = (was: Screens, now: Screens) =>
  Object.keys({ ...was, ...now })
    .filter(key => was[key] !== now[key])
    .sort();
/**
 * What is another answer once everybody may pay: a plan is not sold to a space whose days stand, and the room
 * of its own «Команда» plan is not shared out by person. With payments closed there is neither.
 */
const SOLD: Record<string, string[]> = {
  solo: ['owner quote #0'],
  lead: [
    'member get_space_storage_summary #0',
    'member get_team_pool #0',
    'owner get_team_pool #0',
    'owner quote #0'
  ],
  old: ['owner quote #0', 'owner quote #1'],
  free: ['owner quote #0']
};

interface Somebody {
  owner: string;
  member: string;
  team: string;
  /** All of theirs, the one that moves first. */
  teams: string[];
}
let head: string;
let home: string;
const people: Record<string, Somebody> = {};
const viewers = (one: Somebody) => ({ owner: one.owner, member: one.member });
const before: Record<string, Screens> = {};

const add = (team: string, quiet: boolean) =>
  db.root('select private.crew_put($1, $2, null, $3)', [home, team, quiet]);
/** As the move does it: the place has as many people as the space had. */
async function moved(team: string) {
  const seats = await value<number | null>('private.team_seat_limit($1)', [team]);
  await add(team, true);
  await db.root('update private.crew_shares set members = $2 where team_id = $1', [team, seats]);
}
const overview = (user: string, team: string) =>
  asPerson<Record<string, unknown>>(user, 'public.crew_overview($1)', [team]);
const places = async () =>
  (
    await asPerson<{ places: { id: string; gb: number; members: number; people: number }[] }>(
      head,
      'public.crew_people($1)',
      [home]
    )
  ).places;
/** What the payments say of the plan, while they are open. */
const subscription = async (one: Somebody) =>
  (
    await asPerson<{
      enabled: boolean;
      spaces?: { id: string; subscription: { endsOn: string; daysLeft: number } | null }[];
    }>(one.owner, 'public.billing_overview()')
  ).spaces?.find(space => space.id === one.teams.at(-1))?.subscription;
/** What the journals of all the spaces have of the team, whose journal it is first. */
const journal = async () =>
  (
    await db.root<{ v: string }>(
      `select t.name || ' ' || e.action || ' ' || coalesce(e.target ->> 'note', '') as v
         from public.team_audit_events as e join public.teams as t on t.id = e.team_id
        where e.action like 'crew.%' order by 1`
    )
  ).map(row => row.v);
const days = async (one: Somebody) => {
  const told = await asPerson<{ endsOn: string; daysLeft: number; state: string }>(
    one.owner,
    'public.get_team_tariff($1)',
    [one.teams.at(-1)]
  );
  return [told.endsOn, told.daysLeft, told.state];
};

async function world(paid: boolean) {
  at('2027-01-05');
  db = await createTeamTestDb({ throughMigration: '20270504110001' });
  // New accounts: чарунки come from a plan alone, or no difference would be seen.
  await db.root(
    "update private.ai_settings set legacy_accounts_before = '2020-01-01', no_plan_daily_grant = 5, knowledge_reward_enabled = true"
  );
  if (paid) await open();
  head = await person(true);
  await pilot(head, 100);
  home = await space(head);
  await db.root("update public.teams set name = 'Home', storage_pilot = true where id = $1", [
    home
  ]);

  const somebody = async (name: string, gb: number | null, alone = false) => {
    const owner = await person();
    if (gb) await pilot(owner, gb);
    const team = await space(owner);
    await db.root('update public.teams set name = $2, storage_pilot = $3 where id = $1', [
      team,
      name,
      gb !== null
    ]);
    const member = await person();
    if (!alone) await hire(team, member);
    return (people[name] = { owner, member, team, teams: [team] });
  };
  const solo = await somebody('solo', null, true);
  await tariff(solo.team, solo.owner, '2027-02-14', 'solo');
  const lead = await somebody('lead', null);
  await tariff(lead.team, lead.owner, '2027-03-20', 'lead', 2);
  await hire(lead.team, await person());
  await shelf(lead.team, lead.owner, 'mine');
  // The plan is on the old space on Google Drive, the work in its copy.
  const old = await somebody('old', 40);
  const drive = await put(
    `insert into public.teams (name, owner_id, storage_backend) values ('Before', $1, 'drive') returning id as v`,
    [old.owner]
  );
  await plain(
    `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'admin')`,
    [drive, old.owner]
  );
  await hire(drive, old.member);
  await tariff(drive, old.owner, '2027-04-01', 'lead', 1);
  await db.root(
    `insert into private.space_copy_runs (source_team_id, target_team_id, actor_id, idempotency_key)
     values ($1, $2, $3, 'quiet-place-copy-run')`,
    [drive, old.team, old.owner]
  );
  old.teams.push(drive);
  await somebody('free', 35);

  await db.root('select private.crew_standing_begin($1, 9, 900)', [home]);
  await db.root('update private.crew_spaces set own_gb = 100 where team_id = $1', [home]);
  const picture = await shelf(home, head, 'theirs');
  await asPerson(head, 'public.set_crew_restitch_sources($1, $2, $3::jsonb)', [
    home,
    'start',
    JSON.stringify([{ materialId: picture }])
  ]);

  reads = await db.root<{ call: string; spaced: boolean }>(
    `select p.proname as call, p.pronargs > p.pronargdefaults as spaced
         from pg_proc as p
        where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
          and has_function_privilege('authenticated', p.oid, 'execute')
          and (p.provolatile <> 'v' or p.proname = any($1))
          and (p.pronargs = p.pronargdefaults
               or (p.pronargs = p.pronargdefaults + 1 and p.proargtypes[0] = 'uuid'::regtype))
          and p.prorettype <> 'trigger'::regtype
        order by 1`,
    [MORE]
  );
  for (const [name, one] of Object.entries(people))
    before[name] = await screens(one.teams, viewers(one));
}
/** Everybody may pay for a plan. */
const open = async () => {
  await db.root('update private.billing_settings set enabled = true');
  await db.root(
    'update private.billing_providers set enabled = true where code = (select min(code) from private.billing_providers)'
  );
  expect(await value('private.billing_is_open()')).toBe(true);
};

/** Where the room and the people of a space are told. */
const NUMBERS = [
  ...['member', 'owner'].flatMap(who => [
    `${who} get_my_space_access`,
    `${who} get_space_storage_summary #0`,
    `${who} get_team_tariff #0`
  ]),
  'private.space_capacity_bytes($1) #0',
  'private.team_seat_limit($1) #0'
];

// Every screen of everybody is some hundreds of calls: on a busy machine more than the usual five seconds.
describe.each(['closed', 'open'])(
  'moved without a word, payments %s',
  { timeout: 60_000 },
  payments => {
    beforeAll(async () => {
      await world(payments === 'open');
    }, 300_000);
    const known = (name: string) => (payments === 'open' ? SOLD[name]! : []);
    afterAll(async () => {
      restoreClock();
      await db.close();
    });

    it('asks what the screens ask', () => {
      expect(reads.length).toBeGreaterThan(80);
      expect(reads.map(read => read.call)).toEqual(
        expect.arrayContaining([
          ...MORE,
          'billing_overview',
          'crew_overview',
          'crew_people',
          'crew_shares',
          'get_space_removal_preview',
          'get_space_storage_summary',
          'get_team_pool',
          'list_my_teams_v2',
          'list_team_audit_events',
          'my_crew_asks',
          'restitch_pools',
          'space_inserts',
          'team_seats'
        ])
      );
      // The owner of each is answered, not refused: an error twice would be equal too.
      for (const [name, seen] of Object.entries(before))
        for (const call of [
          'get_team_tariff',
          'crew_people',
          'space_inserts',
          'restitch_pools',
          'team_seats'
        ])
          expect(seen[`owner ${call} #0`], `${name} ${call}`).not.toMatch(/^!/);
    });

    it.each(['solo', 'lead', 'old', 'free'])(
      'the screens of «%s» are word for word what they were',
      async name => {
        const one = people[name]!;
        await moved(one.team);
        expect(changed(before[name]!, await screens(one.teams, viewers(one)))).toEqual(known(name));
      },
      120_000
    );

    it('is written into no journal, and the head sees everybody', async () => {
      expect(await journal()).toEqual([]);
      const seen = await places();
      expect(seen.map(one => one.id).sort()).toEqual(
        [home, ...Object.values(people).map(one => one.team)].sort()
      );
      expect(seen.find(one => one.id === people.lead!.team)).toMatchObject({
        members: 4,
        people: 3
      });
      expect(seen.find(one => one.id === people.free!.team)).toMatchObject({ gb: 35, members: 50 });
    });

    it('what the head changes is the new number, and nothing else', async () => {
      const { free, lead } = people as Record<string, Somebody>;
      const give = (team: string, gb: number, members: number) =>
        asPerson(head, 'public.crew_place_set($1, $2, $3, $4)', [home, team, gb, members]);
      await give(free!.team, 60, 5);
      expect(changed(before.free!, await screens(free!.teams, viewers(free!)))).toEqual(
        [...known('free'), ...NUMBERS].sort()
      );
      expect(await value('private.space_capacity_bytes($1)::text', [free!.team])).toBe(
        `${60 * GB}`
      );
      expect(await asPerson(free!.owner, 'public.get_team_tariff($1)', [free!.team])).toMatchObject(
        {
          seatsTotal: 5,
          onTeam: null
        }
      );
      await give(lead!.team, 200, 4);
      expect(
        JSON.stringify(
          await asPerson(lead!.owner, 'public.get_space_storage_summary($1)', [lead!.team])
        )
      ).toContain(`${200 * GB}`);
      await give(lead!.team, 120, 4);
      await give(free!.team, 35, 50);
      for (const name of ['lead', 'free'])
        expect(
          changed(before[name]!, await screens(people[name]!.teams, viewers(people[name]!)))
        ).toEqual(known(name));
    });

    it('asks for the inserts only when the head does, and then shows that alone', async () => {
      const one = people.lead!;
      const was = before.lead!;
      const now = async () => screens(one.teams, viewers(one));
      const ask = () => asPerson(head, 'public.crew_set_gives($1, $2, true)', [home, one.team]);
      const answer = (on: boolean) =>
        asPerson(one.owner, 'public.crew_answer_gives($1, $2)', [one.team, on]);
      expect(await refusal(answer(true))).toBe('WRONG_STATE');
      await ask();
      const asked = await now();
      expect(changed(was, asked)).toEqual([...known('lead'), 'owner crew_overview #0'].sort());
      // They lead their own plan as before, and no word of the other one but the ask.
      expect(await overview(one.owner, one.team)).toMatchObject({
        role: 'head',
        wants: { head: expect.any(String), clips: 1, spaces: 5 }
      });
      expect(await overview(one.member, one.team)).toEqual({ role: 'none' });
      await answer(false);
      expect(changed(was, await now())).toEqual(known('lead'));
      // «Give» is the word of the owner: from now on it is a team they know of.
      await ask();
      await answer(true);
      expect(await overview(one.owner, one.team)).toMatchObject({ role: 'joined', gives: 'on' });
      expect(await asPerson(one.owner, 'public.get_team_tariff($1)', [one.team])).toMatchObject({
        onTeam: { home: 'Home' }
      });
    });

    it('the days are as many two months later, and go on from there off the team', async () => {
      const then = {
        solo: [
          ['2027-02-14', 40, 'active'],
          ['2027-04-10', 40, 'active']
        ],
        old: [
          ['2027-04-01', 86, 'active'],
          ['2027-05-26', 86, 'active']
        ]
      } as const;
      for (const name of ['solo', 'old'] as const)
        expect(await days(people[name]!)).toEqual(then[name][0]);
      at('2027-03-01');
      await db.root('select private.crew_sync_due()');
      await db.root('select private.queue_tariff_notices()');
      for (const name of ['solo', 'old'] as const) {
        const one = people[name]!;
        expect(await days(one), name).toEqual(then[name][1]);
        // The settings, the payments and the removal say one thing.
        if (payments === 'open')
          expect(await subscription(one), name).toMatchObject({
            endsOn: then[name][1][0],
            daysLeft: then[name][1][1]
          });
        for (const team of one.teams)
          expect(await value('private.team_workspace_allowed($1)', [team]), name).toBe(true);
      }
      expect(
        await db.root(
          'select n.kind, n.period_end::text, t.team_id, t.plan_code from public.space_tariff_notices as n join public.space_tariffs as t on t.id = n.tariff_id'
        )
      ).toEqual([]);
      for (const name of ['solo', 'old'] as const)
        await db.root('select private.crew_drop($1, null)', [people[name]!.team]);
      for (const name of ['solo', 'old'] as const)
        expect(await days(people[name]!), name).toEqual(then[name][1]);
      at('2027-03-02');
      expect(await days(people.solo!)).toEqual(['2027-04-10', 39, 'active']);
      // The head pressed for other numbers, and that is in the head's own.
      expect((await journal()).filter(line => !line.startsWith('Home crew.share'))).toEqual([]);
    });

    it('goes back in, and the one who was invited is told all as before', async () => {
      const one = people.solo!;
      const was = await screens(one.teams, viewers(one));
      await moved(one.team);
      expect(changed(was, await screens(one.teams, viewers(one)))).toEqual(known('solo'));
      await db.root('select private.crew_drop($1, null)', [one.team]);
      await add(one.team, false);
      const loud = await screens(one.teams, viewers(one));
      const told = changed(was, loud);
      expect(told).toEqual(
        expect.arrayContaining(
          ['crew_overview', 'crew_people', 'crew_shares', 'get_team_tariff', 'space_inserts'].map(
            call => `owner ${call} #0`
          )
        )
      );
      expect(await overview(one.owner, one.team)).toMatchObject({ role: 'joined' });
      expect(await count("public.team_audit_events where action = 'crew.joined'")).toBeGreaterThan(
        0
      );
    });

    it('is not taken back while somebody would be told by it', async () => {
      const back = readFileSync(
        'supabase/rollback/20270504110000_a_quiet_place_in_a_team.sql',
        'utf8'
      );
      expect(await refusal(db.db.exec(back))).toContain('QUIET_PLACES_IN_USE');
      await db.db.exec('rollback');
    });
  }
);
