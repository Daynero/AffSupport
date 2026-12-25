import { execFile } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
import { assertDisposablePostgresContainer } from './support/disposable-postgres.js';

/**
 * 20270330100000: a batch is deleted while a worker is writing one of its catalogs. The delete and
 * the commit of the feed meet on the upload operation: whichever takes it first wins, and there is
 * no third outcome — a catalog nobody asked for, or a creation that never ends. It takes two
 * sessions, which pgTAP and PGlite do not have: here each statement is its own psql.
 */
const container = process.env.SOTY_PROCESS_POSTGRES_CONTAINER;
const OWNER = '0de1e7ed-0000-4000-8000-000000000001';

function sql(statement: string): Promise<string> {
  assertDisposablePostgresContainer(container);
  const psql = 'psql -X -qAt -v ON_ERROR_STOP=1 -U supabase_admin -d postgres';
  return new Promise((resolve, reject) => {
    const child = execFile(
      'docker',
      ['exec', '-i', container, ...psql.split(' ')],
      { timeout: 60_000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) =>
        error ? reject(new Error(stderr.slice(-1500))) : resolve(stdout.trim())
    );
    child.stdin!.end(statement);
  });
}
const lastLine = (output: string) => output.split('\n').at(-1) ?? '';
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const signed = `select set_config('request.jwt.claims','{"sub":"${OWNER}","role":"authenticated","aal":"aal2"}',true);`;

describe.skipIf(!container)(
  '20270330100000 a delete and a commit of the same catalog [needs: disposable PostgreSQL]',
  () => {
    let team = '';
    let root = '';
    let video = '';

    beforeAll(async () => {
      await sql(`insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data)
          values('${OWNER}','authenticated','authenticated','delete-race@test.invalid','{}','{}');
        insert into public.storage_r2_pilots(user_id,max_space_bytes) values('${OWNER}',1000000);`);
      const space = JSON.parse(
        lastLine(
          await sql(
            `select public.service_create_r2_space('${OWNER}','Delete race','delete-race-key-1');`
          )
        )
      ) as { teamId: string; rootMaterialId: string };
      team = space.teamId;
      root = space.rootMaterialId;
      video = lastLine(
        await sql(`insert into public.team_materials(team_id,parent_folder_id,name,kind,mime_type,
            file_extension,category,classification_source,size_bytes,modified_at,placement_state)
          values('${team}','${root}','race.mp4','file','video/mp4','mp4','video','mime',100,now(),'ready')
          returning id;`)
      );
    }, 60_000);

    /** A batch of one creation that failed once and is held by a worker, its upload begun. */
    async function held(n: number) {
      const key = crypto.randomUUID();
      const child = crypto.randomUUID();
      const operation = lastLine(
        await sql(`select operation_id from public.service_start_team_operation('${team}','${OWNER}',
          'upload','catalog:race-000${n}','catalog:race-000${n}','${video}','${root}','race ${n}',
          now()+interval '1 hour',null);`)
      );
      const intent = lastLine(
        await sql(`begin;
          with a as (insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key,command_digest)
            values('${team}','${OWNER}','${key}',repeat('d',64)) returning id)
          insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request,state)
            select id,'${team}',1,'${child}','{}','failed' from a;
          insert into private.catalog_generation_intents(team_id,actor_id,video_material_id,request_key,
              request_digest,request_payload,variant,state,operation_id,lease_owner,lease_expires_at)
            values('${team}','${OWNER}','${video}','product-catalog:${child}',repeat('a',64),'{}',${n},
              'interrupted','${operation}',gen_random_uuid(),now()+interval '3 minutes') returning id;
          commit;`)
      );
      return { key, operation, intent, n };
    }
    type Held = Awaited<ReturnType<typeof held>>;
    const remove = (one: Held) =>
      `${signed} select public.cancel_quick_catalog_attempt('${team}','${one.key}','${OWNER}')->>'canceled';`;
    const commit = (one: Held) =>
      `select public.service_commit_space_catalog_feed('${one.operation}','${OWNER}','race ${one.n}.csv',10);`;
    const slowly = (statement: string) => `begin; ${statement} select pg_sleep(2); commit;`;
    const outcome = async (one: Held) =>
      lastLine(
        await sql(`select i.state||' '||o.state||' '||(select count(*) from public.team_materials m
              where m.team_id=i.team_id and m.name='race ${one.n}.csv')
          from private.catalog_generation_intents i join public.team_operations o on o.id=i.operation_id
         where i.id='${one.intent}';`)
      );

    it('the delete first: the commit waits for it and is refused, no catalog is made', async () => {
      const one = await held(1);
      const deleting = sql(slowly(remove(one)));
      await pause(700);
      await expect(sql(commit(one))).rejects.toThrow('WRONG_STATE');
      await deleting;
      expect(await outcome(one)).toBe('canceled canceled 0');
    }, 60_000);

    it('the commit first: the delete waits for it and leaves the catalog to the clean-up', async () => {
      const one = await held(2);
      const committing = sql(slowly(commit(one)));
      await pause(700);
      expect(lastLine(await sql(`begin; ${remove(one)} commit;`))).toBe('true');
      await committing;
      expect(await outcome(one)).toBe('interrupted succeeded 1');
    }, 60_000);

    it('two deletes at once end it once', async () => {
      const one = await held(3);
      const first = sql(slowly(remove(one)));
      await pause(300);
      await Promise.all([first, sql(`begin; ${remove(one)} commit;`)]);
      expect(await outcome(one)).toBe('canceled canceled 0');
    }, 60_000);
  }
);
