import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDisposablePostgresContainer } from './support/disposable-postgres.js';

/**
 * 20261231911000: rounds that finish in the same second confirm their pictures' uses at once.
 * Production 2026-12-09/10: three, then seven catalogs counting the same shared pool pictures;
 * every confirmation but the first timed out on a picture row the first one held
 * (`lock_timeout` 50 ms), and each such round ended «unknown» after its catalog was written.
 * Each confirmation here holds its transaction open a little after counting, as a caller's
 * transaction does: without the turn, the burst fails; with it, all count, each use once.
 */
const container = process.env.SOTY_PROCESS_POSTGRES_CONTAINER;
const ROUNDS = 7;
const PICTURES = 300;
const owner = randomUUID(),
  team = randomUUID();
const pictures = Array.from({ length: PICTURES }, () => randomUUID());
const rounds = Array.from({ length: ROUNDS }, () => ({
  catalog: randomUUID(),
  intent: randomUUID()
}));

async function sql(statement: string, timeout = 30_000): Promise<string> {
  assertDisposablePostgresContainer(container);
  return new Promise((resolve, reject) => {
    const child = execFile(
      'docker',
      [
        'exec',
        '-i',
        container,
        'psql',
        '-X',
        '-qAt',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'supabase_admin',
        '-d',
        'postgres'
      ],
      { timeout, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) =>
        error ? reject(new Error(stderr.slice(-1500))) : resolve(stdout.trim())
    );
    child.stdin!.end(statement);
  });
}

describe.skipIf(!container)(
  '20261231911000 a burst of confirmations counts the shared pool one after another [needs: disposable PostgreSQL]',
  () => {
    beforeAll(async () => {
      await sql(`begin;
   insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values('${owner}','authenticated','authenticated','${owner}@global.test.invalid','{}','{}');
   insert into public.admin_users(user_id) values('${owner}');
   insert into public.teams(id,name,owner_id) values('${team}','Synthetic confirmation burst','${owner}');
   insert into public.team_members(team_id,user_id,base_role) values('${team}','${owner}','admin') on conflict do nothing;
   update private.catalog_global_policy set environment='beta',epoch=1,state='active',media_origin='https://global.test.invalid',routing_revision='fixture',serving_revision='fixture',serving_verified_at=clock_timestamp(),activated_at=now(),delete_after=now()+interval '720 hours';
   insert into private.catalog_global_images(id,environment,canonical_key,sha256,mime,size_bytes,width,height,classification,state,content_proof_revision,content_expires_at)
    select v.id::uuid,'beta','g1/'||v.id,encode(sha256(convert_to(v.id,'UTF8')),'hex'),'image/jpeg',1000,500,500,'{"mode":"unclassified","garment":null,"color":null,"reason":"unknown","vocabularyVersion":"catalog-clothing-v1"}','ready','fixture',clock_timestamp()+interval '24 hours'
    from(values ${pictures.map(id => `('${id}')`).join(',')})v(id);
   insert into private.catalog_global_aliases(image_id,generation,public_url,key_version,state,identity_revision,identity_verified_at)
    select v.id::uuid,1,'https://global.test.invalid/g/burst-'||v.id||'.jpg',1,'ready','fixture',clock_timestamp()
    from(values ${pictures.map(id => `('${id}')`).join(',')})v(id);
   commit;`);
      // Each round draws every picture of the pool: the shape of a few-hundred-row catalog.
      for (const round of rounds)
        await sql(
          `select public.service_catalog_global_allocate('${owner}','${team}','${round.catalog}','${round.intent}',${PICTURES},1);`
        );
    }, 120_000);

    afterAll(async () => {
      await sql(`begin;
  delete from private.catalog_global_use_receipts where assignment_id in(select id from private.catalog_global_assignments where catalog_id in(select id from private.catalog_global_identities where team_id='${team}'));
  delete from private.catalog_global_recipes where catalog_id in(select id from private.catalog_global_identities where team_id='${team}');
  delete from private.catalog_global_assignments where catalog_id in(select id from private.catalog_global_identities where team_id='${team}');
  delete from private.catalog_global_identities where team_id='${team}';
  delete from private.catalog_global_aliases where image_id in(${pictures.map(id => `'${id}'`).join(',')});
  delete from private.catalog_global_images where id in(${pictures.map(id => `'${id}'`).join(',')});
  delete from public.teams where id='${team}';delete from public.admin_users where user_id='${owner}';delete from auth.users where id='${owner}';
  alter table private.catalog_global_policy disable trigger catalog_global_policy_immutable;
  update private.catalog_global_policy set environment=null,epoch=0,state='prepared',media_origin=null,routing_revision='unconfigured',serving_revision=null,serving_verified_at=null,activated_at=null,delete_after=null;
  alter table private.catalog_global_policy enable trigger catalog_global_policy_immutable;commit;`);
    }, 60_000);

    it('seven rounds confirming the same pictures at once all count, each use once', async () => {
      const outcomes = await Promise.allSettled(
        rounds.map(round =>
          sql(
            `begin;select public.service_catalog_global_confirm('${team}','${round.intent}','${round.intent}');select pg_sleep(0.4);commit;`
          )
        )
      );
      const failures = outcomes.flatMap(outcome =>
        outcome.status === 'rejected' ? [String(outcome.reason).slice(0, 200)] : []
      );
      expect(failures).toEqual([]);
      expect(
        await sql(
          `select min(confirmed_uses)||'/'||max(confirmed_uses) from private.catalog_global_images where id in(${pictures.map(id => `'${id}'`).join(',')})`
        )
      ).toBe(`${ROUNDS}/${ROUNDS}`);
      expect(
        await sql(
          `select count(*) from private.catalog_global_use_receipts r join private.catalog_global_assignments a on a.id=r.assignment_id join private.catalog_global_identities c on c.id=a.catalog_id where c.team_id='${team}'`
        )
      ).toBe(String(ROUNDS * PICTURES));
      // A replay counts nothing again and takes no turn.
      await sql(
        `select public.service_catalog_global_confirm('${team}','${rounds[0]!.intent}','${rounds[0]!.intent}');`
      );
      expect(
        await sql(
          `select max(confirmed_uses) from private.catalog_global_images where id in(${pictures.map(id => `'${id}'`).join(',')})`
        )
      ).toBe(String(ROUNDS));
    }, 60_000);
  }
);
