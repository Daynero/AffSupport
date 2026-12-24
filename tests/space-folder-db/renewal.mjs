// `/token/renew` and a repeated `/mount`: an answer that is lost on the way must cost nobody a sign-in, and
// a token that was given up must not live on.
import {
  changes,
  connect,
  db,
  file,
  listPage,
  mount,
  mountOnly,
  mountState,
  newHost,
  newToken,
  openMounts,
  proof,
  rename,
  renew,
  seqOf,
  space,
  swap,
  unmount,
  waitsForLock
} from './lib.mjs';
import { others, setTerm, STANDING, told } from './passes.mjs';

const RENEW = 'public.service_space_folder_renew(text,text,text)';
const MOUNT = 'public.service_space_folder_mount(uuid,uuid,text,text,text)';
const said = answer => [answer.kind, answer.reason].filter(Boolean).join(' ');
/** The same computer with another token in its hand. */
const holding = (computer, secret) => ({ ...computer, ...secret });
const daysLeft = expiresAt => Math.round((Date.parse(expiresAt) - Date.now()) / 86_400_000);
const endOldToken = computer =>
  db.query(
    `update private.space_folder_mounts set old_token_until = now() - interval '1 second'
      where id = $1 and old_token_until is not null`,
    [computer.mountId]
  );
const works = async computer => (await changes(computer)).kind === 'ok';

export async function renewalProofs() {
  await proof(
    'RENEW-LOST',
    'the answer to a renewal is lost: both tokens work, and asking again helps',
    {
      // One token at a time: the new one is good, the old one is gone.
      old: {
        functions: {
          [RENEW]: swap(
            `old_token_until = now() + interval '10 minutes'`,
            'old_token_until = now()'
          )
        }
      },
      check: async () => {
        const s = await space();
        await file(s, 'a.txt');
        const computer = await mount(s, s.owner);
        await setTerm(computer, '20 days');
        const secret = newToken();
        const first = await renew(computer, secret);
        if (first.kind !== 'ok' || daysLeft(first.expiresAt) !== 90)
          return `the renewal: ${JSON.stringify(first)}`;
        if (!(await works(computer))) return 'the old token stopped at once';
        for (const [which, from] of [
          ['the old token', computer],
          ['the new token', holding(computer, secret)]
        ]) {
          const again = await renew(from, secret);
          if (JSON.stringify(again) !== JSON.stringify(first))
            return `the same request with ${which}: ${JSON.stringify(again)}`;
        }
        return (await works(holding(computer, secret))) ? null : 'the new token does not work';
      }
    }
  );

  await proof('RENEW-ENDS', 'ten minutes later the old token is not known, and the new one works', {
    old: {
      functions: {
        [STANDING]: swap(
          'when m.token_hash <> p_token_hash and m.old_token_until <= now() then',
          'when false then'
        )
      }
    },
    check: async () => {
      const s = await space();
      const computer = await mount(s, s.owner);
      const secret = newToken();
      await renew(computer, secret);
      const minutes = await db.one(
        `select round(extract(epoch from old_token_until - now()) / 60)::int from private.space_folder_mounts where id = $1`,
        [computer.mountId]
      );
      if (minutes !== 10) return `the old token is good for ${minutes} minutes`;
      await endOldToken(computer);
      const problem =
        others(await told(computer), 'unknown') ??
        others({ renew: said(await renew(computer, newToken())) }, 'unknown');
      if (problem) return `the old token after its time: ${problem}`;
      const current = holding(computer, secret);
      if (!(await works(current))) return 'the new token stopped too';
      // Over is over, with whichever token it is asked: the files have to go.
      await unmount(current);
      return others(await told(computer), 'closed UNMOUNTED');
    }
  });

  await proof(
    'RENEW-SLEPT',
    'the answer is lost and the computer sleeps for an hour: its new token opens the folder, no sign-in',
    {
      // The ten minutes end the pass and not only the old token.
      old: {
        functions: {
          [STANDING]: swap(
            'when m.token_hash <> p_token_hash and m.old_token_until <= now() then',
            'when m.old_token_until <= now() then'
          )
        }
      },
      check: async () => {
        const s = await space();
        const id = await file(s, 'a.txt');
        const computer = await mount(s, s.owner);
        await setTerm(computer, '20 days');
        // The new token is on the disk before it is sent, so the lost answer takes nothing with it.
        const kept = newToken();
        const lost = await renew(computer, kept);
        await db.query(
          `update private.space_folder_mounts set old_token_until = old_token_until - interval '1 hour',
             expires_at = expires_at - interval '1 hour' where id = $1`,
          [computer.mountId]
        );
        await rename(s, id, 'while it slept.txt');

        const old = said(await changes(computer));
        if (old !== 'unknown') return `the old token after an hour: ${old}`;
        const awake = holding(computer, kept);
        const read = await changes(awake);
        if (read.kind !== 'ok') return `the new token after an hour: ${said(read)}`;
        if (read.items[0]?.name !== 'while it slept.txt')
          return 'it did not get what it had missed';
        const page = await listPage(awake);
        if (page.kind !== 'ok') return `the list with the new token: ${said(page)}`;
        // It never saw the new term. The same request says it, and does not start another one.
        const again = await renew(awake, kept);
        if (Date.parse(again.expiresAt) !== Date.parse(lost.expiresAt) - 3_600_000)
          return `the renewal asked again: ${JSON.stringify(again)}`;
        return (await openMounts(s)) === 1 && (await mountState(computer)) === 'active'
          ? null
          : 'it is not the same one computer any more';
      }
    }
  );

  await proof('RENEW-ONCE', 'a token that was given up cannot take the pass from the new one', {
    old: { functions: { [RENEW]: swap('m.token_hash <> p_token_hash or exists', 'exists') } },
    check: async () => {
      const s = await space();
      const [computer, other] = [await mount(s, s.owner), await mount(s, s.owner)];
      const secret = newToken();
      await renew(computer, secret);
      const third = await renew(computer, newToken());
      if (!(await works(holding(computer, secret))))
        return 'the new token was thrown out by the old one';
      if (said(third) !== 'refused TOKEN_USED') return `a third token: ${said(third)}`;
      for (const [whose, taken] of [
        ['the token of another computer', other],
        ['its own old token', computer]
      ]) {
        const answer = said(await renew(holding(computer, secret), taken));
        if (answer !== 'refused TOKEN_USED') return `${whose}: ${answer}`;
      }
      return (await works(other)) ? null : 'the other computer lost its pass';
    }
  });

  await proof('RENEW-TERM', 'a pass past its term is not renewed: the person signs in', {
    old: {
      functions: {
        [RENEW]: swap(
          `if v_standing ->> 'kind' <> 'ok' then`,
          `if v_standing ->> 'kind' <> 'ok' and not v_standing ? 'expired' then`
        )
      }
    },
    check: async () => {
      const s = await space({ members: { leaver: { role: 'editor' } } });
      const computer = await mount(s, s.owner);
      const elsewhere = said(await renew(computer, newToken(), { host: newHost() }));
      if (elsewhere !== 'unknown') return `on other hardware: ${elsewhere}`;
      await setTerm(computer, '-1 second');
      const late = said(await renew(computer, newToken()));
      if (late !== 'unknown') return `after its term: ${late}`;
      const closed = await mount(s, s.people.leaver);
      await unmount(closed);
      const over = said(await renew(closed, newToken()));
      return over === 'closed UNMOUNTED' ? null : `a closed computer: ${over}`;
    }
  });

  await proof('RENEW-UNPAID', 'a late payment does not end in a sign-in on every computer', {
    old: {
      functions: { [RENEW]: swap(`v_answer in ('RIGHT_LOST', 'FOLDER_OFF')`, `v_answer <> 'ok'`) }
    },
    check: async () => {
      const s = await space();
      const computer = await mount(s, s.owner);
      await db.query(
        `update public.space_tariffs set ends_on = current_date - 10 where team_id = $1`,
        [s.team]
      );
      if (said(await changes(computer)) !== 'refused SPACE_BLOCKED')
        throw new Error('the space is not blocked');
      const answer = await renew(computer, newToken());
      return answer.kind === 'ok' ? null : `the renewal: ${said(answer)}`;
    }
  });

  await proof('RENEW-TWICE', 'the same renewal twice at once has one answer', {
    old: {
      functions: {
        [RENEW]: swap(
          'x.old_token_hash = p_token_hash for update;',
          'x.old_token_hash = p_token_hash;'
        )
      }
    },
    check: async () => {
      const s = await space();
      const computer = await mount(s, s.owner);
      const secret = newToken();
      const [one, two] = [await connect(), await connect()];
      try {
        await one.query('begin');
        const first = await renew(computer, secret, {}, one);
        const waiting = renew(computer, secret, {}, two);
        await waitsForLock(two);
        await one.query('commit');
        const second = await waiting;
        return JSON.stringify(first) === JSON.stringify(second)
          ? null
          : `${JSON.stringify(first)} and ${JSON.stringify(second)}`;
      } finally {
        await Promise.all([one.close(), two.close()]);
      }
    }
  });

  await proof(
    'MOUNT-AGAIN',
    'the same opening asked again gets the same answer and stays one computer',
    {
      old: {
        functions: {
          [MOUNT]: swap('if not found then\n    with replaced', 'if true then\n    with replaced')
        }
      },
      check: async () => {
        const s = await space({ members: { colleague: { role: 'editor' } } });
        const secret = newToken();
        const first = await mountOnly(s, s.owner, db, { secret });
        const same = { installation: first.installation, host: first.host, secret };
        const ask = async (user, options, where = s) => {
          try {
            return await mountOnly(where, user, db, options);
          } catch (error) {
            return { kind: `error ${error.code}` };
          }
        };
        const again = await ask(s.owner, same);
        if (again.kind !== 'ok') return `the second time: ${said(again)}`;
        if (JSON.stringify(again) !== JSON.stringify(first))
          return 'the second answer is another one';
        if ((await openMounts(s)) !== 1) return `${await openMounts(s)} computers instead of one`;
        if ((await mountState(first)) !== 'active') return 'asking again closed the folder';

        // The same token for anything else is a mistake, and it takes nobody's folder.
        const elsewhere = await space();
        const taken = {
          'another person': await ask(s.people.colleague, same),
          'other hardware': await ask(s.owner, { ...same, host: newHost() }),
          'another space': await ask(elsewhere.owner, same, elsewhere)
        };
        await unmount(first);
        taken['a computer that has left'] = await ask(s.owner, same);
        const wrong = Object.entries(taken).filter(
          ([, answer]) => said(answer) !== 'refused TOKEN_USED'
        );
        if (wrong.length) return wrong.map(([who, answer]) => `${who}: ${said(answer)}`).join('; ');
        return (await seqOf(s)) === Number(first.seq) ? null : 'asking again changed the space';
      }
    }
  );
}
