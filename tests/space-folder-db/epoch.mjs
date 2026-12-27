// The epoch: a database restored from a copy counts on from the copy, so an old cursor points into another
// history. What a person made after the copy is then nowhere but on their disk.
import {
  changes,
  channelOf,
  connect,
  createFolder,
  databaseCopy,
  db,
  difference,
  epochOf,
  file,
  folder,
  listPage,
  mount,
  mountOnly,
  newHost,
  newToken,
  open,
  proof,
  rareCheck,
  Reader,
  removeMember,
  rename,
  renew,
  seqOf,
  shownInFolder,
  shownInSoty,
  signOut,
  space,
  swap,
  unmount,
  updateItem,
  uuid
} from './lib.mjs';
import { Computer } from './client-model.mjs';
import { problemOf, renameDirectly, sharedSpace, until, wake } from './channel.mjs';
import { setTerm } from './passes.mjs';

const newEpoch = () => db.query('select private.space_folder_new_epoch()');

/** Every request a program asks about one space with its pass; `/unmount` answers 200 and names no epoch. */
const requests = (computer, id) => {
  const ask = (name, more, ...values) =>
    db.one(`select public.service_space_folder_${name}($1, $2, ${more})`, [
      computer.hash,
      computer.host,
      ...values
    ]);
  return {
    '/changes': () => changes(computer),
    '/snapshot': () => listPage(computer),
    '/token/renew': () => renew(computer, newToken()),
    '/folders': () => createFolder(computer, 'New'),
    '/items/update': () => updateItem(computer, id, { name: 'c.txt' }),
    '/items/trash': () =>
      ask('trash', '$3, $4, $3, $5', uuid(), computer.epoch, JSON.stringify([{ id, seen: 1 }])),
    '/items/restore': () => ask('restore', '$3, $4', uuid(), JSON.stringify([id])),
    '/uploads': () =>
      ask(
        'upload',
        `$3, $4, 'new.txt', 1, repeat('a', 64), 'text/plain', null, '{}'`,
        uuid(),
        computer.rootId
      ),
    '/uploads/parts': () => ask('upload_session', '$3', uuid()),
    '/uploads/complete': () => ask('upload_finish', `$3, '{}'`, uuid()),
    '/uploads/abort': () => ask('upload_drop', '$3', uuid()),
    '/download': () => ask('download', '$3', id)
  };
};

/** As a copy made before this person came: they are not in the space, and nobody was told. */
async function forget(s, user) {
  const admin = await connect('supabase_admin');
  try {
    await admin.query('begin');
    await admin.query('set local session_replication_role = replica');
    await admin.query('delete from public.team_members where team_id = $1 and user_id = $2', [
      s.team,
      user
    ]);
    await admin.query('commit');
  } finally {
    await admin.close();
  }
}

export async function epochProofs() {
  await proof('EPOCH', 'a cursor of the history before a restored database gets 410, not changes', {
    old: {
      functions: {
        'private.space_folder_changes(uuid,uuid,bigint,integer)': swap(
          's.epoch = p_epoch and p_since between',
          'p_since between'
        )
      }
    },
    check: async () => {
      const s = await space();
      const [first, second] = [await file(s, 'first.txt'), await file(s, 'second.txt')];
      await open(s);
      const reader = await new Reader(s).start();
      const putBack = await databaseCopy(s);
      const lost = await file(s, 'made after the copy.txt');
      await rename(s, first, 'renamed after the copy.txt');
      await reader.read();
      await putBack();
      await newEpoch();
      // The new history passes the old cursor, so the number alone says nothing.
      for (let round = 1; round <= 3; round += 1) await rename(s, second, `second ${round}.txt`);
      if ((await seqOf(s)) <= reader.cursor) throw new Error('the new history is too short');
      const answer = await reader.read();
      if (answer === 'ok') {
        const problem = difference(await shownInSoty(s), shownInFolder(s.root, reader.items));
        return `the computer read on: ${problem}`;
      }
      if (answer !== 'another epoch') return `the computer was told: ${answer}`;
      if (!reader.items.has(lost)) return 'the answer took a file away';
      const nameless = await db.one('select private.space_folder_changes($1, null, $2)', [
        s.team,
        await seqOf(s)
      ]);
      return nameless.kind === 'expired' && nameless.epoch === (await epochOf(s))
        ? null
        : `a request without an epoch got ${JSON.stringify(nameless)}`;
    }
  });

  await proof('EPOCH-CHECK', 'the rare check finds another epoch behind the same number', {
    old: {
      functions: {
        'public.service_space_folder_check(text,jsonb)': swap(
          's.epoch::text is distinct from asked.epoch or s.seq',
          's.seq'
        )
      }
    },
    check: async () => {
      const s = await space();
      const computer = await mount(s, s.owner);
      if (computer.epoch !== (await epochOf(s))) return 'the opening told another epoch';
      const quiet = await rareCheck(computer);
      if (quiet) return `nothing changed, and the check says ${JSON.stringify(quiet)}`;
      for (const epoch of [uuid(), null, 'not an epoch']) {
        const answer = await rareCheck(computer, { epoch });
        if (answer?.kind !== 'behind' || answer.epoch !== computer.epoch)
          return `asked with the epoch ${epoch}: ${JSON.stringify(answer ?? 'nothing new')}`;
      }
      return null;
    }
  });

  await proof('EPOCH-OVER', 'a computer that loses the folder hears of which history that is', {
    // A program believed a restored database that had forgotten its person, and deleted the files.
    old: {
      functions: { 'private.space_folder_over(uuid,text,text)': swap(`'epoch',`, `'was',`) }
    },
    check: async () => {
      const ways = {
        removed: ['closed RIGHT_LOST', computer => removeMember(s, computer.user)],
        left: ['closed UNMOUNTED', computer => unmount(computer)],
        gone: ['closed SIGNED_OUT', computer => signOut(computer)],
        again: ['closed REPLACED', computer => mount(s, computer.user, db, computer)],
        forgotten: ['refused RIGHT_LOST', computer => forget(s, computer.user)],
        late: [
          'closed RIGHT_LOST',
          computer => forget(s, computer.user).then(() => setTerm(computer, '-1 second'))
        ],
        // The switch is one for all, so these two are the last.
        off: [
          'refused FOLDER_OFF',
          () => db.query('delete from private.space_folder_flags where team_id = $1', [s.team])
        ],
        closed: [
          'closed FOLDER_OFF',
          () => db.query('select public.service_space_folder_enable($1, false)', [s.team])
        ]
      };
      const s = await space({
        members: Object.fromEntries(Object.keys(ways).map(who => [who, { role: 'editor' }]))
      });
      const id = await file(s, 'a.txt');
      const computers = {};
      for (const who of Object.keys(ways)) computers[who] = await mount(s, s.people[who]);
      const putBack = await databaseCopy(s);
      await rename(s, id, 'b.txt');
      await putBack();
      await newEpoch();
      const epoch = await epochOf(s);

      for (const [who, [expected, happens]] of Object.entries(ways)) {
        const computer = computers[who];
        if (computer.epoch === epoch) throw new Error('the computer knows the new history');
        await happens(computer);
        const asked = requests(computer, id);
        // The rare check looks at the pass only, so it says nothing of a right that nobody has judged yet.
        if (expected.startsWith('closed')) asked['/check'] = () => rareCheck(computer);
        for (const [route, ask] of Object.entries(asked)) {
          const answer = await ask();
          if (`${answer?.kind} ${answer?.reason}` !== expected || answer.epoch !== epoch)
            return `${who}, ${route}: ${JSON.stringify(answer)}, not "${expected}" of ${epoch}`;
        }
      }

      // It goes only with these three answers, and only to who has shown a pass.
      const other = await space();
      const [own, secret] = [await mount(other, other.owner), newToken()];
      const nameless = {
        'on other hardware': () => changes(own, { host: newHost() }),
        'to a person without a pass': () => mountOnly(other, s.owner, db, { secret }),
        'after its term': () => setTerm(own, '-1 second').then(() => changes(own)),
        'in a space that is not paid for': async () => {
          await setTerm(own, '1 day');
          await db.query(
            'update public.space_tariffs set ends_on = current_date - 10 where team_id = $1',
            [other.team]
          );
          return changes(own);
        }
      };
      for (const [when, ask] of Object.entries(nameless)) {
        const { kind, epoch: named } = await ask();
        if (!['unknown', 'refused'].includes(kind) || named !== undefined)
          return `${when}: ${kind}, the epoch ${named}`;
      }

      // Deleted for good, it has no history: the answer is the same without it.
      const empty = await space();
      await folder(empty, 'Folder');
      const last = await mount(empty, empty.owner);
      await db.query('delete from public.teams where id = $1', [empty.team]);
      const answer = await changes(last);
      return JSON.stringify(answer) === JSON.stringify({ kind: 'closed', reason: 'RIGHT_LOST' })
        ? null
        : `a space deleted for good: ${JSON.stringify(answer)}`;
    }
  });

  await proof(
    'EPOCH-CHANNEL',
    'who was told the channel after the copy was made does not keep it after the restore',
    {
      old: {
        functions: {
          'private.space_folder_new_epoch()': swap(
            `,
    channel = private.space_folder_new_channel(), channel_epoch = s.channel_epoch + 1;`,
            ';'
          )
        }
      },
      check: async () => {
        const s = await space({ members: { leaver: { role: 'editor' } } });
        await mount(s, s.owner);
        const putBack = await databaseCopy(s);
        const forgotten = await mount(s, s.people.leaver);
        await putBack();
        await newEpoch();
        await removeMember(s, s.people.leaver);
        return (await channelOf(s)) === forgotten.channel
          ? 'the removed person still knows the live channel'
          : null;
      }
    }
  );

  await proof('EPOCH-KEEPS', '410 of another epoch: what is only on this disk is put aside', {
    // Every 410 is the same: the new list is the truth, and what is not in it was deleted.
    old: { client: { epochInChanges: false } },
    check: async ({ rule }) => {
      const s = await sharedSpace();
      const computer = await new Computer(s, s.owner, { checkMs: null, ...rule }).start();
      try {
        const putBack = await databaseCopy(s);
        const lost = await file(s, 'made after the copy.txt');
        await computer.read('after the copy');
        if (!computer.shown().has(lost)) throw new Error('the computer never had the file');
        await putBack();
        await newEpoch();
        await computer.read('after the restore');
        const problem = await problemOf(s, computer);
        if (problem) return `after the restore: ${problem}`;
        return computer.aside.some(tree => tree.has(lost))
          ? null
          : 'a file made after the copy is neither in Soty nor on the disk';
      } finally {
        await computer.stop();
      }
    }
  });

  await proof(
    'EPOCH-SIGNAL',
    'a signal of another epoch is not a next step, though its number fits',
    {
      old: { client: { epochInSignal: false } },
      check: async ({ rule }) => {
        const s = await sharedSpace();
        const computer = await new Computer(s, s.owner, { checkMs: null, ...rule }).start();
        try {
          if (!(await wake(s, computer))) throw new Error('the channel was not alive');
          const putBack = await databaseCopy(s);
          const lost = await file(s, 'made after the copy.txt');
          await renameDirectly(s.file, 'renamed after the copy.txt');
          const cursor = await seqOf(s);
          if (!(await until(() => computer.cursor === cursor, 5000)))
            throw new Error('the computer did not follow');
          await putBack();
          // The worst case: the channel keeps its name, so the computer hears the new history.
          await db.query(
            'update private.space_folder_streams set epoch = gen_random_uuid() where team_id = $1',
            [s.team]
          );
          while ((await seqOf(s)) <= cursor)
            await renameDirectly(s.file, `again ${await seqOf(s)}.txt`);
          await until(async () => !(await problemOf(s, computer)), 5000);
          const problem = await problemOf(s, computer);
          if (problem) return `the computer went on in the new history: ${problem}`;
          return computer.aside.some(tree => tree.has(lost))
            ? null
            : 'a file made after the copy is neither in Soty nor on the disk';
        } finally {
          await computer.stop();
        }
      }
    }
  );
}
