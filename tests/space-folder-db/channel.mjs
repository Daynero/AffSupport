// B3: the channel. The real Realtime of the local Supabase, and supabase-js as the program will use it.
import {
  anonKey,
  apiUrl,
  channelOf,
  connect,
  db,
  difference,
  expectation,
  fact,
  file,
  newHost,
  proof,
  removeMember,
  shownInSoty,
  sleep,
  space,
  swap,
  timed,
  wholeJournal
} from './lib.mjs';
import { call, Computer, join, stranger } from './client-model.mjs';

const dropPolicy = 'drop policy space_folder_listen on realtime.messages;';
const newPolicy = `create policy space_folder_listen on realtime.messages for select to anon
  using (extension = 'broadcast' and private.space_folder_channel_open());`;
// "A secret name is enough": whoever names a channel of ours may listen, whether the name is live or not.
const anyName = {
  up: `${dropPolicy} create policy space_folder_listen on realtime.messages for select to anon
         using (extension = 'broadcast' and realtime.topic() like 'space-folder:%');`,
  down: `${dropPolicy} ${newPolicy}`
};

export async function sharedSpace() {
  const s = await space({ members: { leaver: { role: 'editor' }, stays: { role: 'editor' } } });
  s.file = await file(s, 'plan.txt');
  s.snapshot = () => wholeJournal(s);
  return s;
}
export const renameDirectly = (id, name, client = db) =>
  timed(client, 'update public.team_materials set name = $2 where id = $1', [id, name]);
const nameOf = message => message.payload?.items?.[0]?.title;

export async function until(condition, waitMs) {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (await condition()) return true;
    await sleep(50);
  }
  return false;
}

/** Runs `action` while nobody can write into realtime.messages: the signal of it is lost for real. */
async function withoutSignals(action, holdMs = 0) {
  const admin = await connect('supabase_admin');
  await admin.query('begin');
  await admin.query('lock table realtime.messages in access exclusive mode');
  try {
    const running = action();
    if (holdMs) await Promise.race([running, sleep(holdMs)]);
    else await running;
    await admin.query('commit');
    return await running;
  } finally {
    await admin.close();
  }
}

export const problemOf = async (s, computer) => difference(await shownInSoty(s), computer.shown());

/**
 * Changes a file until this computer hears it. The local Realtime starts a tenant, its partitions and its
 * reader of the log on the first join, so the first signals of a new database can be lost.
 */
export async function wake(s, computer) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await renameDirectly(s.file, `warm ${attempt}.txt`);
    if (await until(() => computer.lastSignal, 1000)) return true;
  }
  return false;
}

export async function channelProofs() {
  await expectation(
    'B3-ALIVE',
    'a change reaches a computer through the private channel',
    async () => {
      const s = await sharedSpace();
      const computer = await new Computer(s, s.owner, { checkMs: null }).start();
      try {
        if (computer.joined.status !== 'SUBSCRIBED')
          return `join: ${JSON.stringify(computer.joined.statuses)}`;
        if (!(await wake(s, computer))) return 'no signal in 60 s';
        const started = performance.now();
        const seen = computer.lastSignal;
        await renameDirectly(s.file, 'measured.txt');
        await until(() => computer.lastSignal > seen, 5000);
        fact('a change reaches an open computer in, ms', Math.round(performance.now() - started));
        return problemOf(s, computer);
      } finally {
        await computer.stop();
      }
    }
  );

  await proof('B3a', 'a computer that comes back with a retired name is told so', {
    old: anyName,
    check: async ({ old }) => {
      const s = await sharedSpace();
      const computer = await new Computer(s, s.people.leaver, { checkMs: null }).start();
      const [listener, late] = [stranger(), stranger()];
      try {
        const before = await channelOf(s);
        const stillOpen = await join(listener, before);
        if (stillOpen.status !== 'SUBSCRIBED')
          return `the live name: ${stillOpen.status} ${stillOpen.message}`;
        await removeMember(s, s.people.leaver);
        const after = await channelOf(s);
        if (before === after) return 'the name did not change';
        if (
          !(await until(() => stillOpen.heard.some(message => message.event === 'rights'), 5000))
        ) {
          return 'the last word did not reach the old channel';
        }
        await renameDirectly(s.file, 'secret plan.txt');
        const retired = await join(late, before);
        await sleep(3000);
        const leaked = [...stillOpen.heard, ...retired.heard].filter(
          message => nameOf(message) === 'secret plan.txt'
        );
        if (leaked.length) return 'the old channel heard the new name of a file';
        const live = await join(late, after);
        if (live.status !== 'SUBSCRIBED') return `the new name: ${live.status} ${live.message}`;
        if (!old) {
          fact('join with a retired name', {
            status: retired.status,
            ms: retired.ms,
            message: retired.message
          });
          fact(
            'statuses in the 3 s after it',
            retired.statuses.map(({ status, ms }) => `${status} ${ms}`).join(', ')
          );
          fact('an already open old channel hears nothing more and is not closed by the server', {
            statuses: stillOpen.statuses.map(({ status }) => status),
            events: stillOpen.heard.map(({ event }) => event)
          });
          if (!(await until(() => computer.state === 'removed RIGHT_LOST', 5000)))
            return `the computer of the person who left: ${computer.state}`;
        }
        return retired.status === 'SUBSCRIBED'
          ? `the retired name answered SUBSCRIBED after ${retired.ms} ms and then nothing: a dead channel looks like a quiet one`
          : null;
      } finally {
        await computer.stop();
        await Promise.all([listener.removeAllChannels(), late.removeAllChannels()]);
      }
    }
  });

  await proof('B3b', 'a signal is lost and the connection stays: the rare check finds it', {
    old: { client: { checkMs: null } },
    check: async ({ rule, old }) => {
      const s = await sharedSpace();
      const computer = await new Computer(s, s.owner, rule).start();
      try {
        await renameDirectly(s.file, 'heard.txt');
        if (!(await until(() => computer.lastSignal, 5000)))
          throw new Error('the channel was not alive before the loss');
        const heard = computer.lastSignal;
        const commit = await withoutSignals(() => renameDirectly(s.file, 'unheard.txt'));
        if (commit.code) return `the change itself failed: ${commit.message}`;
        await until(async () => !(await problemOf(s, computer)), 6000);
        if (computer.lastSignal !== heard) throw new Error('the signal was not lost');
        if (computer.joined.statuses.length !== 1) throw new Error('the connection broke');
        if (!old) {
          fact('a commit whose signal cannot be written takes, ms', commit.ms);
          const missed = await db.one(
            'select missed_signals from private.space_folder_mounts where id = $1',
            [computer.mountId]
          );
          if (missed !== 1) return `missed_signals is ${missed}, not 1`;
        }
        const problem = await problemOf(s, computer);
        return problem && `6 s after the lost signal, socket open: ${problem}`;
      } finally {
        await computer.stop();
      }
    }
  });

  await proof(
    'B3b-RIGHTS',
    'the word about a retired name is lost: everybody else finds the new one',
    {
      old: { client: { checkMs: null } },
      check: async ({ rule }) => {
        const s = await sharedSpace();
        const [stays, leaver] = [
          await new Computer(s, s.people.stays, rule).start(),
          await new Computer(s, s.people.leaver, rule).start()
        ];
        try {
          await renameDirectly(s.file, 'heard.txt');
          if (!(await until(() => stays.lastSignal && leaver.lastSignal, 5000)))
            throw new Error('the channel was not alive');
          await withoutSignals(() => removeMember(s, s.people.leaver));
          await renameDirectly(s.file, 'after.txt');
          await until(
            async () => !(await problemOf(s, stays)) && leaver.state.startsWith('removed'),
            8000
          );
          const problem = await problemOf(s, stays);
          if (problem) return `the person who stays, 8 s later: ${problem}`;
          if (leaver.state !== 'removed RIGHT_LOST')
            return `the person who left still has the folder: ${leaver.state}`;
          if (stays.channel !== (await channelOf(s)))
            return 'the person who stays listens to the retired name';
          const seen = stays.lastSignal;
          await renameDirectly(s.file, 'on the new channel.txt');
          return (await until(() => stays.lastSignal > seen, 5000))
            ? null
            : 'the new channel is silent';
        } finally {
          await Promise.all([stays.stop(), leaver.stop()]);
        }
      }
    }
  );

  await proof('B3b-NEXT', 'the signal after a lost one does not jump over it', {
    // The rule of the draft: take the items, put the cursor on `seq`.
    old: { client: { checkMs: null, trustSeq: true } },
    check: async ({ rule }) => {
      const s = await sharedSpace();
      const other = await file(s, 'other.txt');
      const computer = await new Computer(s, s.owner, rule ?? { checkMs: null }).start();
      try {
        await renameDirectly(s.file, 'heard.txt');
        if (!(await until(() => computer.lastSignal, 5000)))
          throw new Error('the channel was not alive');
        await withoutSignals(() => renameDirectly(s.file, 'unheard.txt'));
        const seen = computer.lastSignal;
        await renameDirectly(other, 'heard too.txt');
        if (!(await until(() => computer.lastSignal > seen, 5000)))
          throw new Error('the second signal did not come');
        await until(async () => !(await problemOf(s, computer)), 3000);
        const problem = await problemOf(s, computer);
        if (!problem) return null;
        await computer.read('later');
        const forever = await problemOf(s, computer);
        return forever && `also after a full reading from its cursor: ${forever}`;
      } finally {
        await computer.stop();
      }
    }
  });

  await proof('B3-COMMIT', 'a Realtime that stands still does not hold the commits of the web', {
    old: {
      functions: {
        'private.space_folder_send(text,text,jsonb)': swap(
          `'lock_timeout', '200ms', true`,
          `'lock_timeout', '0', true`
        )
      }
    },
    check: async () => {
      const s = await sharedSpace();
      await call('service_space_folder_mount', {
        p_actor: s.owner,
        p_team: s.team,
        p_installation: 'computer-commit',
        p_host_hash: newHost(),
        p_token_hash: 'c'.repeat(32) + s.team.replaceAll('-', '')
      });
      const commit = await withoutSignals(() => renameDirectly(s.file, 'quick.txt'), 3000);
      if (commit.code) return `the change itself failed: ${commit.message}`;
      return commit.ms > 1500 ? `the commit took ${commit.ms} ms` : null;
    }
  });

  const forged = { epoch: null, prev: 0, seq: 999_999_999, by: null, items: [] };
  const byRest = (topic, isPrivate) =>
    fetch(`${apiUrl}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        authorization: `Bearer ${anonKey}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        messages: [{ topic, event: 'change', payload: forged, private: isPrivate }]
      })
    }).then(async response => `${response.status} ${(await response.text()).slice(0, 120)}`);
  const forgeries = heard => heard.filter(message => message.payload?.seq === forged.seq).length;

  await proof(
    'B3v',
    'a message sent to a public channel of the same name does not reach the private one',
    {
      // The old rule: the program listens to the secret name on an ordinary, public channel.
      old: { client: { isPrivate: false } },
      check: async ({ rule, old }) => {
        const s = await sharedSpace();
        const owner = await new Computer(s, s.owner, { checkMs: null }).start();
        const [listener, sender] = [stranger(), stranger()];
        try {
          const topic = await channelOf(s);
          const listening = await join(listener, topic, rule);
          if (listening.status !== 'SUBSCRIBED')
            return `the listener: ${listening.status} ${listening.message}`;
          const sending = await join(sender, topic, { isPrivate: false });
          const sent = await sending.channel.send({
            type: 'broadcast',
            event: 'change',
            payload: forged
          });
          const rest = await byRest(topic, false);
          await sleep(2500);
          if (!old) {
            fact('a stranger in a public channel of the same name', {
              join: sending.status,
              send: sent,
              rest
            });
            await renameDirectly(s.file, 'real.txt');
            if (
              !(await until(
                () => listening.heard.some(message => nameOf(message) === 'real.txt'),
                5000
              ))
            ) {
              return 'the listener does not hear real signals either';
            }
          }
          const count = forgeries(listening.heard);
          return count ? `${count} forged messages arrived` : null;
        } finally {
          await owner.stop();
          await Promise.all([listener.removeAllChannels(), sender.removeAllChannels()]);
        }
      }
    }
  );

  await proof('B3-SEND', 'whoever may listen may not send', {
    old: {
      up: `create policy space_folder_old_send on realtime.messages for insert to anon with check (true);`,
      down: 'drop policy space_folder_old_send on realtime.messages;'
    },
    check: async ({ old }) => {
      const s = await sharedSpace();
      const owner = await new Computer(s, s.owner, { checkMs: null }).start();
      const [listener, sender] = [stranger(), stranger()];
      try {
        const topic = await channelOf(s);
        const listening = await join(listener, topic);
        const sending = await join(sender, topic);
        const sent = await sending.channel.send({
          type: 'broadcast',
          event: 'change',
          payload: forged
        });
        const rest = await byRest(topic, true);
        await sleep(2500);
        if (!old)
          fact('a listener sends into the private channel', {
            join: sending.status,
            send: sent,
            rest
          });
        const count = forgeries(listening.heard);
        return count ? `${count} forged messages arrived` : null;
      } finally {
        await owner.stop();
        await Promise.all([listener.removeAllChannels(), sender.removeAllChannels()]);
      }
    }
  });

  await proof('B3g', 'the kept messages of a retired channel are closed to whoever left', {
    old: anyName,
    check: async ({ old }) => {
      const s = await sharedSpace();
      const computer = await new Computer(s, s.people.leaver, { checkMs: null }).start();
      const [former, control] = [stranger(), stranger()];
      const replay = { since: Date.now() - 3_600_000, limit: 25 };
      try {
        await renameDirectly(s.file, 'kept name.txt');
        const before = await channelOf(s);
        const live = await join(control, before, { replay });
        if (
          !(await until(
            () => live.heard.some(message => nameOf(message) === 'kept name.txt'),
            5000
          ))
        ) {
          throw new Error(
            `replay does not work on a live name, so nothing is proved: ${live.status} ${live.message ?? ''}`
          );
        }
        await removeMember(s, s.people.leaver);
        const retired = await join(former, before, { replay });
        await sleep(3000);
        const names = retired.heard.map(nameOf).filter(Boolean);
        if (!old)
          fact('history of a retired name', {
            status: retired.status,
            messages: retired.heard.length
          });
        return names.length
          ? `the person who left read ${names.join(', ')} from the history`
          : null;
      } finally {
        await computer.stop();
        await Promise.all([former.removeAllChannels(), control.removeAllChannels()]);
      }
    }
  });

  await proof('B3-REST', 'the public API gives nobody the name of a channel', {
    // A table in `public`, as tables usually are here: Supabase grants it to anon by default.
    old: {
      up: `create view public.space_folder_streams as select * from private.space_folder_streams;
           grant select on public.space_folder_streams to anon; notify pgrst, 'reload schema';`,
      down: `drop view public.space_folder_streams; notify pgrst, 'reload schema';`
    },
    check: async ({ old }) => {
      const s = await sharedSpace();
      const computer = await new Computer(s, s.owner, { checkMs: null }).start();
      try {
        await sleep(3000);
        const ask = async (path, profile, body) => {
          const response = await fetch(`${apiUrl}/rest/v1/${path}`, {
            method: body ? 'POST' : 'GET',
            headers: {
              apikey: anonKey,
              authorization: `Bearer ${anonKey}`,
              'content-type': 'application/json',
              ...(profile ? { [body ? 'content-profile' : 'accept-profile']: profile } : {})
            },
            body: body && JSON.stringify(body)
          });
          return {
            path: `${profile ? `${profile}.` : ''}${path.split('?')[0]}`,
            status: response.status,
            text: await response.text()
          };
        };
        const token = { p_token_hash: computer.tokenHash, p_host_hash: computer.host };
        const answers = [
          await ask('space_folder_streams?select=channel'),
          await ask('space_folder_streams?select=channel', 'private'),
          await ask('messages?select=topic', 'realtime'),
          await ask('rpc/service_space_folder_changes', undefined, {
            ...token,
            p_epoch: computer.epoch,
            p_since: 0
          }),
          await ask('rpc/service_space_folder_check', undefined, {
            p_host_hash: computer.host,
            p_spaces: []
          }),
          await ask('rpc/service_space_folder_unmount', undefined, token),
          await ask('rpc/space_folder_channel_open', 'private', {})
        ];
        if (!old)
          fact(
            'the public API with the public key',
            answers.map(({ path, status }) => `${path} ${status}`).join(', ')
          );
        const open = answers.filter(
          ({ status, text }) => status < 400 || text.includes('space-folder:')
        );
        return open.length
          ? open
              .map(
                ({ path, status, text }) =>
                  `${path} answered ${status} with ${text.includes(computer.channel) ? 'the live name' : text.slice(0, 80)}`
              )
              .join('; ')
          : null;
      } finally {
        await computer.stop();
      }
    }
  });
}
