import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAnalyticsDb, type AnalyticsTestDb } from './support/analytics-pglite';
import { resolvePeriod } from '../scripts/analytics/periods';
import { getTailVideos, formatTailVideos } from '../scripts/analytics/tail-videos';

/**
 * 086: `tail-videos` reads the pool projection and the agent journal record `restitch_tail`, and says
 * `supported: false` with a blind spot, never zero, when a source is not there.
 */
const POOL = `create table public.analytics_restitch_global_videos(
  id uuid, state text, duration_seconds numeric, width int, height int, frame_rate numeric,
  size_bytes bigint, issued_count bigint, added_at timestamptz, retired_at timestamptz)`;
const AGENT = '08600000-0000-4000-8000-000000000001';

let db: AnalyticsTestDb;
beforeEach(async () => {
  db = await createAnalyticsDb();
}, 30000);
afterEach(async () => db?.close());

describe('tail-videos', () => {
  it('is unsupported, with blind spots, when neither source exists', async () => {
    await db.close();
    db = await createAnalyticsDb({ schema: 'pre-031' });
    const data = await getTailVideos(resolvePeriod('all', undefined));
    expect(data.supported).toBe(false);
    expect(data.pool.summary).toBeNull();
    expect(data.runs.summary).toBeNull();
    expect(data.blind_spots.join(' ')).toMatch(/unknown, not empty/u);
    expect(data.blind_spots.join(' ')).toMatch(/restitch_tail/u);
  });

  it('sums the pool and counts the tails by kind, source and failure', async () => {
    await db.exec(`${POOL};
      insert into public.analytics_restitch_global_videos values
       ('08600000-0000-4000-8000-0000000000a1','ready',90,1080,1920,30,10485760,4,'2026-12-01T10:00:00Z',null),
       ('08600000-0000-4000-8000-0000000000a2','retired',30,720,1280,25,5242880,2,'2026-12-01T11:00:00Z','2026-12-05T10:00:00Z');
      insert into public.agent_journal_records(agent_instance_id,seq,recorded_at,category,code,props) values
       ('${AGENT}',1,'2026-12-10T10:00:00Z','stitcher','restitch_tail','{"tailKind":"video","tailSource":"space","tailPrepareMs":1000,"tailFitCacheHit":false,"tailFitSource":"copy"}'),
       ('${AGENT}',2,'2026-12-10T10:01:00Z','stitcher','restitch_tail','{"tailKind":"video","tailSource":"global","tailPrepareMs":200,"tailFitCacheHit":true,"tailFitSource":"cache"}'),
       ('${AGENT}',3,'2026-12-10T10:02:00Z','stitcher','restitch_tail','{"tailKind":"image","tailSource":"fallback","tailFailures":"TAIL_VIDEO_UNDECODABLE+TAIL_VIDEO_REFUSED"}'),
       ('${AGENT}',4,'2026-12-10T10:03:00Z','stitcher','other_code','{"tailKind":"video"}');`);
    const data = await getTailVideos(resolvePeriod('all', undefined));
    expect(data.supported).toBe(true);
    expect(data.pool.summary).toEqual({
      ready: 1,
      retired: 1,
      minutes: 2,
      megabytes: 15,
      issued_total: 6
    });
    expect(data.pool.videos.map(v => v.state)).toEqual(['ready', 'retired']);
    expect(data.runs.summary).toMatchObject({
      runs: 3,
      by_kind: { video: 2, image: 1 },
      by_source: { space: 1, global: 1, fallback: 1 },
      failure_codes: { TAIL_VIDEO_UNDECODABLE: 1, TAIL_VIDEO_REFUSED: 1 },
      fit_cache_hits: 1,
      fit_cache_misses: 1,
      by_fit_source: { cache: 1, copy: 1 },
      prepare_ms_p50: 200,
      prepare_ms_p95: 1000
    });
    expect(JSON.stringify(data)).not.toMatch(/object_key|checksum/u);
    expect(formatTailVideos(data)).toMatch(/1 ready, 1 retired/u);
  });

  it('keeps only the journal records inside the period', async () => {
    await db.exec(`      insert into public.agent_journal_records(agent_instance_id,seq,recorded_at,category,code,props) values
       ('${AGENT}',1,'2020-01-01T00:00:00Z','stitcher','restitch_tail','{"tailKind":"video","tailSource":"space"}');`);
    const data = await getTailVideos(resolvePeriod('7d', undefined));
    expect(data.pool.supported).toBe(false);
    expect(data.runs.summary?.runs).toBe(0);
  });
});
