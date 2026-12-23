// The pass of a computer: 401 leaves the files and asks to sign in, 403 with a reason takes them away. A
// mistake between the two loses files, or leaves them with somebody who may no longer have them.
import {
  changes,
  connect,
  db,
  file,
  folder,
  mount,
  mountState,
  newHost,
  openMounts,
  proof,
  rareCheck,
  removeMember,
  space,
  swap,
  unmount,
  waitsForLock
} from './lib.mjs';

export const STANDING = 'private.space_folder_standing(private.space_folder_mounts,text,text)';
const CLOSED = `when m.state = 'closed' then jsonb_build_object('kind', 'closed', 'reason', m.reason)`;
const HOST = 'when m.host_hash is distinct from p_host_hash then';
const TERM = `when m.expires_at > now() then jsonb_build_object('kind', 'ok')`;
const PAST = `jsonb_build_object('kind', 'unknown', 'expired', true)`;

/** What the three requests of a computer are told, each as `kind reason`. */
export async function told(mounted, options) {
  const said = (kind, reason) => [kind, reason].filter(Boolean).join(' ');
  const [read, checked] = [await changes(mounted, options), await rareCheck(mounted, options)];
  const left = await unmount(mounted, options);
  return {
    changes: said(read.kind, read.reason),
    check: said(checked?.kind ?? 'nothing new', checked?.reason),
    unmount: said(left.kind, left.reason)
  };
}
export const others = (answers, expected) => {
  const wrong = Object.entries(answers).filter(([, answer]) => answer !== expected);
  return wrong.length
    ? `${wrong.map(([request, answer]) => `${request} says "${answer}"`).join(', ')}, not "${expected}"`
    : null;
};
export const setTerm = (mounted, from) =>
  db.query(
    'update private.space_folder_mounts set expires_at = now() + $2::interval where id = $1',
    [mounted.mountId, from]
  );

export async function passProofs() {
  await proof('HOST', 'a pass copied to other hardware is not known there', {
    old: { functions: { [STANDING]: swap(HOST, 'when false then') } },
    check: async () => {
      const s = await space();
      await file(s, 'plan.txt');
      const computer = await mount(s, s.owner);
      for (const [where, host] of [
        ['on other hardware', newHost()],
        ['without the hardware', null]
      ]) {
        const problem = others(await told(computer, { host }), 'unknown');
        if (problem) return `${where}: ${problem}`;
      }
      if ((await mountState(computer)) !== 'active') return 'the copy closed the folder';
      const own = await changes(computer);
      return own.kind === 'ok' ? null : `the computer itself: ${JSON.stringify(own)}`;
    }
  });

  const term = async () => {
    const s = await space();
    await file(s, 'plan.txt');
    const computer = await mount(s, s.owner);
    const days = await db.one(
      `select round(extract(epoch from expires_at - created_at) / 86400)::int
         from private.space_folder_mounts where id = $1`,
      [computer.mountId]
    );
    if (days !== 90 || !(Date.parse(computer.expiresAt) > Date.now()))
      return `the pass is for ${days} days, until ${computer.expiresAt}`;
    await setTerm(computer, '1 minute');
    const before = await changes(computer);
    if (before.kind !== 'ok') return `a minute before the end: ${before.kind}`;

    await setTerm(computer, '-1 second');
    const answers = {
      changes: (await changes(computer)).kind,
      check: (await rareCheck(computer))?.kind ?? 'nothing new'
    };
    const problem = others(answers, 'unknown');
    if (problem) return `after the end: ${problem}`;
    if ((await mountState(computer)) !== 'active') return 'the end of the pass closed the folder';

    // The person signs in again on the same computer, and later leaves with a pass past its term.
    const again = await mount(s, s.owner, db, computer);
    if (again.device !== computer.device) return 'after a new sign-in it is another computer';
    if ((await changes(again)).kind !== 'ok') return 'the new pass does not work';
    if ((await openMounts(s)) !== 1) return `${await openMounts(s)} open computers instead of one`;
    await setTerm(again, '-1 second');
    const left = await unmount(again);
    if (left.kind !== 'closed' || (await openMounts(s)) !== 0)
      return `it could not leave: ${JSON.stringify(left)}, open computers ${await openMounts(s)}`;
    return null;
  };
  await proof('EXPIRED', 'a pass past its term is not known', {
    old: { functions: { [STANDING]: swap(TERM, TERM.replace('m.expires_at > now()', 'true')) } },
    check: term
  });
  await proof(
    'EXPIRED-KEEPS',
    'the end of a pass is "sign in again", never the end of the folder',
    {
      old: {
        functions: {
          [STANDING]: swap(PAST, `jsonb_build_object('kind', 'closed', 'reason', 'EXPIRED')`)
        }
      },
      check: term
    }
  );

  const closed = async () => {
    const s = await space({ members: { first: { role: 'editor' }, second: { role: 'editor' } } });
    await file(s, 'plan.txt');
    const ways = {
      UNMOUNTED: async () => {
        const computer = await mount(s, s.people.first);
        await unmount(computer);
        return computer;
      },
      REPLACED: async () => {
        const computer = await mount(s, s.people.first);
        await mount(s, s.people.first, db, computer);
        return computer;
      },
      RIGHT_LOST: async () => {
        const computer = await mount(s, s.people.second);
        await removeMember(s, s.people.second);
        return computer;
      },
      FOLDER_OFF: async () => {
        const computer = await mount(s, s.owner);
        await db.query('select public.service_space_folder_enable($1, false)', [s.team]);
        return computer;
      }
    };
    for (const [reason, close] of Object.entries(ways)) {
      const computer = await close();
      let problem = others(await told(computer), `closed ${reason}`);
      if (problem) return `${reason}: ${problem}`;
      problem = others(await told(computer, { host: newHost() }), `closed ${reason}`);
      if (problem) return `${reason}, on other hardware: ${problem}`;
      // The computer was off for longer than its pass.
      await setTerm(computer, '-1 day');
      problem = others(await told(computer), `closed ${reason}`);
      if (problem) return `${reason}, 90 days later: ${problem}`;
    }
    return null;
  };
  await proof('CLOSED', 'a closed computer hears that it is closed, and why, whatever the reason', {
    // The draft before this portion: only two of the reasons were told.
    old: {
      functions: {
        [STANDING]: swap(
          CLOSED,
          `when m.state = 'closed' and m.reason not in ('RIGHT_LOST', 'FOLDER_OFF') then jsonb_build_object('kind', 'unknown')
    ${CLOSED}`
        )
      }
    },
    check: closed
  });
  await proof('CLOSED-FIRST', 'a closed computer hears it also after its pass has ended', {
    old: {
      functions: {
        [STANDING]: swap(CLOSED, `when m.expires_at <= now() then ${PAST}\n    ${CLOSED}`)
      }
    },
    check: closed
  });

  await proof(
    'CLOSED-SPACE',
    'a space deleted for good: its computers still hear that it is over',
    {
      old: {
        functions: {
          'private.space_folder_stamp(uuid)': swap(
            'delete from private.space_folder_flags f where f.team_id = p_team;',
            `delete from private.space_folder_flags f where f.team_id = p_team;
           delete from private.space_folder_mounts m where m.team_id = p_team;`
          )
        }
      },
      check: async () => {
        const s = await space();
        await folder(s, 'Folder');
        const computer = await mount(s, s.owner);
        await db.query('delete from public.teams where id = $1', [s.team]);
        return others(await told(computer), 'closed RIGHT_LOST');
      }
    }
  );

  await proof(
    'CLOSED-MEANWHILE',
    'a folder closed during a request: the answer has the real reason',
    {
      old: {
        functions: {
          'private.space_folder_closed_meanwhile(uuid)': swap(
            `'reason', m.reason`,
            `'reason', 'RIGHT_LOST'`
          )
        }
      },
      check: async () => {
        const s = await space();
        const computer = await mount(s, s.owner);
        const [leaving, asking] = [await connect(), await connect()];
        try {
          await leaving.query('begin');
          await unmount(computer, {}, leaving);
          const answering = changes(computer, { missed: true }, asking);
          await waitsForLock(asking);
          await leaving.query('commit');
          const answer = await answering;
          return others({ changes: `${answer.kind} ${answer.reason}` }, 'closed UNMOUNTED');
        } finally {
          await Promise.all([leaving.close(), asking.close()]);
        }
      }
    }
  );
}
