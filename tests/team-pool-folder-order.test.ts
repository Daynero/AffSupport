import { existsSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localPostgres, startLocalPostgres, type LocalPostgres } from './support/local-postgres';
import { describeRequiring } from './support/requires';
import { applyMigrationsAfter, createTeamTestDb, type TeamTestDb } from './support/team-db';
import { GB, pool, type Team } from './support/team-pool';

/**
 * The pool of a team (20270331*) and the space as a folder on a computer (20270320100000 to
 * 20270328110000) edit the same two functions, and either may be laid first. On a Postgres server
 * where there is one, as on every Linux runner. Until the folder is in this tree there is nothing to meet.
 */
const MIGRATIONS = 'supabase/migrations';
const FOLDER_UPLOADS = `${MIGRATIONS}/20270320140000_space_folder_uploads.sql`;
const LINE = '20270320099999';
/**
 * These read who pays and the folder's trash, so they come after both and go before both. So does
 * everything of the team of spaces (100, 101), which edits what the two have made.
 * An erased catalog edits what the trash has made, so it keeps its place after the trash.
 */
const isOnBoth = (file: string) =>
  file >= '20270422' ||
  /_(?:what_is_in_the_trash_takes_no_room|an_erased_catalog_takes_its_copies_out_of_the_queue|everyone_sees_what_the_space_holds)\.sql$/u.test(
    file
  );
const isPool = (file: string) => file.startsWith('20270331');
const isFolder = (file: string) =>
  /_space_folder_/u.test(file) || file.includes('_erased_bytes_wait_a_week');

const ADMIT = 'public.service_admit_space_upload(uuid,jsonb)';
const FOLDER =
  'public.service_space_folder_upload(text,text,text,uuid,text,bigint,text,text,timestamp,jsonb,uuid,text,boolean)';
/** The place in each that the piece of the pool stands after. */
const PLACES = [
  [ADMIT, "and content_id = v_content and kind = 'original'"],
  [FOLDER, 'if o.byte_size <> p_bytes then']
] as const;
const SHARES = readFileSync(`${MIGRATIONS}/20270331100000_team_pool_shares.sql`, 'utf8');
const ROLLBACKS = [
  '20270503100000_a_big_folder_goes_to_the_trash_in_time',
  '20270504110000_a_quiet_place_in_a_team',
  '20270430110000_team_people_places',
  '20270430100000_team_people',
  '20270427100000_content_manager_writes',
  '20270424120000_team_restitch_pools',
  '20270423130000_team_trial_analytics',
  '20270423110000_team_shares',
  '20270423100000_team_tariff_trial',
  '20270422120000_team_inserts',
  '20270422110000_crew_of_spaces',
  '20270422105000_content_manager_reads',
  '20270422100000_content_manager',
  '20270420_everyone_sees_what_the_space_holds',
  '20270411110000_what_is_in_the_trash_takes_no_room',
  '20270331120000_team_pool_catalog_room',
  '20270331110000_team_pool_manage',
  '20270331100000_team_pool_shares'
]
  .map(name => `supabase/rollback/${name}.sql`)
  .filter(file => existsSync(file))
  .map(file => readFileSync(file, 'utf8'));

interface Said {
  kind: string;
  reason?: string;
  need?: number;
  free?: number;
  done?: boolean;
}

const hexOf = (n: number) => n.toString(16).padStart(64, 'a');
const folderHere = { names: ['space-folder migrations'], missing: !existsSync(FOLDER_UPLOADS) };

describeRequiring(folderHere, 'the pool and the folder', () => {
  describe.each([['the folder first'], ['the pool first']])('%s', order => {
    let server: LocalPostgres | undefined;
    let db: TeamTestDb;
    let p: ReturnType<typeof pool>;
    let t: Team;
    let buyer: string;
    let passes = 0;
    /** Both functions before the pool came; with the pool first, there is no such moment. */
    let without: string[] | undefined;

    const bodies = () =>
      Promise.all(
        [ADMIT, FOLDER].map(name =>
          p.one<string>('select pg_get_functiondef($1::text::regprocedure) as r', [name])
        )
      );

    /** A file from the folder of this person on their computer. */
    async function folder(who: string) {
      passes += 1;
      const [token, host] = [hexOf(passes * 2), hexOf(passes * 2 + 1)];
      const pass = await p.one<{ kind: string }>(
        'select public.service_space_folder_mount($1, $2, $3, $4, $5) as r',
        [who, t.id, `installation-${passes}`, host, token]
      );
      expect(pass.kind, JSON.stringify(pass)).toBe('ok');
      return (gb: number, content = p.hex()) =>
        p.one<Said>(
          `select public.service_space_folder_upload($1, $2, gen_random_uuid()::text, $3, $4, $5, $6, 'video/mp4', now()::timestamp, $7::jsonb) as r`,
          [
            token,
            host,
            t.root,
            `${content.slice(-6)}.mp4`,
            gb * GB,
            content,
            JSON.stringify({
              category: 'video',
              classificationSource: 'mime',
              fileExtension: 'mp4'
            })
          ]
        );
    }

    /** Content that was in the space and counts for nobody now. */
    async function erased(gb: number) {
      const content = p.hex();
      const file = await p.store(t, t.owner, gb, content);
      await p.trash(t, file);
      await p.empty(t, file);
      return content;
    }

    beforeAll(async () => {
      server = localPostgres.missing ? undefined : await startLocalPostgres();
      db = await createTeamTestDb({
        throughMigration: LINE,
        ...(server ? { connection: await server.connect() } : {})
      });
      p = pool(db);
      const lay = (only: (file: string) => boolean) =>
        applyMigrationsAfter(db, LINE, undefined, only);
      if (order === 'the folder first') {
        await lay(file => !isPool(file) && !isOnBoth(file));
        without = await bodies();
        // A body that somebody else has changed at that place is not guessed at.
        for (const [name, place] of PLACES) {
          const [own] = await db.root<{ r: string }>(
            'select pg_get_functiondef($1::text::regprocedure) as r',
            [name]
          );
          await db.root(own!.r.replaceAll(place, place.replace(' ', '  ')));
          await expect(
            db.db.exec(`begin;\n${SHARES}\ncommit;`),
            `${name} is not known`
          ).rejects.toThrow('TEAM_POOL_PATCH_MISSING');
          await db.db.exec('rollback');
          await db.root(own!.r);
        }
        await lay(isPool);
      } else {
        await lay(file => !isFolder(file) && !isOnBoth(file));
        await lay(isFolder);
      }
      await lay(isOnBoth);
      await p.openPaying();
      t = await p.team(2);
      buyer = await p.member(t, 'buyer');
      await p.give(t, { [t.owner]: 50, [buyer]: 10 });
      await db.root('select public.service_space_folder_enable($1, true)', [t.id]);
    }, 300_000);
    afterAll(async () => {
      if (server) await server.stop();
      else await db?.close();
    });

    it('both pieces stand in both functions, once', async () => {
      const [admit, upload] = await bodies();
      for (const [body, mark] of [
        [admit, 'space_upload_refusal('],
        [admit, '20270328100000'],
        [upload, 'team_pool (20270331100000): content'],
        [upload, 'team_pool (20270331100000): the space'],
        [upload, '-- 20270328110000:']
      ] as const)
        expect(body, mark).toContain(mark);
      await db.root('select private.pool_patch_folder_upload()');
      expect(await bodies()).toEqual([admit, upload]);
    });

    it('content that comes back is new to the share, whichever way it comes', async () => {
      const content = await erased(20);
      const refused = { kind: 'refused', reason: 'QUOTA', need: 20 * GB, free: 10 * GB };
      const send = await folder(buyer);
      expect(await send(20, content)).toMatchObject(refused);
      expect(await p.admit(t, buyer, 20, content)).toMatchObject({
        kind: 'quota',
        share: true,
        freeBytes: String(10 * GB)
      });
      expect((await p.shares(t))[buyer]).toMatchObject({ used: 0, gb: 10 });
      // Whoever has the room gets it without sending a byte, and it is in their share.
      const small = await erased(6);
      expect(await send(6, small)).toMatchObject({ kind: 'ok', done: true });
      expect((await p.shares(t))[buyer]!.used).toBe(6);
      expect(await send(5)).toMatchObject({ kind: 'refused', reason: 'QUOTA', free: 4 * GB });
      expect((await send(3)).kind).toBe('session');
      expect((await p.shares(t))[buyer]!.used).toBe(9);
      const other = await erased(2);
      expect(await send(2, other)).toMatchObject({ kind: 'refused', free: GB });
      expect(await (await folder(t.owner))(20, content)).toMatchObject({ kind: 'ok', done: true });
      expect((await p.shares(t))[t.owner]!.used).toBe(20);
    });

    it('content that is somebody’s stays theirs, and is the next one’s when they let it go', async () => {
      const content = p.hex();
      const first = await p.store(t, t.owner, 1, content);
      const before = await p.shares(t);
      expect(await (await folder(buyer))(1, content)).toMatchObject({ kind: 'ok', done: true });
      expect(await p.shares(t)).toEqual(before);
      await p.trash(t, first);
      await p.empty(t, first);
      const now = await p.shares(t);
      expect(now[t.owner]!.used).toBe(before[t.owner]!.used - 1);
      expect(now[buyer]).toMatchObject({
        used: before[buyer]!.used + 1,
        gb: before[buyer]!.gb + 1
      });
    });

    it('the way back leaves the folder as it is without the pool', async () => {
      for (const sql of ROLLBACKS) await db.db.exec(sql);
      const now = await bodies();
      for (const body of now)
        expect(body).not.toMatch(/team_pool|space_upload_refusal|charged_to/u);
      if (without) expect(now).toEqual(without);
      const send = await folder(buyer);
      expect(await send(20, await erased(20))).toMatchObject({ kind: 'ok', done: true });
    });
  });
});
