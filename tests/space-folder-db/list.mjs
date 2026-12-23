// `/snapshot`: the first list is read in pages while others change the space, so its pages together are no
// picture of one moment. With the changes after its cursor they must be exactly the space.
import {
  as,
  changes,
  channelOf,
  connect,
  db,
  difference,
  expectation,
  file,
  folder,
  listPage,
  mirrors,
  mount,
  mountOnly,
  move,
  newToken,
  proof,
  purge,
  rareCheck,
  Reader,
  readList,
  rename,
  renew,
  replace,
  restore,
  seqOf,
  shownInFolder,
  shownInSoty,
  space,
  swap,
  trash,
  waitsForLock,
  web
} from './lib.mjs';

const LIST = 'private.space_folder_list(uuid,uuid,bigint,integer)';
const PURGE = 'private.space_folder_purge(uuid,timestamptz,integer)';

/** A list of this computer, then the changes after it: the mirror it ends with. */
async function listAndFollow(s, computer, { limit, between } = {}) {
  const list = await readList(page => listPage(computer, { ...page, limit }), { between });
  if (list.refused) throw new Error(`The list was refused: ${JSON.stringify(list.refused)}`);
  const reader = new Reader(s);
  Object.assign(reader, { items: list.items, cursor: list.cursor, epoch: list.epoch });
  return { list, reader };
}

export async function listProofs() {
  await proof(
    'LIST',
    'a list read while the space changes, and the changes after it, are the space',
    {
      // Every page brings the number of its own moment, and the changes are read after the last one.
      old: { functions: { [LIST]: swap('coalesce(p_cursor, stream.seq)', 'stream.seq') } },
      check: async () => {
        const s = await space();
        const [one, two] = [await folder(s, 'One'), await folder(s, 'Two')];
        const files = [];
        for (let index = 0; index < 24; index += 1)
          files.push(await file(s, `${index}.txt`, [s.root, one, two][index % 3]));
        await trash(s, files[0]);
        const computer = await mount(s, s.owner);
        // By the key the pages go in, so that every step touches a row before the reader and one behind it.
        const sorted = [...files].filter(id => id !== files[0]).sort();
        const take = place => sorted.splice(place, 1)[0];
        const steps = [
          async () => {
            await rename(s, take(0), 'renamed behind.txt');
            await rename(s, take(-1), 'renamed ahead.txt');
          },
          async () => {
            await trash(s, take(0));
            await trash(s, take(-1));
          },
          async () => {
            for (const id of [take(0), take(-1)]) {
              await trash(s, id);
              await purge(s, id);
            }
          },
          async () => {
            await move(s, take(0), two);
            await replace(s, take(0));
            await restore(s, files[0]);
          },
          async () => {
            for (let index = 0; index < 6; index += 1) await file(s, `new ${index}.txt`, one);
            await web(s, { action: 'trash', materialIds: [two] });
          }
        ];
        const { list, reader } = await listAndFollow(s, computer, {
          limit: 4,
          between: () => steps.shift()?.()
        });
        if (steps.length) throw new Error(`The list ended before ${steps.length} of the changes`);
        if (list.pages.length < 6) throw new Error(`Only ${list.pages.length} pages`);
        // Not `expired`: a mirror that was built anew would hide what the list has missed.
        const read = await reader.read();
        if (read !== 'ok') return `the changes after the list: ${read}`;
        return mirrors(s, reader);
      }
    }
  );

  await proof('LIST-MOMENT', 'the cursor and the first page come from one moment', {
    // The same page in two statements of plpgsql, with the pause that makes the gap visible.
    old: {
      functions: {
        [LIST]: () =>
          `create or replace function private.space_folder_list(p_team uuid, p_after uuid, p_cursor bigint, p_limit integer default 1000)
             returns jsonb language plpgsql volatile security definer set search_path = '' as $$
           declare s private.space_folder_streams%rowtype; v_items jsonb;
           begin
             select coalesce(jsonb_agg(private.space_folder_item(e) order by e.material_id), '[]') into v_items
               from private.space_folder_entries e where e.team_id = p_team and e.state <> 'gone';
             perform pg_catalog.pg_advisory_xact_lock(4242);
             select * into s from private.space_folder_streams x where x.team_id = p_team;
             return jsonb_build_object('kind', 'ok', 'epoch', s.epoch, 'cursor', coalesce(p_cursor, s.seq), 'after', null, 'items', v_items);
           end $$`
      }
    },
    check: async ({ old }) => {
      const s = await space();
      const id = await file(s, 'before.txt');
      const computer = await mount(s, s.owner);
      const slow = await connect();
      try {
        await db.query('select pg_advisory_lock(4242)');
        const reading = readList(page => listPage(computer, page, slow));
        if (old) await waitsForLock(slow);
        else await reading;
        await rename(s, id, 'after.txt');
        await db.query('select pg_advisory_unlock(4242)');
        const list = await reading;
        const reader = Object.assign(new Reader(s), list);
        return mirrors(s, reader);
      } finally {
        await db.query('select pg_advisory_unlock_all()');
        await slow.close();
      }
    }
  });

  await proof(
    'LIST-CLEANED',
    'a file erased and its tombstone cleaned between two pages: the list starts again, no ghost',
    {
      old: {
        functions: {
          [PURGE]: swap('set min_seq = greatest(s.min_seq, v_seq)', 'set min_seq = s.min_seq')
        }
      },
      check: async () => {
        const s = await space();
        for (let index = 0; index < 6; index += 1) await file(s, `${index}.txt`);
        const computer = await mount(s, s.owner);
        let erased = false;
        let asked = 0;
        const list = await readList(
          page => {
            asked += 1;
            return listPage(computer, { ...page, limit: 2 });
          },
          {
            between: async () => {
              if (erased) return;
              erased = true;
              const [first] = (await listPage(computer, { limit: 1 })).items;
              await trash(s, first.id);
              await purge(s, first.id);
              await db.query(`select private.space_folder_purge($1, now() + interval '1 second')`, [
                s.team
              ]);
            }
          }
        );
        const problem = await mirrors(s, Object.assign(new Reader(s), list));
        if (problem) return problem;
        return asked > list.pages.length
          ? null
          : 'the list went on from a cursor that leads nowhere';
      }
    }
  );

  await expectation(
    'LIST-PAGES',
    'every row once, the trash included, tombstones not; a page has no more than was asked',
    async () => {
      const s = await space();
      const inside = await folder(s, 'Folder');
      const files = [];
      for (let index = 0; index < 11; index += 1) files.push(await file(s, `${index}.txt`, inside));
      await trash(s, files[1]);
      await trash(s, files[2]);
      await purge(s, files[2]);
      const computer = await mount(s, s.owner);
      const seen = [];
      const { list } = await listAndFollow(s, computer, { limit: 4 });
      let after = null;
      do {
        const page = await listPage(computer, { after, cursor: list.cursor, limit: 4 });
        if (page.items.length > 4) return `a page of ${page.items.length}`;
        if (page.epoch !== computer.epoch || Number(page.cursor) !== (await seqOf(s)))
          return `a page of ${page.epoch} with the cursor ${page.cursor}`;
        seen.push(...page.items);
        after = page.after;
      } while (after);
      const ids = seen.map(item => item.id);
      const expected = [inside, ...files.filter(id => id !== files[2])];
      if (new Set(ids).size !== ids.length) return 'a row came twice';
      if ([...ids].sort().join() !== expected.sort().join()) return `${ids.length} rows came`;
      const trashed = seen.find(item => item.id === files[1]);
      if (trashed.state !== 'trashed') return `the file in the trash came as ${trashed.state}`;
      const problem = difference(await shownInSoty(s), shownInFolder(s.root, list.items));
      if (problem) return problem;

      // A space with nothing in it, and a cursor from nowhere.
      const empty = await space();
      const alone = await listPage(await mount(empty, empty.owner));
      if (alone.kind !== 'ok' || alone.items.length || alone.after !== null)
        return `an empty space: ${JSON.stringify(alone)}`;
      const ahead = await listPage(computer, { cursor: (await seqOf(s)) + 1 });
      return ahead.kind === 'expired' && ahead.epoch === computer.epoch
        ? null
        : `a cursor newer than the space: ${ahead.kind}`;
    }
  );

  await proof('MAY-DELETE', 'who may edit is told apart from who may also delete', {
    // Editing is enough for the folder, so it could pass for enough to delete.
    old: {
      functions: {
        'private.space_folder_role(private.space_folder_mounts)': swap(
          `private.space_folder_permits(m.team_id, m.user_id, array['delete'])`,
          'true'
        )
      }
    },
    check: async () => {
      const s = await space({
        members: {
          admin: { role: 'admin' },
          careful: { role: 'admin', overrides: { delete: false } },
          editor: { role: 'editor' },
          trusted: { role: 'editor', overrides: { delete: true } }
        }
      });
      await file(s, 'a.txt');
      for (const [key, id] of Object.entries(s.people)) {
        const computer = await mount(s, id);
        const [{ allowed }] = await as(id, `select private.can($1, 'delete', $2) as allowed`, [
          s.team,
          id
        ]);
        for (const [request, answer] of [
          ['the list', await listPage(computer)],
          ['the changes', await changes(computer)]
        ]) {
          if (answer.role !== 'editor') return `${key}, ${request}: the role is ${answer.role}`;
          if (answer.mayDelete !== allowed)
            return `${key}, ${request}: mayDelete is ${answer.mayDelete}, in Soty it is ${allowed}`;
        }
      }
      return null;
    }
  });

  await proof('NAME-ONCE', 'only the changes give the name of the channel, to who has the token', {
    // As it was before the list: the answer to the page had the name in it.
    old: {
      functions: {
        'public.service_space_folder_mount(uuid,uuid,text,text,text)': swap(
          `'epoch', s.epoch, 'seq', s.seq,`,
          `'epoch', s.epoch, 'seq', s.seq, 'channel', s.channel,`
        )
      }
    },
    check: async () => {
      const s = await space();
      await file(s, 'a.txt');
      const computer = await mountOnly(s, s.owner);
      const name = await channelOf(s);
      const answers = {
        mount: computer,
        snapshot: await listPage(computer),
        check: await rareCheck(computer, { seq: 0 }),
        renew: await renew(computer, { hash: computer.hash }),
        refused: await listPage(computer, { host: newToken().hash })
      };
      for (const [request, answer] of Object.entries(answers))
        if (JSON.stringify(answer).includes(name))
          return `${request} gives the name of the channel`;
      const told = await changes(computer);
      if (told.channel !== name) return 'the changes do not give the name';
      return answers.snapshot.channelHash === told.channelHash &&
        answers.renew.channelHash === told.channelHash
        ? null
        : 'the list, the renewal and the changes speak of different channels';
    }
  });
}
