// The bytes of a file through the folder: a new one, a new version, two people at once, and a connection
// that breaks at any moment. The requests go through the edge function itself; only R2 is not real.
import {
  atOnce,
  db,
  expectation,
  file,
  folder,
  mirrors,
  mount,
  object,
  proof,
  purge,
  Reader,
  removeMember,
  space,
  swap,
  trash,
  unmount,
  uuid
} from './lib.mjs';
import { catalog } from './items.mjs';
import { content, MIB, newR2, Program, readAddress, word } from './program.mjs';

const PLACE =
  'private.space_folder_place(private.space_folder_mounts,private.space_folder_uploads)';
const OWN_LINE = 'private.space_folder_own_line(uuid,text,uuid,text,text,timestamp with time zone)';
const CLOSE = 'private.space_folder_upload_close(public.space_uploads,text)';
const UPLOAD_OF = 'private.space_folder_upload_of(text,uuid)';
const BEGIN = 'private.space_folder_begin(text,text,text,jsonb,text)';
const START =
  'public.service_space_folder_upload(text,text,text,uuid,text,bigint,text,text,timestamp without time zone,jsonb,uuid,text,boolean)';
const SESSION = 'public.service_space_folder_upload_session(text,text,uuid,integer,text,text,text)';
const DOWNLOAD = 'public.service_space_folder_download(text,text,uuid,text)';

export const edits =
  (...all) =>
  source =>
    all.reduce((text, edit) => edit(text), source);

/** How the team's pool asks whether the share of a person has room, in the upload of a folder. */
const SHARE_ASKS =
  '    v_refused constant jsonb := private.space_upload_refusal(m.team_id, m.user_id,';

/** The files of the space, whatever their state: {id: {name, parent, state, content}}. */
export const filesOf = async s =>
  new Map(
    (
      await db.rows(
        `select m.id, m.name, m.parent_folder_id as parent, m.lifecycle as state, o.content_id as content
           from public.team_materials m left join public.space_objects o on o.id = m.space_object_id
          where m.team_id = $1 and m.kind = 'file'`,
        [s.team]
      )
    ).map(({ id, ...row }) => [id, row])
  );
/** What an upload that is over must not leave behind. */
export async function leftovers(s, r2, { orphans = 0 } = {}) {
  const [{ open: waiting, held }] = await db.rows(
    `select (select count(*)::integer from public.space_uploads u where u.team_id = $1 and u.state = 'open') as open,
            private.space_reserved_bytes($1)::float8 as held`,
    [s.team]
  );
  if (waiting) return `${waiting} uploads still wait`;
  if (held) return `${held} bytes are still kept`;
  return r2.uploads.size > orphans ? `${r2.uploads.size} uploads are open in R2` : null;
}
/** How much this space may hold in all. */
export const capacity = (s, bytes) =>
  db.query(
    `insert into public.storage_r2_pilots (user_id, max_space_bytes) values ($1, $2)
     on conflict (user_id) do update set max_space_bytes = excluded.max_space_bytes`,
    [s.owner, bytes]
  );
/** The clock of an upload is moved: `left` hours until it is over. */
async function hoursLeft(id, left) {
  const over = `now() + make_interval(mins => ${Math.round(left * 60)})`;
  await db.query(`update public.space_uploads set expires_at = ${over} where id = $1`, [id]);
  await db.query(
    `update public.space_storage_reservations set expires_at = ${over} where operation_id = $1`,
    [id]
  );
}
const named = (s, name, language = 'uk') =>
  db.query('update public.profiles set display_name = $2, language = $3 where id = $1', [
    s.owner,
    name,
    language
  ]);
export const on = async (s, options) => new Program(await mount(s, s.owner), options);

export async function uploadProofs() {
  // The daily cleaning would come in between; it is asked for by name where it is meant.
  await db.query(
    `select cron.alter_job(job_id := jobid, active := false) from cron.job where command like '%space_folder%'`
  );
  await expectation('UP-NEW', 'a new file is in Soty with all that a file has there', async () => {
    const s = await space();
    const inside = await folder(s, 'Inside');
    const computer = await on(s);
    const reader = await new Reader(s).start();
    const video = await content(40 * MIB);
    const made = await computer.save(video, {
      name: 'Відео.mp4',
      parent: inside,
      type: 'video/mp4'
    });
    if (word(made) !== 'ok') return `the upload: ${word(made, computer)}`;
    const { item } = made;
    if (!made.done || !made.complete || made.items.length !== 1 || made.seq !== made.prev + 1)
      return `the answer: ${JSON.stringify(made)}`;
    if (
      item.title !== 'Відео.mp4' ||
      item.parentId !== inside ||
      item.contentV !== video.id ||
      Number(item.size) !== video.size
    )
      return `the row: ${JSON.stringify(item)}`;
    if (computer.r2.sent !== 3) return `${computer.r2.sent} parts were sent, not 3`;
    const [row] = await db.rows(
      'select category, mime_type, file_extension from public.team_materials where id = $1',
      [item.id]
    );
    if (row.category !== 'video' || row.mime_type !== 'video/mp4' || row.file_extension !== 'mp4')
      return `in Soty it is ${JSON.stringify(row)}`;
    const small = await content(1000);
    const nothing = await content(0);
    for (const [name, bytes] of [
      ['small.txt', small],
      ['empty.txt', nothing]
    ]) {
      const saved = await computer.save(bytes, { name });
      if (word(saved) !== 'ok' || Number(saved.item.size) !== bytes.size)
        return `${name}: ${word(saved, computer)}`;
    }
    const md5 = await db.one(
      'select md5 from public.space_objects where team_id = $1 and content_id = $2',
      [s.team, small.id]
    );
    if (md5 !== small.parts[0].md5) return 'the MD5 of a file of one part is not kept';
    const used = Number(await db.one('select private.space_used_bytes($1)', [s.team]));
    if (used !== video.size + small.size) return `${used} bytes are used`;
    return (await leftovers(s, computer.r2)) ?? mirrors(s, reader);
  });

  await proof('UP-COPY', 'a copy of a file is another file, and none of its bytes moves', {
    // As the web does it: the same content in the space is the same file.
    old: {
      functions: {
        [PLACE]: edits(
          swap('if w.may_exist then', 'if true then'),
          swap('x.parent_id = w.parent_id and x.kind', 'x.content_v = w.content_v and x.kind'),
          swap('and private.space_folder_key(w.name) in (x.alias_key, x.name_key)', '')
        )
      }
    },
    check: async () => {
      const s = await space();
      const computer = await on(s);
      const bytes = await content(40 * MIB);
      const first = await computer.save(bytes);
      if (word(first) !== 'ok') return `the first: ${word(first, computer)}`;
      const second = await computer.save(bytes, { name: 'Plan copy.txt' });
      if (word(second) !== 'ok') return `the copy: ${word(second, computer)}`;
      if (second.item.id === first.item.id) return 'the copy is the same file';
      if (computer.r2.sent !== 3) return 'the bytes went once more';
      // Nobody keeps the content any more, and R2 has not deleted it yet.
      for (const { item } of [first, second]) {
        await trash(s, item.id);
        await purge(s, item.id);
      }
      const third = await computer.save(bytes, { name: 'Plan again.txt' });
      if (word(third) !== 'ok') return `after both were deleted: ${word(third, computer)}`;
      const state = await db.one(
        'select state from public.space_objects where team_id = $1 and content_id = $2',
        [s.team, bytes.id]
      );
      if (state !== 'committed') return `the content of a live file is ${state}`;
      const byTheWeb = await content(1000);
      await object(s, byTheWeb.id);
      const fourth = await computer.save(byTheWeb, { name: 'Of the web.txt' });
      if (word(fourth) !== 'ok') return `what the web has brought: ${word(fourth, computer)}`;
      if (computer.r2.sent !== 3) return 'the bytes went although the space has them';
      return (await leftovers(s, computer.r2)) ?? mirrors(s);
    }
  });

  await proof('UP-CUT', 'a connection cut after any step ends in one file and one new version', {
    old: { client: 'a new op for every try' },
    check: async ({ rule }) => {
      const [first, second] = [await content(40 * MIB), await content(20 * MIB)];
      for (const done of [false, true])
        for (let cutAt = 0; ; cutAt += 1) {
          const s = await space();
          const computer = await on(s, { cutAt, done });
          const where = `cut ${done ? 'after' : 'before'} step ${cutAt}`;
          const forget = rule !== undefined;
          const made = await computer.save(first, { forget });
          if (word(made) !== 'ok') return `${where}, a new file: ${word(made, computer)}`;
          const { id } = made.item;
          const next = await computer.save(second, { item: id, base: first.id, forget });
          if (word(next) !== 'ok') return `${where}, a new version: ${word(next, computer)}`;
          const files = await filesOf(s);
          if (files.size !== 1) return `${where}: ${files.size} files out of one`;
          if (files.get(id)?.content !== second.id) return `${where}: the file has the old text`;
          // Between "R2 has opened an upload" and "the database knows it" one can be forgotten. It has no
          // part, and R2 drops it by itself.
          const left = await leftovers(s, computer.r2, { orphans: 1 });
          if (left) return `${where}: ${left}`;
          if ([...computer.r2.uploads.values()].some(({ parts }) => parts.size))
            return `${where}: parts nobody knows about are left in R2`;
          const problem = await mirrors(s);
          if (problem) return `${where}: ${problem}`;
          if (!computer.wasCut) break;
        }
      return null;
    }
  });

  await proof(
    'UP-VERSION',
    'a new version takes the place of the old one, and not before it is here',
    {
      old: { functions: { [PLACE]: swap('e.content_v = w.base_v', 'false') } },
      check: async () => {
        const s = await space();
        const computer = await on(s);
        const reader = await new Reader(s).start();
        const [first, second] = [await content(1000), await content(20 * MIB)];
        const { item } = await computer.save(first);
        let meanwhile;
        const saved = await computer.save(second, {
          item: item.id,
          base: first.id,
          between: async () => {
            meanwhile = (await filesOf(s)).get(item.id).content;
          }
        });
        if (word(saved) !== 'ok') return word(saved, computer);
        if (meanwhile !== first.id) return 'the old version was gone before the new one was there';
        if (saved.conflict) return `it lies beside, as "${saved.conflict.title}"`;
        if (saved.item.id !== item.id || saved.item.contentV !== second.id)
          return `the answer: ${JSON.stringify(saved.item)}`;
        if (saved.item.title !== item.title) return `it is called "${saved.item.title}" now`;
        if ((await filesOf(s)).size !== 1) return 'there is more than one file';
        const kept = await db.one(
          'select state from public.space_objects where team_id = $1 and content_id = $2',
          [s.team, first.id]
        );
        // The word of the owner: the version that was replaced is not kept.
        if (kept === 'committed') return 'the old version still takes room';
        return (await leftovers(s, computer.r2)) ?? mirrors(s, reader);
      }
    }
  );

  await proof('UP-CONFLICT', 'two people save one file: both texts are there, whoever is last', {
    old: { functions: { [PLACE]: swap('e.content_v = w.base_v', 'true') } },
    check: async () => {
      const s = await space();
      await named(s, 'Tester: one/two');
      const one = await on(s);
      const two = await on(s, { r2: one.r2 });
      const [first, faster, slower, late] = [
        await content(1000),
        await content(2000),
        await content(20 * MIB),
        await content(3000)
      ];
      const { item } = await one.save(first);
      const change = { item: item.id, base: first.id };
      // The slower one starts first, when nobody has changed anything yet.
      const saved = await two.save(slower, {
        ...change,
        between: async () => {
          const quick = await one.save(faster, change);
          if (word(quick) !== 'ok') throw new Error(word(quick, one));
        }
      });
      if (word(saved) !== 'ok') return word(saved, two);
      const files = await filesOf(s);
      if (files.get(item.id).content !== faster.id) return 'the faster text is overwritten';
      if (files.size !== 2) return `${files.size} files, not 2`;
      if (saved.item.contentV !== faster.id)
        return 'the answer does not show what the file has now';
      const title = 'Plan (Tester one two, 23 груд. 15.04).txt';
      if (saved.conflict?.title !== title || saved.conflict.contentV !== slower.id)
        return `beside it: ${JSON.stringify(saved.conflict)}`;
      // A stale version is known before a byte moves, too. In the other language, and without a name.
      await named(s, '  ', 'en');
      const again = await two.save(late, { ...change, savedAt: '2026-05-03T07:08:09' });
      if (again.conflict?.title !== 'Plan (3 May 07.08).txt')
        return `the third text: ${word(again, two)} ${JSON.stringify(again.conflict)}`;
      return (await leftovers(s, one.r2)) ?? mirrors(s);
    }
  });

  await proof('UP-OWN-LINE', 'one computer saves again before it hears of its last save', {
    old: {
      functions: { [OWN_LINE]: swap('if step.replaced_v = p_base then return true; end if;', '') }
    },
    check: async () => {
      const s = await space();
      const one = await on(s);
      const two = await on(s, { r2: one.r2 });
      const texts = await Promise.all(Array.from({ length: 8 }, (_, n) => content(1000 + n)));
      const { item } = await one.save(texts[0]);
      const save = (computer, n, base, more) =>
        computer.save(texts[n], { item: item.id, base: texts[base].id, ...more });
      const now = async () => (await filesOf(s)).get(item.id).content;
      // Each from the version that lay on the disk when the person began.
      for (const n of [1, 2, 3]) {
        const saved = await save(one, n, 0);
        if (word(saved) !== 'ok' || saved.conflict || (await now()) !== texts[n].id)
          return `save ${n} in a row: ${word(saved, one)}, beside: ${saved.conflict?.title}`;
      }
      // An older text that arrives after a newer one does not take its place.
      const slow = await save(one, 4, 3, { between: () => save(one, 5, 3) });
      if (!slow.conflict || (await now()) !== texts[5].id)
        return `an older text came late: ${word(slow, one)}, beside: ${slow.conflict?.title}`;
      // Somebody else's version in between is not one's own work.
      await save(two, 6, 5);
      const after = await save(one, 7, 5);
      if (!after.conflict || (await now()) !== texts[6].id)
        return `after somebody else: ${word(after, one)}, beside: ${after.conflict?.title}`;
      return (await leftovers(s, one.r2)) ?? mirrors(s);
    }
  });

  await proof('UP-EXISTING', 'a file that may be in Soty already is not put there twice', {
    old: { functions: { [PLACE]: swap('if w.may_exist then', 'if false then') } },
    check: async () => {
      const s = await space();
      await named(s, 'Tester');
      const one = await on(s);
      const two = await on(s, { r2: one.r2 });
      const [bytes, other] = [await content(1000), await content(2000)];
      const { item } = await one.save(bytes);
      const same = await two.save(bytes, { mayExist: true });
      if (word(same) !== 'ok') return word(same, two);
      if (!same.existing || same.item.id !== item.id || (await filesOf(s)).size !== 1)
        return `the same file once more: ${JSON.stringify(same.item)}`;
      const beside = await two.save(other, { mayExist: true });
      if (beside.conflict?.title !== 'Plan (Tester, 23 груд. 15.04).txt')
        return `another file of this name: ${word(beside, two)} ${beside.conflict?.title}`;
      if (beside.item.id !== item.id || beside.existing) return 'the answer names another file';
      // Without the question a new file is a new file, under the same name as well.
      const plain = await two.save(bytes);
      if (plain.existing || plain.item.title !== 'Plan.txt' || (await filesOf(s)).size !== 3)
        return `a new file of the same name: ${JSON.stringify(plain.item)}`;
      return (await leftovers(s, one.r2)) ?? mirrors(s);
    }
  });

  await proof('UP-PARENT', 'the folder is thrown away while the bytes go: they need not go again', {
    old: {
      functions: {
        [PLACE]: swap(
          'if private.space_live_folder(m.team_id, w.parent_id) is null then',
          'if false then'
        )
      }
    },
    check: async () => {
      const s = await space();
      const inside = await folder(s, 'Inside');
      const computer = await on(s);
      const bytes = await content(40 * MIB);
      const lost = await computer.save(bytes, {
        parent: inside,
        between: () => trash(s, inside)
      });
      if (word(lost) !== 'PARENT_GONE')
        return `into a folder in the trash: ${word(lost, computer)}`;
      if ((await filesOf(s)).size) return 'the file is there after a refusal';
      const elsewhere = await computer.ask('/uploads/complete', { id: lost.id, parent: s.root });
      if (word(elsewhere) !== 'ok') return `into another folder: ${word(elsewhere, computer)}`;
      if (elsewhere.item.parentId !== s.root) return 'it went somewhere else';
      if (computer.r2.sent !== 3) return `${computer.r2.sent} parts were sent, not 3`;
      return (await leftovers(s, computer.r2)) ?? mirrors(s);
    }
  });

  await proof('UP-THROWN', 'a file somebody threw away is saved: the new text is in sight', {
    old: {
      functions: {
        [PLACE]: swap(
          'private.space_folder_nearest_live(m.team_id, coalesce(e.parent_id, w.parent_id))',
          'coalesce(e.parent_id, w.parent_id)'
        )
      }
    },
    check: async () => {
      const s = await space();
      await named(s, 'Tester');
      const [outer, inner] = [await folder(s, 'Outer'), await folder(s, 'Other')];
      const computer = await on(s);
      const first = await content(1000);
      const { item } = await computer.save(first, { parent: outer });
      const save = async size =>
        computer.save(await content(size), { item: item.id, base: first.id, parent: inner });
      const thrownInto = async (what, answer, parent) => {
        if (word(answer) !== 'ok') return `${what}: ${word(answer, computer)}`;
        const put = answer.conflict;
        if (put?.parentId !== parent || put.title !== 'Plan (Tester, 23 груд. 15.04).txt')
          return `${what}, the new text: ${JSON.stringify(put)}`;
        return null;
      };
      await trash(s, item.id);
      const alone = await save(2000);
      let problem = await thrownInto('the file is in the trash', alone, outer);
      if (problem) return problem;
      const old = (await filesOf(s)).get(item.id);
      if (old.state === 'active' || old.content !== first.id)
        return `what was thrown away is ${JSON.stringify(old)}`;
      await trash(s, outer);
      problem = await thrownInto('its folder is in the trash', await save(3000), s.root);
      if (problem) return problem;
      for (const id of [item.id, outer]) await purge(s, id);
      const last = await save(4000);
      problem = await thrownInto('it is deleted for good', last, s.root);
      if (problem) return problem;
      if (last.item.state !== 'gone') return `the deleted file is ${JSON.stringify(last.item)}`;
      return (await leftovers(s, computer.r2)) ?? mirrors(s);
    }
  });

  await proof('UP-ROOM', 'an upload that is over leaves its room before the program hears of it', {
    old: {
      functions: {
        [CLOSE]: swap('if u.r2_upload_id is not null and exists (', 'if false and exists (')
      }
    },
    check: async () => {
      const s = await space();
      await capacity(s, 60 * MIB);
      const computer = await on(s);
      const bytes = await content(40 * MIB);
      const request = { op: uuid() };
      const plan = await computer.start(bytes, request);
      if (word(plan) !== 'ok') return word(plan, computer);
      await computer.send(plan, bytes, [1]);
      await hoursLeft(plan.id, -1);
      const over = await computer.start(bytes, request);
      if (word(over) !== 'UPLOAD_EXPIRED') return `after a day of silence: ${word(over)}`;
      let left = await leftovers(s, computer.r2);
      if (left) return `after a day of silence: ${left}`;
      const anew = await computer.save(bytes);
      if (word(anew) !== 'ok') return `the same file at once: ${word(anew, computer)}`;

      // The person changed their mind.
      const other = await content(20 * MIB);
      const second = { op: uuid() };
      const dropped = await computer.start(other, second);
      for (const time of ['once', 'twice']) {
        const answer = await computer.ask('/uploads/abort', { id: dropped.id });
        if (word(answer) !== 'ok') return `dropped ${time}: ${word(answer, computer)}`;
      }
      left = await leftovers(s, computer.r2);
      if (left) return `after it was dropped: ${left}`;
      if (word(await computer.start(other, second)) !== 'UPLOAD_GONE')
        return 'a dropped upload goes on';
      const done = await computer.save(other, { name: 'Other.txt' });
      const { id } = (
        await db.rows(
          `select id from private.space_folder_uploads where team_id = $1 and material_id = $2`,
          [s.team, done.item?.id]
        )
      )[0];
      if (word(await computer.ask('/uploads/abort', { id })) !== 'UPLOAD_DONE')
        return 'a finished upload can be dropped';

      // The sweeper of the web was faster, and then R2 did not answer.
      await capacity(s, 100 * MIB);
      const third = await computer.start(await content(39 * MIB));
      await hoursLeft(third.id, -1);
      await db.query('select public.service_expire_space_uploads(1000)');
      const { r2 } = computer;
      r2.abortMultipart = async () => {
        throw r2.failure('STORAGE_UNAVAILABLE');
      };
      const parts = [{ n: 1, md5: '0'.repeat(32) }];
      const ask = () => computer.ask('/uploads/parts', { id: third.id, parts });
      if (word(await ask()) !== 'UPLOAD_EXPIRED') return 'the sweeper closed it, and it goes on';
      if ((await leftovers(s, r2)) === null)
        return 'the room is free while R2 may still hold the parts';
      delete r2.abortMultipart;
      if (word(await ask()) !== 'UPLOAD_EXPIRED') return 'an upload that is over has come back';
      return leftovers(s, r2);
    }
  });

  await proof('UP-TERM', 'a new part gives the upload another day, a question does not', {
    old: { functions: { [SESSION]: swap('if p_have > w.parts_have then', 'if p_have >= 0 then') } },
    check: async () => {
      const s = await space();
      const computer = await on(s);
      const bytes = await content(40 * MIB);
      const request = { op: uuid() };
      const plan = await computer.start(bytes, request);
      const hours = async () => {
        const again = await computer.start(bytes, request);
        if (word(again) !== 'ok') throw new Error(word(again, computer));
        const kept = await db.one(
          'select expires_at from public.space_storage_reservations where operation_id = $1',
          [plan.id]
        );
        if (Math.abs(kept.getTime() - Date.parse(again.expiresAt)) > 1000)
          throw new Error('the room is kept for another time');
        return Math.round((Date.parse(again.expiresAt) - Date.now()) / 360_000) / 10;
      };
      await hoursLeft(plan.id, 2);
      let left = await hours();
      if (left !== 2) return `a question without a new part: ${left} hours are left, not 2`;
      await computer.send(plan, bytes, [1]);
      left = await hours();
      if (left !== 24) return `after a part: ${left} hours are left, not 24`;
      await hoursLeft(plan.id, 2);
      left = await hours();
      if (left !== 2) return `the same part again: ${left} hours are left, not 2`;
      await db.query(
        `update public.space_uploads set created_at = now() - interval '6 days 12 hours' where id = $1`,
        [plan.id]
      );
      await computer.send(plan, bytes, [2]);
      left = await hours();
      return left === 12 ? null : `on the seventh day: ${left} hours are left, not 12`;
    }
  });

  await proof('UP-REFUSED', 'what cannot be taken is refused before a byte moves', {
    old: {
      functions: {
        // The share of a person in the team's pool (20270331100000) asks for the same room after it.
        [START]: edits(
          swap('if p_bytes > v_free then', 'if false then'),
          swap(
            `may not.\n  declare\n${SHARE_ASKS} p_bytes,`,
            `may not.\n  declare\n${SHARE_ASKS} 0::bigint,`
          )
        )
      }
    },
    check: async () => {
      const s = await space();
      await capacity(s, 50 * MIB);
      const computer = await on(s);
      const [big, more, bigger] = [
        await content(40 * MIB),
        await content(20 * MIB),
        await content(45 * MIB)
      ];
      const { item } = await computer.save(big);
      const request = { op: uuid(), name: 'More.txt' };
      const full = await computer.start(more, request);
      if (word(full) !== 'QUOTA') return `a file without room: ${word(full, computer)}`;
      if (full.need !== 20 * MIB || full.free !== 10 * MIB)
        return `needed ${full.need}, free ${full.free}`;
      // A new version gets the room of the old one.
      const version = await computer.save(bigger, { item: item.id, base: big.id });
      if (word(version) !== 'ok' || version.conflict)
        return `a version that fits: ${word(version, computer)}`;
      await trash(s, item.id);
      await purge(s, item.id);
      const now = await computer.save(more, request);
      if (word(now) !== 'ok') return `the same request when there is room: ${word(now, computer)}`;

      const deep = [s.root];
      while (deep.length <= 64) deep.push(await folder(s, `Level ${deep.length}`, deep.at(-1)));
      const gone = await folder(s, 'Gone');
      await trash(s, gone);
      const small = await content(10);
      const limit = 107_374_182_400;
      for (const [what, bytes, file, error] of [
        ['a file of more than 100 GiB', { size: limit + 1, id: small.id }, {}, 'TOO_LARGE'],
        ['the name of a system file', small, { name: '.DS_Store' }, 'BAD_NAME'],
        ['below the last level', small, { parent: deep[64] }, 'TOO_DEEP'],
        ['into the trash', small, { parent: gone }, 'PARENT_GONE'],
        ['a text for a folder', small, { item: deep[1], base: small.id }, 'BAD_UPLOAD'],
        ['a used key', small, request, 'OP_REUSED']
      ]) {
        const answer = await computer.start(bytes, file);
        if (word(answer) !== error) return `${what}: ${word(answer, computer)}`;
        if (error === 'TOO_LARGE' && answer.max !== limit) return `the most is ${answer.max}`;
      }
      return (await leftovers(s, computer.r2)) ?? mirrors(s);
    }
  });

  await proof('UP-RETURN-ROOM', 'a file that comes back after it was erased needs room too', {
    old: {
      functions: {
        // Both the folder and the share of a person (20270331100000) ask about erased content.
        [START]: edits(
          swap("if o.state <> 'committed' then", 'if false then'),
          swap('if o.usage_category is null then', 'if false then')
        )
      }
    },
    check: async () => {
      const s = await space();
      await capacity(s, 50 * MIB);
      const computer = await on(s);
      const [erased, other] = [await content(40 * MIB), await content(30 * MIB)];
      const first = await computer.save(erased);
      await trash(s, first.item.id);
      await purge(s, first.item.id);
      const second = await computer.save(other);
      if (word(second) !== 'ok') return `its room is not free: ${word(second, computer)}`;
      // Its bytes still lie in storage, out of the plan. The folder gives it back.
      const request = { op: uuid(), name: 'Back.txt' };
      const full = await computer.start(erased, request);
      if (word(full) !== 'QUOTA') return `a full space took it back: ${word(full, computer)}`;
      if (full.need !== 40 * MIB || full.free !== 20 * MIB)
        return `needed ${full.need}, free ${full.free}`;
      await trash(s, second.item.id);
      await purge(s, second.item.id);
      const sent = computer.r2.uploads.size;
      const back = await computer.start(erased, request);
      if (word(back) !== 'ok' || !back.done)
        return `there is room and its bytes are here: ${word(back, computer)}`;
      if (computer.r2.uploads.size !== sent) return 'its bytes were asked for again';
      return (await leftovers(s, computer.r2)) ?? mirrors(s);
    }
  });

  await expectation(
    'UP-CHECKSUM',
    'what came is not what was declared: nothing in Soty, and the same request goes on',
    async () => {
      const s = await space();
      const computer = await on(s);
      const { r2 } = computer;
      const [bytes, changed] = [await content(40 * MIB), await content(40 * MIB)];
      const request = { op: uuid() };
      const plan = await computer.start(bytes, request);
      const complete = () => computer.ask('/uploads/complete', { id: plan.id });
      await computer.send(plan, bytes, [1]);
      const early = await complete();
      if (word(early) !== 'PARTS_MISSING' || String(early.have) !== '1')
        return `one part of three: ${word(early)}, have ${early.have}`;
      // The file was changed while it was sent.
      await computer.send(plan, changed, [2]);
      await computer.send(plan, bytes, [3]);
      const [before] = r2.uploads.keys();
      const wrong = await complete();
      if (word(wrong) !== 'CHECKSUM' || wrong.status !== 422) return `mixed parts: ${word(wrong)}`;
      if (r2.objects.size || (await filesOf(s)).size) return 'a file of two texts is there';
      if (r2.uploads.has(before) || r2.uploads.size !== 1) return 'the wrong parts are kept';
      const anew = await computer.start(bytes, request);
      if (anew.id !== plan.id || anew.have.length) return `the plan: ${JSON.stringify(anew)}`;
      // A part of another size than its place has does not count.
      const short = { parts: [{ ...bytes.parts[0], bytes: 5 }] };
      await computer.send(anew, short, [1]);
      const cut = await computer.start(bytes, request);
      if (cut.have.length) return 'a short part counts';
      // R2 drops the parts of an old upload by itself.
      r2.uploads.clear();
      const saved = await computer.save(bytes, request);
      if (word(saved) !== 'ok' || saved.item.contentV !== bytes.id)
        return `after R2 has lost the parts: ${word(saved, computer)}`;
      return (await leftovers(s, r2)) ?? mirrors(s);
    }
  );

  await proof('UP-CATALOG', 'the video of a live catalog is not swapped behind its feed', {
    old: {
      functions: {
        [PLACE]: edits(
          swap('and not private.space_material_in_live_catalog(m.team_id, w.item_id)', ''),
          swap(
            'and not exists (select 1 from private.space_catalog_holds(m.team_id, array[w.item_id]))',
            ''
          )
        )
      }
    },
    check: async () => {
      const s = await space();
      const computer = await on(s);
      for (const [link, tie] of [
        ['lies beside it', async () => undefined],
        [
          'is made from it',
          (id, video) =>
            db.query(
              'update public.team_product_catalogs set video_material_id = $2 where material_id = $1',
              [id, video]
            )
        ]
      ]) {
        const first = await content(1000);
        const made = await computer.save(first, { name: `${link}.mp4`, type: 'video/mp4' });
        const { id } = made.item;
        const of = await catalog(s, `Catalog that ${link}`, id);
        await tie(of, id);
        const next = async () => computer.save(await content(2000), { item: id, base: first.id });
        const saved = await next();
        if (word(saved) !== 'ok') return `a catalog ${link}: ${word(saved, computer)}`;
        if ((await filesOf(s)).get(id).content !== first.id)
          return `a catalog ${link}, and has another video than its feed`;
        if (!saved.conflict) return `a catalog ${link}: the new video is nowhere`;
        // The catalog in the trash holds nothing.
        await trash(s, of);
        const free = await next();
        if (free.conflict || (await filesOf(s)).get(id).content === first.id)
          return `without the catalog that ${link}: ${word(free, computer)}`;
      }
      return mirrors(s);
    }
  });

  await proof(
    'UP-WHOSE',
    'an upload belongs to one computer, and its right is asked at the end too',
    {
      old: {
        functions: { [UPLOAD_OF]: swap('m.team_id = w.team_id and m.device = w.device', 'true') }
      },
      check: async () => {
        const s = await space({ members: { editor: { role: 'editor' } } });
        const elsewhere = await space();
        const r2 = newR2();
        const mine = new Program(await mount(s, s.people.editor), { r2 });
        const bytes = await content(20 * MIB);
        const plan = await mine.start(bytes);
        if (word(plan) !== 'ok') return word(plan, mine);
        const strangers = {
          'another computer of the space': await on(s, { r2 }),
          'a computer of another space': await on(elsewhere, { r2 })
        };
        for (const [who, stranger] of Object.entries(strangers))
          for (const [path, more] of [
            ['/uploads/parts', { parts: [{ n: 1, md5: bytes.parts[0].md5 }] }],
            ['/uploads/complete', {}],
            ['/uploads/abort', {}]
          ]) {
            const answer = await stranger.ask(path, { id: plan.id, ...more });
            if (word(answer) !== 'UPLOAD_GONE') return `${who}, ${path}: ${word(answer, stranger)}`;
          }
        await mine.send(plan, bytes);
        await removeMember(s, s.people.editor);
        const late = await mine.ask('/uploads/complete', { id: plan.id });
        if (late.status !== 403) return `a person who left the space: ${late.status} ${word(late)}`;
        return (await filesOf(s)).size ? 'the file is there after all' : null;
      }
    }
  );

  await proof('UP-AT-ONCE', 'two computers end at the same moment, and one asks twice', {
    old: {
      functions: {
        [BEGIN]: swap(
          'perform 1 from public.teams t where t.id = mount.team_id for no key update;',
          ''
        )
      }
    },
    check: async () => {
      const s = await space();
      const one = await on(s);
      const other = await on(s, { r2: one.r2 });
      const again = new Program(one.mounted, { r2: one.r2 });
      const bytes = await content(20 * MIB);
      /** The first answers and keeps its transaction until the second one waits. */
      const together = async (first, second, ask) => {
        const answers = [];
        await atOnce(
          async client => {
            first.client = client;
            answers.push(await ask(first));
          },
          async client => {
            second.client = client;
            answers.push(await ask(second));
            return {};
          }
        );
        first.client = second.client = db;
        return answers;
      };
      const request = { op: uuid(), name: 'One.txt' };
      const plans = await together(one, again, computer => computer.start(bytes, request));
      if (plans.some(plan => word(plan) !== 'ok') || plans[0].id !== plans[1].id)
        return `the same request twice: ${plans.map(plan => word(plan, again)).join(', ')}`;
      const plan = await other.start(bytes, { name: 'Two.txt' });
      await one.send(plans[0], bytes);
      await other.send(plan, bytes);
      const ends = await together(one, other, computer =>
        computer.ask('/uploads/complete', { id: (computer === one ? plans[0] : plan).id })
      );
      if (ends.some(end => word(end) !== 'ok'))
        return `the same content from two: ${ends.map(end => word(end, other)).join(', ')}`;
      if ((await filesOf(s)).size !== 2) return `${(await filesOf(s)).size} files, not 2`;

      const third = await one.start(await content(1000, 'three'), { name: 'Three.txt' });
      await one.send(third, await content(1000, 'three'));
      const twice = await together(one, again, computer =>
        computer.ask('/uploads/complete', { id: third.id })
      );
      if (twice.some(end => word(end) !== 'ok') || twice[0].item.id !== twice[1].item.id)
        return `one upload ended twice: ${twice.map(end => word(end, again)).join(', ')}`;
      if ((await filesOf(s)).size !== 3) return `${(await filesOf(s)).size} files, not 3`;
      return (await leftovers(s, one.r2)) ?? mirrors(s);
    }
  });

  await proof('DOWN', 'a file is given in the version that was asked for, to this person', {
    old: { functions: { [DOWNLOAD]: swap('if p_content_v <> e.content_v then', 'if false then') } },
    check: async () => {
      const s = await space();
      const elsewhere = await space();
      const computer = await on(s);
      const stranger = await on(elsewhere);
      const [first, second] = [await content(1000), await content(2000)];
      const { item } = await computer.save(first);
      const get = (id, contentV, who = computer) => who.ask('/download', { id, contentV });
      const leads = async (what, answer, bytes) => {
        if (word(answer) !== 'ok') return `${what}: ${word(answer, computer)}`;
        const epoch = await db.one('select access_epoch from public.teams where id = $1', [s.team]);
        const address = await readAddress(answer.url, { team: s.team, epoch });
        return address.path === `t/${s.team}/o/${bytes.id}` &&
          address.person === s.owner &&
          address.seconds === 600 &&
          answer.item.contentV === bytes.id
          ? null
          : `${what}: ${JSON.stringify(address)}`;
      };
      let problem = await leads('the file', await get(item.id, first.id), first);
      if (problem) return problem;
      await computer.save(second, { item: item.id, base: first.id });
      const stale = await get(item.id, first.id);
      if (word(stale) !== 'VERSION_CHANGED') return `an old version: ${word(stale, computer)}`;
      if (stale.item?.contentV !== second.id || stale.url)
        return 'it does not say which one is new';
      problem = await leads('whatever it has now', await get(item.id), second);
      if (problem) return problem;
      await trash(s, item.id);
      problem = await leads('a file in the trash', await get(item.id, second.id), second);
      if (problem) return problem;
      const inside = await folder(s, 'Inside');
      const other = await file(s, 'by the web.txt');
      if (word(await get(other)) !== 'ok') return 'a file that the web has put there is not given';
      if (word(await get(inside)) !== 'GONE') return 'a folder has bytes';
      if (word(await get(other, undefined, stranger)) !== 'GONE')
        return 'another space gets the file';
      await purge(s, item.id);
      const gone = await get(item.id, second.id);
      return word(gone) === 'GONE' ? null : `a deleted file: ${word(gone, computer)}`;
    }
  });

  await proof('UP-FORGOTTEN', 'what is known of an upload goes after 30 days and with the space', {
    old: {
      functions: {
        'private.space_folder_clean_space(uuid,integer)': swap(
          "old.started_at < now() - interval '30 days'",
          'false'
        )
      }
    },
    check: async () => {
      const [s, quiet, deleted] = [await space(), await space(), await space()];
      const known = async of =>
        db.one('select count(*)::integer from private.space_folder_uploads where team_id = $1', [
          of.team
        ]);
      for (const of of [s, quiet, deleted]) {
        const computer = await on(of);
        for (const name of ['Old.txt', 'New.txt']) {
          // Soty does not delete a space that has files, so there the uploads have only begun.
          const how = of === deleted ? 'start' : 'save';
          const answer = await computer[how](await content(1000), { name });
          if (word(answer) !== 'ok') return word(answer, computer);
        }
        if ((await known(of)) !== 2) throw new Error('the uploads were not kept at all');
        if (of === quiet) await unmount(computer.mounted);
      }
      await db.query(
        `update private.space_folder_uploads set started_at = now() - interval '31 days'
          where team_id = $1 and name = 'Old.txt'`,
        [s.team]
      );
      await db.query('select private.space_folder_clean_space($1, 100)', [s.team]);
      if ((await known(s)) !== 1) return `${await known(s)} uploads are known after 30 days, not 1`;
      const retired = await db.one('select private.space_folder_retire($1)', [quiet.team]);
      if (retired !== 'retired') throw new Error(`the space is ${retired}`);
      await db.query('delete from public.teams where id = $1', [deleted.team]);
      const left = [await known(quiet), await known(deleted)];
      return left.some(Boolean) ? `uploads are left: ${left.join(' and ')}` : null;
    }
  });
}
