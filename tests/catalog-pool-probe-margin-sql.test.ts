import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { GLOBAL_IMAGE, globalTestDb } from './support/catalog-global-db';
import type { TeamTestDb } from './support/team-db';

/**
 * Production 2026-12-10 (20261231949000):
 * - serving was proven every 80–100 s against a 120 s window, so one missed 30 s tick refused
 *   catalogs (GLOBAL_IMAGE_READINESS_UNKNOWN). A tick now probes once serving is older than 15 s
 *   and a ready picture is due 25 s after its last success: serving is proven on every tick.
 * - one failed probe run took a ready picture out at once (c05f72b4, 14:52:35) and refused the
 *   catalogs that held it. It now leaves 'ready' only after two failed runs in a row.
 * - the worker call gives up after 10 s instead of 65 s.
 */
let db: TeamTestDb;
const SECOND = '00000000-0000-4000-8000-000000949002';

beforeAll(async () => {
  ({ db } = await globalTestDb());
  await db.root(
    `insert into private.catalog_global_images(id,environment,canonical_key,sha256,mime,size_bytes,width,height,classification,state,content_proof_revision,content_verified_at,content_expires_at)
  values($1::uuid,'beta','g1/'||$1::text,repeat('b',64),'image/jpeg',1000,500,500,'{"mode":"unclassified","garment":null,"color":null,"reason":"unknown","vocabularyVersion":"catalog-clothing-v1"}','ready','fixture-v1',clock_timestamp()-interval '1 hour',clock_timestamp()+interval '23 hours')`,
    [SECOND]
  );
  await db.root(
    `insert into private.catalog_global_aliases(image_id,generation,public_url,key_version,state,identity_revision,identity_verified_at)
 select $1::uuid,g,'https://media.example.test/g/second-'||g||'.jpg',1,'ready','fixture-v1',clock_timestamp() from generate_series(1,3) g`,
    [SECOND]
  );
}, 60_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.root(
    "update private.catalog_global_images set state='ready',probe_failures=0,next_probe_at=clock_timestamp()-interval '1 second',content_expires_at=clock_timestamp()+interval '23 hours'"
  );
});

const work = async (action: string, data: Record<string, unknown> = {}) =>
  (
    await db.root<{ value: unknown }>('select public.service_catalog_global_work($1,$2,$3) value', [
      action,
      'fixture:probe-margin',
      JSON.stringify(data)
    ])
  )[0]!.value;
const servingAge = (seconds: number) =>
  db.root(
    `update private.catalog_global_policy set serving_verified_at=clock_timestamp()-make_interval(secs=>$1) where singleton`,
    [seconds]
  );
const candidates = async () =>
  ((await work('probe_candidates', { dueOnly: true })) as { id: string }[]).map(item => item.id);
const probe = (image: string, sha: string, success: boolean) =>
  work('probe', {
    imageId: image,
    sha256: sha,
    environment: 'beta',
    revision: 'fixture-v1',
    success
  });
const image = async (id: string) =>
  (
    await db.root<{ state: string; failures: number; due_in: number }>(
      `select state,probe_failures failures,
        round(extract(epoch from next_probe_at-clock_timestamp()))::integer due_in
       from private.catalog_global_images where id=$1`,
      [id]
    )
  )[0]!;

it('probes on every 30 s tick: serving older than 15 s makes due ready pictures candidates', async () => {
  // The cron ticks every 30 s; the last success is ~30 s old at the next tick.
  await servingAge(29);
  expect(await candidates()).toContain(GLOBAL_IMAGE);
  // 20 s old was below the old 60 s threshold: no probe then, serving reached 80–100 s.
  await servingAge(20);
  expect(await candidates()).toContain(GLOBAL_IMAGE);
  // Fresh serving with every picture's proof and aliases in order: nothing to do.
  await servingAge(5);
  expect(await candidates()).toEqual([]);
});

it('a success proves serving and makes the picture due again in 25 s', async () => {
  await servingAge(40);
  await probe(GLOBAL_IMAGE, 'a'.repeat(64), true);
  expect(await image(GLOBAL_IMAGE)).toMatchObject({ state: 'ready', failures: 0 });
  expect((await image(GLOBAL_IMAGE)).due_in).toBeGreaterThanOrEqual(24);
  expect((await image(GLOBAL_IMAGE)).due_in).toBeLessThanOrEqual(25);
  const [policy] = await db.root<{ age: number }>(
    'select extract(epoch from clock_timestamp()-serving_verified_at)::integer age from private.catalog_global_policy'
  );
  expect(policy!.age).toBeLessThanOrEqual(1);
});

it('keeps a ready picture ready after one failed run and takes it out after a second in a row', async () => {
  await probe(GLOBAL_IMAGE, 'a'.repeat(64), false);
  const suspect = await image(GLOBAL_IMAGE);
  expect(suspect).toMatchObject({ state: 'ready', failures: 1 });
  expect(suspect.due_in).toBeLessThanOrEqual(10);
  // Still usable for the catalogs that hold it: validate_rows and allocate read state='ready'.
  // It is the first candidate of the next tick, ahead of a picture checked longer ago, and a
  // candidate even while serving is fresh.
  await db.root(
    "update private.catalog_global_images set next_probe_at=clock_timestamp()-interval '1 second'"
  );
  await servingAge(30);
  expect(await candidates()).toEqual([GLOBAL_IMAGE, SECOND]);
  await servingAge(5);
  expect(await candidates()).toEqual([GLOBAL_IMAGE]);
  await probe(GLOBAL_IMAGE, 'a'.repeat(64), false);
  expect(await image(GLOBAL_IMAGE)).toMatchObject({ state: 'unknown', failures: 2 });
  expect((await image(GLOBAL_IMAGE)).due_in).toBeGreaterThanOrEqual(59);
  // A success brings it back and clears the count.
  await probe(GLOBAL_IMAGE, 'a'.repeat(64), true);
  expect(await image(GLOBAL_IMAGE)).toMatchObject({ state: 'ready', failures: 0 });
});

it('a failure followed by a success is no strike', async () => {
  await probe(SECOND, 'b'.repeat(64), false);
  await probe(SECOND, 'b'.repeat(64), true);
  await probe(SECOND, 'b'.repeat(64), false);
  expect(await image(SECOND)).toMatchObject({ state: 'ready', failures: 1 });
});

it('takes out at once a picture whose content proof has expired', async () => {
  await db.root(
    "update private.catalog_global_images set content_expires_at=clock_timestamp()-interval '1 second' where id=$1",
    [SECOND]
  );
  await probe(SECOND, 'b'.repeat(64), false);
  expect(await image(SECOND)).toMatchObject({ state: 'unknown', failures: 1 });
});

it('calls the worker with a 10 s timeout, inside the 30 s tick', async () => {
  const [definition] = await db.root<{ body: string }>(
    "select pg_get_functiondef('private.invoke_catalog_global_images_worker()'::regprocedure) body"
  );
  expect(definition!.body).toContain('timeout_milliseconds:=10000');
  expect(definition!.body).not.toContain('timeout_milliseconds:=65000');
});
