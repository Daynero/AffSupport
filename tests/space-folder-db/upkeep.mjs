// The daily cleaning: what may go, what must stay, and that nobody waits for it.
import {
  changes,
  channelOf,
  connect,
  db,
  expectation,
  file,
  listPage,
  messagesIn,
  mirrors,
  mount,
  mountState,
  open,
  openMounts,
  proof,
  purge,
  Reader,
  removeMember,
  rename,
  seqOf,
  signOut,
  space,
  swap,
  timed,
  trash,
  unmount
} from './lib.mjs';
import { others, setTerm, STANDING, told } from './passes.mjs';

const CLEAN = 'private.space_folder_clean(integer)';
const CLEAN_SPACE = 'private.space_folder_clean_space(uuid,integer)';
const MOUNT = 'public.service_space_folder_mount(uuid,uuid,text,text,text)';
const LEAVE = 'private.space_folder_leave(uuid,uuid,text)';
const PURGE = 'private.space_folder_purge(uuid,timestamptz,integer)';
const RETIRE = 'private.space_folder_retire(uuid)';
const RIGHTS = 'private.space_folder_settle_rights(uuid)';

/** The next night has come for this space. */
const nextNight = s =>
  db.query(
    `update private.space_folder_streams set cleaned_at = now() - interval '1 day' where team_id = $1`,
    [s.team]
  );
const clean = (portion = 5000, client = db) =>
  client.one('select private.space_folder_clean($1)', [portion]);
/** This night, and as many runs of it as the space needs. */
async function night(s, portion) {
  await nextNight(s);
  for (let run = 1; run <= 20; run += 1) {
    await clean(portion);
    const due = await db.one(
      `select cleaned_at < now() - interval '20 hours' from private.space_folder_streams where team_id = $1`,
      [s.team]
    );
    if (!due) return run;
  }
  throw new Error('Twenty runs did not finish one space');
}
/** Everything that has happened to this space so far happened that much earlier. */
async function earlier(s, days) {
  const past = `- make_interval(days => ${Number(days)})`;
  await db.query(
    `update private.space_folder_mounts set created_at = created_at ${past}, expires_at = expires_at ${past},
       closed_at = closed_at ${past}, asleep_at = asleep_at ${past} where team_id = $1`,
    [s.team]
  );
  await db.query(
    `update private.space_folder_entries set changed_at = changed_at ${past} where team_id = $1`,
    [s.team]
  );
  await db.query(
    `update private.space_folder_streams set opened_at = opened_at ${past} where team_id = $1`,
    [s.team]
  );
}
const isOpen = s =>
  db.one('select opened_at is not null from private.space_folder_streams where team_id = $1', [
    s.team
  ]);
const known = async mounted =>
  Number(
    await db.one('select count(*) from private.space_folder_mounts where id = $1', [
      mounted.mountId
    ])
  ) === 1;

export async function upkeepProofs() {
  // The job of the migration must not come in the middle of a proof when this runs at its hour.
  await db.query(
    `select cron.alter_job(job_id := jobid, active := false) from cron.job where command like '%space_folder%'`
  );

  await proof(
    'ASLEEP',
    'a computer that slept through its term keeps its files and is not counted',
    {
      // The first design: 30 days after the term the server closes the computer.
      old: {
        functions: {
          [CLEAN_SPACE]: swap(
            'set asleep_at = now()',
            `set asleep_at = now(), state = 'closed', reason = 'EXPIRED', closed_at = now()`
          )
        }
      },
      check: async () => {
        const s = await space();
        await file(s, 'a.txt');
        const computer = await mount(s, s.owner);
        await setTerm(computer, '-29 days');
        await night(s);
        if ((await openMounts(s)) !== 1) return 'it fell asleep before its 30 days';
        await setTerm(computer, '-31 days');
        await night(s);
        if ((await mountState(computer)) !== 'active')
          return `the computer is ${await mountState(computer)}, so its files go`;
        if ((await openMounts(s)) !== 0) return 'it is still counted';
        const answer = await changes(computer);
        if (answer.kind !== 'unknown') return `it is told ${answer.kind}`;
        const channel = await channelOf(s);
        const before = (await messagesIn(channel)).length;
        await rename(s, (await listPage(await mount(s, s.owner))).items[0].id, 'b.txt');
        if ((await messagesIn(channel)).length !== before + 1)
          return 'a new computer beside it gets no signal';
        // The person comes back and signs in on the same computer.
        const again = await mount(s, s.owner, db, computer);
        if (again.device !== computer.device) return 'it came back as another computer';
        return (await openMounts(s)) === 2 ? null : `${await openMounts(s)} are counted, not 2`;
      }
    }
  );

  await proof(
    'ASLEEP-ONCE',
    'closing a computer that is asleep does not take away one that is awake',
    {
      old: {
        functions: {
          [LEAVE]: swap('(x.asleep_at is null)::integer', '1'),
          [MOUNT]: swap('count(*) filter (where replaced.awake)', 'count(*)'),
          [RIGHTS]: swap('count(*) filter (where closed.awake)', 'count(*)')
        }
      },
      check: async () => {
        const ways = {
          'it leaves': (s, sleeping) => unmount(sleeping),
          'its person signs out': (s, sleeping) => signOut(sleeping),
          'its person loses the right': s => removeMember(s, s.people.sleeper),
          'it signs in again and leaves': async (s, sleeping) =>
            unmount(await mount(s, s.people.sleeper, db, sleeping))
        };
        for (const [how, close] of Object.entries(ways)) {
          const s = await space({ members: { sleeper: { role: 'editor' } } });
          const id = await file(s, 'a.txt');
          await mount(s, s.owner);
          const sleeping = await mount(s, s.people.sleeper);
          await setTerm(sleeping, '-31 days');
          await night(s);
          if ((await openMounts(s)) !== 1) throw new Error('it did not fall asleep');
          await close(s, sleeping);
          if (!(await mountState(sleeping)).startsWith('closed')) return `${how}: it stayed open`;
          if ((await openMounts(s)) !== 1)
            return `${how}: ${await openMounts(s)} are counted, not 1`;
          const channel = await channelOf(s);
          const before = (await messagesIn(channel)).length;
          await rename(s, id, 'b.txt');
          if ((await messagesIn(channel)).length !== before + 1)
            return `${how}: the computer that is awake gets no signal`;
        }
        return null;
      }
    }
  );

  await proof(
    'RETIRED-LOSS',
    'a right lost while nobody had the folder: the old computer hears "closed"',
    {
      // "Its term is over" and nothing more: the files would stay with who may not have them.
      old: {
        functions: {
          [STANDING]: swap(`when rule.answer in ('RIGHT_LOST', 'FOLDER_OFF')`, 'when false')
        }
      },
      check: async () => {
        const s = await space({ members: { sleeper: { role: 'editor' } } });
        await file(s, 'a.txt');
        const sleeping = await mount(s, s.people.sleeper);
        await earlier(s, 121);
        await night(s);
        await earlier(s, 31);
        await night(s);
        if (await isOpen(s)) throw new Error('the space is still open');
        if ((await changes(sleeping)).kind !== 'unknown')
          return 'a computer whose person has the right is told more than "sign in again"';
        await removeMember(s, s.people.sleeper);
        const [read, page] = [await changes(sleeping), await listPage(sleeping)];
        return others(
          { changes: `${read.kind} ${read.reason}`, snapshot: `${page.kind} ${page.reason}` },
          'closed RIGHT_LOST'
        );
      }
    }
  );

  await proof(
    'RETIRE',
    'a space nobody had for 30 days gives its copy back; the next opening is whole',
    {
      // The channel keeps its name over the pause, in which nobody watches the rights.
      old: {
        functions: {
          [RETIRE]: swap(
            `min_seq = s.seq,
    channel = private.space_folder_new_channel(), channel_epoch = s.channel_epoch + 1`,
            'min_seq = s.seq'
          )
        }
      },
      check: async () => {
        const s = await space({ members: { leaver: { role: 'editor' } } });
        const id = await file(s, 'a.txt');
        const computer = await mount(s, s.people.leaver);
        await earlier(s, 40);
        await unmount(computer);
        await night(s);
        if (!(await isOpen(s))) return 'it was put away on the day the last computer left';
        await earlier(s, 31);
        const seq = await seqOf(s);
        await night(s);
        if (await isOpen(s)) return 'it is still open after 30 days';
        const rows = await db.one(
          'select count(*) from private.space_folder_entries where team_id = $1',
          [s.team]
        );
        if (Number(rows)) return `${rows} rows of the copy stayed`;

        await removeMember(s, s.people.leaver);
        await rename(s, id, 'renamed in the pause.txt');
        const next = await mount(s, s.owner);
        if (next.channel === computer.channel)
          return 'who was removed in the pause knows the name of the channel';
        if (Number(next.seq) <= seq) return 'the number went back';
        return mirrors(s);
      }
    }
  );

  await proof(
    'FORGET',
    'closed computers are forgotten after 400 days, but not who knows the live channel',
    {
      old: { functions: { [CLEAN]: swap('s.channel_epoch = old.channel_epoch', 'false') } },
      check: async () => {
        const s = await space({
          members: { leaver: { role: 'editor' }, other: { role: 'editor' } }
        });
        await file(s, 'a.txt');
        const [leaver, other] = [await mount(s, s.people.leaver), await mount(s, s.people.other)];
        await unmount(leaver);
        await earlier(s, 399);
        await mount(s, s.owner);
        await clean();
        const problem = others(await told(leaver), 'closed UNMOUNTED');
        if (problem) return `after 399 days: ${problem}`;
        await earlier(s, 2);
        await clean();
        const name = await channelOf(s);
        await removeMember(s, s.people.leaver);
        if ((await channelOf(s)) === name)
          return 'the person was removed, and the channel kept the name they were told';
        // Now that name is dead, and the row says nothing any more.
        await clean();
        if (await known(leaver)) return 'the row stayed after 401 days';
        return (await known(other)) ? null : 'a computer that was never closed is forgotten';
      }
    }
  );

  await proof(
    'CLEAN-RING',
    'a file that comes back while its tombstone is cleaned: nobody waits for the other',
    {
      old: {
        functions: { [PURGE]: swap('limit p_limit for update skip locked', 'limit p_limit') }
      },
      check: async () => {
        const s = await space();
        // A name the web hides, so the folder has a tombstone and Soty still has the file.
        const [id, erased] = [await file(s, 'a.txt'), await file(s, 'erased.txt')];
        await open(s);
        const reader = await new Reader(s).start();
        await db.query(`update public.team_materials set name = '.DS_Store' where id = $1`, [id]);
        await trash(s, erased);
        await purge(s, erased);
        const [writer, cleaner] = [await connect(), await connect()];
        try {
          await writer.query('begin');
          await writer.query('update public.team_materials set name = $2 where id = $1', [
            id,
            'back.txt'
          ]);
          await cleaner.query('begin');
          const cleaning = timed(
            cleaner,
            `select private.space_folder_purge($1, now() + interval '1 second')`,
            [s.team]
          ).then(async answer => {
            await cleaner.query(answer.code ? 'rollback' : 'commit');
            return answer;
          });
          await Promise.race([cleaning, new Promise(resolve => setTimeout(resolve, 300))]);
          const commit = await timed(writer, 'commit');
          const failed = [commit.code, (await cleaning).code].filter(Boolean);
          if (failed.length) return `the database answered ${failed.join(', ')}`;
          const left = await db.rows(
            `select material_id as id from private.space_folder_entries where team_id = $1 and state = 'gone'`,
            [s.team]
          );
          if (left.length) return `${left.length} tombstones stayed`;
          return mirrors(s, reader);
        } finally {
          await Promise.all([writer.close(), cleaner.close()]);
        }
      }
    }
  );

  await proof('CLEAN-BUSY', 'a space that is being changed is left for the next run', {
    old: { functions: { [CLEAN]: swap('limit 50 for update skip locked', 'limit 50 for update') } },
    check: async () => {
      const [busy, quiet] = [await space(), await space()];
      const id = await file(busy, 'a.txt');
      for (const s of [busy, quiet]) {
        await open(s);
        await nextNight(s);
      }
      const [writer, cleaner] = [await connect(), await connect()];
      try {
        await writer.query('begin');
        await writer.query('update public.team_materials set name = $2 where id = $1', [
          id,
          'b.txt'
        ]);
        await writer.query('set constraints all immediate');
        await cleaner.query(`set lock_timeout = '500ms'`);
        const run = await timed(cleaner, 'select private.space_folder_clean()');
        await writer.query('commit');
        if (run.code) return `the cleaning waited for a writer: ${run.code}`;
        const cleaned = await db.rows(
          `select team_id as id from private.space_folder_streams
            where team_id = any($1) and cleaned_at > now() - interval '1 hour'`,
          [[busy.team, quiet.team]]
        );
        if (cleaned.length !== 1 || cleaned[0].id !== quiet.team)
          return `${cleaned.length} of the two were cleaned`;
        return (await clean()) >= 1 ? null : 'the next run did not come back to it';
      } finally {
        await Promise.all([writer.close(), cleaner.close()]);
      }
    }
  });

  await proof('CLEAN-FAULT', 'one space with a fault does not keep the others dirty', {
    old: {
      functions: {
        [CLEAN]: swap(
          `raise warning 'space folder cleaning of %: % %', v_team, sqlstate, sqlerrm;`,
          'raise;'
        )
      }
    },
    check: async () => {
      const [broken, healthy] = [await space(), await space()];
      await setTerm(await mount(broken, broken.owner), '-31 days');
      // A counter that is wrong already: the computer that falls asleep cannot be counted out.
      await db.query('update private.space_folder_streams set mounts = 0 where team_id = $1', [
        broken.team
      ]);
      await setTerm(await mount(healthy, healthy.owner), '-31 days');
      await nextNight(broken);
      await nextNight(healthy);
      const run = await timed(db, 'select private.space_folder_clean()');
      const left = await openMounts(healthy);
      // Whatever is wrong here must not meet the next proof.
      await db.query('update private.space_folder_streams set cleaned_at = now()');
      if (run.code) return `the run ended with ${run.code}`;
      return left === 0 ? null : 'the healthy space was not cleaned';
    }
  });

  await expectation(
    'CLEAN-NIGHT',
    'one job, small portions, and a space is cleaned once a night',
    async () => {
      const jobs = await db.rows(
        `select jobname, schedule, command from cron.job where command like '%space_folder_clean%'`
      );
      if (jobs.length !== 1) return `${jobs.length} jobs that clean`;
      const s = await space();
      const files = [];
      for (let index = 0; index < 12; index += 1) files.push(await file(s, `${index}.txt`));
      const computer = await mount(s, s.owner);
      const late = await new Reader(s).start();
      for (const id of files.slice(0, 11)) {
        await trash(s, id);
        await purge(s, id);
      }
      const tombstones = async () =>
        Number(
          await db.one(
            `select count(*) from private.space_folder_entries where team_id = $1 and state = 'gone'`,
            [s.team]
          )
        );
      if ((await night(s, 5)) !== 1 || (await tombstones()) !== 11)
        return 'tombstones of today were cleaned';
      await db.query(
        `update private.space_folder_entries set changed_at = now() - interval '31 days' where team_id = $1 and state = 'gone'`,
        [s.team]
      );
      const runs = await night(s, 5);
      if (runs !== 3 || (await tombstones()) !== 0)
        return `${runs} runs, ${await tombstones()} tombstones left`;
      if ((await late.read()) !== 'expired') return 'a computer that missed the tombstones read on';
      // The job as it is written down, in the same night: nothing is left to do, and the folder is as it was.
      await db.query(jobs[0].command);
      if ((await clean()) !== 0) return 'the space was cleaned twice in one night';
      if ((await openMounts(s)) !== 1 || (await mountState(computer)) !== 'active')
        return 'the cleaning touched a computer in use';
      return mirrors(s, late);
    }
  );
}
