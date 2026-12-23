// The epoch: a database restored from a copy counts on from the copy, so an old cursor points into another
// history. What a person made after the copy is then nowhere but on their disk.
import {
  channelOf,
  databaseCopy,
  db,
  difference,
  epochOf,
  file,
  mount,
  open,
  proof,
  rareCheck,
  Reader,
  removeMember,
  rename,
  seqOf,
  shownInFolder,
  shownInSoty,
  space,
  swap,
  uuid
} from './lib.mjs';
import { Computer } from './client-model.mjs';
import { problemOf, renameDirectly, sharedSpace, until } from './channel.mjs';

const newEpoch = () => db.query('select private.space_folder_new_epoch()');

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
        if (answer?.state !== 'behind' || answer.epoch !== computer.epoch)
          return `asked with the epoch ${epoch}: ${JSON.stringify(answer ?? 'nothing new')}`;
      }
      return null;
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
          await renameDirectly(s.file, 'heard.txt');
          if (!(await until(() => computer.lastSignal, 5000)))
            throw new Error('the channel was not alive');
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
