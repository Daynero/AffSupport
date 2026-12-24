// Who made the last change that a computer has not seen. A wrong answer in one direction refuses a person
// their own files; in the other it lets a computer delete a change that nobody on it ever saw.
import {
  by,
  channelOf,
  connect,
  db,
  epochOf,
  file,
  folder,
  messagesIn,
  mount,
  mountState,
  move,
  newHost,
  open,
  proof,
  rename,
  replace,
  restore,
  seqOf,
  seqOfOthers,
  space,
  swap,
  trash
} from './lib.mjs';

const NUMBER = 'private.space_folder_number(uuid,bigint,text)';
const OTHERS = 'private.space_folder_seq_of_others(private.space_folder_entries,text)';
const TRACK = 'private.space_folder_track()';
const [A, B] = ['computer A', 'computer B'];

/** The same dice every time: a history that fails once fails again. */
function dice(seed) {
  let state = seed;
  return list => {
    state = (state * 48271) % 2147483647;
    return list[state % list.length];
  };
}

/**
 * One space changed by two computers and the web, over every way a row gets a new number. After each
 * step the rows are compared with a plain list of who changed what, kept here.
 */
async function history() {
  const s = await space();
  const campaign = await folder(s, 'Campaign');
  const drafts = await folder(s, 'Drafts', campaign);
  const deep = await file(s, 'deep.txt', drafts);
  const [first, second] = [await file(s, 'a.txt'), await file(s, 'a.txt')];
  const erased = await file(s, 'erased.txt');
  await open(s);

  const written = new Map();
  const step = async (writer, label, action, before) => {
    before ??= await seqOf(s);
    if (action) await by(writer, action);
    const rows = await db.rows(
      `select e.material_id as id, e.name, e.seq::int as seq,
              private.space_folder_seq_of_others(e, $2)::int as a,
              private.space_folder_seq_of_others(e, $3)::int as b
         from private.space_folder_entries e where e.team_id = $1`,
      [s.team, A, B]
    );
    for (const { id, seq } of rows)
      if (seq > before) written.set(id, { ...written.get(id), [writer ?? 'web']: seq });
    for (const { id, name, ...row } of rows) {
      for (const [key, device] of [
        ['a', A],
        ['b', B]
      ]) {
        const expected = Math.max(
          0,
          ...Object.entries(written.get(id)).map(([who, seq]) => (who === device ? 0 : seq))
        );
        if (row[key] !== expected)
          return `${label}: for ${device} the last change of others in "${name}" is ${row[key]}, not ${expected}`;
      }
    }
    return null;
  };
  const erase = id => client =>
    client.query('delete from public.team_materials where id = $1', [id]);
  const files = [deep, first, second];
  const create = async client => {
    for (const name of ['a.txt', 'b.txt']) files.push(await file(s, name, s.root, client));
  };

  const story = [
    [null, 'the folder is opened', undefined, 0],
    // The name let go goes to the neighbour, in the stamp of computer A.
    [A, 'A renames a file', client => rename(s, first, 'b.txt', client)],
    [null, 'the web trashes a file', client => trash(s, erased, client)],
    [A, 'A deletes it for good', erase(erased)],
    [null, 'the web trashes a folder', client => trash(s, campaign, client)],
    // What stays in the trash below it is marked by the same transaction.
    [A, 'A takes a subfolder out of it', client => restore(s, drafts, client)],
    [B, 'B makes two files', create]
  ];
  for (const parts of story) {
    const problem = await step(...parts);
    if (problem) return problem;
  }

  const pick = dice(20270320);
  const actions = {
    rename: (id, client) => rename(s, id, pick(['a.txt', 'b.txt', 'A.txt']), client),
    move: (id, client) => move(s, id, pick([s.root, campaign, drafts]), client),
    trash: (id, client) => trash(s, id, client),
    restore: (id, client) => restore(s, id, client),
    content: (id, client) => replace(s, id, client),
    folder: async (id, client) => {
      await trash(s, drafts, client);
      await restore(s, drafts, client);
    }
  };
  for (let round = 1; round <= 40; round += 1) {
    const [writer, name, id] = [pick([null, A, B]), pick(Object.keys(actions)), pick(files)];
    try {
      const problem = await step(
        writer,
        `step ${round}, ${name} by ${writer ?? 'the web'}`,
        client => actions[name](id, client)
      );
      if (problem) return problem;
    } catch (error) {
      // The web refuses to move what is in the trash or into it: an answer, not a fault.
      if (!['WRONG_STATE', 'NOT_FOUND'].includes(error.message)) throw error;
    }
  }
  return null;
}

export async function writerProofs() {
  await proof('SEQ-OWN', 'what a computer changed itself is not a change of others', {
    // The numbers alone, as before this rule: every new number is news.
    old: {
      functions: {
        'private.space_folder_stamp(uuid)': swap(
          `nullif(pg_catalog.current_setting('soty.space_folder_by', true), '')`,
          'null'
        )
      }
    },
    check: async () => {
      const s = await space();
      const id = await file(s, 'a.txt');
      await open(s);
      const seen = await seqOf(s);
      for (const name of ['b.txt', 'c.txt']) await by(A, client => rename(s, id, name, client));
      if ((await seqOfOthers(s, id, A)) > seen)
        return 'its own rename looks like a change of somebody else, and the file cannot be deleted';
      if ((await seqOfOthers(s, id, B)) !== (await seqOf(s)))
        return 'another computer does not see the rename';
      let made;
      await by(A, async client => (made = await file(s, 'made here.txt', s.root, client)));
      const others = await seqOfOthers(s, made, A);
      return others === 0 ? null : `a file made here was changed by others at ${others}`;
    }
  });

  await proof('SEQ-WEB', 'a change of the web is a change of others, also on the same connection', {
    // The number of the computer set for the session: the pool hands it on to the next request.
    old: { client: { forTransaction: false } },
    check: async ({ rule }) => {
      const s = await space();
      const id = await file(s, 'a.txt');
      await mount(s, s.owner);
      const client = await connect();
      try {
        await by(A, () => rename(s, id, 'b.txt', client), { client, ...rule });
        await rename(s, id, 'c.txt', client);
      } finally {
        await client.close();
      }
      const [others, last] = [await seqOfOthers(s, id, A), await seqOf(s)];
      if (others !== last)
        return `the rename in the web passes for one of the computer: ${others}, not ${last}`;
      const signals = (await messagesIn(await channelOf(s))).map(({ payload }) => payload);
      const named = signals.map(({ by: writer }) => writer);
      if (JSON.stringify(named) !== JSON.stringify([A, null]))
        return `the signals name ${JSON.stringify(named)}`;
      const epoch = await epochOf(s);
      return signals.every(signal => signal.epoch === epoch) ? null : 'a signal without the epoch';
    }
  });

  await proof(
    'SEQ-OTHER',
    'a change made in the folder of another computer is a change of others',
    {
      // "It came from a folder, so it is known there."
      old: {
        functions: {
          [OTHERS]: swap(
            'e.changed_by_installation = p_device',
            'e.changed_by_installation is not null'
          )
        }
      },
      check: async () => {
        const s = await space();
        const id = await file(s, 'a.txt');
        await open(s);
        await by(A, client => rename(s, id, 'b.txt', client));
        const seen = await seqOf(s);
        await by(B, client => replace(s, id, client));
        const [forA, forB, last] = [
          await seqOfOthers(s, id, A),
          await seqOfOthers(s, id, B),
          await seqOf(s)
        ];
        if (forA !== last) return `new content of computer B at ${last}, and A is told ${forA}`;
        return forB === seen ? null : `the rename of A was ${seen}, and B is told ${forB}`;
      }
    }
  );

  await proof('SEQ-KEPT', 'an own change after a foreign one does not hide the foreign one', {
    old: { functions: { [NUMBER]: swap('else coalesce(e.was_seq, 0) end', 'else 0 end') } },
    check: async () => {
      const s = await space();
      const id = await file(s, 'a.txt');
      await open(s);
      const seen = await seqOf(s);
      await replace(s, id);
      const foreign = await seqOf(s);
      // Renames that waited in the queue of computer A, which has not heard of the new content.
      for (const name of ['b.txt', 'c.txt']) {
        await by(A, client => rename(s, id, name, client));
        const others = await seqOfOthers(s, id, A);
        if (others <= seen)
          return `the new content of the web (${foreign}) is hidden by a rename: ${others}`;
        if (others !== foreign) return `the web changed it at ${foreign}, the row says ${others}`;
      }
      return null;
    }
  });

  await proof('SEQ-CLONE', 'a Mac set up from the copy of another one is another computer', {
    old: {
      functions: {
        'private.space_folder_device(uuid,text,text)': swap(`' ' || p_host_hash || ' '`, `' '`)
      }
    },
    check: async () => {
      const s = await space({ members: { colleague: { role: 'editor' } } });
      const id = await file(s, 'a.txt');
      const original = await mount(s, s.owner);
      const { installation, host } = original;
      const copy = await mount(s, s.owner, db, { installation, host: newHost() });
      if ((await mountState(original)) !== 'active')
        return `the copy closed the folder of the original: ${await mountState(original)}`;
      await by(original.device, client => rename(s, id, 'b.txt', client));
      await by(copy.device, client => rename(s, id, 'c.txt', client));
      if ((await seqOfOthers(s, id, original.device)) !== (await seqOf(s)))
        return 'a change made on the copy passes for one of the original';
      const colleague = await mount(s, s.people.colleague, db, { installation, host });
      if (colleague.device === original.device) return 'two people on one Mac are one computer';
      const again = await mount(s, s.owner, db, { installation, host });
      if (again.device !== original.device) return 'the same computer got a new number';
      const states = [await mountState(original), await mountState(copy), await mountState(again)];
      return states.join() === 'closed REPLACED,active,active' ? null : states.join(', ');
    }
  });

  // One history, four places that take the number of a row away. Each of them has to keep it for the stamp.
  const places = [
    [
      'CHANGED',
      'a changed row',
      TRACK,
      swap(
        `seq = null, was_seq = coalesce(x.was_seq, x.seq),
        meta_v = x.meta_v + case`,
        `seq = null,
        meta_v = x.meta_v + case`
      )
    ],
    [
      'GONE',
      'a row deleted for good',
      TRACK,
      swap(
        `content_v = null, seq = null, was_seq = coalesce(x.was_seq, x.seq),`,
        'content_v = null, seq = null,'
      )
    ],
    [
      'RESTATE',
      'what stays in the trash under a restored folder',
      'private.space_folder_restate(uuid,uuid,uuid)',
      swap('was_seq = coalesce(e.was_seq, e.seq), ', '')
    ],
    [
      'HEIR',
      'a neighbour that gets the plain name',
      NUMBER,
      swap('was_seq = coalesce(e.was_seq, e.seq), ', '')
    ]
  ];
  for (const [id, what, signature, edit] of places) {
    await proof(`SEQ-${id}`, `${what} keeps the last change of others, over a whole history`, {
      old: { functions: { [signature]: edit } },
      check: history
    });
  }
}
