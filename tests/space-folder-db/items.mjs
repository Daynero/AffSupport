// What a computer changes: a new folder, a rename, a move. `ops` first (an answer may be lost, and the same
// request comes again), then what is refused, then what a name and a place mean.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';
import {
  channelOf,
  connect,
  createFolder,
  db,
  difference,
  expectation,
  file,
  folder,
  messagesIn,
  mirrors,
  mount,
  move,
  object,
  open,
  proof,
  Reader,
  rename,
  restore,
  seqOf,
  seqOfOthers,
  shownInFolder,
  shownInSoty,
  space,
  swap,
  trash,
  unmount,
  updateItem,
  uuid,
  waitsForLock
} from './lib.mjs';

const BEGIN = 'private.space_folder_begin(text,text,text,jsonb)';
const END = 'private.space_folder_end(private.space_folder_mounts,text,text,uuid)';
const CREATE = 'public.service_space_folder_create(text,text,text,uuid,text)';
const UPDATE = 'public.service_space_folder_update(text,text,text,uuid,text,uuid,bigint)';
const FITS = 'private.space_folder_fits(uuid,uuid,uuid)';

/** One word about an answer: `ok`, the reason of a refusal, or the error that a person would see as a 500. */
async function said(running) {
  try {
    const answer = await running;
    return answer.kind === 'ok' ? 'ok' : (answer.reason ?? answer.kind);
  } catch (error) {
    if (!error.code) throw error;
    return `error ${error.code}`;
  }
}
const inSoty = async (s, id) =>
  (
    await db.rows(
      'select name, parent_folder_id as parent, lifecycle from public.team_materials where team_id = $1 and id = $2',
      [s.team, id]
    )
  )[0];
const nameOf = async (s, id) => (await inSoty(s, id)).name;
const placeOf = async (s, id) => (await inSoty(s, id)).parent;
const foldersOf = async s =>
  Number(
    await db.one(
      `select count(*) from public.team_materials where team_id = $1 and kind = 'folder' and id <> $2`,
      [s.team, s.root]
    )
  );
const remembered = async s =>
  Number(
    await db.one('select count(*) from private.space_folder_ops where team_id = $1', [s.team])
  );

/** Two connections: `first` stays open until `second` waits for it, then both end. */
async function atOnce(first, second) {
  const [one, two] = [await connect(), await connect()];
  try {
    await one.query('begin');
    const before = await first(one);
    const waiting = said(second(two)).then(
      word => ({ word }),
      error => ({ error })
    );
    await waitsForLock(two);
    await one.query('commit');
    const { word, error } = await waiting;
    if (error) throw error;
    return { before, word };
  } finally {
    await one.close();
    await two.close();
  }
}

async function video(s, name, parent = s.root) {
  return db.one('select private.space_insert_file($1, $2, $3, $4, $5)', [
    s.team,
    parent,
    await object(s),
    name,
    { category: 'video' }
  ]);
}
async function transcript(s, name, of, parent = s.root) {
  const id = await file(s, name, parent);
  await db.query(
    `update public.team_materials set companion_of = $2, companion_kind = 'transcript' where id = $1`,
    [id, of]
  );
  return id;
}
async function catalog(s, name, of, parent = s.root) {
  const id = await db.one(
    `insert into public.team_materials (team_id, parent_folder_id, name, kind, category, companion_of, companion_kind)
     values ($1, $2, $3, 'file', 'other', $4, 'product_catalog') returning id`,
    [s.team, parent, name, of]
  );
  await db.query(
    `insert into public.team_product_catalogs (material_id, team_id, source_link, product_count, sheet_url, video_link, settings_snapshot)
     values ($1, $2, 'https://offer.test/?s=1', 3, $3, 'https://feeds.test/x.mp4', '{}')`,
    [id, s.team, `https://feeds.test/${id}.csv`]
  );
  return id;
}

/** The two naming rules of the web, from its own file: a change there without one here is red. */
async function webNames() {
  const source = readFileSync('apps/web/src/team/materials/tail.ts', 'utf8');
  const rules = ['renamedCatalogName', 'transcriptNameFor'].map(name => {
    const rule = new RegExp(`^export function ${name}\\(.*?^\\}$`, 'msu').exec(source);
    if (!rule) throw new Error(`tail.ts has no ${name} any more`);
    return rule[0];
  });
  const { outputText } = ts.transpileModule(rules.join('\n'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}

export async function itemProofs() {
  // The job of the migration must not come in the middle of a proof when this runs at its hour.
  await db.query(
    `select cron.alter_job(job_id := jobid, active := false) from cron.job where command like '%space_folder%'`
  );

  // -- The same request again ------------------------------------------------------------------

  await proof('OP-LOST', 'a request whose answer was lost is answered again and done once', {
    // Without the memory: what is asked is done, however often.
    old: {
      functions: {
        [BEGIN]: swap('if found then\n    answer := case', 'if false then\n    answer := case'),
        [END]: swap(
          'p_fingerprint, p_material, v_from, v_to);',
          'p_fingerprint, p_material, v_from, v_to) on conflict do nothing;'
        )
      }
    },
    check: async () => {
      const s = await space();
      const id = await file(s, 'a.txt');
      const computer = await mount(s, s.owner);
      const change = { name: 'b.txt', op: uuid() };
      const first = await updateItem(computer, id, change);
      if (!first.complete || first.items.length !== 1 || first.item.title !== 'b.txt')
        return `the first answer: ${JSON.stringify(first)}`;
      const seq = await seqOf(s);
      const again = await updateItem(computer, id, change);
      if (!isDeepStrictEqual(again, { ...first, repeat: true }))
        return `the repeat hears something else: ${JSON.stringify(again)}`;
      if ((await seqOf(s)) !== seq) return 'the repeat changed something';

      // Somebody else was faster than the repeat.
      await rename(s, id, 'c.txt');
      const late = await updateItem(computer, id, change);
      if ((await nameOf(s, id)) !== 'c.txt')
        return `a late repeat made it "${await nameOf(s, id)}" again`;
      if (late.item.title !== 'c.txt' || late.complete || late.items.length)
        return `a late repeat hears ${JSON.stringify(late)}`;

      const making = { op: uuid() };
      const made = await createFolder(computer, 'New', making);
      await rename(s, made.item.id, 'Named by somebody else');
      const remade = await createFolder(computer, 'New', making);
      if ((await foldersOf(s)) !== 1) return `${await foldersOf(s)} folders out of one`;
      if (remade.item.id !== made.item.id) return 'the repeat hears of another folder';
      await trash(s, made.item.id);
      const thrown = await createFolder(computer, 'New', making);
      if (thrown.item.state !== 'trashed')
        return 'the repeat does not hear that the folder is in the trash';
      return (await foldersOf(s)) === 1 ? null : 'a folder in the trash was made again';
    }
  });

  await proof('OP-RUNNING', 'the same request on two connections at once is done once', {
    // The memory is looked into before the space is locked.
    old: {
      functions: {
        [BEGIN]: swap(
          'perform 1 from public.teams t where t.id = mount.team_id for no key update;',
          ''
        ),
        [END]: swap(
          'p_fingerprint, p_material, v_from, v_to);',
          'p_fingerprint, p_material, v_from, v_to) on conflict do nothing;'
        )
      }
    },
    check: async () => {
      const s = await space();
      const computer = await mount(s, s.owner);
      const change = { op: uuid() };
      let answer;
      const { before } = await atOnce(
        client => createFolder(computer, 'New', change, client),
        async client => (answer = await createFolder(computer, 'New', change, client))
      );
      if ((await foldersOf(s)) !== 1) return `${await foldersOf(s)} folders out of one`;
      return isDeepStrictEqual(answer, { ...before, repeat: true })
        ? null
        : `the second hears ${JSON.stringify(answer)}`;
    }
  });

  await proof('OP-REUSED', 'another request under a used key is refused, not taken for done', {
    old: {
      functions: { [BEGIN]: swap('case when o.request_hash = fingerprint', 'case when true') }
    },
    check: async () => {
      const s = await space();
      const [id, other] = [await file(s, 'a.txt'), await file(s, 'other.txt')];
      const computer = await mount(s, s.owner);
      const op = uuid();
      const name = 'Відео й.txt';
      await updateItem(computer, id, { name, op });
      const seq = await seqOf(s);
      for (const [what, run] of Object.entries({
        'another name': () => updateItem(computer, id, { name: 'c.txt', op }),
        'another file': () => updateItem(computer, other, { name, op }),
        'another version': () => updateItem(computer, id, { name, base: 1, op }),
        'a place as well': () => updateItem(computer, id, { name, parent: s.root, op }),
        'a new folder': () => createFolder(computer, name, { op })
      })) {
        const word = await said(run());
        if (word !== 'OP_REUSED') return `${what}: ${word}`;
      }
      if ((await seqOf(s)) !== seq) return 'a refused request changed something';
      // The other way to write the same letters is the same name.
      const same = await updateItem(computer, id, { name: name.normalize('NFD'), op });
      return same.repeat ? null : `the same name written otherwise: ${JSON.stringify(same)}`;
    }
  });

  await proof('OP-COMPUTER', 'a key belongs to the computer and outlives a new sign-in', {
    old: {
      functions: {
        [BEGIN]: swap(
          'x.device = mount.device and x.op = p_op',
          'x.device = mount.id::text and x.op = p_op'
        ),
        [END]: swap('(m.team_id, m.device, p_op,', '(m.team_id, m.id::text, p_op,')
      }
    },
    check: async () => {
      const s = await space();
      const [id, other] = [await file(s, 'a.txt'), await file(s, 'other.txt')];
      const computer = await mount(s, s.owner);
      const op = uuid();
      await updateItem(computer, id, { name: 'b.txt', op });
      await rename(s, id, 'c.txt');
      const back = await mount(s, s.owner, db, computer);
      if (back.device !== computer.device) throw new Error('it came back as another computer');
      const again = await updateItem(back, id, { name: 'b.txt', op });
      if ((await nameOf(s, id)) !== 'c.txt')
        return 'after a new sign-in the request was done once more';
      if (!again.repeat) return `after a new sign-in: ${JSON.stringify(again)}`;
      const second = await mount(s, s.owner);
      const own = await updateItem(second, other, { name: 'new.txt', op });
      return own.kind === 'ok' && !own.repeat && (await nameOf(s, other)) === 'new.txt'
        ? null
        : `another computer with the same key: ${JSON.stringify(own)}`;
    }
  });

  await proof('OP-FORGOTTEN', 'a key is kept for 30 days and then goes, a portion at a time', {
    old: {
      functions: {
        'private.space_folder_clean_space(uuid,integer)': swap(
          "old.created_at < now() - interval '30 days'",
          'false'
        )
      }
    },
    check: async () => {
      const s = await space();
      const computer = await mount(s, s.owner);
      const ops = Array.from({ length: 6 }, uuid);
      for (const [place, op] of ops.entries())
        await createFolder(computer, `Folder ${place}`, { op });
      const age = (some, days) =>
        db.query(
          `update private.space_folder_ops set created_at = now() - make_interval(days => $3)
            where team_id = $1 and op = any($2)`,
          [s.team, some, days]
        );
      await age(ops.slice(0, 5), 31);
      await age(ops.slice(5), 29);
      await db.query(
        `update private.space_folder_streams set cleaned_at = now() - interval '1 day' where team_id = $1`,
        [s.team]
      );
      let runs = 0;
      for (let due = true; due && runs < 20; runs += 1) {
        await db.query('select private.space_folder_clean(2)');
        due = await db.one(
          `select cleaned_at < now() - interval '20 hours' from private.space_folder_streams where team_id = $1`,
          [s.team]
        );
      }
      if ((await remembered(s)) !== 1) return `${await remembered(s)} keys are left, not 1`;
      const young = await createFolder(computer, 'Folder 5', { op: ops[5] });
      if (!young.repeat) return 'a key of 29 days is forgotten';
      return runs === 3 ? null : `five keys, two at a time, took ${runs} runs`;
    }
  });

  await proof(
    'OP-LEAVES',
    'a space nobody has as a folder, and one that is deleted, keep no keys',
    {
      old: {
        functions: Object.fromEntries(
          ['private.space_folder_retire(uuid)', 'private.space_folder_stamp(uuid)'].map(
            signature => [
              signature,
              swap('delete from private.space_folder_ops o where o.team_id = p_team;', '')
            ]
          )
        )
      },
      check: async () => {
        const [quiet, deleted] = [await space(), await space()];
        for (const s of [quiet, deleted]) {
          const computer = await mount(s, s.owner);
          await createFolder(computer, 'New');
          if ((await remembered(s)) !== 1) throw new Error('the key was not kept at all');
          if (s === quiet) await unmount(computer);
        }
        const retired = await db.one('select private.space_folder_retire($1)', [quiet.team]);
        if (retired !== 'retired') throw new Error(`the space is ${retired}`);
        await db.query('delete from public.teams where id = $1', [deleted.team]);
        const left = [await remembered(quiet), await remembered(deleted)];
        return left.some(Boolean) ? `keys left: ${left.join(' and ')}` : null;
      }
    }
  );

  // -- What is refused -------------------------------------------------------------------------

  await proof('RIGHT-UNDER-LOCK', 'a right lost while the request waited: nothing is changed', {
    old: {
      functions: {
        [BEGIN]: swap(
          'for no key update;\n    select * into entered from private.space_folder_enter(p_token_hash, p_host_hash);',
          'for no key update;'
        )
      }
    },
    check: async () => {
      const s = await space({ members: { editor: { role: 'editor' } } });
      const id = await file(s, 'a.txt');
      const computer = await mount(s, s.people.editor);
      const { word } = await atOnce(
        async client => {
          await client.query('select 1 from public.teams where id = $1 for update', [s.team]);
          await client.query(`select set_config('request.jwt.claims', $1, true)`, [
            JSON.stringify({ sub: s.owner, role: 'authenticated' })
          ]);
          await client.query('select * from public.remove_member($1, $2)', [
            s.team,
            s.people.editor
          ]);
        },
        client => updateItem(computer, id, { name: 'b.txt' }, client)
      );
      if ((await nameOf(s, id)) !== 'a.txt')
        return `who has no right renamed it, and heard "${word}"`;
      if (word !== 'RIGHT_LOST') return `the person hears ${word}`;

      // The same doors as for every other request.
      const own = await mount(s, s.owner);
      const paid = days =>
        db.query(
          'update public.space_tariffs set ends_on = current_date + $2::int where team_id = $1',
          [s.team, days]
        );
      for (const [what, expected, before, asking] of [
        ['a token nobody has', 'unknown', null, { ...own, hash: 'f'.repeat(64) }],
        ['other hardware', 'unknown', null, { ...own, host: 'f'.repeat(64) }],
        ['a space that is not paid for', 'SPACE_BLOCKED', () => paid(-10), own],
        ['a computer that left', 'UNMOUNTED', () => paid(30).then(() => unmount(own)), own]
      ]) {
        await before?.();
        const words = [
          await said(updateItem(asking, id, { name: 'b.txt' })),
          await said(createFolder(asking, 'New'))
        ];
        if (words.some(answer => answer !== expected)) return `${what}: ${words.join(', ')}`;
      }
      if ((await foldersOf(s)) || (await nameOf(s, id)) !== 'a.txt')
        return 'a refused request changed something';
      return null;
    }
  });

  await proof(
    'CROSSING',
    'A into B and B into A at once: the second is refused, there is no ring',
    {
      // Left to the trigger of the tree, which knows only one error for everything.
      old: {
        functions: {
          [UPDATE]: swap(
            'if private.space_folder_above(m.team_id, v_parent, p_id) then',
            'if false then'
          )
        }
      },
      check: async () => {
        const s = await space();
        const [a, b] = [await folder(s, 'A'), await folder(s, 'B')];
        const under = await folder(s, 'Under A', a);
        const [one, two] = [await mount(s, s.owner), await mount(s, s.owner)];
        const { word } = await atOnce(
          client => updateItem(one, a, { parent: b }, client),
          client => updateItem(two, b, { parent: a }, client)
        );
        if (word !== 'CYCLE') return `the second hears ${word}`;
        if ((await placeOf(s, a)) !== b || (await placeOf(s, b)) !== s.root)
          return 'the tree is another one';
        for (const [what, parent] of [
          ['into itself', a],
          ['into what is in it', under]
        ]) {
          const answer = await said(updateItem(one, a, { parent }));
          if (answer !== 'CYCLE') return `${what}: ${answer}`;
        }
        return mirrors(s);
      }
    }
  );

  await proof('TOO-DEEP', 'nothing gets below the 64th level, with what it brings along', {
    old: {
      functions: { [FITS]: swap('(select max(below.height) from below) <= 64', '1 <= 6400') }
    },
    check: async () => {
      const s = await space();
      const level = [s.root];
      while (level.length <= 64) level.push(await folder(s, `Level ${level.length}`, level.at(-1)));
      const [plain, pair] = [await file(s, 'a.txt'), await folder(s, 'Pair')];
      const inner = await folder(s, 'In the trash', pair);
      const computer = await mount(s, s.owner);
      await trash(s, inner);
      const steps = [
        [
          'a new folder on level 64',
          () => createFolder(computer, 'New', { parent: level[63] }),
          'ok'
        ],
        [
          'a new folder on level 65',
          () => createFolder(computer, 'New', { parent: level[64] }),
          'TOO_DEEP'
        ],
        [
          'a file to level 65',
          () => updateItem(computer, plain, { parent: level[64] }),
          'TOO_DEEP'
        ],
        ['a file to level 64', () => updateItem(computer, plain, { parent: level[63] }), 'ok'],
        // Its folder in the trash may come back.
        [
          'two levels to 64 and 65',
          () => updateItem(computer, pair, { parent: level[63] }),
          'TOO_DEEP'
        ],
        ['two levels to 63 and 64', () => updateItem(computer, pair, { parent: level[62] }), 'ok'],
        ['another name on level 64', () => updateItem(computer, level[64], { name: 'Last' }), 'ok']
      ];
      for (const [what, run, expected] of steps) {
        const word = await said(run());
        if (word !== expected) return `${what}: ${word}, not ${expected}`;
      }
      return mirrors(s);
    }
  });

  await proof('PARENT-GONE', 'nothing is put into a folder that is not there', {
    old: {
      functions: {
        [CREATE]: swap(
          'if p_parent is null or private.space_live_folder(m.team_id, p_parent) is null then',
          'if false then'
        ),
        [UPDATE]: swap(
          'if private.space_live_folder(m.team_id, v_parent) is null then',
          'if false then'
        )
      }
    },
    check: async () => {
      const [s, elsewhere] = [await space(), await space()];
      const [thrown, id] = [await folder(s, 'Thrown away'), await file(s, 'a.txt')];
      const below = await folder(s, 'Below', thrown);
      const closing = await folder(s, 'Going right now');
      const computer = await mount(s, s.owner);
      await trash(s, thrown);
      const folders = await foldersOf(s);
      for (const [what, parent] of Object.entries({
        'a folder in the trash': thrown,
        'a folder under one in the trash': below,
        'a folder nobody has': uuid(),
        'a file': await file(s, 'file.txt'),
        'a folder of another space': await folder(elsewhere, 'Folder')
      })) {
        const words = [
          await said(createFolder(computer, 'New', { parent })),
          await said(updateItem(computer, id, { parent }))
        ];
        if (words.some(word => word !== 'PARENT_GONE')) return `${what}: ${words.join(', ')}`;
      }
      const { word } = await atOnce(
        client => trash(s, closing, client),
        client => createFolder(computer, 'New', { parent: closing }, client)
      );
      if (word !== 'PARENT_GONE') return `a folder that went to the trash at this moment: ${word}`;
      if ((await foldersOf(s)) !== folders || (await placeOf(s, id)) !== s.root)
        return 'a refused request changed something';
      return mirrors(s);
    }
  });

  await proof(
    'VERSION',
    'a change made from an old picture of the file does not undo a newer one',
    {
      old: { functions: { [UPDATE]: swap('if p_base_meta_v <> e.meta_v then', 'if false then') } },
      check: async () => {
        const s = await space();
        const id = await file(s, 'a.txt');
        const f = await folder(s, 'Folder');
        const computer = await mount(s, s.owner);
        const { item: seen } = await updateItem(computer, id, { name: 'b.txt' });
        await rename(s, id, 'named by somebody else.txt');
        const answer = await updateItem(computer, id, { name: 'c.txt', base: seen.metaV });
        if ((await nameOf(s, id)) !== 'named by somebody else.txt') return 'the newer name is lost';
        if (
          answer.reason !== 'VERSION_CHANGED' ||
          answer.item?.title !== 'named by somebody else.txt'
        )
          return `the answer: ${JSON.stringify(answer)}`;
        // What is already so needs no version: nothing would be undone.
        const done = await said(
          updateItem(computer, id, { name: answer.item.name, base: seen.metaV })
        );
        if (done !== 'ok') return `a wish that has come true: ${done}`;
        const now = await updateItem(computer, id, { parent: f, base: answer.item.metaV });
        if (now.kind !== 'ok' || now.item.parentId !== f)
          return `with the new version: ${JSON.stringify(now)}`;
        const without = await said(updateItem(computer, id, { name: 'd.txt' }));
        return without === 'ok' ? null : `without a version: ${without}`;
      }
    }
  );

  await proof(
    'IN-TRASH',
    'a row in the trash keeps its name and place; one that is gone is a refusal',
    {
      old: { functions: { [UPDATE]: swap("if item.lifecycle <> 'active' then", 'if false then') } },
      check: async () => {
        const [s, elsewhere] = [await space(), await space()];
        const [alone, f, target] = [
          await file(s, 'a.txt'),
          await folder(s, 'F'),
          await folder(s, 'T')
        ];
        const inside = await file(s, 'b.txt', f);
        const computer = await mount(s, s.owner);
        await trash(s, alone);
        await trash(s, f);
        const seq = await seqOf(s);
        for (const [what, id] of Object.entries({
          'a file': alone,
          'a file in a folder': inside,
          'a folder': f
        })) {
          const before = await inSoty(s, id);
          const answer = await updateItem(computer, id, { name: 'new', parent: target });
          if (!isDeepStrictEqual(await inSoty(s, id), before))
            return `${what} in the trash was changed`;
          if (answer.kind !== 'ok' || answer.item?.id !== id || answer.items.length)
            return `${what} in the trash: ${JSON.stringify(answer)}`;
        }
        if ((await seqOf(s)) !== seq) return 'a number was given for nothing';
        for (const [what, id] of Object.entries({
          'a row nobody has': uuid(),
          'the root': s.root,
          'a file of another space': await file(elsewhere, 'a.txt')
        })) {
          const word = await said(updateItem(computer, id, { name: 'new' }));
          if (word !== 'GONE') return `${what}: ${word}`;
        }
        return null;
      }
    }
  );

  // -- What a name means -----------------------------------------------------------------------

  await proof(
    'NAMES',
    'a name that Soty or a disk cannot have is refused, a long one is made shorter',
    {
      old: {
        functions: {
          [UPDATE]: swap(
            'v_name := private.space_folder_new_name(p_name);',
            'v_name := normalize(p_name, NFC);'
          )
        }
      },
      check: async () => {
        const s = await space();
        const id = await file(s, 'a.txt');
        const computer = await mount(s, s.owner);
        const long = ' '.repeat(300);
        for (const bad of [
          '',
          '  ',
          '.',
          '..',
          ' .. ',
          'a/b',
          'a\tb',
          'a\nb',
          '.DS_Store',
          'Thumbs.db',
          // Bad only after it is made shorter.
          `.${long}x`,
          `..${long}x`,
          `.DS_Store${long}x`
        ]) {
          const words = [
            await said(updateItem(computer, id, { name: bad })),
            await said(createFolder(computer, bad))
          ];
          if (words.some(word => word !== 'BAD_NAME'))
            return `${JSON.stringify(bad.slice(0, 12))}: ${words.join(', ')}`;
        }
        if ((await nameOf(s, id)) !== 'a.txt' || (await foldersOf(s)))
          return 'a refused name was taken';
        for (const [given, expected] of [
          [' b.txt ', 'b.txt'],
          ['Відео й ї.mp4'.normalize('NFD'), 'Відео й ї.mp4'.normalize('NFC')],
          ['x'.repeat(255), 'x'.repeat(255)],
          [`${'x'.repeat(300)}.mp4`, `${'x'.repeat(251)}.mp4`],
          [`${'ї'.repeat(200)}.mp4`, `${'ї'.repeat(125)}.mp4`],
          ['👩‍👩‍👧 Ünï 日本.txt', '👩‍👩‍👧 Ünï 日本.txt']
        ]) {
          const { item } = await updateItem(computer, id, { name: given });
          if (
            item?.title !== expected ||
            item.name !== expected ||
            (await nameOf(s, id)) !== expected
          )
            return `"${given.slice(0, 20)}" became "${item?.title?.slice(0, 20)}", ${item?.title?.length} letters`;
          const made = await createFolder(computer, `F${given.trimStart()}`);
          if (made.kind !== 'ok' || Buffer.byteLength(made.item.title) > 255)
            return `a folder "${given.slice(0, 20)}": ${JSON.stringify(made).slice(0, 200)}`;
        }
        return mirrors(s);
      }
    }
  );

  await proof(
    'SHOWN-NAME',
    'the name shown in the folder never becomes the name in Soty by itself',
    {
      old: { functions: { [UPDATE]: swap('if v_name = e.alias then', 'if false then') } },
      check: async () => {
        const s = await space();
        const [, second, f] = [
          await file(s, 'a.txt'),
          await file(s, 'a.txt'),
          await folder(s, 'F')
        ];
        const computer = await mount(s, s.owner);
        const seq = await seqOf(s);
        for (const name of ['a 2.txt', 'a.txt']) {
          const { item, items } = await updateItem(computer, second, { name });
          if ((await nameOf(s, second)) !== 'a.txt')
            return `to ask for "${name}" renamed it in Soty`;
          if (item.name !== 'a 2.txt' || items.length)
            return `to ask for "${name}": ${JSON.stringify(item)}`;
        }
        if ((await seqOf(s)) !== seq) return 'a number was given for nothing';
        // Where the plain name is free, the move brings it back.
        const moved = await updateItem(computer, second, { name: 'a 2.txt', parent: f });
        if (moved.item.name !== 'a.txt' || moved.item.title !== 'a.txt')
          return `in another folder: ${JSON.stringify(moved.item)}`;
        // Only another case is another name.
        const { item } = await updateItem(computer, second, { name: 'A.txt' });
        return item.name === 'A.txt' && (await nameOf(s, second)) === 'A.txt'
          ? null
          : `another case: ${JSON.stringify(item)}`;
      }
    }
  );

  await proof('PLAIN-AGAIN', '`a 2.txt` can be named `a.txt` when the first one is gone', {
    old: {
      functions: { [UPDATE]: swap('v_plain := not exists (', 'v_plain := false and not exists (') }
    },
    check: async () => {
      const s = await space();
      const id = await file(s, 'a.txt');
      const computer = await mount(s, s.owner);
      // What a transaction that rolled back can leave: a neighbour that nobody gave its name back.
      await db.query(
        `update private.space_folder_entries set alias = 'a 2.txt', alias_key = 'a 2.txt'
          where team_id = $1 and material_id = $2`,
        [s.team, id]
      );
      const reader = await new Reader(s).start();
      const revision = () =>
        db.one('select content_revision from public.teams where id = $1', [s.team]);
      const before = await revision();
      const answer = await updateItem(computer, id, { name: 'a.txt' });
      if (answer.item.name !== 'a.txt') return `it is still shown as "${answer.item.name}"`;
      if (answer.items.length !== 1 || !answer.complete)
        return `the answer: ${JSON.stringify(answer)}`;
      if ((await revision()) !== before) return 'the web is told of a change that is not there';
      await reader.read();
      return reader.items.get(id).name === 'a.txt'
        ? null
        : 'the other computers still show the old one';
    }
  });

  await expectation(
    'NAMES-CROSS',
    'two files change names, by a third name and through each other',
    async () => {
      const s = await space();
      const [a, b] = [await file(s, 'a.txt'), await file(s, 'b.txt')];
      const computer = await mount(s, s.owner);
      const shown = async () => {
        const rows = await db.rows(
          'select material_id as id, name, alias from private.space_folder_entries where team_id = $1',
          [s.team]
        );
        return Object.fromEntries(
          rows.map(row => [row.id === a ? 'a' : 'b', `${row.name} as ${row.alias}`])
        );
      };
      for (const [id, name] of [
        [a, 'third.txt'],
        [b, 'a.txt'],
        [a, 'b.txt']
      ])
        await updateItem(computer, id, { name });
      const changed = await shown();
      if (!isDeepStrictEqual(changed, { a: 'b.txt as b.txt', b: 'a.txt as a.txt' }))
        return JSON.stringify(changed);
      // Now without the third name: for a moment both are `a.txt`.
      const first = await updateItem(computer, a, { name: 'a.txt' });
      if (first.item.name !== 'a 2.txt') return `the second a.txt is shown as "${first.item.name}"`;
      const second = await updateItem(computer, b, { name: 'b.txt' });
      if (second.items.length !== 2 || !second.complete)
        return `the neighbour that got its name is not in the answer: ${JSON.stringify(second.items)}`;
      const back = await shown();
      return isDeepStrictEqual(back, { a: 'a.txt as a.txt', b: 'b.txt as b.txt' })
        ? null
        : JSON.stringify(back);
    }
  );

  await proof('EXISTING', 'two computers that make the same folder get one', {
    old: {
      functions: {
        [CREATE]: swap(
          'if found then\n    return private.space_folder_answer(m.team_id, v_id, null, null)',
          'if false then\n    return private.space_folder_answer(m.team_id, v_id, null, null)'
        )
      }
    },
    check: async () => {
      const s = await space();
      await file(s, 'Readme');
      const [one, two] = [await mount(s, s.owner), await mount(s, s.owner)];
      const { before, word } = await atOnce(
        client => createFolder(one, 'Docs', {}, client),
        client => createFolder(two, 'Docs', {}, client)
      );
      if (word !== 'ok' || (await foldersOf(s)) !== 1)
        return `${word}, and ${await foldersOf(s)} folders`;
      const seq = await seqOf(s);
      const again = await createFolder(two, 'docs');
      if (!again.existing || again.item.id !== before.item.id || again.item.name !== 'Docs')
        return `the same name in another case: ${JSON.stringify(again)}`;
      if ((await seqOf(s)) !== seq || again.items.length)
        return 'the folder that is there was changed';
      // A file is no folder, and a folder in the trash is not there.
      const beside = await createFolder(one, 'Readme');
      if (beside.existing || beside.item.name !== 'Readme 2')
        return `beside a file: ${JSON.stringify(beside)}`;
      const found = await createFolder(two, 'Readme');
      if (found.item.id !== beside.item.id)
        return 'the folder shown under another name was not found';
      await trash(s, before.item.id);
      const anew = await createFolder(two, 'Docs');
      return !anew.existing && anew.item.id !== before.item.id
        ? null
        : 'a folder in the trash was given';
    }
  });

  // -- A video and what belongs to it ----------------------------------------------------------

  await expectation(
    'WEB-NAMES',
    'the names of what belongs to a video are made as in the web',
    async () => {
      const web = await webNames();
      const videos = [
        'clip.mp4',
        'clip',
        '.mp4',
        'a.b.c.mov',
        'Відео 1.mp4',
        'x.',
        'clip clip.mp4',
        '$1.mp4',
        '(a+b).mp4',
        '👩‍👩‍👧.mp4'
      ];
      const catalogs = [
        'clip',
        'Space — clip +3',
        'clip clip',
        'Clip',
        'a.b.c_v2_catalog',
        'Відео 1 / x',
        'Other',
        '.mp4 x.mp4',
        '$1 $& (a+b)',
        '👩‍👩‍👧 +1'
      ];
      const wrong = [];
      for (const before of videos) {
        const mine = await db.one('select private.space_folder_transcript_name($1)', [before]);
        if (mine !== web.transcriptNameFor(before)) wrong.push(`transcript of ${before}: ${mine}`);
        for (const after of videos)
          for (const name of catalogs) {
            const renamed = await db.one('select private.space_folder_catalog_name($1, $2, $3)', [
              name,
              before,
              after
            ]);
            const expected = web.renamedCatalogName(name, before, after) ?? name;
            if (renamed !== expected)
              wrong.push(`${name}, ${before} -> ${after}: "${renamed}", not "${expected}"`);
          }
      }
      return wrong.length ? `${wrong.length} differ: ${wrong.slice(0, 3).join(' | ')}` : null;
    }
  );

  await proof(
    'COMPANIONS',
    'a video takes its transcript and its catalogs along, and names them anew',
    {
      old: {
        functions: { [UPDATE]: swap("where item.category = 'video' and", 'where false and') }
      },
      check: async () => {
        const s = await space();
        const [f, clip] = [await folder(s, 'F'), await video(s, 'clip.mp4')];
        // A video has one live transcript; the one before it is in the trash and stays where it was.
        const older = await transcript(s, 'older.txt', clip);
        await trash(s, older);
        const text = await transcript(s, 'clip.txt', clip);
        const [named, other] = [
          await catalog(s, 'Space — clip +3', clip),
          await catalog(s, 'Own name', clip)
        ];
        const thrown = await catalog(s, 'clip in the trash', clip);
        await trash(s, thrown);
        const computer = await mount(s, s.owner);
        const reader = await new Reader(s).start();
        /** One request, and where everything is after it: name and place in Soty. */
        const after = async (change, count, expected) => {
          const answer = await updateItem(computer, clip, change);
          if (answer.kind !== 'ok') return JSON.stringify(answer);
          const wrong = [];
          for (const [id, [name, parent]] of expected) {
            const is = await inSoty(s, id);
            if (is.name !== name || is.parent !== parent)
              wrong.push(
                `"${is.name}" ${is.parent === parent ? '' : 'in another folder, '}should be "${name}"`
              );
          }
          if (wrong.length) return wrong.join('; ');
          if (answer.items.length !== count || !answer.complete)
            return `${answer.items.length} rows in the answer, not ${count}`;
          reader.apply(answer);
          return difference(await shownInSoty(s), shownInFolder(s.root, reader.items));
        };
        return (
          (await after({ parent: f }, 4, [
            [clip, ['clip.mp4', f]],
            [text, ['clip.txt', f]],
            [named, ['Space — clip +3', f]],
            [other, ['Own name', f]],
            [older, ['older.txt', s.root]],
            [thrown, ['clip in the trash', s.root]]
          ])) ??
          (await after({ name: 'film.v2.mov' }, 3, [
            [clip, ['film.v2.mov', f]],
            [text, ['film.v2.txt', f]],
            [named, ['Space — film.v2 +3', f]],
            [other, ['Own name', f]],
            [older, ['older.txt', s.root]],
            [thrown, ['clip in the trash', s.root]]
          ])) ??
          (await after({ name: 'last.mp4', parent: s.root }, 4, [
            [clip, ['last.mp4', s.root]],
            [text, ['last.txt', s.root]],
            [named, ['Space — last +3', s.root]],
            [other, ['Own name', s.root]]
          ])) ??
          mirrors(s)
        );
      }
    }
  );

  await expectation(
    'COMPANIONS-TRASH',
    'a video leaves the folder with what belongs to it, and everything comes back',
    async () => {
      const s = await space();
      const f = await folder(s, 'F');
      const clip = await video(s, 'clip.mp4', f);
      const text = await transcript(s, 'clip.txt', clip, f);
      const id = await catalog(s, 'clip catalog', clip);
      await open(s);
      const reader = await new Reader(s).start();
      const states = async () => {
        const rows = await Promise.all([clip, text, id].map(one => inSoty(s, one)));
        return rows.map(row => row.lifecycle).join(', ');
      };
      for (const [what, run, expected] of [
        ['the video to the trash', () => trash(s, clip), 'trashed, trashed, trashed'],
        ['the video back', () => restore(s, clip), 'active, active, active'],
        ['its folder to the trash', () => trash(s, f), 'trashed, trashed, trashed'],
        ['the folder back', () => restore(s, f), 'active, active, active'],
        ['the video to the trash again', () => trash(s, clip), 'trashed, trashed, trashed'],
        // A catalog that comes back brings its video.
        ['the catalog back', () => restore(s, id), 'active, active, active']
      ]) {
        await run();
        if ((await states()) !== expected) return `${what}: ${await states()}`;
        const problem = await mirrors(s, reader);
        if (problem) return `${what}: ${problem}`;
      }
      return null;
    }
  );

  await proof(
    'CATALOG-STAYS',
    'a catalog moved alone stays with its video; with the video it goes',
    {
      old: {
        functions: { [UPDATE]: swap("if e.kind = 'catalog' and exists (", 'if false and exists (') }
      },
      check: async () => {
        const s = await space();
        const [f, clip] = [await folder(s, 'F'), await video(s, 'clip.mp4')];
        const id = await catalog(s, 'clip catalog', clip);
        const computer = await mount(s, s.owner);
        const seq = await seqOf(s);
        const alone = await updateItem(computer, id, { parent: f });
        if ((await placeOf(s, id)) !== s.root) return 'it left its video';
        if (alone.kind !== 'ok' || alone.item.parentId !== s.root || (await seqOf(s)) !== seq)
          return `moved alone: ${JSON.stringify(alone)}`;
        // Both were dragged: two requests, in either order. The second one knows an old version of the row.
        for (const [first, second, target] of [
          [clip, id, f],
          [id, clip, s.root]
        ]) {
          const base = Number(
            await db.one('select meta_v from private.space_folder_entries where material_id = $1', [
              second
            ])
          );
          const words = [
            await said(updateItem(computer, first, { parent: target })),
            await said(updateItem(computer, second, { parent: target, base }))
          ];
          if (words.some(word => word !== 'ok')) return `dragged together: ${words.join(', ')}`;
          if ((await placeOf(s, id)) !== target || (await placeOf(s, clip)) !== target)
            return 'dragged together, they are apart';
        }
        const own = await updateItem(computer, id, { name: 'My name' });
        if (own.item?.title !== 'My name') return `a name of its own: ${JSON.stringify(own)}`;
        // Without its video it is a row like any other. Today a video takes its catalogs to the trash;
        // before 20270221110000 it did not, and such rows are still there.
        await db.query(
          `update public.team_materials set lifecycle = 'trashed', trashed_at = now() where id = $1`,
          [clip]
        );
        const free = await updateItem(computer, id, { parent: f });
        return free.item?.parentId === f ? null : `without its video: ${JSON.stringify(free)}`;
      }
    }
  );

  // -- Everybody else --------------------------------------------------------------------------

  await proof('WHOSE', 'a change of a computer carries its number, and only that change', {
    old: {
      functions: {
        [BEGIN]: swap(
          `perform pg_catalog.set_config('soty.space_folder_by', mount.device, true);`,
          ''
        )
      }
    },
    check: async () => {
      const s = await space();
      const id = await file(s, 'a.txt');
      const [one, two] = [await mount(s, s.owner), await mount(s, s.owner)];
      const last = async () => (await messagesIn(await channelOf(s))).at(-1).payload;
      const theirs = Number((await updateItem(two, id, { name: 'b.txt' })).seq);
      const mine = Number((await updateItem(one, id, { name: 'c.txt' })).seq);
      const signal = await last();
      if (signal.by !== one.device || Number(signal.seq) !== mine)
        return `the signal is by ${signal.by}`;
      const seen = [await seqOfOthers(s, id, one.device), await seqOfOthers(s, id, two.device)];
      if (!isDeepStrictEqual(seen, [theirs, mine]))
        return `changes of others: ${seen}, not ${[theirs, mine]}`;
      const made = await createFolder(one, 'New');
      if ((await last()).by !== one.device) return `a new folder is by ${(await last()).by}`;
      // The connection goes on to somebody else.
      await move(s, id, made.item.id);
      return (await last()).by === null ? null : `a change of the web is by ${(await last()).by}`;
    }
  });

  await proof('OWN-ANSWER', 'the answer to an own change hides no change of somebody else', {
    old: { client: 'the cursor goes to `seq` of every answer' },
    check: async ({ rule }) => {
      const s = await space();
      const [mine, theirs] = [await file(s, 'mine.txt'), await file(s, 'theirs.txt')];
      await open(s);
      const computer = await mount(s, s.owner);
      const reader = await new Reader(s).start();
      const take = answer => {
        if (rule || (answer.complete && reader.cursor >= Number(answer.prev))) reader.apply(answer);
      };
      // Nobody between: the answer alone is enough.
      const first = await updateItem(computer, mine, { name: 'mine 1.txt' });
      take(first);
      if (reader.cursor !== Number(first.seq)) return 'the answer was not enough';
      const problem = difference(await shownInSoty(s), shownInFolder(s.root, reader.items));
      if (problem) return problem;
      // Somebody between, and then a repeat that comes too late.
      await rename(s, theirs, 'theirs 1.txt');
      const change = { name: 'mine 2.txt', op: uuid() };
      take(await updateItem(computer, mine, change));
      const between = await mirrors(s, reader);
      if (between) return between;
      await rename(s, mine, 'renamed by them.txt');
      await rename(s, theirs, 'theirs 2.txt');
      take(await updateItem(computer, mine, change));
      return mirrors(s, reader);
    }
  });
}
