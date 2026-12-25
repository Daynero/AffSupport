// B1, B2, the root that is a file, names, and the edges of a cursor. One connection is enough here.
import {
  channelOf,
  connect,
  db,
  expectation,
  file,
  folder,
  messagesIn,
  mirrors,
  mount,
  move,
  open,
  proof,
  purge,
  Reader,
  rename,
  replace,
  restore,
  seqOf,
  space,
  swap,
  trash
} from './lib.mjs';

const TRACK = 'private.space_folder_track()';
const OWN_STATE = 'private.space_folder_own_state(uuid,uuid,text,uuid)';
const RESTATE = 'private.space_folder_restate(uuid,uuid,uuid)';

const ABOVE = 'when private.space_folder_above(p_team, p_parent, p_root)';
const noRestate = swap(
  `if not exists (
    select 1 from public.team_materials m`,
  `if true or not exists (
    select 1 from public.team_materials m`
);

export async function journalProofs() {
  await proof(
    'B1',
    'under a trashed folder one file is erased and another gets new content; the folder comes back',
    {
      // The review's model: whatever carries folder_trash_root is skipped.
      old: {
        functions: {
          [TRACK]: swap(
            'if not private.space_folder_watched(v_team) then return null; end if;',
            `if not private.space_folder_watched(v_team) then return null; end if;
           if tg_op = 'DELETE' then
             if old.folder_trash_root is not null then return null; end if;
           elsif new.folder_trash_root is not null then return null; end if;`
          )
        }
      },
      check: async () => {
        const s = await space();
        const f = await folder(s, 'Campaign');
        const [erased, changed, renamed] = [
          await file(s, 'a.txt', f),
          await file(s, 'b.txt', f),
          await file(s, 'c.txt', f)
        ];
        await open(s);
        const reader = await new Reader(s).start();
        const before = await seqOf(s);
        await trash(s, f);
        if ((await seqOf(s)) !== before + 1)
          return `a folder in the trash took ${(await seqOf(s)) - before} numbers, not 1`;
        const hidden = await mirrors(s, reader);
        if (hidden) return `in the trash: ${hidden}`;
        await purge(s, erased);
        await replace(s, changed);
        await db.query('update public.team_materials set name = $2 where id = $1', [
          renamed,
          'c2.txt'
        ]);
        await restore(s, f);
        return mirrors(s, reader);
      }
    }
  );

  const subfolder = async after => {
    const s = await space();
    const f = await folder(s, 'Campaign');
    const x = await folder(s, 'Drafts', f);
    const deep = await folder(s, 'Old', x);
    const files = [await file(s, 'one.txt', x), await file(s, 'two.txt', deep)];
    await open(s);
    const reader = await new Reader(s).start();
    await trash(s, f);
    await restore(s, x);
    const alone = await mirrors(s, reader);
    if (alone) return `after the subfolder came back: ${alone}`;
    if (after) {
      const later = await after(s, files, reader);
      if (later) return later;
    }
    await restore(s, f);
    const both = await mirrors(s, reader);
    return both && `after the folder came back too: ${both}`;
  };

  await proof('B2', 'a subfolder is restored out of a trashed folder, then the folder itself', {
    old: {
      functions: { [RESTATE]: noRestate, [OWN_STATE]: swap(ABOVE, 'when p_root is not null') }
    },
    check: () => subfolder()
  });

  await proof(
    'B2b',
    'the same, and what stayed in the trash is changed before the folder comes back',
    {
      // The rule as DESIGN section 3 words it: under a root that is a folder the state is `active`. The one
      // statement that marks the children is there, and the next change of a child undoes it.
      old: {
        functions: {
          [OWN_STATE]: swap(
            ABOVE,
            `when exists (select 1 from public.team_materials r where r.id = p_root and r.kind = 'folder')`
          )
        }
      },
      check: () =>
        subfolder(async (s, files, reader) => {
          await replace(s, files[0]);
          const problem = await mirrors(s, reader);
          return problem && `after a change of a trashed file: ${problem}`;
        })
    }
  );

  await proof(
    'ROOT-FILE',
    'a row trashed with folder_trash_root = a file leaves the folder and comes back',
    {
      old: { functions: { [OWN_STATE]: swap(ABOVE, 'when p_root is not null') } },
      check: async () => {
        const s = await space();
        const [video, follower] = [await file(s, 'clip.mp4'), await file(s, 'catalog.csv')];
        await open(s);
        const reader = await new Reader(s).start();
        await db.query(
          `update public.team_materials set lifecycle = 'trashed', trashed_at = now(), folder_trash_root = $2 where id = $1`,
          [follower, video]
        );
        const gone = await mirrors(s, reader);
        if (gone) return `in the trash: ${gone}`;
        await db.query(
          `update public.team_materials set lifecycle = 'active', trashed_at = null, folder_trash_root = null where id = $1`,
          [follower]
        );
        return mirrors(s, reader);
      }
    }
  );

  const aliases = async (s, ...ids) => {
    const rows = await db.rows(
      'select material_id as id, alias from private.space_folder_entries where team_id = $1 and material_id = any($2)',
      [s.team, ids]
    );
    return ids.map(id => rows.find(row => row.id === id)?.alias);
  };

  await proof('NAMES-TAKEN', 'restore, move and rename onto a taken name go through in the web', {
    // The review's S3: the row trigger itself gives the key, so the unique index refuses the web.
    old: {
      functions: {
        [TRACK]: swap(
          'alias_key = case when v_moved then null else x.alias_key end',
          `alias_key = case when v_state = 'active' then private.space_folder_key(new.name) end`
        )
      }
    },
    check: async () => {
      const s = await space();
      const f = await folder(s, 'Folder');
      const first = await file(s, 'a.txt');
      await open(s);
      const reader = await new Reader(s).start();
      try {
        await trash(s, first);
        const second = await file(s, 'A.txt');
        await restore(s, first);
        const third = await file(s, 'a.txt', f);
        await move(s, third, s.root);
        const fourth = await file(s, 'other.txt');
        await rename(s, fourth, 'a.txt');
        const names = await aliases(s, first, second, third, fourth);
        const expected = ['a 2.txt', 'A.txt', 'a 3.txt', 'a 4.txt'];
        if (JSON.stringify(names) !== JSON.stringify(expected))
          return `the folder shows ${names.join(', ')}`;
      } catch (error) {
        if (error.code === '23505') return `the web got 23505 ${error.constraint}`;
        throw error;
      }
      return mirrors(s, reader);
    }
  });

  await proof('NAMES-FREED', 'the plain name goes to the oldest neighbour when it is free', {
    old: {
      functions: {
        'private.space_folder_number(uuid,bigint,text)': swap(
          'where e.team_id = p_team and e.seq is null and e.freed_key is not null',
          'where false and e.team_id = p_team and e.seq is null and e.freed_key is not null'
        )
      }
    },
    check: async () => {
      const s = await space();
      const [first, second, third] = [
        await file(s, 'a.txt'),
        await file(s, 'a.txt'),
        await file(s, 'a.txt')
      ];
      await open(s);
      const reader = await new Reader(s).start();
      const start = await aliases(s, first, second, third);
      if (start.join() !== 'a.txt,a 2.txt,a 3.txt') return `at the start: ${start.join(', ')}`;
      await rename(s, first, 'b.txt');
      const after = await aliases(s, first, second, third);
      if (after.join() !== 'b.txt,a.txt,a 3.txt') return `after the rename: ${after.join(', ')}`;
      return mirrors(s, reader);
    }
  });

  await expectation(
    'NAMES-SWAP',
    'two names swapped in one transaction stay two plain names',
    async () => {
      const s = await space();
      const [first, second] = [await file(s, 'a.txt'), await file(s, 'b.txt')];
      await open(s);
      const reader = await new Reader(s).start();
      await db.query(
        `update public.team_materials set name = case id when $1 then 'b.txt' else 'a.txt' end where id in ($1, $2)`,
        [first, second]
      );
      const names = (await aliases(s, first, second)).join();
      return names === 'b.txt,a.txt' ? mirrors(s, reader) : `the folder shows ${names}`;
    }
  );

  await proof(
    'FINISH',
    'a request of the folder itself learns the numbers its change got, before its commit',
    {
      old: {
        functions: {
          'private.space_folder_finish(uuid)': swap(
            "set_config('soty.space_folder_hold', p_team::text, true)",
            "set_config('soty.space_folder_hold', '', true)"
          )
        }
      },
      check: async () => {
        const s = await space();
        const [first, second] = [await file(s, 'a.txt'), await file(s, 'b.txt')];
        await mount(s, s.owner);
        const reader = await new Reader(s).start();
        const before = await seqOf(s);
        const client = await connect();
        try {
          await client.query('begin');
          await rename(s, first, 'c.txt', client);
          await rename(s, second, 'd.txt', client);
          const [told] = await client.rows('select * from private.space_folder_finish($1)', [
            s.team
          ]);
          await client.query('commit');
          const after = await seqOf(s);
          if (Number(told.from_seq) !== before || Number(told.to_seq) !== after || after === before)
            return `told ${told.from_seq} -> ${told.to_seq}, the stream went ${before} -> ${after}`;
          const signals = await messagesIn(await channelOf(s));
          if (signals.length !== 1) return `${signals.length} signals for one commit`;
        } finally {
          await client.close();
        }
        return mirrors(s, reader);
      }
    }
  );

  await expectation(
    'IMMEDIATE',
    'constraints made immediate in the middle, as the copy of a space does: more numbers, no gap',
    async () => {
      const s = await space();
      const [first, second] = [await file(s, 'a.txt'), await file(s, 'b.txt')];
      await mount(s, s.owner);
      const reader = await new Reader(s).start();
      let last = await seqOf(s);
      const client = await connect();
      try {
        await client.query('begin');
        await rename(s, first, 'c.txt', client);
        await client.query('set constraints all immediate');
        await rename(s, second, 'd.txt', client);
        await rename(s, first, 'e.txt', client);
        await client.query('commit');
      } finally {
        await client.close();
      }
      const signals = (await messagesIn(await channelOf(s)))
        .map(({ payload }) => payload)
        .sort((x, y) => x.seq - y.seq);
      for (const { prev, seq } of signals) {
        if (prev !== last) return `a gap: ${last}, then ${prev} -> ${seq}`;
        last = seq;
      }
      if (last !== (await seqOf(s))) return `the last signal says ${last}`;
      return mirrors(s, reader);
    }
  );

  await expectation(
    'NAMES-DISK',
    'names fit a disk: 255 bytes, NFC, no slash, case ignored',
    async () => {
      const [row] = await db.rows(
        `select private.space_folder_key(U&'\\0407\\0416\\0410\\041A E\\0301.MP4') = U&'\\0457\\0436\\0430\\043A \\00E9.mp4' as folded,
              octet_length(private.space_folder_suffixed(repeat(U&'\\0457', 600) || '.mp4', ' 12')) as bytes,
              private.space_folder_suffixed(repeat(U&'\\0457', 600) || '.mp4', ' 12') like '% 12.mp4' as tail,
              private.space_folder_suffixed('a/b', '') as slash, private.space_folder_suffixed('..', '') as dots,
              private.space_folder_suffixed('.gitignore', ' 2') as hidden`
      );
      const good =
        row.folded &&
        row.bytes <= 255 &&
        row.bytes > 250 &&
        row.tail &&
        row.slash === 'a:b' &&
        row.dots === '__' &&
        row.hidden === '.gitignore 2';
      return good ? null : JSON.stringify(row);
    }
  );

  await proof(
    'PAUSE',
    'a computer from before a pause of the folder hears that it must start again',
    {
      // DESIGN section 3: `min_seq = seq` at the retirement, and nothing more when the folder is opened again.
      old: {
        functions: {
          'private.space_folder_open(uuid)': swap(
            'set seq = v_seq, min_seq = v_seq, opened_at',
            'set seq = v_seq, opened_at'
          )
        }
      },
      check: async () => {
        const s = await space();
        const [kept, erased] = [await file(s, 'kept.txt'), await file(s, 'erased.txt')];
        await open(s);
        const reader = await new Reader(s).start();
        const retired = await db.one('select private.space_folder_retire($1)', [s.team]);
        if (retired !== 'retired') return `the folder was not retired: ${retired}`;
        await trash(s, erased);
        await purge(s, erased);
        await rename(s, kept, 'kept again.txt');
        await open(s);
        return mirrors(s, reader);
      }
    }
  );

  await proof('PURGE', 'after old tombstones are cleaned, a computer that missed them gets 410', {
    old: {
      functions: {
        'private.space_folder_purge(uuid,timestamptz,integer)': swap(
          'set min_seq = greatest(s.min_seq, v_seq)',
          'set min_seq = s.min_seq'
        )
      }
    },
    check: async () => {
      const s = await space();
      const [, erased] = [await file(s, 'kept.txt'), await file(s, 'erased.txt')];
      await open(s);
      const late = await new Reader(s).start();
      const current = await new Reader(s).start();
      await trash(s, erased);
      await purge(s, erased);
      await current.read();
      const cleaned = await db.one(
        `select private.space_folder_purge($1, now() + interval '1 second')`,
        [s.team]
      );
      if (cleaned !== 1) return `${cleaned} tombstones were cleaned, not 1`;
      if ((await current.read()) !== 'ok')
        return 'a computer that had read the tombstone was sent back to the start';
      return mirrors(s, late);
    }
  });

  await proof('FUTURE', 'a cursor newer than the stream gets 410, not silence', {
    old: {
      functions: {
        'private.space_folder_changes(uuid,uuid,bigint,integer)': swap(
          'p_since between s.min_seq and s.seq as reachable',
          'p_since >= s.min_seq as reachable'
        )
      }
    },
    check: async () => {
      const s = await space();
      await file(s, 'a.txt');
      await open(s);
      const reader = await new Reader(s).start();
      reader.cursor += 100;
      await file(s, 'b.txt');
      return mirrors(s, reader);
    }
  });

  await expectation('PAGES', 'a long history read in pages of 7 gives the same tree', async () => {
    const s = await space();
    await open(s);
    const reader = await new Reader(s).start();
    for (let index = 0; index < 12; index += 1) {
      const f = await folder(s, `Folder ${index}`);
      await file(s, 'a.txt', f);
      const second = await file(s, 'a.txt', f);
      if (index % 4 === 1) await move(s, second, s.root);
      if (index % 3 === 0) await trash(s, f);
    }
    await reader.read(db, 7);
    return mirrors(s, reader);
  });
}
