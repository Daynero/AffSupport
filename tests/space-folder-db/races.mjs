// Two and more connections at once. Every proof is made deterministic by holding a transaction open at the
// exact place, and not by hoping that two of them meet.
import {
  begin,
  channelOf,
  connect,
  db,
  expectation,
  fact,
  file,
  folder,
  messagesIn,
  mirrors,
  mount,
  mountState,
  move,
  open,
  proof,
  Reader,
  replace,
  restore,
  seqOf,
  sleep,
  space,
  swap,
  timed,
  trash,
  waitsForLock,
  wholeJournal
} from './lib.mjs';

const STAMP = 'private.space_folder_stamp(uuid)';
const OPEN = 'private.space_folder_open(uuid)';
const RENAME = 'update public.team_materials set name = $2 where id = $1';
const TRY =
  'if not pg_catalog.pg_try_advisory_xact_lock(20270320, private.space_folder_slot(p_team)) then';

/** The first design: a deferred trigger on every material, which stamps at the first dirty row it meets. */
export const perRowStamp = {
  up: `create function private.space_folder_old_stamp() returns trigger
         language plpgsql security definer set search_path = '' as $$
       declare v_team uuid := case when tg_op = 'DELETE' then old.team_id else new.team_id end;
       begin
         if exists (select 1 from private.space_folder_entries e where e.team_id = v_team and e.seq is null) then
           perform private.space_folder_stamp(v_team);
         end if;
         return null;
       end $$;
       create constraint trigger space_folder_old_stamp after insert or update or delete on public.team_materials
         deferrable initially deferred for each row execute function private.space_folder_old_stamp();`,
  down: `drop trigger space_folder_old_stamp on public.team_materials;
         drop function private.space_folder_old_stamp();`
};

async function connections(count) {
  return Promise.all(Array.from({ length: count }, () => connect()));
}
const closing = clients => Promise.all(clients.map(client => client.close()));
/** Until `client` waits for a lock again, and no longer for `gate`. */
async function waitsPast(client, gate) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const past = await db.one(
      `select wait_event_type = 'Lock' and not $2 = any(pg_blocking_pids(pid))
         from pg_stat_activity where pid = $1`,
      [client.processID, gate.processID]
    );
    if (past) return;
    await sleep(25);
  }
  throw new Error('The connection never came to its next lock');
}
const codes = (...results) => results.map(result => result.code).filter(Boolean);

export async function raceProofs() {
  await proof('ORDER', 'a reader never passes a change that commits later', {
    // Numbers given by the writer: a sequence in the row trigger.
    old: {
      up: 'create sequence private.space_folder_old_seq start 1000;',
      functions: {
        'private.space_folder_mark(uuid,boolean)': swap(
          'begin',
          `begin
             update private.space_folder_entries e set seq = nextval('private.space_folder_old_seq'),
               alias = e.name, alias_key = case when e.state = 'active' then e.name_key end,
               freed_key = null, freed_parent_id = null
              where e.team_id = p_team and e.seq is null;`
        ),
        [STAMP]: source =>
          swap(
            'to_seq := s.seq + v_count;',
            'to_seq := greatest(s.seq, (select max(e.seq) from private.space_folder_entries e where e.team_id = p_team));'
          )(swap('if v_count = 0 then', 'if v_count < 0 then')(source))
      },
      down: 'drop sequence private.space_folder_old_seq;'
    },
    check: async () => {
      const s = await space();
      const [slow, quick] = [await file(s, 'slow.txt'), await file(s, 'quick.txt')];
      await open(s);
      const reader = await new Reader(s).start();
      const [first] = await connections(1);
      try {
        await first.query('begin');
        await first.query(RENAME, [slow, 'slow 1.txt']);
        await db.query(RENAME, [quick, 'quick 1.txt']);
        await reader.read();
        await first.query('commit');
        return mirrors(s, reader);
      } finally {
        await closing([first]);
      }
    }
  });

  await proof(
    'ONE-SNAPSHOT',
    'a cleaning between the bounds and the rows hides nothing from a reader',
    {
      // The same answer in two statements of plpgsql, with the pause that makes the gap visible.
      old: {
        functions: {
          'private.space_folder_changes(uuid,uuid,bigint,integer)': () =>
            `create or replace function private.space_folder_changes(p_team uuid, p_epoch uuid, p_since bigint, p_limit integer default 1000)
             returns jsonb language plpgsql volatile security definer set search_path = '' as $$
           declare s private.space_folder_streams%rowtype; v_items jsonb;
           begin
             select * into s from private.space_folder_streams x where x.team_id = p_team;
             if p_since < s.min_seq or p_since > s.seq then return jsonb_build_object('kind', 'expired', 'epoch', s.epoch); end if;
             perform pg_catalog.pg_advisory_xact_lock(4242);
             select coalesce(jsonb_agg(private.space_folder_item(e) order by e.seq), '[]') into v_items
               from private.space_folder_entries e where e.team_id = p_team and e.seq > p_since;
             return jsonb_build_object('kind', 'ok', 'prev', p_since, 'seq', s.seq, 'more', false, 'items', v_items);
           end $$`
        }
      },
      check: async ({ old }) => {
        const s = await space();
        const id = await file(s, 'erased.txt');
        await open(s);
        const reader = await new Reader(s).start();
        await trash(s, id);
        await db.query('delete from public.team_materials where id = $1', [id]);
        const [slow] = await connections(1);
        try {
          await db.query('select pg_advisory_lock(4242)');
          const reading = reader.read(slow);
          if (old) await waitsForLock(slow);
          else await reading;
          await db.query(`select private.space_folder_purge($1, now() + interval '1 second')`, [
            s.team
          ]);
          await db.query('select pg_advisory_unlock(4242)');
          await reading;
          return mirrors(s, reader);
        } finally {
          await db.query('select pg_advisory_unlock_all()');
          await closing([slow]);
        }
      }
    }
  );

  await proof(
    'OPEN-BUSY',
    'opening a folder during a change that lasts 10 s does not stop the space',
    {
      old: {
        functions: {
          [OPEN]: swap(
            TRY,
            `perform pg_catalog.pg_advisory_xact_lock(20270320, private.space_folder_slot(p_team));
           if false then`
          )
        }
      },
      check: async ({ old }) => {
        const s = await space();
        const [held, busy] = [await file(s, 'held.txt'), await file(s, 'busy.txt')];
        const [long, opener, writer] = await connections(3);
        try {
          await long.query('begin');
          await long.query(RENAME, [held, 'held 1.txt']);
          let running = true;
          const opening = open(s, opener);
          await sleep(300);
          let slowest = 0;
          let changes = 0;
          const writing = (async () => {
            while (running) {
              slowest = Math.max(
                slowest,
                (await timed(writer, RENAME, [busy, `busy ${(changes += 1)}.txt`])).ms
              );
              await sleep(100);
            }
          })();
          await sleep(10_000);
          await long.query('commit');
          const attempts = await opening;
          running = false;
          await writing;
          if (!old)
            fact('during the 10 s', {
              changesOfOthers: changes,
              slowestMs: slowest,
              attemptsToOpen: attempts
            });
          if (slowest > 2000) return `another change of the space waited ${slowest} ms`;
          return mirrors(s);
        } finally {
          await closing([long, opener, writer]);
        }
      }
    }
  );

  await proof('OPEN-MISSED', 'a change that is under way when the folder is opened is not lost', {
    old: { functions: { [OPEN]: swap(TRY, 'if false then') } },
    check: async () => {
      const s = await space();
      const held = await file(s, 'held.txt');
      const [long, opener] = await connections(2);
      try {
        await long.query('begin');
        await long.query(RENAME, [held, 'held 1.txt']);
        const opening = open(s, opener);
        await sleep(500);
        await long.query('commit');
        await opening;
        return mirrors(s);
      } finally {
        await closing([long, opener]);
      }
    }
  });

  await proof('OPEN-TEAMS', 'opening a folder never waits for the row of the space', {
    // The foreign key DESIGN section 3 draws: streams.team_id references public.teams.
    old: {
      up: `alter table private.space_folder_streams add constraint space_folder_old_fk
             foreign key (team_id) references public.teams (id) on delete cascade not valid;`,
      down: 'alter table private.space_folder_streams drop constraint space_folder_old_fk;'
    },
    check: async () => {
      const s = await space({ members: { person: { role: 'editor' } } });
      const [writer, opener] = await connections(2);
      try {
        // What remove_member and update_membership do: the row of the space, then the member.
        await writer.query('begin');
        await writer.query('select 1 from public.teams where id = $1 for update', [s.team]);
        const opening = timed(opener, 'select private.space_folder_open($1)', [s.team]);
        await sleep(500);
        const changing = await timed(
          writer,
          `update public.team_members set base_role = 'admin' where team_id = $1 and user_id = $2`,
          [s.team, s.people.person]
        );
        await writer.query(changing.code ? 'rollback' : 'commit');
        const failed = codes(changing, await opening);
        return failed.length ? `the database answered ${failed.join(', ')}` : null;
      } finally {
        await closing([writer, opener]);
      }
    }
  });

  await proof(
    'CASCADE',
    'the emptying of old trash and the clean-up of a catalog meet in two spaces, each in its own order',
    {
      old: perRowStamp,
      check: async () => {
        const [one, two] = [await space(), await space()];
        const [trashed, copies] = [[], []];
        for (const [place, s] of [one, two].entries()) {
          // In the trash for a week. The sweeper starts from the space that has waited longest: `one`.
          const old = await file(s, 'old.txt');
          await trash(s, old);
          await db.query(
            `update public.team_materials set trashed_at = private.space_trash_repaired_at()
               - interval '7 days' + make_interval(secs => $2) where id = $1`,
            [old, place + 1]
          );
          trashed.push(old);
          // A video the updater made and its catalog gave up. The updater starts from `two`.
          const video = await file(s, 'clip.mp4');
          await db.query(`update public.team_materials set category = 'video' where id = $1`, [
            video
          ]);
          const catalog = await db.one(
            `insert into public.team_materials (team_id, parent_folder_id, name, kind, category, companion_of, companion_kind)
             values ($1, $2, 'Clip catalog', 'file', 'other', $3, 'product_catalog') returning id`,
            [s.team, s.root, video]
          );
          await db.query(
            `insert into public.team_product_catalogs (material_id, team_id, source_link, product_count, sheet_url, video_link, settings_snapshot)
             values ($1, $2, 'https://offer.test/?s=1', 3, 'https://feeds.test/a.csv', 'https://feeds.test/x.mp4', '{}')`,
            [catalog, s.team]
          );
          const copy = await file(s, 'clip restitched 1.mp4');
          await db.query(
            `insert into public.team_catalog_restitch_copies
               (material_id, catalog_material_id, team_id, role, drive_file_id, retired_at, next_delete_at)
             values ($1, $2, $3, 'retired', $4, now(), now() - make_interval(mins => $5))`,
            [copy, catalog, s.team, `space:${copy}`, place + 1]
          );
          copies.push(copy);
          await open(s);
        }
        const [sweeper, updater, changeOfOne, changeOfTwo] = await connections(4);
        try {
          // The two jobs as their functions call them. Neither waits for the other before its commit.
          for (const [client, job, files] of [
            [sweeper, 'service_expire_space_trash', trashed],
            [updater, 'service_retire_space_restitch_copies', copies]
          ]) {
            await client.query('begin');
            await client.query(`select public.${job}(50)`);
            const left = await client.one(
              'select count(*)::integer from public.team_materials where id = any($1)',
              [files]
            );
            if (left) throw new Error(`${job} left ${left} of ${files.length} files`);
          }
          // Somebody else's change is being committed in each space, so both jobs stand at the first
          // stream they come to; then these two end, and each job goes on to its next one.
          for (const [client, s] of [
            [changeOfOne, one],
            [changeOfTwo, two]
          ]) {
            await client.query('begin');
            await client.query(
              'select 1 from private.space_folder_streams where team_id = $1 for update',
              [s.team]
            );
          }
          const sweeping = timed(sweeper, 'commit');
          await waitsForLock(sweeper);
          const updating = timed(updater, 'commit');
          await waitsForLock(updater);
          await changeOfTwo.query('commit');
          await waitsPast(updater, changeOfTwo);
          await changeOfOne.query('commit');
          const failed = codes(await sweeping, await updating);
          if (failed.length) return `the database answered ${failed.join(', ')}`;
          return (await mirrors(one)) ?? (await mirrors(two));
        } finally {
          await closing([sweeper, updater, changeOfOne, changeOfTwo]);
        }
      }
    }
  );

  await proof(
    'NEIGHBOUR',
    'a name is let go while another connection is changing the neighbour that would take it',
    {
      old: {
        functions: {
          'private.space_folder_number(uuid,bigint,text)': swap(
            'for update skip locked) neighbour',
            'for update) neighbour'
          )
        }
      },
      check: async () => {
        const s = await space();
        const [first, second] = [await file(s, 'a.txt'), await file(s, 'a.txt')];
        await open(s);
        const [one, two] = await connections(2);
        try {
          const content = await db.one(
            `insert into public.space_objects (team_id, content_id, byte_size, content_type, r2_key)
           values ($1, $2, 5, 'text/plain', $3) returning id`,
            [s.team, 'e'.repeat(64), `t/${s.team}/o/${'e'.repeat(64)}`]
          );
          await two.query('begin');
          await two.query('update public.team_materials set space_object_id = $2 where id = $1', [
            second,
            content
          ]);
          const letting = timed(one, RENAME, [first, 'b.txt']);
          await Promise.race([letting, waitsForLock(one)]);
          const changing = await timed(two, 'commit');
          const failed = codes(await letting, changing);
          if (failed.length) return `the database answered ${failed.join(', ')}`;
          const alias = await db.one(
            'select alias from private.space_folder_entries where team_id = $1 and material_id = $2',
            [s.team, second]
          );
          return alias === 'a.txt'
            ? mirrors(s)
            : `the only a.txt of the folder is shown as ${alias}`;
        } finally {
          await closing([one, two]);
        }
      }
    }
  );

  await proof(
    'RIGHT-AND-FILE',
    'a right is taken while a file is renamed: the old channel never hears the name',
    {
      // The name of the channel read before the lock, not by the statement that takes it.
      old: {
        functions: {
          [STAMP]: swap(
            `  select * into s from private.space_folder_streams x where x.team_id = p_team for update;
  if not found or s.opened_at is null then return; end if;`,
            `  perform set_config('soty.space_folder_old', (select x.channel from private.space_folder_streams x where x.team_id = p_team), true);
  select * into s from private.space_folder_streams x where x.team_id = p_team for update;
  if not found or s.opened_at is null then return; end if;
  s.channel := current_setting('soty.space_folder_old');`
          )
        }
      },
      check: async () => {
        const s = await space({ members: { leaver: { role: 'editor' } } });
        const id = await file(s, 'plan.txt');
        await mount(s, s.owner);
        await mount(s, s.people.leaver);
        const before = await channelOf(s);
        const [owner, writer] = await connections(2);
        try {
          await begin(owner, s.owner);
          await owner.query('select * from public.remove_member($1, $2)', [
            s.team,
            s.people.leaver
          ]);
          await owner.query('set constraints all immediate');
          const renaming = timed(writer, RENAME, [id, 'secret plan.txt']);
          await waitsForLock(writer);
          await owner.query('commit');
          const answer = await renaming;
          if (answer.code) return `the rename failed: ${answer.message}`;
          const names = async channel =>
            JSON.stringify(await messagesIn(channel)).includes('secret plan.txt');
          if (await names(before))
            return 'the new name of the file went to the channel the removed person knows';
          return (await names(await channelOf(s))) ? null : 'the new name of the file went nowhere';
        } finally {
          await closing([owner, writer]);
        }
      }
    }
  );

  await proof('RIGHT-AND-MOUNT', 'a right is taken while that person opens the folder', {
    old: {
      functions: {
        'public.service_space_folder_mount(uuid,uuid,text,text,text)': swap(
          '  v_answer := private.space_folder_allowed(p_team, p_actor);\n',
          ''
        )
      }
    },
    check: async () => {
      const s = await space({ members: { leaver: { role: 'editor' } } });
      const id = await file(s, 'plan.txt');
      await mount(s, s.owner);
      const [busy, owner, late] = await connections(3);
      try {
        await busy.query('begin');
        await busy.query(RENAME, [id, 'plan 1.txt']);
        await busy.query('set constraints all immediate');
        await begin(owner, s.owner);
        await owner.query('select * from public.remove_member($1, $2)', [s.team, s.people.leaver]);
        const removing = timed(owner, 'commit');
        await waitsForLock(owner);
        const mounting = mount(s, s.people.leaver, late);
        await waitsForLock(late);
        await busy.query('commit');
        await removing;
        const mounted = await mounting;
        if (mounted.kind === 'ok' && (await mountState(mounted)) === 'active') {
          return `the removed person has the folder and ${mounted.channel === (await channelOf(s)) ? 'the live' : 'an old'} channel`;
        }
        return null;
      } finally {
        await closing([busy, owner, late]);
      }
    }
  });

  const COMPUTERS = ['computer 1', 'computer 2', 'computer 3'];
  const numbers = async s =>
    (
      await db.rows(
        `select e.material_id as id, e.seq, array(select private.space_folder_seq_of_others(e, device)
                  from unnest($2::text[]) with ordinality asked(device, place) order by place) as others
           from private.space_folder_entries e where e.team_id = $1`,
        [s.team, COMPUTERS]
      )
    ).map(row => ({ ...row, seq: Number(row.seq) }));

  /**
   * Six connections change one space at random; two computers read it meanwhile. A rename comes without the
   * lock of the space, as the catalogs, the transcripts and the video variants write; the rest takes it, as
   * the web does. `locked: false` leaves that lock out: nobody writes so today, and it shows whose the
   * deadlocks are then. Answers with everything the database refused.
   */
  const storm = async (s, { read, locked = true }) => {
    const folders = [s.root, await folder(s, 'One'), await folder(s, 'Two')];
    const files = [];
    for (let index = 0; index < 18; index += 1)
      files.push(await file(s, 'a.txt', folders[index % 3]));
    if (read) await mount(s, s.owner);
    const from = read ? await seqOf(s) : 0;
    const opened = read ? await numbers(s) : [];
    const clients = await connections(8);
    // Three of the six are computers with the folder, the others are the web.
    if (read)
      for (const [index, device] of COMPUTERS.entries())
        await clients[index].query(`select set_config('soty.space_folder_by', $1, false)`, [
          device
        ]);
    const refused = [];
    const pick = list => list[Math.floor(Math.random() * list.length)];
    const names = ['a.txt', 'A.txt', 'b.txt', 'a 2.txt'];
    const underTeams = async (client, action) => {
      await client.query('begin');
      try {
        if (locked)
          await client.query('select 1 from public.teams where id = $1 for no key update', [
            s.team
          ]);
        await action();
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      }
    };
    const actions = {
      rename: (client, id) => client.query(RENAME, [id, pick(names)]),
      move: (client, id) => move(s, id, pick(folders), client),
      content: (client, id) => underTeams(client, () => replace(s, id, client)),
      trash: (client, id) => trash(s, id, client),
      restore: (client, id) => restore(s, id, client),
      create: client =>
        underTeams(client, async () =>
          files.push(await file(s, pick(names), pick(folders), client))
        ),
      folder: async client => {
        const id = pick(folders.slice(1));
        await trash(s, id, client);
        await restore(s, id, client);
      }
    };
    try {
      const readers = read ? [await new Reader(s).start(), await new Reader(s).start()] : [];
      let writing = true;
      const reading = readers.map(async (reader, index) => {
        while (writing) {
          if ((await reader.read(clients[6 + index], 5)) !== 'ok')
            refused.push('a reader was sent back');
          await sleep(Math.random() * 20);
        }
      });
      await Promise.all(
        clients.slice(0, 6).map(async client => {
          for (let step = 0; step < 40; step += 1) {
            const name = pick(['rename', 'rename', ...Object.keys(actions)]);
            try {
              await actions[name](client, pick(files));
            } catch (error) {
              // The web refuses to move what is in the trash or into it: an answer, not a fault.
              if (name === 'move' && ['WRONG_STATE', 'NOT_FOUND'].includes(error.message)) continue;
              refused.push(
                `${name}: ${error.code} ${error.message} ${(error.where ?? '').split('\n')[0]}`
              );
            }
          }
        })
      );
      writing = false;
      await Promise.all(reading);
      return { refused, readers, from, opened, files: files.length };
    } finally {
      await closing(clients);
    }
  };

  await expectation(
    'STRESS',
    'six connections, 40 changes each: no refusal, no gap, every reader agrees',
    async () => {
      const without = await storm(await space(), { read: false });
      fact('the same storm in a space without the folder, refusals', [...new Set(without.refused)]);
      const s = await space();
      const { refused, readers, from, opened, files } = await storm(s, { read: true });
      if (refused.length)
        return `${refused.length} refusals: ${[...new Set(refused)].slice(0, 6).join(' | ')}`;
      for (const reader of readers) {
        const problem = await mirrors(s, reader);
        if (problem) return problem;
      }
      let last = from;
      const signals = (await messagesIn(await channelOf(s)))
        .map(({ payload }) => payload)
        .sort((a, b) => a.seq - b.seq);
      for (const { prev, seq } of signals) {
        if (prev !== last || seq <= prev) return `a gap: ${last}, then ${prev} -> ${seq}`;
        last = seq;
      }
      if (last !== (await seqOf(s)))
        return `the last signal says ${last}, the stream ${await seqOf(s)}`;
      // Who wrote what, told by the signals alone, against what the rows say.
      const written = new Map(opened.map(({ id, seq }) => [id, { web: seq }]));
      for (const { by, items } of signals) {
        if (!items) return 'a signal without its items: the writers cannot be compared';
        for (const { id, seq } of items)
          written.set(id, { ...written.get(id), [by ?? 'web']: seq });
      }
      for (const { id, others } of await numbers(s)) {
        for (const [index, device] of COMPUTERS.entries()) {
          const expected = Math.max(
            0,
            ...Object.entries(written.get(id) ?? {}).map(([by, seq]) => (by === device ? 0 : seq))
          );
          if (Number(others[index]) !== expected)
            return `${device}: the last change of others is ${others[index]}, by the signals ${expected}`;
        }
      }
      const rows = [...(await wholeJournal(s)).values()].filter(item => item.state === 'active');
      const taken = new Set(rows.map(item => `${item.parentId} ${item.name.toLowerCase()}`));
      if (taken.size !== rows.length) return 'two files of one folder have the same name';
      const dirty = await db.one(
        'select count(*) from private.space_folder_entries where seq is null'
      );
      const marks = await db.one('select count(*) from private.space_folder_commits');
      if (Number(dirty) || Number(marks))
        return `${dirty} rows without a number and ${marks} marks were left`;
      const count = ({ refused: list }) => list.filter(text => text.includes('40P01')).length;
      const bare = await space();
      const watched = await space();
      await open(watched);
      fact('files written without the lock of the space, which no web request does; 40P01', {
        withoutTheFolder: count(await storm(bare, { read: false, locked: false })),
        withTheFolder: count(await storm(watched, { read: false, locked: false }))
      });
      fact('stress', { signals: signals.length, numbers: last - from, files });
      return null;
    }
  );
}
