import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * 1.4.2: a restitch update round that waits for an agent (AGENT_REQUIRED) must
 * say so in the manager row instead of a bare "0 of N".
 */
let db: TeamTestDb;
beforeAll(async () => {
  db = await createTeamTestDb();
}, 180_000);
afterAll(async () => {
  await db?.close();
});
it('carries the waiting round reason in the registry video progress', async () => {
  // Since 20261231800000 the generation keeps only its lookup of the video set and answers
  // through catalog_registry_video_generation_of, which holds the rest of the body: the reason
  // must be said there, and the generation must answer through it.
  const [generation, body] = await Promise.all(
    [
      'private.catalog_registry_video_generation(uuid,uuid)',
      'private.catalog_registry_video_generation_of(uuid,uuid,uuid)'
    ].map(
      async signature =>
        (
          await db.root<{ d: string }>(`select pg_get_functiondef('${signature}'::regprocedure) d`)
        )[0]!.d
    )
  );
  expect(generation).toContain('catalog_registry_video_generation_of(');
  const source = body!;
  expect(source).toContain("'waitReason',reason");
  expect(source).toContain('coalesce(n0.failure_code,a.failure_code) into reason');
  // A ready set never reports a stale reason.
  expect(source).toContain("if st<>'ready' then");
});
