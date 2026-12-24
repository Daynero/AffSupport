// The switch of one space, and what it takes with it: our own way back, so it must close everything that the
// folder has open and touch nothing that a person has made. And an upload that R2 has forgotten.
import {
  atOnce,
  channelOf,
  db,
  difference,
  expectation,
  file,
  folder,
  listPage,
  messagesIn,
  mirrors,
  mount,
  mountOnly,
  mountState,
  newToken,
  openMounts,
  person,
  proof,
  readList,
  removeMember,
  said,
  shownInFolder,
  shownInSoty,
  space,
  swap,
  trash,
  unmount,
  uuid
} from './lib.mjs';
import { others, STANDING, told } from './passes.mjs';
import { content, MIB, newR2, Program, word } from './program.mjs';
import { filesOf, leftovers, on } from './uploads.mjs';

const SESSION = 'public.service_space_folder_upload_session(text,text,uuid,integer,text,text,text)';
const SETTLE = 'private.space_folder_settle_rights(uuid)';
const STOP = 'private.space_folder_stop_uploads(uuid)';
const WAITS = 'private.space_folder_upload_waits(uuid,public.space_uploads)';
const ALLOWED = 'private.space_folder_allowed(uuid,uuid)';

const enable = (s, enabled, client = db) =>
  client.query('select public.service_space_folder_enable($1, $2)', [s.team, enabled]);

/** The sweeper of the spaces, which comes every minute, as far as this space needs it. */
async function sweep(s, r2) {
  await db.query('select public.service_expire_space_uploads(1000)');
  const waiting = await db.one('select public.service_claim_space_uncertain_uploads(200)');
  for (const { uploadId, teamId, key, r2UploadId } of waiting) {
    if (teamId !== s.team) continue;
    await r2.abortMultipart(key, r2UploadId);
    await db.query('select public.service_settle_space_uncertain_upload($1, true)', [uploadId]);
  }
}
/** `open`, `over` when only the sweeper has not come yet, or what it has become. */
const uploadState = id =>
  db.one(
    `select case when u.state = 'open' and u.expires_at <= now() then 'over' else u.state end
       from public.space_uploads u where u.id = $1`,
    [id]
  );

export async function switchProofs() {
  await proof('R2-FORGOT', 'R2 threw the parts away: the upload is over and its room is free', {
    old: { functions: { [SESSION]: swap('if u.r2_upload_id = p_lost then', 'if false then') } },
    check: async () => {
      const s = await space();
      const computer = await on(s);
      const bytes = await content(40 * MIB);
      const signing = { parts: bytes.parts.map(({ n, md5 }) => ({ n, md5 })) };
      for (const [path, more] of [
        ['/uploads/parts', signing],
        ['/uploads/complete', {}]
      ]) {
        const plan = await computer.start(bytes);
        const sent = await computer.send(plan, bytes);
        if (word(sent) !== 'ok') return `before R2 forgot it: ${word(sent, computer)}`;
        computer.r2.uploads.clear();
        const answer = await computer.ask(path, { id: plan.id, ...more });
        if (word(answer) !== 'UPLOAD_EXPIRED' || answer.status !== 409)
          return `${path}: ${answer.status} ${word(answer, computer)}`;
        const left = await leftovers(s, computer.r2);
        if (left) return `after ${path}: ${left}`;
      }
      const anew = await computer.save(bytes);
      if (word(anew) !== 'ok') return `under a new op: ${word(anew, computer)}`;
      if ((await filesOf(s)).size !== 1) return `${(await filesOf(s)).size} files out of one`;
      return (await leftovers(s, computer.r2)) ?? mirrors(s);
    }
  });

  await proof('OFF', 'switched off, every computer of the space is told so and closed', {
    old: {
      functions: {
        [SETTLE]: swap(
          `judged.answer in ('RIGHT_LOST', 'FOLDER_OFF')`,
          `judged.answer in ('RIGHT_LOST')`
        )
      }
    },
    check: async () => {
      const s = await space({ members: { editor: { role: 'editor' } } });
      const elsewhere = await space();
      const computers = [await mount(s, s.owner), await mount(s, s.people.editor)];
      const other = await mount(elsewhere, elsewhere.owner);
      await enable(s, false);
      for (const computer of computers) {
        const problem = others(await told(computer), 'closed FOLDER_OFF');
        if (problem) return problem;
      }
      if (await openMounts(s)) return `signals are still sent for ${await openMounts(s)} computers`;
      const state = await mountState(other);
      if (state !== 'active') return `a computer of another space is ${state}`;
      const again = await mountOnly(s, s.owner);
      return again.reason === 'FOLDER_OFF' ? null : `a new one: ${again.reason ?? again.kind}`;
    }
  });

  await proof('OFF-SIGNAL', 'the old channel hears who is closed, and is retired', {
    old: {
      functions: { [SETTLE]: swap('if cardinality(v_told) > 0 then', 'if false then') }
    },
    check: async () => {
      const s = await space({ members: { editor: { role: 'editor' } } });
      const computers = [await mount(s, s.owner), await mount(s, s.people.editor)];
      const channel = await channelOf(s);
      await enable(s, false);
      const last = (await messagesIn(channel)).at(-1);
      if (last?.event !== 'rights') return `the last word in the channel: ${last?.event}`;
      const named = [...(last.payload.lost ?? [])].sort().join();
      if (
        named !==
        computers
          .map(({ mountId }) => mountId)
          .sort()
          .join()
      )
        return `it names ${named || 'nobody'}`;
      return (await channelOf(s)) === channel ? 'the channel kept its name' : null;
    }
  });

  await proof('OFF-UPLOADS', 'switched off, no upload waits and no room is kept', {
    old: {
      functions: { [STOP]: swap(`u.state = 'open' and u.expires_at > now()`, 'false') }
    },
    check: async () => {
      const s = await space();
      const computer = await on(s);
      const bytes = await content(40 * MIB);
      const plan = await computer.start(bytes);
      await computer.send(plan, bytes, [1, 2]);
      // The connection broke before R2 was asked: this one has only its room.
      const early = new Program(computer.mounted, { r2: computer.r2, cutAt: 0, done: true });
      await early.start(await content(20 * MIB), { name: 'Other.txt' });
      const waiting = await leftovers(s, computer.r2);
      if (!waiting?.startsWith('2 uploads'))
        throw new Error(`there are not two uploads: ${waiting}`);
      await enable(s, false);
      const late = await computer.ask('/uploads/complete', { id: plan.id });
      if (late.status !== 403 || late.reason !== 'FOLDER_OFF')
        return `the rest of the file: ${late.status} ${word(late, computer)}`;
      await sweep(s, computer.r2);
      if ((await filesOf(s)).size) return 'half a file is in the space';
      return leftovers(s, computer.r2);
    }
  });

  await proof('OFF-OTHERS', 'an upload ends with its own computer, not with another one', {
    old: {
      functions: { [STOP]: swap(`m.device = w.device and m.state = 'active'`, 'false') }
    },
    check: async () => {
      const s = await space({ members: { editor: { role: 'editor' } } });
      const r2 = newR2();
      const mine = await mount(s, s.owner);
      const [stays, leaves, loses] = [
        new Program(mine, { r2 }),
        await on(s, { r2 }),
        new Program(await mount(s, s.people.editor), { r2 })
      ];
      const plans = new Map();
      const begun = { op: uuid() };
      const bytes = await content(40 * MIB);
      for (const computer of [stays, leaves, loses]) {
        const plan = await computer.start(bytes, computer === stays ? begun : {});
        const sent = await computer.send(plan, bytes, [1]);
        if (word(sent) !== 'ok') return `before anybody left: ${word(sent, computer)}`;
        plans.set(computer, plan.id);
      }
      const states = async () => {
        const all = [];
        for (const computer of [stays, leaves, loses])
          all.push(await uploadState(plans.get(computer)));
        return all.join(', ');
      };
      await removeMember(s, s.people.editor);
      if ((await states()) !== 'open, open, over')
        return `after somebody lost the right: ${await states()}`;
      // The same computer opens the folder anew; its upload is still its own.
      const { installation, host } = mine;
      const anew = new Program(await mount(s, s.owner, db, { installation, host }), { r2 });
      if ((await mountState(mine)) !== 'closed REPLACED')
        throw new Error(`the first opening is ${await mountState(mine)}`);
      await unmount(leaves.mounted);
      if ((await states()) !== 'open, over, over')
        return `after another computer left: ${await states()}`;
      const plan = await anew.start(bytes, begun);
      if (plan.id !== plans.get(stays) || plan.have?.join() !== '1')
        return `opened anew: ${word(plan, anew)}, ${JSON.stringify(plan)}`;
      await anew.send(plan, bytes);
      const done = await anew.ask('/uploads/complete', { id: plan.id });
      if (word(done) !== 'ok') return `the end of it: ${word(done, anew)}`;
      await sweep(s, r2);
      return (await leftovers(s, r2)) ?? mirrors(s);
    }
  });

  await proof('OFF-RACE', 'an upload that begins while the space is switched off keeps no room', {
    old: { functions: { [WAITS]: swap('if found then return', 'if true then return') } },
    check: async () => {
      const bytes = await content(20 * MIB);
      const both = async (computer, first, second) => {
        let answer;
        const upload = async client => {
          computer.client = client;
          answer = await computer.start(bytes);
          return {};
        };
        try {
          await atOnce(first ?? upload, second ?? upload);
        } finally {
          computer.client = db;
        }
        return answer;
      };

      // The switch was first: its computers are closed, and the upload does not see that yet.
      const s = await space();
      const computer = await on(s);
      const refused = await both(computer, async client => {
        await enable(s, false, client);
        await client.query('set constraints all immediate');
      });
      let left = await leftovers(s, computer.r2);
      if (left) return `the switch was first: ${left}`;
      if (refused.status !== 403 || refused.reason !== 'FOLDER_OFF')
        return `the switch was first: ${refused.status} ${word(refused, computer)}`;

      // The upload was first: the switch waits for it and finds it.
      const later = await space();
      const quick = await on(later);
      const plan = await both(quick, null, client => enable(later, false, client));
      if (word(plan) !== 'ok') return `the upload was first: ${word(plan, quick)}`;
      const state = await mountState(quick.mounted);
      if (state !== 'closed FOLDER_OFF')
        return `the upload was first, and its computer is ${state}`;
      await sweep(later, quick.r2);
      left = await leftovers(later, quick.r2);
      return left && `the upload was first: ${left}`;
    }
  });

  await expectation('OFF-CONTENT', 'nothing in the space changes when it is switched', async () => {
    const s = await space();
    const inside = await folder(s, 'Inside');
    await file(s, 'plan.txt', inside);
    await trash(s, await file(s, 'thrown away.txt'));
    const computer = await on(s);
    const saved = await computer.save(await content(1000), { parent: inside, name: 'saved.txt' });
    if (word(saved) !== 'ok') return word(saved, computer);
    await computer.start(await content(20 * MIB));
    const everything = async () =>
      (
        await db.rows(
          `select md5(m::text) as row from public.team_materials m where m.team_id = $1
           union all select md5(o::text) from public.space_objects o where o.team_id = $1 order by 1`,
          [s.team]
        )
      )
        .map(({ row }) => row)
        .join();
    const before = await everything();
    await enable(s, false);
    await sweep(s, computer.r2);
    if ((await everything()) !== before) return 'switched off, the space has changed';
    await enable(s, true);
    return (await everything()) === before ? null : 'switched on again, the space has changed';
  });

  await proof('ON-AGAIN', 'switched on again, no computer that was closed comes back', {
    old: {
      functions: {
        [STANDING]: swap(
          `when m.state = 'closed' then jsonb_build_object('kind', 'closed', 'reason', m.reason)`,
          ''
        )
      }
    },
    check: async () => {
      const s = await space();
      await file(s, 'plan.txt');
      const secret = newToken();
      const closed = await mount(s, s.owner, db, { secret });
      const channel = await channelOf(s);
      await enable(s, false);
      await enable(s, true);
      const page = await said(listPage(closed));
      if (page !== 'FOLDER_OFF') return `its old pass gets the list: ${page}`;
      const { installation, host } = closed;
      const reused = await said(mountOnly(s, s.owner, db, { installation, host, secret }));
      if (reused !== 'TOKEN_USED') return `its old token opens the folder: ${reused}`;
      if ((await mountState(closed)) !== 'closed FOLDER_OFF')
        return `it is ${await mountState(closed)}`;
      const anew = await mount(s, s.owner, db, { installation, host });
      if (anew.kind !== 'ok') return `with a new token: ${anew.reason ?? anew.kind}`;
      if (anew.channel === channel) return 'the new channel is the old one';
      const { items, refused } = await readList(place => listPage(anew, place));
      if (refused) return `its list: ${refused.reason ?? refused.kind}`;
      return difference(await shownInSoty(s), shownInFolder(s.root, items)) ?? mirrors(s);
    }
  });

  await proof('AVAILABLE', 'only who may edit hears that there is such a space', {
    // Any space that is there, whoever asks.
    old: {
      functions: {
        [ALLOWED]: swap(
          'not private.space_folder_person(p_team, p_user)',
          'not exists (select 1 from public.teams t where t.id = p_team)'
        )
      }
    },
    check: async () => {
      const members = { editor: { role: 'editor' }, viewer: { role: 'viewer' } };
      const s = await space({ members });
      const never = await space({ enabled: false });
      const stranger = await person();
      const answer = async (of, who) =>
        (await db.one('select public.service_space_folder_available($1, $2)', [who, of.team]))
          .folder;
      const hear = async (when, expected, of = s) => {
        for (const [who, right] of Object.entries({ ...expected, stranger: 'no_right' })) {
          const heard = await answer(of, who === 'stranger' ? stranger : of.people[who]);
          if (heard !== right) return `${when}, ${who} hears "${heard}", not "${right}"`;
        }
        return null;
      };
      const nowhere = await answer({ team: uuid() }, s.owner);
      if (nowhere !== 'no_right') return `about a space that is not there: "${nowhere}"`;
      const all = folder => ({ owner: folder, editor: folder, viewer: 'no_right' });
      let problem = await hear('switched on', all('available'));
      problem ??= await hear('never switched on', { owner: 'off' }, never);
      if (problem) return problem;
      await db.query(
        'update public.space_tariffs set ends_on = current_date - 10 where team_id = $1',
        [s.team]
      );
      problem = await hear('not paid for', all('blocked'));
      if (problem) return problem;
      await enable(s, false);
      return hear('switched off', all('off'));
    }
  });
}
