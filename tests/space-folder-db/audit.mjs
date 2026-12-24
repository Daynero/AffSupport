// The nightly audit: does the journal still say what the space is? Whatever is wrong must be found, whoever
// made it; where nothing is wrong it must be quiet; and nobody may wait for it.
import {
  audited,
  changes,
  connect,
  db,
  expectation,
  file,
  folder,
  mirrors,
  mount,
  mountState,
  move,
  open,
  openMounts,
  proof,
  purge,
  Reader,
  rename,
  replace,
  restore,
  sleep,
  space,
  swap,
  timed,
  trash,
  uuid
} from './lib.mjs';

const COMPARE = 'private.space_folder_compare(uuid,uuid,integer)';
const AUDIT = 'private.space_folder_audit(integer)';
const CHECK = 'private.vady_check_storage_folder_audit()';

const TRIGGERS = {
  space_folder_track_insert: 'public.team_materials',
  space_folder_track_update: 'public.team_materials',
  space_folder_track_delete: 'public.team_materials',
  space_folder_commit_due: 'private.space_folder_commits',
  space_folder_member_rights: 'public.team_members',
  space_folder_team_rights: 'public.teams',
  space_folder_profile_rights: 'public.profiles',
  space_folder_catalog_video: 'public.team_product_catalogs',
  space_folder_catalog_use: 'private.catalog_video_r2_uses'
};

/** A space with the folder opened, so that its journal is kept from here on. */
async function opened(options) {
  const s = await space(options);
  await open(s);
  return s;
}
const audit = (portion = 5000, client = db) =>
  client.one('select private.space_folder_audit($1)', [portion]);
/** Every opened space has been audited tonight, but not these. */
async function due(...spaces) {
  await db.query(
    `insert into private.space_folder_audits (team_id, looked_at, finished_at)
     select s.team_id, clock_timestamp(), clock_timestamp() from private.space_folder_streams s where s.opened_at is not null
     on conflict (team_id) do update set
       after_id = null, looked_at = excluded.looked_at, finished_at = excluded.finished_at`
  );
  await db.query('delete from private.space_folder_audits where team_id = any($1)', [
    spaces.map(s => s.team)
  ]);
}
/** This night for these spaces, and as many runs of it as they need. */
async function night(portion, ...spaces) {
  await due(...spaces);
  let finished = 0;
  for (let run = 1; run <= 20; run += 1) {
    finished += await audit(portion);
    if (finished >= spaces.length) return run;
  }
  throw new Error('Twenty runs did not finish the audit');
}
/** What the audit has written down about this space: the problem of every row, by its id. */
const drift = async s =>
  new Map(
    (
      await db.rows(
        'select material_id, problem from private.space_folder_drift where team_id = $1',
        [s.team]
      )
    ).map(row => [row.material_id, row.problem])
  );
/** What Vady would be told now: about this space, or about the triggers. */
const told = async (s, client = db) =>
  (await client.rows(`select * from ${CHECK} order by cause_key, subject_key`)).filter(row =>
    s ? row.team_id === s.team : row.team_id === null
  );
const causes = rows => rows.map(row => row.cause_key).join(', ') || 'nothing';
/** Somebody's hand in the journal: no trigger sees it, and no computer hears of it. */
const damage = (id, change) =>
  db.query(`update private.space_folder_entries set ${change} where material_id = $1`, [id]);

export async function auditProofs() {
  await db.query(
    `select cron.alter_job(job_id := jobid, active := false) from cron.job where command like '%space_folder%'`
  );

  await proof('AUDIT-ROW', 'a row that is not what the space has is found, whatever is wrong', {
    // Who is there, and not what they are.
    old: {
      functions: {
        [COMPARE]: swap(
          '(shown.kind, shown.name, shown.parent_id, shown.state, shown.content_v)',
          '(kept.kind, kept.name, kept.parent_id, kept.state, kept.content_v)'
        )
      }
    },
    check: async () => {
      const s = await opened();
      const place = await folder(s, 'Place');
      const expected = new Map();
      const wrong = async (name, problem, spoil) => {
        const id = await file(s, `${name}.txt`);
        await spoil(id);
        expected.set(id, { name, problem });
      };
      const differs = {
        kind: `kind = 'folder'`,
        name: `name = 'another.txt'`,
        place: `parent_id = '${place}'`,
        state: `state = 'trashed', alias_key = null`,
        content: `content_v = 'another'`
      };
      for (const [name, change] of Object.entries(differs))
        await wrong(name, 'differs', id => damage(id, change));
      await wrong('a tombstone too many', 'missing', id =>
        damage(id, `state = 'gone', alias_key = null, content_v = null`)
      );
      await wrong('no row', 'missing', id =>
        db.query('delete from private.space_folder_entries where material_id = $1', [id])
      );
      await wrong('a tombstone that lives', 'extra', async id => {
        await trash(s, id);
        await purge(s, id);
        await damage(id, `state = 'active'`);
      });
      const ghost = uuid();
      await db.query(
        `insert into private.space_folder_entries (team_id, material_id, parent_id, kind, name, state, born_at, seq)
         values ($1, $2, $3, 'file', 'ghost.txt', 'active', now(), -1)`,
        [s.team, ghost, s.root]
      );
      expected.set(ghost, { name: 'a ghost', problem: 'extra' });
      // And rows with nothing wrong between them.
      for (let index = 0; index < 5; index += 1) await file(s, `right ${index}.txt`);
      const erased = await file(s, 'erased.txt');
      await trash(s, erased);
      await purge(s, erased);
      // The last of all: the next change of the space gives a number to every row that has none.
      await wrong('number', 'differs', id => damage(id, 'seq = null'));

      await night(3, s);
      const found = await drift(s);
      for (const [id, { name, problem }] of expected) {
        if (found.get(id) !== problem)
          return `${name}: ${found.get(id) ?? 'not found'}, not "${problem}"`;
      }
      if (found.size !== expected.size)
        return `${found.size - expected.size} rows more than were spoiled`;
      const rows = await told(s);
      if (causes(rows) !== 'journal_differs') return `Vady is told: ${causes(rows)}`;
      const { missing, extra, differs: other, sample } = rows[0].evidence;
      return missing === '1+' && extra === '1+' && other === '1+' && sample.length === 5
        ? null
        : `the evidence is ${JSON.stringify(rows[0].evidence)}`;
    }
  });

  await proof('AUDIT-TRIGGER', 'a trigger that is off is told, and what it has not seen is found', {
    // It is in the list of the triggers, so all is well.
    old: { functions: { [CHECK]: swap(`or t.tgenabled not in ('O', 'A')`, '') } },
    check: async () => {
      const s = await opened();
      const id = await file(s, 'before.txt');
      const others = await told(null);
      if (others.length) return `before anything is off: ${causes(others)}`;
      for (const [name, table] of Object.entries(TRIGGERS)) {
        await db.query(`alter table ${table} disable trigger ${name}`);
        try {
          const rows = await told(null);
          const heard = rows.map(row => `${row.subject_key} ${row.evidence.state}`).join(', ');
          if (heard !== `trigger:${name} off`) return `${name} is off: ${heard || 'nothing'}`;
          if (name === 'space_folder_track_update') await rename(s, id, 'after.txt');
        } finally {
          await db.query(`alter table ${table} enable trigger ${name}`);
        }
      }
      const client = await connect();
      try {
        await client.query('begin');
        await client.query('drop trigger space_folder_track_delete on public.team_materials');
        const heard = (await told(null, client)).map(row => row.evidence.state).join(', ');
        await client.query('rollback');
        if (heard !== 'absent') return `a trigger is gone: ${heard || 'nothing'}`;
      } finally {
        await client.close();
      }
      if ((await told(null)).length) return 'all are on again, and Vady is still told';
      await night(5000, s);
      const found = await drift(s);
      return found.size === 1 && found.get(id) === 'differs'
        ? null
        : `the rename nobody saw: ${JSON.stringify([...found.values()])}`;
    }
  });

  await proof('AUDIT-QUIET', 'nothing is found where nothing is wrong', {
    // What the web calls trashed is not what the folder does: a trashed folder hides what is in it.
    old: {
      functions: {
        [COMPARE]: swap(
          'private.space_folder_own_state(p_team, m.parent_folder_id::uuid, m.lifecycle, m.folder_trash_root)',
          `case when m.lifecycle = 'active' then 'active' else 'trashed' end`
        )
      }
    },
    check: async () => {
      const s = await opened();
      const [hidden, kept] = [await folder(s, 'Hidden'), await folder(s, 'Kept')];
      const inner = await folder(s, 'Inner', hidden);
      await file(s, 'deep.txt', inner);
      const before = await file(s, 'trashed before.txt', hidden);
      const out = await file(s, 'out.txt', hidden);
      await trash(s, before);
      await trash(s, hidden);
      await restore(s, out);
      const twins = [await file(s, 'twin.txt', kept), await file(s, 'Twin.txt', kept)];
      await move(s, twins[0], s.root);
      await rename(s, twins[1], 'only.txt');
      await replace(s, twins[1]);
      await file(s, '.DS_Store', kept);
      const visible = await file(s, 'visible.txt', kept);
      await rename(s, visible, 'Thumbs.db');
      const erased = await folder(s, 'Erased');
      await file(s, 'with it.txt', erased);
      await trash(s, erased);
      await purge(s, erased);
      // Switched on, and nobody has opened it: there is no journal that could be wrong.
      const closed = await space();
      await file(closed, 'a.txt');

      await night(2, s);
      const found = await drift(s);
      if (found.size) return `found where nothing is wrong: ${[...found.values()].join(', ')}`;
      if (await audited(closed)) return 'something is wrong in a space without a journal';
      const rows = [...(await told(s)), ...(await told(closed)), ...(await told(null))];
      return rows.length ? `Vady is told: ${causes(rows)}` : mirrors(s);
    }
  });

  await proof('AUDIT-FAULT', 'one space with a fault does not keep the others from their audit', {
    old: {
      functions: {
        [AUDIT]: swap(
          `raise warning 'space folder audit of %: % %', v_space.team_id, sqlstate, sqlerrm;`,
          'raise;'
        )
      }
    },
    check: async () => {
      const [broken, healthy] = [await opened(), await opened()];
      const ids = [await file(broken, 'a.txt'), await file(healthy, 'a.txt')];
      for (const id of ids) await damage(id, `name = 'another.txt'`);
      await due(broken, healthy);
      // The broken one is the first in the line.
      await db.query('insert into private.space_folder_audits (team_id) values ($1)', [
        healthy.team
      ]);
      await db.query(
        `alter table private.space_folder_drift add constraint proof_fault check (team_id <> '${broken.team}')`
      );
      let run;
      try {
        run = await timed(db, 'select private.space_folder_audit()');
      } finally {
        await db.query('alter table private.space_folder_drift drop constraint proof_fault');
      }
      const found = [(await drift(broken)).size, (await drift(healthy)).size];
      const line = await db.rows(
        'select finished_at is not null as finished from private.space_folder_audits where team_id = $1',
        [broken.team]
      );
      // Whatever is wrong here must not meet the next proof.
      const next = run.code ? 0 : await audit();
      await due();
      if (run.code) return `the run ended with ${run.code}`;
      if (found[1] !== 1) return 'the healthy space was not audited';
      if (found[0] || line[0]?.finished !== false)
        return 'the audit of the broken space counts as done';
      return next === 1 && (await drift(broken)).size === 1
        ? null
        : 'the next run did not come back to the broken space';
    }
  });

  await proof('AUDIT-RESUME', 'an audit goes on where it stopped, and not in a journal of before', {
    old: {
      functions: {
        [AUDIT]: swap('case when a.looked_at >= s.opened_at then a.after_id end', 'a.after_id')
      }
    },
    check: async () => {
      const s = await opened();
      for (let index = 0; index < 8; index += 1) await file(s, `${index}.txt`);
      const ids = (
        await db.rows(
          'select material_id as id from private.space_folder_entries where team_id = $1 order by 1',
          [s.team]
        )
      ).map(row => row.id);
      const [first, last] = [ids[0], ids.at(-1)];
      for (const id of [first, last]) await damage(id, `name = 'another.txt'`);
      const stopped = async when => {
        await due(s);
        await db.query(
          `insert into private.space_folder_audits (team_id, after_id, looked_at)
           select s.team_id, $2::uuid, ${when} from private.space_folder_streams s where s.team_id = $1`,
          [s.team, ids[4]]
        );
        await audit(2);
        return drift(s);
      };
      const rest = await stopped('clock_timestamp()');
      if (rest.has(first) || !rest.has(last))
        return `it began ${rest.has(first) ? 'from the first row again' : 'nowhere'}`;
      const anew = await stopped(`s.opened_at - interval '1 hour'`);
      return anew.has(first) && anew.has(last)
        ? null
        : 'the beginning of a journal built anew was left out';
    }
  });

  await proof('AUDIT-WAIT', 'the audit waits for no writer, and no writer for it', {
    old: {
      functions: {
        [COMPARE]: swap(
          'where s.team_id = p_team and s.opened_at is not null',
          'where s.team_id = p_team and s.opened_at is not null for share'
        )
      }
    },
    check: async () => {
      const s = await opened();
      const id = await file(s, 'a.txt');
      const [writer, auditor] = [await connect(), await connect()];
      try {
        // Stamped and not committed: the writer has the row of the stream.
        await writer.query('begin');
        await writer.query('update public.team_materials set name = $2 where id = $1', [
          id,
          'b.txt'
        ]);
        await writer.query('set constraints all immediate');
        await auditor.query(`set lock_timeout = '500ms'`);
        const run = await timed(
          auditor,
          'select * from private.space_folder_compare($1, null, 5000)',
          [s.team]
        );
        const during = await drift(s);
        await writer.query('commit');
        if (run.code) return `the audit waited for a writer: ${run.code}`;
        if (during.size) return 'a change that is not committed was called a difference';

        await due(s);
        await auditor.query('begin');
        if ((await audit(5000, auditor)) !== 1) return 'the space was not audited';
        await writer.query(`set lock_timeout = '500ms'`);
        const change = await timed(
          writer,
          'update public.team_materials set name = $2 where id = $1',
          [id, 'c.txt']
        );
        // Two of them never work side by side: the second one leaves.
        const second = await audit();
        await auditor.query('commit');
        if (change.code) return `a writer waited for the audit: ${change.code}`;
        return second === 0 ? mirrors(s) : 'two audits at once';
      } finally {
        await Promise.all([writer.close(), auditor.close()]);
      }
    }
  });

  await expectation(
    'AUDIT-BUSY',
    'nothing is found while others write without a pause',
    async () => {
      const s = await opened();
      const places = [await folder(s, 'One'), await folder(s, 'Two')];
      const mine = [[], []];
      for (let index = 0; index < 16; index += 1)
        mine[index % 2].push(await file(s, `${index}.txt`, places[index % 2]));
      const end = performance.now() + 5000;
      let writes = 0;
      const write = async side => {
        const client = await connect();
        try {
          for (let turn = 0; performance.now() < end; turn += 1) {
            const id = mine[side][turn % mine[side].length];
            await rename(s, id, `${side} ${turn}.txt`, client);
            await move(s, id, Math.floor(turn / 8) % 2 ? places[side] : s.root, client);
            await trash(s, turn % 3 ? id : places[side], client);
            await restore(s, turn % 3 ? id : places[side], client);
            writes += 4;
          }
        } finally {
          await client.close();
        }
      };
      let looks = 0;
      const look = async () => {
        for (; performance.now() < end; looks += 1) {
          const differences = await audited(s, 5);
          if (differences) return `${differences} differences at look ${looks + 1}`;
        }
        return null;
      };
      const [problem] = await Promise.all([look(), write(0), write(1)]);
      if (problem) return problem;
      return writes > 20 && looks > 5 ? mirrors(s) : `only ${writes} changes and ${looks} looks`;
    }
  );

  await proof('AUDIT-LATE', 'an audit that does not come to its end for three days is told', {
    // No date, nothing to compare with: a space that was never audited is never late.
    old: {
      functions: {
        [CHECK]: swap('greatest(a.finished_at, s.opened_at) as sure_at', 'a.finished_at as sure_at')
      }
    },
    check: async () => {
      const [never, anew] = [await opened(), await opened()];
      await due(never, anew);
      await db.query(
        `update private.space_folder_streams set opened_at = now() - interval '4 days' where team_id = $1`,
        [never.team]
      );
      // Opened now, after a pause; what was audited before the pause is not this journal.
      await db.query(
        `insert into private.space_folder_audits (team_id, finished_at) values ($1, now() - interval '10 days')`,
        [anew.team]
      );
      if (causes(await told(never)) !== 'audit_late')
        return `never audited in four days: ${causes(await told(never))}`;
      if ((await told(anew)).length) return `opened just now: ${causes(await told(anew))}`;
      if ((await audit()) !== 2) return 'the two were not audited';
      const rows = [...(await told(never)), ...(await told(anew))];
      return rows.length ? `after the audit: ${causes(rows)}` : null;
    }
  });

  await expectation(
    'AUDIT-SIGNAL',
    'a signal that got lost is told for a day, without a word about the channel',
    async () => {
      const s = await space();
      const computer = await mount(s, s.owner);
      await changes(computer);
      if ((await told(s)).length) return `nothing was lost: ${causes(await told(s))}`;
      await changes(computer, { missed: true });
      const rows = await told(s);
      if (causes(rows) !== 'signal_missed') return `one was lost: ${causes(rows)}`;
      const { missed, computers, ...more } = rows[0].evidence;
      if (missed !== '1+' || computers !== '1+' || Object.keys(more).length)
        return `the evidence is ${JSON.stringify(rows[0].evidence)}`;
      await db.query(
        `update private.space_folder_mounts set last_missed_at = now() - interval '25 hours' where team_id = $1`,
        [s.team]
      );
      return (await told(s)).length ? 'the day after it is still told' : null;
    }
  );

  await expectation(
    'AUDIT-TOLD',
    'Vady is told of a difference once, and a journal built anew ends it',
    async () => {
      const s = await space();
      const computer = await mount(s, s.owner);
      const late = await new Reader(s).start();
      const id = await file(s, 'a.txt');
      await damage(id, `name = 'another.txt'`);
      await night(5000, s);
      const vady = async () => {
        // The job of Vady itself may be at work right now.
        for (let attempt = 0; attempt < 50; attempt += 1) {
          const answer = await db.one('select private.vady_run_checks()');
          if (!answer.skipped) {
            const failed = answer.checks_failed.filter(
              check => check.class === 'storage.folder_audit'
            );
            if (failed.length) throw new Error(JSON.stringify(failed));
            break;
          }
          await sleep(200);
        }
        const [row] = await db.rows(
          `select f.evidence_hash as hash, x.cleared_at is null as open from public.vady_findings f
             join public.vady_finding_subjects x on x.finding_id = f.id
            where f.class = 'storage.folder_audit' and f.cause_key = 'journal_differs' and x.subject_key = $1`,
          [`space:${s.team}`]
        );
        return row;
      };
      const first = await vady();
      if (!first?.open) return 'Vady has not written it down';
      await night(5000, s);
      if ((await vady()).hash !== first.hash) return 'the same difference looks new the next night';

      // The way of the dossier, and of research/SWITCH.md.
      const enable = on =>
        db.query('select public.service_space_folder_enable($1, $2)', [s.team, on]);
      await enable(false);
      const state = await mountState(computer);
      if (state !== 'closed FOLDER_OFF' || (await openMounts(s)) !== 0)
        return `switched off: ${state}`;
      let answer = 'busy';
      while (answer === 'busy') {
        answer = await db.one('select private.space_folder_retire($1)', [s.team]);
      }
      if (answer !== 'retired') return `the journal was ${answer}`;
      await enable(true);
      if ((await mount(s, s.owner)).kind !== 'ok') return 'the folder could not be opened again';
      await night(5000, s);
      if ((await drift(s)).size) return 'the journal built anew differs too';
      if ((await vady()).open) return 'Vady still says that it differs';
      if ((await late.read()) !== 'expired') return 'a computer read on from the old journal';
      return mirrors(s, late);
    }
  );

  await expectation(
    'AUDIT-NIGHT',
    'one job; a space is audited once a night, and one without the folder is forgotten',
    async () => {
      const jobs = await db.rows(
        `select schedule, command from cron.job where command like '%space_folder_audit%'`
      );
      if (jobs.length !== 1) return `${jobs.length} jobs`;
      const [s, left] = [await opened(), await opened()];
      const ids = [await file(s, 'a.txt'), await file(left, 'a.txt')];
      for (const id of ids) await damage(id, `name = 'another.txt'`);
      await night(5000, s, left);
      if ((await drift(s)).size !== 1 || (await drift(left)).size !== 1) return 'not found';
      // Mended by somebody, and only the next night looks again.
      await damage(ids[0], `name = 'a.txt'`);
      await db.query(jobs[0].command);
      if ((await drift(s)).size !== 1) return 'audited twice in one night';
      if ((await db.one('select private.space_folder_retire($1)', [left.team])) !== 'retired')
        return 'the other space kept its journal';
      if ((await told(left)).length) return 'Vady is told of a journal that is not there';
      await db.query(
        `update private.space_folder_audits set finished_at = now() - interval '21 hours' where team_id = $1`,
        [s.team]
      );
      await db.query(jobs[0].command);
      if ((await drift(s)).size) return 'what is right again is still written down';
      const rows = await db.one(
        `select (select count(*) from private.space_folder_audits where team_id = $1)
              + (select count(*) from private.space_folder_drift where team_id = $1)`,
        [left.team]
      );
      return Number(rows) === 0 ? null : 'something is left of a journal that is not there';
    }
  );
}
