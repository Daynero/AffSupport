import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { localPostgres, startLocalPostgres, type LocalPostgres } from './support/local-postgres';
import { describeRequiring } from './support/requires';
import { cleanupSpace, searchTaskFiles } from './support/task-cleanup';
import { createTeamTestDb, teamSession, type TeamTestDb } from './support/team-db';

/**
 * 20270408100000 with people at work: somebody writes a file's name down while the search reads, ends
 * or tidies up. Whatever the order, a file that something names stays. One person's half needs a
 * connection of its own, which PGlite has not.
 */

let server: LocalPostgres | undefined;
let db: TeamTestDb;
let writer: TeamTestDb;
let tidier: TeamTestDb;
let space: Awaited<ReturnType<typeof cleanupSpace>>;

const kept = { lifecycle: 'active', state: 'retained', reason: 'cleanup_referenced' };
const CLAIM = 'select public.service_claim_task_cleanup()';
const step = async (until = 'infinity') =>
  (
    await db.root<{ answer: string | null }>(
      'select private.task_cleanup_search_step($1::timestamptz) answer',
      [until]
    )
  )[0]!.answer;
const name = (material: string, at: TeamTestDb = writer) => space.montage(material, undefined, at);

/** Runs `sql` on `at`, waits until it stands at a lock, ends the writer's transaction with `end`. */
async function meets(at: TeamTestDb, work: () => Promise<unknown>, end: () => Promise<unknown>) {
  const [me] = await at.root<{ pid: number }>('select pg_backend_pid() pid');
  let over = false;
  const running = work()
    .then(
      () => null,
      (error: Error) => error.message
    )
    .finally(() => (over = true));
  let waited = false;
  for (const until = Date.now() + 10_000; !over && !waited && Date.now() < until; await delay(5))
    waited = (
      await db.root<{ lock: boolean }>(
        "select coalesce(wait_event_type = 'Lock', false) lock from pg_stat_activity where pid = $1",
        [me!.pid]
      )
    )[0]!.lock;
  await end();
  return { waited, error: await running };
}

describeRequiring(localPostgres, 'the search for a file and somebody who names it', () => {
  beforeAll(async () => {
    server = await startLocalPostgres();
    db = await createTeamTestDb({ connection: await server.connect() });
    space = await cleanupSpace(db);
    [writer, tidier] = [teamSession(await server.connect()), teamSession(await server.connect())];
  }, 240_000);
  afterAll(async () => {
    await server?.stop();
  });
  beforeEach(async () => {
    for (const one of [writer, tidier]) await one.root('rollback');
    await db.root(
      "update private.task_attachment_cleanup set state='cancelled' where state in ('waiting','claimed')"
    );
    await db.root('delete from private.task_cleanup_passes');
    await db.root('delete from private.studio_projects');
  });

  it('a name written before the file was let go, and not committed: no pass begins', async () => {
    await writer.root('begin');
    // It names a file nobody has let go of yet, so its fence has nothing to say.
    const early = crypto.randomUUID();
    await name(early);
    const material = await space.letGo();
    await writer.root("update private.studio_projects set data = replace(data, $1, 'x')", [early]);
    expect([await step(), await step()]).toEqual(['noticed', null]);
    await writer.root('commit');
    expect(await searchTaskFiles(db)).toEqual(['started', 'finished']);
    expect(await space.file(material)).toMatchObject({ cleared: true });
  });

  it('a name the fence could not see is read by the pass', async () => {
    const material = await space.letGo();
    await db.root(
      "update private.task_attachment_cleanup set state='cancelled' where material_id=$1",
      [material]
    );
    await writer.root('begin');
    await name(material);
    await db.root(
      "update private.task_attachment_cleanup set state='waiting' where material_id=$1",
      [material]
    );
    expect([await step(), await step()]).toEqual(['noticed', null]);
    await db.root(CLAIM);
    await writer.root('commit');
    await searchTaskFiles(db);
    expect(await space.file(material)).toMatchObject(kept);
  });

  it('a name being written while the pass ends: the file is not cleared, whatever becomes of the name', async () => {
    for (const end of ['commit', 'rollback']) {
      const material = await space.letGo();
      expect([await step(), await step(), await step('-infinity')]).toEqual([
        'noticed',
        'started',
        'read'
      ]);
      await writer.root('begin');
      await name(material);
      // The pass read everything else and finds the row of the file held.
      expect(await step()).toBe('finished');
      expect(await space.file(material)).toMatchObject({ state: 'waiting', cleared: false });
      await db.root(CLAIM);
      await writer.root(end);
      await searchTaskFiles(db);
      await db.root(CLAIM);
      expect(await space.file(material)).toMatchObject(
        end === 'commit' ? kept : { lifecycle: 'trashed' }
      );
      await db.root('delete from private.studio_projects');
      await db.root('delete from private.task_cleanup_passes');
    }
  });

  it('found while its row is held by one who takes their own name back: the place is read again', async () => {
    const material = await space.letGo();
    // The name that stays, from before the fences.
    await db.root('set session_replication_role = replica');
    await space.montage(material, 'c9700000-0000-4000-8000-0000000000b3');
    await db.root('set session_replication_role = origin');
    expect([await step(), await step()]).toEqual(['noticed', 'started']);
    await writer.root('begin');
    await name(material);
    expect([await step(), await step()]).toEqual(['busy', 'busy']);
    await writer.root('rollback');
    expect(await step()).toBe('finished');
    expect(await space.file(material)).toMatchObject(kept);
  });

  it('the trash steps round a file whose name is being written, and obeys what is decided', async () => {
    for (const end of ['commit', 'rollback']) {
      const material = await space.letGo();
      await searchTaskFiles(db);
      await writer.root('begin');
      await name(material);
      // Not waited for: the claim holds other files, and somebody may be waiting for those.
      await tidier.root("set lock_timeout = '1s'");
      await tidier.root(CLAIM);
      await tidier.root('reset lock_timeout');
      expect(await space.file(material)).toMatchObject({ lifecycle: 'active', state: 'waiting' });
      await writer.root(end);
      await tidier.root(CLAIM);
      expect(await space.file(material)).toMatchObject(
        end === 'commit'
          ? { lifecycle: 'active', state: 'waiting', cleared: false }
          : { lifecycle: 'trashed' }
      );
    }
  });

  it('the trash and one who writes two names, in the order opposite to its own, do not stop each other', async () => {
    const [first, second] = [await space.letGo(), await space.letGo()];
    await searchTaskFiles(db);
    const title = (material: string) =>
      writer.root('update public.team_tasks set title = $1 where team_id = $2', [
        material,
        space.team
      ]);
    await writer.root('begin');
    await title(second);
    await tidier.root('begin');
    // Holds the first, and steps round the second, which the writer holds.
    await tidier.root(CLAIM);
    expect(
      await meets(
        writer,
        () => title(first),
        () => tidier.root('commit')
      )
    ).toEqual({ waited: true, error: 'WRONG_STATE' });
    await writer.root('rollback');
    expect(await space.file(first)).toMatchObject({ lifecycle: 'trashed' });
    expect(await space.file(second)).toMatchObject({ lifecycle: 'active' });
  });

  it('one who saw the file where it was and names it when it has gone is refused', async () => {
    const material = await space.letGo();
    await searchTaskFiles(db);
    await writer.root('begin');
    expect(await space.file(material)).toMatchObject({ lifecycle: 'active' });
    await writer.root('select 1');
    await tidier.root(CLAIM);
    expect(await space.file(material)).toMatchObject({ lifecycle: 'trashed' });
    await expect(
      writer.root('update public.team_tasks set title = $1 where team_id = $2', [
        material,
        space.team
      ])
    ).rejects.toThrow('WRONG_STATE');
    await writer.root('rollback');
  });

  it('one who began while the file was going is refused, until a person takes it out of the trash', async () => {
    const material = await space.letGo();
    await searchTaskFiles(db);
    const title = 'update public.team_tasks set title = $1 where team_id = $2';
    await tidier.root('begin');
    await tidier.root(CLAIM);
    await writer.root('begin');
    // The going is not committed: the file is still where it was.
    expect(
      await writer.root('select lifecycle from public.team_materials where id = $1', [material])
    ).toEqual([{ lifecycle: 'active' }]);
    await tidier.root('commit');
    await expect(writer.root(title, [material, space.team])).rejects.toThrow('WRONG_STATE');
    await writer.root('rollback');
    await space.moved('restore', material, writer);
    await writer.root(title, [material, space.team]);
    expect(await space.file(material)).toMatchObject({ lifecycle: 'active' });
  });

  it("a person takes out of Google's trash what has only just gone there", async () => {
    const material = await space.letGo();
    await searchTaskFiles(db);
    await tidier.root(CLAIM);
    const operation = (kind: string) =>
      writer.root(
        `insert into public.team_operations(team_id,actor_id,kind,state,stage,source_material_id,idempotency_key,request_nonce)
         select team_id,actor_id,$2,'running','queued',$1::uuid,gen_random_uuid()::text,gen_random_uuid()::text
           from private.task_attachment_cleanup where material_id=$1::uuid`,
        [material, kind]
      );
    const intent = (action: string) =>
      writer.root(
        `insert into private.team_material_group_intents(team_id,source_material_id,action,member_snapshot)
         values($1,$2::uuid,$3,jsonb_build_array($2::text))`,
        [space.team, material, action]
      );
    await expect(operation('move')).rejects.toThrow('WRONG_STATE');
    await expect(intent('move')).rejects.toThrow('WRONG_STATE');
    await operation('restore');
    await intent('restore');
  });

  it('the trash gives way to one who holds the room of the space and asks for the space', async () => {
    const material = await space.letGo();
    await searchTaskFiles(db);
    const room = 'select 1 from public.space_storage_usage where team_id = $1 for update';
    const whole = 'select 1 from public.teams where id = $1 for no key update';
    await writer.root('begin');
    await writer.root(room, [space.team]);
    await tidier.root('begin');
    await tidier.root(CLAIM);
    await writer.root(whole, [space.team]);
    await writer.root('commit');
    await tidier.root('commit');
    expect(await space.file(material)).toMatchObject({ lifecycle: 'active', cleared: true });
    await tidier.root(CLAIM);
    expect(await space.file(material)).toMatchObject({ lifecycle: 'trashed' });

    // The montage is saved, and its file is back a minute later.
    await writer.root('begin');
    await writer.root(room, [space.team]);
    await space.montage(material, undefined, tidier);
    await writer.root('commit');
    expect(await space.file(material)).toMatchObject({
      lifecycle: 'trashed',
      reason: 'cleanup_pending'
    });
    await db.root('update private.settle_row_failures set retry_after = clock_timestamp()');
    await db.root('call private.run_task_cleanup_search()');
    expect(await space.file(material)).toMatchObject(kept);
  });

  it('one who writes the name while the file goes: a montage brings it back, a task is refused', async () => {
    const first = await space.letGo();
    await searchTaskFiles(db);
    await tidier.root('begin');
    await tidier.root(CLAIM);
    expect(
      await meets(
        writer,
        () => name(first),
        () => tidier.root('commit')
      )
    ).toEqual({ waited: true, error: null });
    expect(await space.file(first)).toMatchObject(kept);

    const second = await space.letGo();
    await searchTaskFiles(db);
    await tidier.root('begin');
    await tidier.root(CLAIM);
    const met = await meets(
      writer,
      () =>
        writer.root('update public.team_tasks set title = $1 where team_id = $2', [
          second,
          space.team
        ]),
      () => tidier.root('commit')
    );
    expect(met).toEqual({ waited: true, error: 'WRONG_STATE' });
    expect(await space.file(second)).toMatchObject({ lifecycle: 'trashed', state: 'trashed' });
  });

  it('a montage is saved while another holds the very row of the queue', async () => {
    const material = await space.letGo();
    await searchTaskFiles(db);
    await tidier.root(CLAIM);
    await writer.root('begin');
    await writer.root(
      'select 1 from private.task_attachment_cleanup where material_id = $1 for update',
      [material]
    );
    await space.montage(material, undefined, tidier);
    await writer.root('rollback');
    expect(await db.root('select 1 from private.studio_projects')).toHaveLength(1);
  });

  it('a montage waits for one who makes a catalog of its file, and does not stop them', async () => {
    const material = await space.letGo();
    await writer.root('begin');
    // The file first and the space after it: private.space_content_changed.
    await writer.root('select 1 from public.team_materials where id = $1 for update', [material]);
    expect(
      await meets(
        tidier,
        () => space.montage(material, undefined, tidier),
        async () => {
          await writer.root('update public.teams set updated_at = updated_at where id = $1', [
            space.team
          ]);
          await writer.root('commit');
        }
      )
    ).toEqual({ waited: true, error: null });
  });

  it('two montages that name two files, one let go of while the first of them waits, do not stop each other', async () => {
    const [first, second] = [await space.letGo(), await space.letGo()].sort();
    const state = (one: string) =>
      db.root('update private.task_attachment_cleanup set state=$2 where material_id=$1', [
        first,
        one
      ]);
    await state('retained');
    await tidier.root('begin');
    await tidier.root('select 1 from public.team_materials where id=$1 for update', [second]);
    const other = teamSession(await server!.connect());
    const project = 'c9700000-0000-4000-8000-0000000000b4';
    let after: ReturnType<typeof meets> | undefined;
    const met = await meets(
      writer,
      () => name(`${first} ${second}`),
      async () => {
        await state('waiting');
        after = meets(
          other,
          () => space.montage(`${first} ${second}`, project, other),
          () => tidier.root('rollback')
        );
        await after;
      }
    );
    expect(met).toEqual({ waited: true, error: null });
    expect(await after).toEqual({ waited: true, error: null });
    await searchTaskFiles(db);
    for (const file of [first!, second!]) expect(await space.file(file)).toMatchObject(kept);
  });

  it('two steps that begin together: one opens the pass, the other steps back', async () => {
    const material = await space.letGo();
    expect(await step()).toBe('noticed');
    await tidier.root('begin');
    expect(await tidier.root("select private.task_cleanup_search_step('infinity') answer")).toEqual(
      [{ answer: 'started' }]
    );
    // Its pass is not to be seen yet, and this one neither waits for it nor opens a second.
    expect(await step()).toBe(null);
    await tidier.root('commit');
    expect(await step()).toBe('finished');
    expect(await space.file(material)).toMatchObject({ state: 'waiting', cleared: true });
  });

  it('the turn of the minute commits as it goes, and two turns at once do not meet', async () => {
    const material = await space.letGo();
    const TURN = 'call private.run_task_cleanup_search()';
    for (let turn = 0; turn < 40; turn++) {
      await Promise.all([db.root(TURN), tidier.root(TURN)]);
      if ((await space.file(material)).cleared) break;
    }
    expect(await space.file(material)).toMatchObject({ state: 'waiting', cleared: true });
    expect(
      await db.root('select state, count(*)::int n from private.task_cleanup_passes group by 1')
    ).toEqual([{ state: 'finished', n: 1 }]);
  }, 240_000);

  it('a crowd that names, forgets and changes its mind loses no file that is named at the end', async () => {
    const files: string[] = [];
    for (let n = 0; n < 24; n++) files.push(await space.letGo());
    const people = await Promise.all(
      Array.from({ length: 6 }, async () => teamSession(await server!.connect()))
    );
    let open = true;
    const write = async (person: TeamTestDb, number: number) => {
      const project = `c9700000-0000-4000-8000-00000000${(0xa000 + number).toString(16)}`;
      while (open) {
        await person.root('begin');
        // At most two files each, in one row: the fence takes them in its own order.
        const two = [0, 1].map(() => files[Math.floor(Math.random() * files.length)]!).join(' ');
        await space.montage(two, project, person);
        await delay(Math.random() * 20);
        await person.root(Math.random() < 0.4 ? 'rollback' : 'commit');
        await delay(Math.random() * 60);
      }
    };
    // And one who moves files of their own to the trash and back.
    const mover = teamSession(await server!.connect());
    const own = await space.letGo();
    await db.root(
      "update private.task_attachment_cleanup set state='cancelled' where material_id=$1",
      [own]
    );
    const move = async () => {
      while (open)
        for (const action of ['trash', 'restore'] as const) {
          await space.moved(action, own, mover);
          await delay(Math.random() * 60);
        }
    };
    const writing = [...people.map(write), move()];
    const until = Date.now() + 45_000;
    let trashed = 0;
    while (Date.now() < until) {
      await db.root(
        "update private.task_cleanup_passes set started_at = started_at - interval '2 days' where state <> 'running'"
      );
      // Let go of once more, whatever was found: the next pass has something to do. A row of its own
      // each time, as task_detach_material makes one.
      await db.root(
        "update private.task_attachment_cleanup set id=gen_random_uuid(), operation_id=null, state='waiting', reason=null, pass_id=null, cleared_pass=null, noticed_xid=null where state='retained' and material_id = any($1)",
        [files]
      );
      for (let n = 0; n < 40; n++) {
        const answer = await step(new Date(Date.now() + 100).toISOString());
        if (answer === null || answer === 'finished') break;
      }
      await tidier.root(CLAIM);
      trashed = (
        await db.root<{ n: number }>(
          "select count(*)::int n from private.task_attachment_cleanup where state='trashed' and material_id = any($1)",
          [files]
        )
      )[0]!.n;
    }
    open = false;
    await Promise.all(writing);
    expect(
      await db.root(
        `select m.id from public.team_materials m where m.lifecycle = 'trashed' and m.id = any($1)
           and exists (select 1 from private.studio_projects p where position(m.id::text in p.data) > 0)`,
        [files]
      )
    ).toEqual([]);
    // The crowd was not in the way of tidying up altogether.
    expect(trashed).toBeGreaterThan(0);
  }, 240_000);
});
