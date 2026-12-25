// What a person throws away in the folder, and how it comes back: a live catalog stays, many files need a
// yes, a person without the right to delete takes back only their own, and what somebody else has changed
// meanwhile stays where it is. The requests go through the edge function itself.
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import {
  as,
  atOnce,
  changes,
  channelOf,
  connect,
  createFolder,
  databaseUrl,
  db,
  expectation,
  fact,
  file,
  folder,
  listPage,
  messagesIn,
  mirrors,
  mount,
  mountState,
  proof,
  purge,
  Reader,
  rename,
  restore,
  said,
  seqOf,
  space,
  swap,
  trash,
  updateItem,
  uuid
} from './lib.mjs';
import { catalog, transcript, video } from './items.mjs';
import { bigFolder } from './price.mjs';
import { content, newR2, Program, word } from './program.mjs';
import { capacity, edits, filesOf, on } from './uploads.mjs';

const JUDGE = 'private.space_folder_judge(private.space_folder_mounts,uuid,jsonb,boolean)';
const OWN = 'private.space_folder_own_until(uuid,uuid,uuid[])';
const PARTY = 'private.space_folder_party(uuid,text)';
const MANY = 'private.space_folder_many(bigint,bigint)';
const THROW = 'public.service_space_folder_trash(text,text,text,uuid,text,jsonb,integer)';
const BACK = 'public.service_space_folder_restore(text,text,text,jsonb,text)';
const RETURN = 'public.restore_space(uuid)';
const THREW = 'private.space_folder_threw(uuid,text,uuid)';
const LINKED = 'private.space_folder_catalog_linked()';
const PLACE =
  'private.space_folder_place(private.space_folder_mounts,private.space_folder_uploads)';
const BEGIN = 'private.space_folder_begin(text,text,text,jsonb,text)';
const END = 'private.space_folder_end(private.space_folder_mounts,text,text,uuid,uuid)';
const START =
  'public.service_space_folder_upload(text,text,text,uuid,text,bigint,text,text,timestamp without time zone,jsonb,uuid,text,boolean)';

/** A database that does not remember what it has already done. */
const NO_MEMORY = {
  [BEGIN]: swap('if found then\n    answer := case', 'if false then\n    answer := case'),
  [END]: swap(
    'p_fingerprint, p_material, p_conflict, v_from, v_to);',
    'p_fingerprint, p_material, p_conflict, v_from, v_to) on conflict do nothing;'
  )
};
/** What went is not looked at again. */
const NO_SECOND_LOOK = swap(
  `raise exception 'SPACE_FOLDER_MOVED' using errcode = '55000';`,
  'null;'
);

const seqNow = computer =>
  db.one(
    `select s.seq::float8 from private.space_folder_streams s
       join private.space_folder_mounts m on m.team_id = s.team_id where m.id = $1`,
    [computer.mounted.mountId]
  );
/** `seen`: the last number its program was told; when not said, it knows everything. */
async function throwAway(computer, ids, { seen, base = {}, ...request } = {}) {
  seen ??= await seqNow(computer);
  return computer.ask('/items/trash', {
    op: uuid(),
    epoch: computer.mounted.epoch,
    group: uuid(),
    items: ids.map(id => ({ id, seen, baseContentV: base[id] })),
    ...request
  });
}
const bringBack = (computer, what) => computer.ask('/items/restore', { op: uuid(), ...what });
/** The same request straight to the database, in a connection of its own. */
const throwFrom = (client, mounted, ids, seen) =>
  client.one('select public.service_space_folder_trash($1, $2, $3, $4, $5, $6)', [
    mounted.hash,
    mounted.host,
    uuid(),
    mounted.epoch,
    uuid(),
    JSON.stringify(ids.map(id => ({ id, seen })))
  ]);

/** The same by the function the web calls. */
const inTheWeb = (client, { s, f }, action) =>
  client.query('select public.service_mutate_space_materials($1, $2, $3)', [
    s.owner,
    s.team,
    { action, materialIds: [f] }
  ]);
/** How many milliseconds a request to this function may take: its own limit, or the one of the API. */
const limitOf = async signature =>
  Number(
    await db.one(
      `select extract(epoch from coalesce(
           (select substring(setting from '^statement_timeout=(.*)$') from unnest(p.proconfig) setting
             where setting like 'statement_timeout=%'), '8s')::interval) * 1000
         from pg_proc p where p.oid = $1::regprocedure`,
      [signature]
    )
  );

/** Every row of the space, whole. */
const rowsOf = s =>
  db.one(
    `select string_agg(to_jsonb(m)::text, ',' order by m.id) from public.team_materials m where m.team_id = $1`,
    [s.team]
  );
/** The names in the trash. */
const thrown = s =>
  db.one(
    `select coalesce(string_agg(m.name, ', ' order by m.name collate "C"), 'nothing')
       from public.team_materials m where m.team_id = $1 and m.lifecycle = 'trashed'`,
    [s.team]
  );
const count = async s =>
  Number(
    await db.one(
      `select count(*) from public.team_materials where team_id = $1 and lifecycle = 'trashed' and kind = 'file'`,
      [s.team]
    )
  );

/** A request that must be refused as a whole, with this code, and change nothing at all. */
async function refused(s, running, status, error, details = {}) {
  const [rows, seq] = [await rowsOf(s), await seqOf(s)];
  const answer = await running();
  if (answer.status !== status || answer.error !== error)
    return `the answer is ${answer.status} ${word(answer)}; in the trash: ${await thrown(s)}`;
  for (const [name, value] of Object.entries(details))
    if (!isDeepStrictEqual(answer[name], value))
      return `${error} with ${name} ${JSON.stringify(answer[name])}, not ${JSON.stringify(value)}`;
  if ((await rowsOf(s)) !== rows) return `${error}, and the rows are not what they were`;
  return (await seqOf(s)) === seq ? null : `${error}, and the journal has a change`;
}

let size = 1000;
/** A file that this person has uploaded. */
async function upload(computer, name, parent) {
  size += 1;
  const bytes = await content(size);
  const saved = await computer.save(bytes, { name, parent });
  if (word(saved) !== 'ok') throw new Error(`${name}: ${word(saved, computer)}`);
  return { id: saved.item.id, bytes, item: saved.item };
}
async function saveOver(computer, id, base, more) {
  size += 1;
  const bytes = await content(size);
  const saved = await computer.save(bytes, { item: id, base: base?.id, ...more });
  if (word(saved) !== 'ok') throw new Error(`a new version: ${word(saved, computer)}`);
  return { bytes, saved };
}
/** The clock goes on for this row, with everything that is known of how it appeared. */
async function older(id, minutes) {
  for (const change of [
    'public.team_materials set created_at = created_at - make_interval(mins => $2) where id = $1',
    'public.space_uploads set updated_at = updated_at - make_interval(mins => $2) where result_material_id = $1',
    'private.space_folder_ops set created_at = created_at - make_interval(mins => $2) where material_id = $1'
  ])
    await db.query(`update ${change}`, [id, minutes]);
}

/** The clock goes on for all that lies in the trash. */
async function later(s, seconds) {
  // In both places: with a time of its own a row would look brought back and thrown away again.
  for (const table of ['public.team_materials', 'private.space_folder_trashed'])
    await db.query(
      `update ${table} set trashed_at = trashed_at - make_interval(secs => $2)
        where team_id = $1 and trashed_at is not null`,
      [s.team, seconds]
    );
}

/** A space with its owner and with a person who may upload and not delete, each on a computer. */
async function two() {
  const s = await space({ members: { editor: { role: 'editor', overrides: { delete: false } } } });
  const r2 = newR2();
  const theirs = await on(s, { r2 });
  const mine = new Program(await mount(s, s.people.editor), { r2 });
  return { s, theirs, mine };
}

/** A published copy of this file, as the feed of a catalog uses it. */
async function published(s, source, client = db) {
  return client.one(
    `insert into private.catalog_video_r2_copies (team_id, source_material_id, source_version, size_bytes, part_bytes)
     select x.team_id, x.id, o.content_id, 1000, 5242880 from public.team_materials x
       join public.space_objects o on o.id = x.space_object_id
      where x.team_id = $1 and x.id = $2 returning id`,
    [s.team, source]
  );
}
const use = (s, id, source, copy, client = db) =>
  client.query(
    `insert into private.catalog_video_r2_uses (catalog_material_id, source_material_id, copy_id, team_id)
     values ($1, $2, $3, $4)`,
    [id, source, copy, s.team]
  );
async function launch(s, config, { status = 'todo', archived = false } = {}) {
  return db.one(
    `insert into public.team_launches (team_id, created_by, draft_config, work_status, archived_at)
     values ($1, $2, $3, $4, case when $5 then now() end) returning id`,
    [s.team, s.owner, config, status, archived]
  );
}
async function task(s, title, material, status = 'todo') {
  const id = await db.one(
    `insert into public.team_tasks (team_id, created_by, title, status, completed_at)
     values ($1, $2, $3, $4, case when $4 = 'done' then now() end) returning id`,
    [s.team, s.owner, title, status]
  );
  await db.query(
    `insert into public.team_task_attachments (team_id, task_id, material_id, position, attached_by)
     values ($1, $2, $3, 0, $4)`,
    [s.team, id, material, s.owner]
  );
  return id;
}

export async function trashProofs() {
  // The daily cleaning would come in between.
  await db.query(
    `select cron.alter_job(job_id := jobid, active := false) from cron.job where command like '%space_folder%'`
  );
  await catalogProofs();
  await manyProofs();
  await rightProofs();
  await changedProofs();
  await answerProofs();
  await returnProofs();
  await recordProofs();
}

// -- A live catalog never goes -------------------------------------------------------------------

async function catalogProofs() {
  await proof('CATALOG-RACE', 'a catalog that is being made keeps its video in the space', {
    old: {
      functions: {
        [JUDGE]: swap(
          'perform 1 from public.team_materials x where x.id = any(v_tree) order by x.id for update;',
          'null;'
        ),
        [THROW]: NO_SECOND_LOOK
      }
    },
    check: async () => {
      // As the web does it, and with no more than the foreign key of its row.
      for (const locks of [true, false]) {
        const s = await space();
        const f = await folder(s, 'F');
        const clip = await video(s, 'clip.mp4', f);
        await file(s, 'a.txt', f);
        const mounted = await mount(s, s.owner);
        const seen = await seqOf(s);
        const { word: heard } = await atOnce(
          async one => {
            if (locks)
              await one.query(
                `select 1 from public.team_materials where id = $1 and lifecycle = 'active' for update`,
                [clip]
              );
            await catalog(s, 'clip catalog', clip, s.root, one);
          },
          other => throwFrom(other, mounted, [f], seen)
        );
        if ((await thrown(s)) !== 'a.txt')
          return `the folder was thrown away while the catalog was made (${heard}), and in the trash there is: ${await thrown(s)}`;
        const problem = await mirrors(s);
        if (problem) return problem;
      }
      return null;
    }
  });

  await proof('CATALOG-USE-RACE', 'a file that a feed begins to use this moment stays', {
    old: {
      functions: {
        [JUDGE]: swap('if v_free < cardinality(v_copies) then', 'if false then'),
        [THROW]: NO_SECOND_LOOK
      }
    },
    check: async () => {
      const s = await space();
      const [clip, source] = [await video(s, 'clip.mp4'), await video(s, 'source.mp4')];
      const id = await catalog(s, 'clip catalog', clip);
      const copy = await published(s, source);
      const mounted = await mount(s, s.owner);
      const one = await connect();
      try {
        await one.query('begin');
        await use(s, id, source, copy, one);
        const during = await said(throwFrom(db, mounted, [source], await seqOf(s)));
        await one.query('commit');
        if (during !== 'busy' || (await thrown(s)) !== 'nothing')
          return `while the link is made: ${during}, in the trash: ${await thrown(s)}`;
      } finally {
        await one.close();
      }
      const after = await said(throwFrom(db, mounted, [source], await seqOf(s)));
      return after === 'IN_USE' && (await thrown(s)) === 'nothing'
        ? null
        : `after it: ${after}, in the trash: ${await thrown(s)}`;
    }
  });

  // A file moved over another one is, for the server, that other file thrown away first.
  const REST = 'Side, other.txt, side.txt';
  for (const [id, what, choose, left] of [
    ['CATALOG-FILE', 'its video, thrown away or written over', at => [at.clip], 'nothing'],
    ['CATALOG-ITSELF', 'the catalog itself', at => [at.id], 'nothing'],
    ['CATALOG-SOURCE', 'the file that its feed shows', at => [at.source], 'nothing'],
    ['CATALOG-FOLDER', 'the folder of its video', at => [at.f], 'other.txt'],
    ['CATALOG-ABOVE', 'a folder above that one', at => [at.top], REST],
    [
      'CATALOG-ROWS',
      'every row under that folder by itself',
      at => [at.other, at.clip, at.id, at.source, at.f, at.side, at.inSide, at.top],
      REST
    ]
  ]) {
    await proof(id, `a live catalog stays: ${what}`, {
      old: {
        functions: {
          [JUDGE]: swap(
            'where not exists (select 1 from no where no.top = tree.top)\n  ), kept as (',
            'where false\n  ), kept as ('
          ),
          [THROW]: NO_SECOND_LOOK
        }
      },
      check: async () => {
        const s = await space();
        const top = await folder(s, 'Top');
        const [f, side] = [await folder(s, 'F', top), await folder(s, 'Side', top)];
        const [clip, source] = [await video(s, 'clip.mp4', f), await video(s, 'source.mp4', f)];
        const [other, inSide] = [await file(s, 'other.txt', f), await file(s, 'side.txt', side)];
        const made = await catalog(s, 'clip catalog', clip, f);
        await use(s, made, source, await published(s, source));
        const at = { top, f, side, clip, source, other, inSide, id: made };
        const computer = await on(s);
        const ids = choose(at);
        const catalogs = [{ id: made, name: 'clip catalog' }];
        // The number the person agreed to is about how many, never about a catalog.
        const running = () => throwAway(computer, ids, { confirmed: 100 });
        if (left === 'nothing') return refused(s, running, 409, 'IN_USE', { catalogs });
        const answer = await running();
        if (answer.status !== 200) return `the answer: ${word(answer, computer)}`;
        if ((await thrown(s)) !== left) return `in the trash: ${await thrown(s)}, not ${left}`;
        const held = ids.filter(one => ![other, side, inSide].includes(one));
        const expected = held.map(one => ({ id: one, error: 'IN_USE', catalogs }));
        if (!isDeepStrictEqual(answer.refused, expected))
          return `what stayed: ${JSON.stringify(answer.refused)}`;
        return mirrors(s);
      }
    });
  }
}

// -- Many files at once --------------------------------------------------------------------------

/** Thirty files, ten of them in one folder. */
async function thirty() {
  const s = await space();
  const f = await folder(s, 'Ten');
  for (let n = 0; n < 30; n += 1) await file(s, `${n}.txt`, n < 10 ? f : s.root);
  return { s, f, computer: await on(s) };
}
/** This many files under one folder, and their ids. */
async function crowd(files) {
  const { s, f } = await bigFolder({ files });
  const rows = await db.rows(
    `select id from public.team_materials where team_id = $1 and kind = 'file' order by id`,
    [s.team]
  );
  return { s, f, ids: rows.map(row => row.id), computer: await on(s) };
}

const into = (parent, ids) =>
  db.query('update public.team_materials set parent_folder_id = $1 where id = any($2::uuid[])', [
    parent,
    ids
  ]);

async function manyProofs() {
  await proof('MANY-COLLEAGUE', '10 of 30 files need a yes, also when a colleague has added one', {
    old: { functions: { [THROW]: swap(' and e.seq <= v_seen;', ';') } },
    check: async () => {
      const { s, f, computer } = await thirty();
      const seen = await seqOf(s);
      await file(s, 'of a colleague.txt');
      return refused(s, () => throwAway(computer, [f], { seen }), 409, 'CONFIRM_MANY', {
        files: 10
      });
    }
  });

  await proof('MANY-CONFIRMED', 'with the number the person agreed to it goes', {
    old: {
      functions: {
        [THROW]: swap('if not v_agreed then', 'if true then')
      }
    },
    check: async () => {
      const { s, f, computer } = await thirty();
      const answer = await throwAway(computer, [f], { confirmed: 10 });
      if (answer.status !== 200) return `with confirmed 10: ${word(answer, computer)}`;
      if ((await count(s)) !== 10 || answer.files !== 10)
        return `${await count(s)} files are in the trash, and the answer says ${answer.files}`;
      return mirrors(s);
    }
  });

  await proof('MANY-GREW', 'a yes to 10 files is not a yes to 11', {
    old: {
      functions: {
        [THROW]: swap('p_confirmed >= v_files and ', '')
      }
    },
    check: async () => {
      const { s, f, computer } = await thirty();
      // The program has seen the new one, and the person has not: they answered before it came.
      await file(s, 'the eleventh.txt', f);
      return refused(s, () => throwAway(computer, [f], { confirmed: 10 }), 409, 'CONFIRM_MANY', {
        files: 11
      });
    }
  });

  /** Six times ten files. The sixth ten has to ask about all of them, and after the yes the count begins anew. */
  const sixTens = async ({ group, pause = 0 }) => {
    const { s, ids, computer } = await crowd(300);
    const ten = (n, more) =>
      throwAway(computer, ids.slice(10 * n, 10 * n + 10), { group: group ?? uuid(), ...more });
    for (const [first, words] of [
      [0, ''],
      [6, 'after the yes, ']
    ]) {
      for (let n = first; n < first + 5; n += 1) {
        const answer = await ten(n);
        if (answer.status !== 200)
          return `${words}ten number ${n - first + 1}: ${word(answer, computer)} ${answer.files}`;
        await later(s, pause);
      }
      const asked = await refused(s, () => ten(first + 5), 409, 'CONFIRM_MANY', { files: 60 });
      if (asked) return `${words}the sixth ten: ${asked}`;
      const agreed = await ten(first + 5, { confirmed: 60 });
      if (agreed.status !== 200) return `${words}with a yes to 60: ${word(agreed, computer)}`;
    }
    return (await count(s)) === 120 ? mirrors(s) : `${await count(s)} files are in the trash`;
  };
  for (const [id, what, functions, how] of [
    [
      'MANY-WINDOW',
      'in six gestures',
      { [THROW]: swap('v_files := v_files + v_before;', '') },
      () => ({})
    ],
    [
      'MANY-MINUTE',
      'in six gestures, with a pause of more than a minute after each',
      { [PARTY]: swap(`interval '10 minutes'`, `interval '1 minute'`) },
      () => ({ pause: 100 })
    ],
    [
      'MANY-GESTURE',
      'in one gesture, and after the yes it is counted from the beginning',
      { [PARTY]: swap(' and not t.confirmed', '') },
      () => ({ group: uuid() })
    ]
  ]) {
    await proof(id, `60 files by ten need a yes to 60: ${what}`, {
      old: { functions },
      check: () => sixTens(how())
    });
  }

  await proof('MANY-SMALL', '4, 3 and 3 of 30 files need a yes to 10', {
    old: { functions: { [THROW]: swap('v_files := v_files + v_before;', '') } },
    check: async () => {
      const { s, ids, computer } = await crowd(30);
      for (const some of [ids.slice(0, 4), ids.slice(4, 7)]) {
        const answer = await throwAway(computer, some);
        if (answer.status !== 200) return `${some.length} files: ${word(answer, computer)}`;
      }
      const last = ids.slice(7, 10);
      const asked = await refused(s, () => throwAway(computer, last), 409, 'CONFIRM_MANY', {
        files: 10
      });
      if (asked) return `the last three: ${asked}`;
      const agreed = await throwAway(computer, last, { confirmed: 10 });
      return agreed.status === 200 ? null : `with a yes to 10: ${word(agreed, computer)}`;
    }
  });

  await proof('MANY-TOTAL', 'a third is of the files that were there before the first one went', {
    old: { functions: { [THROW]: swap('select v_before + count(*)', 'select count(*)') } },
    check: async () => {
      const { s, ids, computer } = await crowd(31);
      for (const some of [ids.slice(0, 4), ids.slice(4, 7), ids.slice(7, 10)]) {
        const answer = await throwAway(computer, some);
        if (answer.status !== 200)
          return `10 of 31 are less than a third: ${word(answer, computer)} ${answer.files}`;
      }
      return refused(s, () => throwAway(computer, [ids[10]]), 409, 'CONFIRM_MANY', { files: 11 });
    }
  });

  // Fifty may go without a question, so whatever is counted by mistake makes the next fifty ask.
  for (const [id, what, edit, before, already] of [
    [
      'MANY-BACK',
      'what was brought back, gesture by gesture',
      swap(`\n     and x.lifecycle = 'trashed' and x.trashed_at = t.trashed_at`, ''),
      async ({ s, f, ids, computer }) => {
        const inFolder = await folder(s, 'Inner', f);
        await into(inFolder, ids.slice(290));
        const groups = [];
        for (const parts of [
          [ids.slice(0, 10)],
          [ids.slice(10, 15), ids.slice(15, 20)],
          [ids.slice(20, 30)],
          [[inFolder]],
          [ids.slice(30, 40)]
        ]) {
          const group = uuid();
          groups.push(group);
          for (const part of parts) {
            const answer = await throwAway(computer, part, { group });
            if (answer.status !== 200) return `before it: ${word(answer, computer)}`;
          }
        }
        const asked = await throwAway(computer, ids.slice(40, 50));
        if (asked.error !== 'CONFIRM_MANY' || asked.files !== 60)
          return `the question: ${word(asked, computer)} ${asked.files}`;
        for (const group of groups) {
          const back = await bringBack(computer, { group });
          if (back.status !== 200 || back.refused.length)
            return `to bring one back: ${word(back, computer)}`;
        }
        if ((await thrown(s)) !== 'nothing') return `still in the trash: ${await thrown(s)}`;
        const outside = [...(await filesOf(s))].filter(
          ([id, { parent }]) => parent !== (ids.indexOf(id) < 290 ? f : inFolder)
        );
        return outside.length ? `${outside.length} files came back to another place` : null;
      },
      0
    ],
    [
      'MANY-BACK-PART',
      'files brought back out of a folder that stays in the trash',
      swap('least(t.files, still.files)', 't.files'),
      async ({ s, f, ids, computer }) => {
        const inFolder = await folder(s, 'Inner', f);
        const inside = ids.slice(260);
        await into(inFolder, inside);
        const went = await throwAway(computer, [inFolder]);
        if (went.files !== 40) return `the folder: ${word(went, computer)} ${went.files}`;
        const back = await bringBack(computer, { ids: inside.slice(0, 30) });
        return back.status === 200 && (await count(s)) === 10
          ? null
          : `out of the folder: ${word(back, computer)}, ${await count(s)} are in the trash`;
      },
      10
    ],
    [
      'MANY-DEVICE',
      'what another computer threw away',
      swap(' and t.device = p_device', ''),
      async ({ s, ids, computer }) => {
        const other = await on(s, { r2: computer.r2 });
        const answer = await throwAway(other, ids.slice(250));
        return answer.status === 200 ? null : `the other one: ${word(answer, other)}`;
      },
      0
    ],
    [
      'MANY-OLD',
      'what went more than ten minutes ago',
      swap(`interval '10 minutes'`, `interval '20 minutes'`),
      async ({ s, ids, computer }) => {
        const answer = await throwAway(computer, ids.slice(250));
        if (answer.status !== 200) return `before it: ${word(answer, computer)}`;
        await later(s, 570);
        const early = await throwAway(computer, [ids[0]]);
        if (early.error !== 'CONFIRM_MANY' || early.files !== 51)
          return `after nine and a half minutes: ${word(early, computer)} ${early.files}`;
        await later(s, 31);
        return null;
      },
      0
    ]
  ]) {
    await proof(id, `it is not counted: ${what}`, {
      old: { functions: { [PARTY]: edit } },
      check: async () => {
        const at = await crowd(300);
        const { s, ids, computer } = at;
        const problem = await before(at);
        if (problem) return problem;
        const rest = 50 - already;
        const answer = await throwAway(computer, ids.slice(0, rest));
        if (answer.status !== 200)
          return `${rest} files more: ${word(answer, computer)} ${answer.files}`;
        return refused(s, () => throwAway(computer, [ids[rest]]), 409, 'CONFIRM_MANY', {
          files: 51
        });
      }
    });
  }

  await proof('MANY-AT-ONCE', 'two requests at the same moment do not pass by the question', {
    old: {
      functions: {
        [BEGIN]: swap(
          'perform 1 from public.teams t where t.id = mount.team_id for no key update;',
          'null;'
        )
      }
    },
    check: async () => {
      const { s, ids, computer } = await crowd(300);
      const seen = await seqOf(s);
      const [some, others] = [ids.slice(0, 30), ids.slice(30, 60)];
      const { before, word: heard } = await atOnce(
        one => said(throwFrom(one, computer.mounted, some, seen)),
        other => throwFrom(other, computer.mounted, others, seen)
      );
      if (before !== 'ok' || heard !== 'CONFIRM_MANY')
        return `30 and 30 files: ${before} and ${heard}, ${await count(s)} are in the trash`;
      return refused(s, () => throwAway(computer, others, { seen }), 409, 'CONFIRM_MANY', {
        files: 60
      });
    }
  });

  await proof('MANY-YES-TO-ONE', 'a program that says yes with every single file is stopped', {
    old: {
      functions: {
        [THROW]: swap(' and private.space_folder_many(p_confirmed, p_confirmed)', '')
      }
    },
    check: async () => {
      const { s, ids, computer } = await crowd(30);
      for (const id of ids.slice(0, 9)) {
        const answer = await throwAway(computer, [id], { confirmed: 1 });
        if (answer.status !== 200) return `one of the first nine: ${word(answer, computer)}`;
      }
      return refused(
        s,
        () => throwAway(computer, [ids[9]], { confirmed: 1 }),
        409,
        'CONFIRM_MANY',
        { files: 10 }
      );
    }
  });

  await proof('MANY-YES-IN-PARTS', 'what the person agreed to is not asked about again', {
    old: {
      functions: {
        // A part that is small by itself waits for the next question, as if nobody had agreed to it.
        [THROW]: swap(
          'judged.seen, v_agreed, v_event',
          'judged.seen, v_agreed and private.space_folder_many(v_files, 30), v_event'
        )
      }
    },
    check: async () => {
      const { ids, computer } = await crowd(30);
      const group = uuid();
      for (const some of [ids.slice(0, 5), ids.slice(5, 10), ids.slice(10, 12)]) {
        const answer = await throwAway(computer, some, { group, confirmed: 12 });
        if (answer.status !== 200) return `a part of the 12: ${word(answer, computer)}`;
      }
      const next = await throwAway(computer, ids.slice(12, 21));
      return next.status === 200 ? null : `nine files more: ${word(next, computer)} ${next.files}`;
    }
  });

  await proof(
    'MANY-FILES',
    'what is counted is files that go: no folder, no catalog, nothing twice',
    {
      old: {
        functions: {
          [JUDGE]: swap(`count(*) filter (where going.kind = 'file')::integer`, 'count(*)::integer')
        }
      },
      check: async () => {
        const s = await space();
        const f = await folder(s, 'F');
        const deep = await folder(s, 'Deep', f);
        const ids = [];
        for (let n = 0; n < 12; n += 1) ids.push(await file(s, `${n}.txt`, n % 2 ? deep : f));
        const clip = await video(s, 'clip.mp4', f);
        const id = await catalog(s, 'clip catalog', clip, f);
        const early = await file(s, 'early.txt', f);
        const computer = await on(s);
        await trash(s, early);
        // Everything by itself and everything with its folder: each file is one file.
        const all = [...ids, deep, clip, id, early, f];
        const question = await refused(s, () => throwAway(computer, all), 409, 'CONFIRM_MANY', {
          files: 12
        });
        if (question) return question;
        const answer = await throwAway(computer, all, { confirmed: 12 });
        if (answer.status !== 200 || (await count(s)) !== 13)
          return `with the number of the question: ${word(answer, computer)}, ${await count(s)} files`;

        // Files that this person may not delete are not in the question either.
        const { s: other, mine, theirs } = await two();
        const own = [];
        for (let n = 0; n < 10; n += 1) own.push((await upload(mine, `${n}.txt`)).id);
        own.push((await upload(theirs, 'theirs.txt')).id);
        const asked = await throwAway(mine, own);
        if (asked.error !== 'CONFIRM_MANY' || asked.files !== 10)
          return `with a file of somebody else: ${word(asked, mine)} ${asked.files}`;
        const went = await throwAway(mine, own, { confirmed: asked.files });
        if (went.status !== 200 || (await count(other)) !== 10)
          return `and then: ${word(went, mine)}, ${await count(other)} files`;
        const stayed = [{ id: own.at(-1), error: 'NO_DELETE', item: own.at(-1) }];
        return isDeepStrictEqual(went.refused, stayed)
          ? null
          : `what stayed: ${JSON.stringify(went.refused)}`;
      }
    }
  );

  await proof('MANY-NINE', '9 files that are the whole space are not many', {
    old: { functions: { [MANY]: swap('p_files >= 10 and ', '') } },
    check: async () => {
      const { s, f, computer } = await crowd(9);
      const answer = await throwAway(computer, [f]);
      return answer.status === 200 && (await count(s)) === 9
        ? null
        : `9 of 9: ${word(answer, computer)}`;
    }
  });
}

// -- Without the right to delete -----------------------------------------------------------------

async function rightProofs() {
  for (const [id, what, functions, prepare] of [
    [
      'NO-DELETE-OTHERS',
      'a file of somebody else',
      {
        [OWN]: edits(
          swap(' and computer.user_id = p_user)', ')'),
          swap(' and u.actor_id = p_user', '')
        )
      },
      async ({ theirs }) => {
        const { id: file } = await upload(theirs, 'theirs.txt');
        return { row: file, cause: file };
      }
    ],
    [
      'NO-DELETE-LATE',
      'an own file after an hour',
      { [OWN]: swap(`and x.created_at + interval '1 hour' > pg_catalog.clock_timestamp()`, '') },
      async ({ mine }) => {
        const { id: file } = await upload(mine, 'mine.txt');
        await older(file, 61);
        return { row: file, cause: file };
      }
    ],
    [
      'NO-DELETE-VERSION',
      'an own file with a last version by somebody else',
      {
        [OWN]: swap(
          'coalesce(last.user_id, p_user) = p_user and coalesce(last.content_v, first.content_v) = young.content_v',
          'true'
        )
      },
      async ({ mine, theirs }) => {
        const { id: file, bytes } = await upload(mine, 'mine.txt');
        const { saved } = await saveOver(theirs, file, bytes);
        if (saved.conflict) throw new Error('their version went beside the file');
        return { row: file, cause: file };
      }
    ],
    [
      'NO-DELETE-FOLDER',
      'an own folder with own files and one of somebody else',
      {
        [JUDGE]: swap(
          'not p_right and tree.id <> all(v_own)',
          'not p_right and tree.id = tree.top and tree.id <> all(v_own)'
        )
      },
      async ({ mine, theirs }) => {
        const made = await createFolder(mine.mounted, 'Mine');
        const f = made.item.id;
        for (const name of ['1.txt', '2.txt', '3.txt']) await upload(mine, name, f);
        const { id: cause } = await upload(theirs, 'theirs.txt', f);
        return { row: f, cause };
      }
    ]
  ]) {
    await proof(id, `without the right to delete it stays: ${what}`, {
      old: { functions },
      check: async () => {
        const people = await two();
        const { row, cause } = await prepare(people);
        // The word of the program that the person has agreed gives no right.
        for (const confirmed of [undefined, 1, 100]) {
          const problem = await refused(
            people.s,
            () => throwAway(people.mine, [row], { confirmed }),
            403,
            'NO_DELETE',
            { item: cause }
          );
          if (problem) return `confirmed ${confirmed}: ${problem}`;
        }
        return null;
      }
    });
  }

  await proof('OWN-HOUR', 'the hour of an own upload begins once, when the file appears', {
    old: {
      functions: {
        [OWN]: swap(
          `and x.created_at + interval '1 hour' > pg_catalog.clock_timestamp()`,
          `and (select e.changed_at from private.space_folder_entries e
                 where e.team_id = p_team and e.material_id = x.id) + interval '1 hour' > pg_catalog.clock_timestamp()`
        )
      }
    },
    check: async () => {
      const { s, mine, theirs } = await two();
      const f = await folder(s, 'F');
      const { id: young } = await upload(mine, 'young.txt');
      await older(young, 59);
      const group = uuid();
      const went = await throwAway(mine, [young], { group });
      if (went.status !== 200) return `after 59 minutes: ${word(went, mine)}`;
      const back = await bringBack(mine, { group });
      if (back.status !== 200 || (await thrown(s)) !== 'nothing')
        return `the person who threw it away brings it back: ${word(back, mine)}`;

      for (const [what, change] of [
        ['a new version', ({ id, bytes }) => saveOver(mine, id, bytes)],
        ['another name', ({ id }) => updateItem(mine.mounted, id, { name: `${uuid()}.txt` })],
        ['another place', ({ id }) => updateItem(mine.mounted, id, { parent: f })],
        [
          'the trash and back',
          async ({ id }) => {
            await trash(s, id);
            await restore(s, id);
          }
        ]
      ]) {
        const made = await upload(mine, `${uuid()}.txt`);
        await older(made.id, 61);
        await change(made);
        const problem = await refused(s, () => throwAway(mine, [made.id]), 403, 'NO_DELETE');
        if (problem) return `${what} after an hour: ${problem}`;
      }
      // The content was there already, so nobody has uploaded a file.
      const there = await upload(theirs, 'there.txt');
      const same = await mine.save(there.bytes, { name: 'there.txt', mayExist: true });
      if (!same.existing) return `the same file again: ${word(same, mine)}`;
      return refused(s, () => throwAway(mine, [there.id]), 403, 'NO_DELETE');
    }
  });

  await proof('OWN-USED', 'an own upload that somebody has put to use stays', {
    old: { functions: { [OWN]: swap(' and x.id <> all(v_used)', '') } },
    check: async () => {
      const { s, mine } = await two();
      for (const [what, put] of [
        ['a launch', id => launch(s, { creatives: [{ materialId: id }] })],
        ['a launch in the archive', id => launch(s, { image: id }, { archived: true })],
        ['a task that is done', id => task(s, 'Done', id, 'done')],
        ['a catalog', id => catalog(s, 'catalog', id)]
      ]) {
        const { id } = await upload(mine, `${uuid()}.mp4`);
        await put(id);
        const problem = await refused(s, () => throwAway(mine, [id]), 403, 'NO_DELETE');
        if (problem) return `in ${what}: ${problem}`;
      }
      return null;
    }
  });

  await proof(
    'MAY-UNTIL',
    'the row says until when this person may throw it away, and only to them',
    {
      old: { functions: { [OWN]: swap(' and computer.user_id = p_user)', ')') } },
      check: async () => {
        const { s, mine, theirs } = await two();
        const own = await upload(mine, 'mine.txt');
        const other = await upload(theirs, 'theirs.txt');
        const until = Number(
          await db.one(
            `select floor(extract(epoch from created_at + interval '1 hour') * 1000) from public.team_materials where id = $1`,
            [own.id]
          )
        );
        const told = answer =>
          Object.fromEntries(
            answer.items
              .filter(item => item.mayTrashUntil)
              .map(item => [item.id, item.mayTrashUntil])
          );
        const expected = { [own.id]: until };
        if (own.item.mayTrashUntil !== until)
          return `the answer to the upload: ${own.item.mayTrashUntil}, not ${until}`;
        for (const [what, answer] of [
          ['the list', await listPage(mine.mounted)],
          ['the changes', await changes(mine.mounted)]
        ])
          if (!isDeepStrictEqual(told(answer), expected))
            return `${what}: ${JSON.stringify(told(answer))}, not ${JSON.stringify(expected)}`;
        if (other.item.mayTrashUntil || Object.keys(told(await listPage(theirs.mounted))).length)
          return 'a person who may delete everything is told a time';
        // A new version by the same person, and then by somebody else.
        const { bytes, saved } = await saveOver(mine, own.id, own.bytes);
        if (saved.item.mayTrashUntil !== until)
          return `after a version: ${saved.item.mayTrashUntil}`;
        await saveOver(theirs, own.id, bytes);
        if (Object.keys(told(await listPage(mine.mounted))).length)
          return 'after a foreign version';
        const signals = JSON.stringify(await messagesIn(await channelOf(s)));
        return signals.includes('mayTrashUntil') ? 'a signal says it to everybody' : null;
      }
    }
  );
}

// -- What somebody else has changed ----------------------------------------------------------------

async function changedProofs() {
  await proof('SEEN-FOLDER', 'a folder with something new that the person has not seen stays', {
    old: {
      functions: {
        [JUDGE]: swap('private.space_folder_seq_of_others(e, m.device) > chains.seen', 'false')
      }
    },
    check: async () => {
      const s = await space();
      const [f, own, both] = [
        await folder(s, 'F'),
        await folder(s, 'Own'),
        await folder(s, 'Both')
      ];
      await file(s, 'a.txt', f);
      const [mine, shared] = [await file(s, 'mine.txt', own), await file(s, 'both.txt', both)];
      const plain = await file(s, 'plain.txt');
      const computer = await on(s);
      const seen = await seqOf(s);
      const added = await file(s, 'new.txt', f);
      await rename(s, shared, 'theirs.txt');
      // Its own change is no news to this computer, and it does not hide the one before it.
      await updateItem(computer.mounted, mine, { name: 'mine 1.txt' });
      await updateItem(computer.mounted, shared, { name: 'both 1.txt' });
      const answer = await throwAway(computer, [f, own, both, plain], { seen });
      if (answer.status !== 200) return `the answer: ${word(answer, computer)}`;
      if ((await thrown(s)) !== 'Own, mine 1.txt, plain.txt')
        return `in the trash: ${await thrown(s)}`;
      const stayed = answer.refused.map(({ id, error, item }) => [id, error, item?.id]);
      if (
        !isDeepStrictEqual(stayed, [
          [f, 'CHANGED_SINCE', f],
          [both, 'CHANGED_SINCE', both]
        ])
      )
        return `what stayed: ${JSON.stringify(answer.refused)}`;
      const alone = await refused(
        s,
        () => throwAway(computer, [f, added], { seen }),
        409,
        'CHANGED_SINCE'
      );
      return alone ?? mirrors(s);
    }
  });

  await proof(
    'SEEN-EPOCH',
    'a list of another epoch, or a number that is not there yet, says nothing',
    {
      old: {
        functions: {
          [JUDGE]: swap(
            's.epoch is distinct from p_epoch or chains.seen is null or chains.seen > s.seq',
            'false'
          )
        }
      },
      check: async () => {
        const s = await space();
        const id = await file(s, 'a.txt');
        const computer = await on(s);
        const seen = await seqOf(s);
        return (
          (await refused(
            s,
            () => throwAway(computer, [id], { epoch: uuid() }),
            409,
            'CHANGED_SINCE'
          )) ??
          refused(s, () => throwAway(computer, [id], { seen: seen + 1 }), 409, 'CHANGED_SINCE')
        );
      }
    }
  );

  await proof('BASE-TRASH', 'the version of a colleague stays, also when the program knows of it', {
    old: { functions: { [JUDGE]: swap('chains.base <> e.content_v', 'false') } },
    check: async () => {
      const s = await space();
      const one = await on(s);
      const other = await on(s, { r2: one.r2 });
      const { id, bytes: first } = await upload(one, 'plan.txt');
      // The answer to this one is lost: on the disk there is still what the person saw before it.
      const { bytes: second } = await saveOver(one, id, first);
      const { bytes: third } = await saveOver(other, id, second);
      for (const base of [first, second]) {
        const problem = await refused(
          s,
          () => throwAway(one, [id], { base: { [id]: base.id } }),
          409,
          'CHANGED_SINCE'
        );
        if (problem) return problem;
      }
      if ((await filesOf(s)).get(id).content !== third.id) return 'their version is gone';
      const { id: own, bytes } = await upload(one, 'own.txt');
      await saveOver(one, own, bytes);
      const answer = await throwAway(one, [own], { base: { [own]: bytes.id } });
      return answer.status === 200 ? null : `after own versions only: ${word(answer, one)}`;
    }
  });
}

// -- An answer that was lost -----------------------------------------------------------------------

async function answerProofs() {
  await proof('LOST-SAME-OP', 'an upload asked again does not put its text over a newer one', {
    old: {
      functions: {
        ...NO_MEMORY,
        [START]: swap(
          'if found then\n    if w.request_hash <> started.fingerprint',
          'if false then\n    if w.request_hash <> started.fingerprint'
        ),
        [PLACE]: swap('e.content_v = w.base_v', 'true')
      },
      up: 'alter table private.space_folder_uploads drop constraint space_folder_uploads_team_id_device_op_key',
      down: `delete from private.space_folder_uploads;
             alter table private.space_folder_uploads
               add constraint space_folder_uploads_team_id_device_op_key unique (team_id, device, op)`
    },
    check: async () => {
      const s = await space();
      const one = await on(s);
      const other = await on(s, { r2: one.r2 });
      const { id, bytes: first } = await upload(one, 'plan.txt');
      const op = uuid();
      const { bytes: second, saved } = await saveOver(one, id, first, { op });
      const { bytes: third } = await saveOver(other, id, second);
      const again = await one.save(second, { item: id, base: first.id, op });
      const files = await filesOf(s);
      if (files.get(id).content !== third.id) return 'the text of the colleague is overwritten';
      if (files.size !== 1) return `${files.size} files, not one`;
      const same = ['status', 'done', 'epoch', 'prev', 'seq'].filter(
        name => !isDeepStrictEqual(again[name], saved[name])
      );
      if (same.length || !again.repeat || again.conflict)
        return `the second answer differs: ${same.join(', ')} ${word(again, one)}`;
      return again.item.contentV === third.id ? null : 'the second answer hides what is there now';
    }
  });

  await proof(
    'LOST-NEW-OP',
    'a text begun on an own version goes beside the newer one of a colleague',
    {
      old: { functions: { [PLACE]: swap('e.content_v = w.base_v', 'true') } },
      check: async () => {
        const s = await space();
        const one = await on(s);
        const other = await on(s, { r2: one.r2 });
        const { id, bytes: first } = await upload(one, 'plan.txt');
        const { bytes: second } = await saveOver(one, id, first);
        const { bytes: third } = await saveOver(other, id, second);
        const { bytes: fourth, saved } = await saveOver(one, id, second);
        const files = await filesOf(s);
        if (files.get(id).content !== third.id) return 'the text of the colleague is overwritten';
        return saved.conflict?.contentV === fourth.id && files.size === 2
          ? mirrors(s)
          : `beside it: ${JSON.stringify(saved.conflict)}`;
      }
    }
  );

  await proof('LOST-BASE', 'a program that has lost its database puts its text beside the file', {
    old: {
      functions: {
        [PLACE]: swap('e.content_v = w.base_v', 'e.content_v = coalesce(w.base_v, e.content_v)')
      }
    },
    check: async () => {
      const s = await space();
      const computer = await on(s);
      const { id, bytes: first } = await upload(computer, 'plan.txt');
      // Nobody else has ever touched it, so nothing but the missing version can tell.
      const { bytes: second } = await saveOver(computer, id, first);
      const { bytes: third, saved } = await saveOver(computer, id, undefined);
      const files = await filesOf(s);
      if (files.get(id).content !== second.id) return 'what lay in the space is overwritten';
      return saved.conflict?.contentV === third.id && files.size === 2
        ? mirrors(s)
        : `beside it: ${JSON.stringify(saved.conflict)}`;
    }
  });

  await proof('TRASH-REPEAT', 'a request asked again does not throw away what was brought back', {
    old: { functions: NO_MEMORY },
    check: async () => {
      const s = await space();
      const id = await file(s, 'a.txt');
      const computer = await on(s);
      const request = { op: uuid(), group: uuid(), seen: await seqOf(s) };
      const first = await throwAway(computer, [id], request);
      if (first.status !== 200) return `the first time: ${word(first, computer)}`;
      const again = await throwAway(computer, [id], request);
      if (!isDeepStrictEqual(again, { ...first, repeat: true }))
        return `the second answer: ${JSON.stringify(again)}, not ${JSON.stringify(first)}`;
      await restore(s, id);
      const late = await throwAway(computer, [id], request);
      if ((await thrown(s)) !== 'nothing') return 'it is in the trash once more';
      if (late.status !== 200 || !late.repeat) return `the third answer: ${word(late, computer)}`;
      return refused(
        s,
        () => throwAway(computer, [id], { ...request, group: uuid() }),
        409,
        'OP_REUSED'
      );
    }
  });
}

// -- Back from the trash ---------------------------------------------------------------------------

async function returnProofs() {
  const apart = async () => {
    const s = await space();
    const f = await folder(s, 'F');
    const [b, c, early] = [
      await file(s, 'b.txt'),
      await file(s, 'c.txt'),
      await file(s, 'early.txt', f)
    ];
    await file(s, 'in.txt', f);
    const clip = await video(s, 'clip.mp4');
    const id = await catalog(s, 'clip catalog', clip);
    const computer = await on(s);
    // Before the gesture: one file by itself, and the catalog in Soty. Then its video is free.
    await throwAway(computer, [early]);
    await trash(s, id);
    const group = uuid();
    for (const ids of [[f, b], [c], [clip]]) {
      const answer = await throwAway(computer, ids, { group });
      if (answer.status !== 200) throw new Error(word(answer, computer));
    }
    // After it: somebody has brought one back and thrown it away again.
    await restore(s, c);
    await trash(s, c);
    const back = await bringBack(computer, { group });
    if (back.status !== 200) return `the answer: ${word(back, computer)}`;
    const left = await thrown(s);
    return left === 'c.txt, clip catalog, early.txt'
      ? mirrors(s)
      : `in the trash there is: ${left}`;
  };
  await proof('GROUP-LATER', 'a gesture brings back no file that was thrown away again later', {
    old: {
      functions: {
        [BACK]: swap('x.trashed_at = t.trashed_at and x.folder_trash_root is null', 'true')
      }
    },
    check: apart
  });
  await proof('GROUP-EARLIER', 'a folder brings back no file that was thrown away before it', {
    old: {
      functions: {
        [BACK]: swap(
          `perform private.space_folder_mutate(m, 'restore', v_back, v_right);`,
          `perform private.space_folder_mutate(m, 'restore', v_back || array(
             select x.id from public.team_materials x where x.team_id = m.team_id and x.lifecycle = 'trashed'
                and x.folder_trash_root is null and x.parent_folder_id = any(v_back::text[])), v_right);`
        )
      }
    },
    check: apart
  });

  await proof('GROUP-ORDER', 'a file thrown away before its folder comes back into it', {
    old: {
      functions: {
        [BACK]: swap(
          'array_agg(coming.id order by coming.depth, coming.id)',
          'array_agg(coming.id order by coming.depth desc, coming.id)'
        )
      }
    },
    check: async () => {
      const s = await space();
      const f = await folder(s, 'F');
      const [a] = [await file(s, 'a.txt', f), await file(s, 'b.txt', f)];
      const computer = await on(s);
      const group = uuid();
      for (const ids of [[a], [f]]) await throwAway(computer, ids, { group });
      if ((await thrown(s)) !== 'F, a.txt, b.txt') return `in the trash: ${await thrown(s)}`;
      const back = await bringBack(computer, { group });
      if (back.status !== 200) return `the answer: ${word(back, computer)}`;
      return (await filesOf(s)).get(a).parent === f
        ? mirrors(s)
        : 'it came back outside its folder';
    }
  });

  // On the Mac the person drags a part of a folder out of the trash and leaves the rest there.
  await proof('BACK-INSIDE', 'a folder taken out of one in the trash comes back with its files', {
    old: { functions: { [BACK]: swap('and below.folder_trash_root = coming.root', 'and false') } },
    check: async () => {
      const s = await space();
      const f = await folder(s, 'F');
      const e = await folder(s, 'E', f);
      const deep = await folder(s, 'deep', e);
      const [a, , c, early] = [
        await file(s, 'a.txt', f),
        await file(s, 'b.txt', f),
        await file(s, 'c.txt', deep),
        await file(s, 'early.txt', e)
      ];
      const clip = await video(s, 'clip.mp4', e);
      await transcript(s, 'clip.txt', clip, e);
      const other = await folder(s, 'G');
      const computer = await on(s);
      for (const ids of [[early], [f]]) await throwAway(computer, ids);
      for (const [id, left] of [
        [e, 'F, a.txt, b.txt, early.txt'],
        [a, 'F, b.txt, early.txt']
      ]) {
        const back = await bringBack(computer, { ids: [id] });
        if (back.status !== 200) return `the answer: ${word(back, computer)}`;
        if (back.item?.id !== id) return `the answer is about ${back.item?.id}`;
        if ((await thrown(s)) !== left) return `in the trash: ${await thrown(s)}, not ${left}`;
        const moved = await updateItem(computer.mounted, id, { parent: other });
        if (moved.kind !== 'ok') return `it does not go on into its new folder: ${said(moved)}`;
      }
      const files = await filesOf(s);
      if (files.get(c).parent !== deep) return 'a file came back outside its folder';
      if (files.get(a).parent !== other) return 'the file is not in its new folder';
      // The seven days of the trash are over: what the person has taken out stays, and the rest is erased.
      await later(s, 7 * 86400);
      await db.query('select public.service_expire_space_trash(1000)');
      if ((await thrown(s)) !== 'nothing') return `after a week in the trash: ${await thrown(s)}`;
      const kept = [...(await filesOf(s))].map(
        ([id, row]) => `${row.name} ${row.state} ${row.parent === files.get(id).parent}`
      );
      const all = ['a.txt', 'c.txt', 'clip.mp4', 'clip.txt'].map(name => `${name} active true`);
      if (!isDeepStrictEqual(kept.sort(), all)) return `after a week there is: ${kept.join(', ')}`;
      return mirrors(s);
    }
  });

  await proof(
    'BACK-COMPANION',
    'a video taken out of a folder in the trash brings its transcript',
    {
      old: { functions: { [BACK]: swap('and x.companion_of = coming.id', 'and false') } },
      check: async () => {
        const s = await space();
        const f = await folder(s, 'F');
        const e = await folder(s, 'E', f);
        const texts = await folder(s, 'Texts', f);
        const inside = await video(s, 'inside.mp4', e);
        const alone = await video(s, 'alone.mp4', f);
        const words = [
          await transcript(s, 'inside.txt', inside, texts),
          await transcript(s, 'alone.txt', alone, texts)
        ];
        await file(s, 'other.txt', texts);
        const computer = await on(s);
        await throwAway(computer, [f]);
        for (const [id, left] of [
          [e, 'F, Texts, alone.mp4, alone.txt, other.txt'],
          [alone, 'F, Texts, other.txt']
        ]) {
          const back = await bringBack(computer, { ids: [id] });
          if (back.status !== 200) return `the answer: ${word(back, computer)}`;
          if ((await thrown(s)) !== left) return `in the trash: ${await thrown(s)}, not ${left}`;
        }
        // Its folder is in the trash still.
        const files = await filesOf(s);
        const lost = words.filter(id => [f, texts].includes(files.get(id).parent));
        if (lost.length > 0)
          return `${lost.length} transcripts lie in a folder that is in the trash`;
        await later(s, 7 * 86400);
        await db.query('select public.service_expire_space_trash(1000)');
        const kept = [...(await filesOf(s)).values()].map(row => `${row.name} ${row.state}`).sort();
        const all = ['alone.mp4', 'alone.txt', 'inside.mp4', 'inside.txt'].map(
          name => `${name} active`
        );
        if (!isDeepStrictEqual(kept, all)) return `after a week there is: ${kept.join(', ')}`;
        return mirrors(s);
      }
    }
  );

  await proof(
    'BACK-SPACE',
    'a gesture can be taken back after the space itself was deleted and has come back',
    {
      old: {
        functions: { [RETURN]: swap('where thrown.team_id = p_team and', 'where false and') }
      },
      check: async () => {
        const s = await space();
        const f = await folder(s, 'F');
        const inside = [await file(s, 'a.txt', f), await file(s, 'b.txt', f)];
        const beside = await file(s, 'c.txt');
        const computer = await on(s);
        const group = uuid();
        await throwAway(computer, [f, beside], { group });
        await as(s.owner, 'select * from public.delete_space($1)', [s.team]);
        // Three days go by.
        await later(s, 3 * 86400);
        await db.query(
          `update private.space_removals set removed_at = removed_at - interval '3 days',
                  purge_after = purge_after - interval '3 days' where team_ref = $1`,
          [s.team]
        );
        const [returned] = await as(s.owner, 'select * from public.restore_space($1)', [s.team]);
        if (!returned.workspace_open) return 'the space came back closed';
        const times = await db.rows(
          `select distinct trashed_at from public.team_materials where team_id = $1 and lifecycle = 'trashed'`,
          [s.team]
        );
        if (times.length !== 1) return `what went at once has ${times.length} times now`;
        // The deletion has closed the folder on this computer; the person opens it again.
        const again = new Program(await mount(s, s.owner, db, computer.mounted));
        const back = await bringBack(again, { group });
        const left = await thrown(s);
        if (back.status !== 200 || left !== 'nothing')
          return `the answer is ${word(back, again)}; in the trash: ${left}`;
        const files = await filesOf(s);
        return inside.every(id => files.get(id)?.parent === f) ? mirrors(s) : 'not in the folder';
      }
    }
  );

  await proof(
    'BACK-SPACE-TEST',
    'the database test of the repository sees it when restore_space is made anew of an older body',
    {
      old: {
        functions: { [RETURN]: swap('where thrown.team_id = p_team and', 'where false and') }
      },
      check: async () => {
        const url = new URL(databaseUrl);
        url.username = 'supabase_admin';
        url.search = 'sslmode=disable';
        const test = 'supabase/tests/database/space-folder-restore-space.test.sql';
        const { status, stdout, stderr } = spawnSync(
          'npx',
          ['supabase', 'test', 'db', test, '--db-url', url.href, '--debug'],
          { encoding: 'utf8', timeout: 120_000 }
        );
        const log = `${stdout}\n${stderr}`;
        if (status === 0) return /Tests=6\b/u.test(log) ? null : `it ran something else: ${log}`;
        const failed = log.match(/^not ok .*$/gmu);
        if (!failed) throw new Error(`The test itself is broken: ${log.slice(-2000)}`);
        return failed.join('; ');
      }
    }
  );

  await expectation(
    'SPACE-ERASED',
    'a deleted space is erased in portions with a folder open on it, and nothing of the folder stays',
    async () => {
      const s = await space();
      const f = await folder(s, 'F');
      for (const name of ['a.txt', 'b.txt']) await file(s, name, f);
      await file(s, 'c.txt');
      const computer = await on(s);
      await throwAway(computer, [f]);
      await as(s.owner, 'select * from public.delete_space($1)', [s.team]);
      await db.query(
        `update private.space_removals set removed_at = removed_at - interval '8 days',
                purge_after = purge_after - interval '8 days' where team_ref = $1`,
        [s.team]
      );
      const erased = () =>
        db.one('select erased_at is not null from private.space_removals where team_ref = $1', [
          s.team
        ]);
      let answer;
      // `held` is the job of the minute with the same space.
      for (let portion = 0; portion < 400 && answer !== 'failed' && !(await erased()); portion += 1)
        answer = await db.one(
          `select private.erase_removed_space($1, clock_timestamp() + interval '2 seconds')`,
          [s.team]
        );
      if (!(await erased()))
        return `${answer}: ${await db.one(
          'select last_refusal from private.space_removals where team_ref = $1',
          [s.team]
        )}`;
      const left = [];
      for (const table of ['streams', 'entries', 'ops', 'uploads', 'flags', 'commits', 'trashed'])
        if (
          Number(
            await db.one(`select count(*) from private.space_folder_${table} where team_id = $1`, [
              s.team
            ])
          )
        )
          left.push(table);
      if (left.length) return `rows stayed in ${left.join(', ')}`;
      const state = await mountState(computer.mounted);
      return state === 'closed RIGHT_LOST' ? null : `its computer: ${state}`;
    }
  );

  await proof(
    'BACK-WHOSE',
    'without the right to delete a person brings back what they threw away',
    {
      old: { functions: { [BACK]: swap(' and t.user_id = m.user_id) as may', ') as may') } },
      check: async () => {
        const { s, mine, theirs } = await two();
        const [own, other] = [await upload(mine, 'mine.txt'), await upload(theirs, 'theirs.txt')];
        await throwAway(theirs, [other.id]);
        const problem = await refused(
          s,
          () => bringBack(mine, { ids: [other.id] }),
          403,
          'NO_DELETE',
          {
            item: other.id
          }
        );
        if (problem) return `what somebody else threw away: ${problem}`;
        await throwAway(mine, [own.id]);
        const back = await bringBack(mine, { ids: [own.id, other.id] });
        if (back.status !== 200 || (await thrown(s)) !== 'theirs.txt')
          return `both at once: ${word(back, mine)}, in the trash: ${await thrown(s)}`;
        return isDeepStrictEqual(back.refused, [
          { id: other.id, error: 'NO_DELETE', item: other.id }
        ])
          ? null
          : `what stayed: ${JSON.stringify(back.refused)}`;
      }
    }
  );

  await expectation(
    'BACK-GONE',
    'what was erased in Soty, or has no room, is said so',
    async () => {
      const s = await space();
      const [a, b] = [await file(s, 'a.txt'), await file(s, 'b.txt')];
      const computer = await on(s);
      const group = uuid();
      const went = await throwAway(computer, [a, b], { group });
      if (went.status !== 200) return `the trash: ${word(went, computer)}`;
      await purge(s, a);
      const alone = await refused(s, () => bringBack(computer, { ids: [a] }), 404, 'GONE');
      if (alone) return `by its id: ${alone}`;
      const nobody = await refused(s, () => bringBack(computer, { group: uuid() }), 404, 'GONE');
      if (nobody) return `a gesture nobody knows: ${nobody}`;
      await capacity(s, 500);
      const full = await refused(s, () => bringBack(computer, { group }), 409, 'QUOTA', {
        free: 0
      });
      if (full) return `a space that is full: ${full}`;
      await capacity(s, 1_000_000);
      const back = await bringBack(computer, { group });
      if (back.status !== 200 || (await thrown(s)) !== 'nothing')
        return `the rest of the gesture: ${word(back, computer)}`;
      if (!isDeepStrictEqual(back.refused, [{ id: a, error: 'GONE' }]))
        return `what is gone: ${JSON.stringify(back.refused)}`;
      // Already there: nothing to do, and nothing wrong.
      const twice = await bringBack(computer, { group });
      return word(twice) === 'GONE' || twice.status === 200 ? mirrors(s) : `twice: ${word(twice)}`;
    }
  );

  await proof(
    'TRASH-EDIT',
    'a file saved once more after this computer threw it away stays there',
    {
      old: { functions: { [THREW]: swap('t.device = p_device)', 'false)') } },
      check: async () => {
        const s = await space();
        const one = await on(s);
        const other = await on(s, { r2: one.r2 });
        const f = await folder(s, 'F');
        const [alone, inside] = [
          await upload(one, 'alone.txt'),
          await upload(one, 'inside.txt', f)
        ];
        const group = uuid();
        await throwAway(one, [alone.id, f], { group });
        const texts = [];
        for (const { id, bytes } of [alone, inside]) {
          const { bytes: next, saved } = await saveOver(one, id, bytes);
          if (saved.conflict || (await filesOf(s)).size !== 2)
            return `it came back into sight as "${saved.conflict?.title}"`;
          texts.push(next.id);
        }
        if ((await count(s)) !== 2) return `${await count(s)} files are in the trash, not 2`;
        await bringBack(one, { group });
        const files = await filesOf(s);
        if (files.get(alone.id).content !== texts[0] || files.get(inside.id).content !== texts[1])
          return 'it came back with the older text';
        // Thrown away by another computer: the work of this one comes into sight.
        await throwAway(one, [alone.id]);
        const { saved } = await saveOver(other, alone.id, { id: texts[0] });
        return saved.conflict?.state === 'active'
          ? mirrors(s)
          : `the work of another computer: ${JSON.stringify(saved.conflict)}`;
      }
    }
  );
}

// -- What is written down ---------------------------------------------------------------------------

async function recordProofs() {
  await proof(
    'USES',
    'the row of a catalog names its files, and has a new number when they change',
    {
      old: {
        functions: {
          [LINKED]: swap(
            'if not private.space_folder_watched(v_team) then return null; end if;',
            'return null;'
          )
        }
      },
      check: async () => {
        const s = await space();
        const [clip, next, source] = [
          await video(s, 'clip.mp4'),
          await video(s, 'next.mp4'),
          await video(s, 'source.mp4')
        ];
        const id = await catalog(s, 'clip catalog', clip);
        const copy = await published(s, source);
        await mount(s, s.owner);
        const reader = await new Reader(s).start();
        const { metaV } = reader.items.get(id);
        const swapVideo =
          'update public.team_product_catalogs set video_material_id = $2 where material_id = $1';
        const unlink = 'delete from private.catalog_video_r2_uses where catalog_material_id = $1';
        const again =
          'update private.catalog_video_r2_uses set confirmed_at = now() where catalog_material_id = $1';
        if (!isDeepStrictEqual(reader.items.get(id).uses, [clip]))
          return `at first: ${JSON.stringify(reader.items.get(id))}`;
        for (const [what, change, uses, news] of [
          ['another video', () => db.query(swapVideo, [id, next]), [clip, next], 1],
          ['a file in its feed', () => use(s, id, source, copy), [clip, next, source], 1],
          ['the same file confirmed', () => db.query(again, [id]), [clip, next, source], 0],
          ['no file in its feed', () => db.query(unlink, [id]), [clip, next], 1]
        ]) {
          const seq = await seqOf(s);
          await change();
          await reader.read();
          const row = reader.items.get(id);
          if (!isDeepStrictEqual(row.uses, [...uses].sort()))
            return `${what}: a computer has ${JSON.stringify(row.uses)}`;
          if ((await seqOf(s)) !== seq + news) return `${what}: ${(await seqOf(s)) - seq} changes`;
          if (row.metaV !== metaV) return `${what}: its name or place is said to have changed`;
        }
        return mirrors(s, reader);
      }
    }
  );

  await expectation(
    'TRASH-WHOLE',
    'one request is one change: whole folders, what follows a video, one line of history',
    async () => {
      const s = await space();
      const f = await folder(s, 'F');
      const [a, b] = [await file(s, 'a.txt', f), await file(s, 'b.txt', f)];
      const clip = await video(s, 'clip.mp4');
      const text = await transcript(s, 'clip.txt', clip);
      const plain = await file(s, 'plain.txt');
      const offer = await db.one(
        `insert into public.team_launch_offers (team_id, name, normalized_key, created_by)
         values ($1, 'Spring', 'spring', $2) returning id`,
        [s.team, s.owner]
      );
      const open = await launch(s, { offerId: offer, creatives: [a, b] });
      await launch(s, { creatives: [a] }, { status: 'done' });
      const todo = await task(s, 'Look at it', plain);
      const computer = await on(s);
      const reader = await new Reader(s).start();
      const signals = async () => (await messagesIn(await channelOf(s))).length;
      const group = uuid();
      const before = await signals();
      const first = await throwAway(computer, [a, f, clip, text], { group });
      if (first.status !== 200) return `the answer: ${word(first, computer)}`;
      if ((await thrown(s)) !== 'F, a.txt, b.txt, clip.mp4, clip.txt')
        return `in the trash: ${await thrown(s)}`;
      if (first.files !== 4 || !first.complete || first.group !== group)
        return `the answer: ${JSON.stringify(first)}`;
      if ((await signals()) !== before + 1) return `${(await signals()) - before} signals, not one`;
      const rows = await db.rows(
        `select name, folder_trash_root as root from public.team_materials where team_id = $1 and lifecycle = 'trashed'`,
        [s.team]
      );
      const under = Object.fromEntries(rows.map(({ name, root }) => [name, root]));
      const expected = { F: null, 'a.txt': f, 'b.txt': f, 'clip.mp4': null, 'clip.txt': clip };
      if (!isDeepStrictEqual({ ...expected, ...under }, expected))
        return `what lies under what: ${JSON.stringify(under)}`;
      const inLaunch = [{ kind: 'launch', id: open, name: 'Spring', items: [a, b].sort() }];
      if (!isDeepStrictEqual(first.usedIn, inLaunch))
        return `the open launches: ${JSON.stringify(first.usedIn)}`;
      const second = await throwAway(computer, [plain], { group });
      const inTask = [{ kind: 'task', id: todo, name: 'Look at it', items: [plain] }];
      if (!isDeepStrictEqual(second.usedIn, inTask))
        return `the open tasks: ${JSON.stringify(second.usedIn)}`;
      const history = await db.rows(
        `select target ->> 'note' as files, target ->> 'from' as place from public.team_audit_events
          where team_id = $1 and action = 'material.trash'`,
        [s.team]
      );
      if (!isDeepStrictEqual(history, [{ files: '5', place: 'folder' }]))
        return `the history: ${JSON.stringify(history)}`;
      const inTrash = await mirrors(s, reader);
      if (inTrash) return `in the trash: ${inTrash}`;
      const back = await bringBack(computer, { group });
      if (back.status !== 200 || (await thrown(s)) !== 'nothing')
        return `back: ${word(back, computer)}, in the trash: ${await thrown(s)}`;
      if (
        (await db.one('select companion_of from public.team_materials where id = $1', [text])) !==
        clip
      )
        return 'the transcript has left its video';
      return mirrors(s, reader);
    }
  );

  await expectation(
    'TRASH-OTHER-SPACE',
    'a row of another space is as good as erased',
    async () => {
      const [s, other] = [await space(), await space()];
      const theirs = await file(other, 'theirs.txt');
      await mount(other, other.owner);
      const computer = await on(s);
      const rows = await rowsOf(other);
      const went = await throwAway(computer, [theirs, uuid(), s.root]);
      if (word(went) !== 'NO_DELETE' || went.item !== s.root)
        return `with the root of its own space: ${word(went, computer)}`;
      const nothing = await throwAway(computer, [theirs, uuid()]);
      if (nothing.status !== 200 || nothing.items.length || nothing.files)
        return `the answer: ${word(nothing, computer)}`;
      const back = await bringBack(computer, { ids: [theirs] });
      if (word(back) !== 'GONE') return `to bring it back: ${word(back, computer)}`;
      return (await rowsOf(other)) === rows ? null : 'the other space has changed';
    }
  );

  await proof(
    'PRICE-TRASH',
    '5 000 files in one folder go and come back for little more than they cost in the web',
    {
      old: {
        functions: {
          [THROW]: swap(
            `private.space_folder_mutate(m, 'trash', judged.heads, v_right);`,
            `private.space_folder_mutate(m, 'trash', array[one.id], v_right)
               from (select x.id from unnest(judged.went) as x(id) order by x.id = any(judged.heads)) one;`
          )
        }
      },
      check: async ({ old }) => {
        const web = await bigFolder();
        const { s, f } = await bigFolder({
          s: await space({ members: { editor: { role: 'editor', overrides: { delete: false } } } })
        });
        // A live catalog in the folder keeps it, and every other file goes by itself.
        const beside = await bigFolder();
        const stands = await video(beside.s, 'stands.mp4', beside.f);
        await catalog(beside.s, 'Catalog', stands, beside.f);
        const client = await connect('postgres', { statementMs: 0 });
        const rounds = {};
        const time = async (what, running) => {
          const started = performance.now();
          const answer = await running();
          (rounds[what] ??= []).push(Math.round(performance.now() - started));
          return answer;
        };
        try {
          const computer = await on(s, { client });
          const mine = new Program(await mount(s, s.people.editor), { client });
          const other = await on(beside.s, { client });
          await db.query('vacuum analyze');
          // The quickest of three: what else the machine is busy with only ever adds.
          for (let round = 0; round < (old ? 1 : 3); round += 1) {
            const group = uuid();
            const no = await time('refused', () => throwAway(mine, [f]));
            if (word(no) !== 'NO_DELETE') return `without the right: ${word(no, mine)}`;
            const page = await time('a page of the list', () => listPage(mine.mounted, {}, client));
            if (page.items.length !== 1000) return `${page.items.length} rows on the page`;
            const asked = await time('asked', () => throwAway(computer, [f], { group }));
            if (asked.files !== 5000)
              return `the question: ${word(asked, computer)} ${asked.files}`;
            await time('thrown in the web', () => inTheWeb(client, web, 'trash'));
            const confirmed = { group, confirmed: 5000 };
            const went = await time('thrown', () => throwAway(computer, [f], confirmed));
            if (went.status !== 200) return `the trash: ${word(went, computer)}`;
            await time('back in the web', () => inTheWeb(client, web, 'restore'));
            const back = await time('back', () => bringBack(computer, { group }));
            if (back.status !== 200) return `back: ${word(back, computer)}`;
          }
          if (!old) {
            const group = uuid();
            const confirmed = { group, confirmed: 5000 };
            const went = await time('thrown beside a catalog', () =>
              throwAway(other, [beside.f], confirmed)
            );
            if (went.status !== 200 || went.files !== 5000 || went.refused.length !== 1)
              return `beside a catalog: ${word(went, other)} ${went.files}`;
            const back = await time('back beside a catalog', () => bringBack(other, { group }));
            if (back.status !== 200 || back.refused.length)
              return `back beside a catalog: ${word(back, other)}`;
          }
        } finally {
          await client.close();
        }
        const times = Object.fromEntries(
          Object.entries(rounds).map(([what, list]) => [what, Math.min(...list)])
        );
        fact(
          `5 000 files through the folder and in the web, ms${old ? ', file by file' : ''}`,
          times
        );
        // How fast the machine is says nothing: it is the same one for both.
        const dear = Object.entries({
          'a page of the list': ['thrown in the web', 0.25],
          asked: ['thrown in the web', 0.5],
          refused: ['thrown in the web', 1],
          thrown: ['thrown in the web', 1.5],
          back: ['back in the web', 1.5]
        })
          .map(([what, [than, most]]) => ({ what, than, most, is: times[what] / times[than] }))
          .filter(({ is, most }) => is > most)
          .map(({ what, than, most, is }) => `${what}: ${is.toFixed(2)} of ${than}, not ${most}`);
        if (dear.length) return dear.join('; ');
        const limits = { thrown: await limitOf(THROW), back: await limitOf(BACK) };
        const late = Object.keys(times).filter(
          what => times[what] > limits[what.startsWith('back') ? 'back' : 'thrown']
        );
        return late.length ? `over the limit of a request: ${late.join(', ')}` : null;
      }
    }
  );

  await proof(
    'PRICE-BACK-INSIDE',
    'a folder with 5 000 files comes out of one in the trash for little more than the web takes for it',
    {
      // As it was first: the files and the transcripts under one condition.
      old: {
        functions: {
          [BACK]: body => {
            const from = body.indexOf('          cross join lateral (');
            const end = ') below\n';
            const to = body.indexOf(end, from);
            if (from < 0 || to < 0) throw new Error('the folder is not looked through as it was');
            return `${body.slice(0, from)}          join public.team_materials below on below.team_id = m.team_id
           and (below.parent_folder_id = coming.id::text or below.companion_of = coming.id)
${body.slice(to + end.length)}`;
          }
        }
      },
      check: async ({ old }) => {
        const web = await bigFolder();
        const { s, f } = await bigFolder();
        const outer = await folder(s, 'Outer');
        await into(outer, [f]);
        const client = await connect('postgres', { statementMs: 0 });
        const rounds = { web: [], folder: [] };
        const time = async (what, running) => {
          const started = performance.now();
          const answer = await running();
          rounds[what].push(Math.round(performance.now() - started));
          return answer;
        };
        try {
          const computer = await on(s, { client });
          await db.query('vacuum analyze');
          for (let round = 0; round < (old ? 1 : 3); round += 1) {
            const went = await throwAway(computer, [outer], { group: uuid(), confirmed: 5000 });
            if (went.status !== 200) return `the trash: ${word(went, computer)}`;
            await inTheWeb(client, web, 'trash');
            await time('web', () => inTheWeb(client, web, 'restore'));
            const back = await time('folder', () => bringBack(computer, { ids: [f] }));
            if (back.status !== 200) return `back: ${word(back, computer)}`;
            const left = await db.one(
              `select count(*)::int from public.team_materials where team_id = $1 and lifecycle = 'trashed'`,
              [s.team]
            );
            if (left !== 1) return `${left} rows are left in the trash`;
            const rest = await bringBack(computer, { ids: [outer] });
            if (rest.status !== 200) return `the outer one back: ${word(rest, computer)}`;
            await into(outer, [f]);
          }
        } finally {
          await client.close();
        }
        const [there, here] = [Math.min(...rounds.web), Math.min(...rounds.folder)];
        fact(`5 000 files out of a folder in the trash, ms${old ? ', under one condition' : ''}`, {
          'in the web': there,
          'through the folder': here
        });
        if (here > (await limitOf(BACK))) return 'over the limit of a request';
        return here > 1.5 * there ? `${(here / there).toFixed(2)} of the web, not 1.5` : null;
      }
    }
  );

  await proof(
    'PRICE-JUDGE',
    'the planner at its worst does not make the judge compare every file with every other',
    {
      old: {
        functions: {
          [JUDGE]: swap(
            'select free.id, free.parent_folder_id from free where free.folder',
            'select free.id, free.parent_folder_id from free'
          )
        }
      },
      check: async ({ old }) => {
        const web = await bigFolder();
        const { s, f } = await bigFolder();
        const client = await connect('postgres', { statementMs: 0 });
        try {
          const computer = await on(s, { client });
          await db.query('vacuum analyze');
          const time = async running => {
            const started = performance.now();
            const answer = await running();
            return { answer, ms: Math.round(performance.now() - started) };
          };
          const inWeb = await time(() => inTheWeb(client, web, 'trash'));
          // What a connection that has lived long may come to by itself.
          await client.query(
            'set plan_cache_mode = force_generic_plan; set enable_hashjoin = off; set enable_mergejoin = off'
          );
          const asked = await time(() => throwAway(computer, [f]));
          if (asked.answer.files !== 5000) return `the question: ${word(asked.answer, computer)}`;
          fact(`5 000 files judged by the worst plan${old ? ', the old steps' : ''}, ms`, {
            asked: asked.ms,
            'thrown in the web': inWeb.ms
          });
          const is = asked.ms / inWeb.ms;
          // Measured in CI on 24.12.2026, this rule and the old one: 0.46 and 1.39 on a fast machine
          // (run 51520146356), 0.58 and 1.60, 0.59 and 1.59 on slow ones (51540735989, 51543737907).
          // The limit stands between the two rules, away from both, so it tells a fault from a machine.
          return is > 0.9 ? `the judge takes ${is.toFixed(2)} of the trash of the web` : null;
        } finally {
          await client.close();
        }
      }
    }
  );
}
