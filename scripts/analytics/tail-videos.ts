import { query } from './db.js';
import { getSchema } from './schema.js';
import type { ResolvedPeriod } from './types.js';

/**
 * 086: the pool of tail videos and what the tails of re-stitched videos were made from.
 *
 * Two sources, read separately because they differ in what they can prove:
 * - `public.analytics_restitch_global_videos` (the shared pool, one row per video, no object key or
 *   checksum) is the authoritative state of the pool;
 * - `public.agent_journal_records` (category `stitcher`, code `restitch_tail`) is what the agent
 *   reported for a run. It only exists for runs of an agent whose journal reached the database,
 *   so its counts are a lower bound, never the number of variations made.
 */
export interface TailPoolRow {
  id: string;
  state: 'ready' | 'retired';
  duration_seconds: number;
  width: number | null;
  height: number | null;
  frame_rate: number | null;
  size_bytes: number;
  issued_count: number;
  added_at: string;
  retired_at: string | null;
}
export interface TailPoolSummary {
  ready: number;
  retired: number;
  minutes: number;
  megabytes: number;
  issued_total: number;
}
export interface TailRunsSummary {
  runs: number;
  by_kind: Record<string, number>;
  by_source: Record<string, number>;
  failure_codes: Record<string, number>;
  fit_cache_hits: number;
  fit_cache_misses: number;
  /** 19.12: where the fitted file came from — this computer, a ready copy, an encode. */
  by_fit_source: Record<string, number>;
  prepare_ms_p50: number | null;
  prepare_ms_p95: number | null;
}
export interface TailVideosData {
  supported: boolean;
  pool: { supported: boolean; summary: TailPoolSummary | null; videos: TailPoolRow[] };
  runs: { supported: boolean; summary: TailRunsSummary | null };
  blind_spots: string[];
}

const num = (value: unknown): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error('tail-videos: malformed number in projection');
  return parsed;
};
const numOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : num(value);
const iso = (value: unknown): string | null =>
  value === null || value === undefined ? null : new Date(value as string | Date).toISOString();
const bump = (counts: Record<string, number>, key: string) => {
  counts[key] = (counts[key] ?? 0) + 1;
};
const percentile = (sorted: number[], p: number): number | null =>
  sorted.length === 0
    ? null
    : sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!;
const round1 = (value: number): number => Math.round(value * 10) / 10;

export async function getTailVideos(period: ResolvedPeriod): Promise<TailVideosData> {
  const schema = await getSchema();
  const blind_spots: string[] = [];

  // A one-view probe of its own: the shared schema summary lists the sources other commands name
  // as missing, and this projection is not one of them.
  const [probe] = await query<{ present: boolean }>(
    `select exists (select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'analytics_restitch_global_videos') as present`,
    []
  );
  const poolSupported = Boolean(probe?.present);
  let videos: TailPoolRow[] = [];
  let poolSummary: TailPoolSummary | null = null;
  if (poolSupported) {
    const rows = await query<Record<string, unknown>>(
      `select id::text, state, duration_seconds, width, height, frame_rate, size_bytes,
              issued_count, added_at, retired_at
         from public.analytics_restitch_global_videos
        order by added_at, id`,
      []
    );
    videos = rows.map(row => ({
      id: String(row.id),
      state: row.state === 'retired' ? 'retired' : 'ready',
      duration_seconds: num(row.duration_seconds),
      width: numOrNull(row.width),
      height: numOrNull(row.height),
      frame_rate: numOrNull(row.frame_rate),
      size_bytes: num(row.size_bytes),
      issued_count: num(row.issued_count),
      added_at: iso(row.added_at)!,
      retired_at: iso(row.retired_at)
    }));
    poolSummary = {
      ready: videos.filter(v => v.state === 'ready').length,
      retired: videos.filter(v => v.state === 'retired').length,
      minutes: round1(videos.reduce((sum, v) => sum + v.duration_seconds, 0) / 60),
      megabytes: round1(videos.reduce((sum, v) => sum + v.size_bytes, 0) / 1_048_576),
      issued_total: videos.reduce((sum, v) => sum + v.issued_count, 0)
    };
    blind_spots.push(
      'The pool is its current state; --as-of does not reconstruct it.',
      'issued_count is how often the server handed a video out as a candidate, not how often a tail was cut from it: the agent tries candidates in order and may skip one.'
    );
  } else {
    blind_spots.push(
      'The shared pool projection public.analytics_restitch_global_videos is absent (migration 20270108120000) or the SELECT-only role lacks its grant; the pool is unknown, not empty.'
    );
  }

  const journalSupported = Boolean(schema.tables.agent_journal_records);
  let runsSummary: TailRunsSummary | null = null;
  if (journalSupported) {
    const rows = await query<{ props: Record<string, unknown> | null }>(
      `select props from public.agent_journal_records
        where category = 'stitcher' and code = 'restitch_tail'
          and ($1::timestamptz is null or recorded_at >= $1::timestamptz)
          and recorded_at <= $2::timestamptz
        order by recorded_at, agent_instance_id, seq
        limit 20001`,
      [period.start, period.end]
    );
    const truncated = rows.length > 20_000;
    const kinds: Record<string, number> = {};
    const sources: Record<string, number> = {};
    const failures: Record<string, number> = {};
    const prepare: number[] = [];
    let hits = 0;
    let misses = 0;
    const fitSources: Record<string, number> = {};
    for (const { props } of rows.slice(0, 20_000)) {
      const p = props ?? {};
      bump(kinds, typeof p.tailKind === 'string' ? p.tailKind : 'unknown');
      if (typeof p.tailSource === 'string') bump(sources, p.tailSource);
      if (typeof p.tailFailures === 'string')
        for (const code of p.tailFailures.split('+')) {
          if (/^[A-Z][A-Z0-9_]{0,63}$/u.test(code)) bump(failures, code);
        }
      if (typeof p.tailPrepareMs === 'number') prepare.push(p.tailPrepareMs);
      if (p.tailFitCacheHit === true) hits += 1;
      else if (p.tailFitCacheHit === false) misses += 1;
      if (
        p.tailFitSource === 'cache' ||
        p.tailFitSource === 'copy' ||
        p.tailFitSource === 'encoded'
      )
        bump(fitSources, p.tailFitSource);
    }
    prepare.sort((a, b) => a - b);
    runsSummary = {
      runs: Math.min(rows.length, 20_000),
      by_kind: kinds,
      by_source: sources,
      failure_codes: failures,
      fit_cache_hits: hits,
      fit_cache_misses: misses,
      by_fit_source: fitSources,
      prepare_ms_p50: percentile(prepare, 0.5),
      prepare_ms_p95: percentile(prepare, 0.95)
    };
    if (truncated)
      blind_spots.push('Only the first 20000 journal records of the period are counted.');
    blind_spots.push(
      'Runs come from the agent journal the web forwarded (kept 30 days): a run whose agent never delivered its journal is absent, so the counts are a lower bound. A space or catalog that did not choose a video tail writes no record, so image tails are not counted here.',
      'A journal value longer than 64 characters is refused by the server, so a run with many failure codes may lack tailFailures; kind and source still arrive.'
    );
  } else {
    blind_spots.push(
      'agent_journal_records is not visible to this role: what the tails were made from (space, global or picture fallback) is unknown. Look in the agent journal on the computer (stitcher / restitch_tail).'
    );
  }

  return {
    supported: poolSupported || journalSupported,
    pool: { supported: poolSupported, summary: poolSummary, videos },
    runs: { supported: journalSupported, summary: runsSummary },
    blind_spots
  };
}

export function formatTailVideos(data: TailVideosData): string {
  const lines: string[] = [];
  const pool = data.pool.summary;
  if (pool) {
    lines.push(
      `Shared pool: ${pool.ready} ready, ${pool.retired} retired; ${pool.minutes} min, ${pool.megabytes} MB; handed out ${pool.issued_total} times`
    );
    for (const v of data.pool.videos)
      lines.push(
        `  ${v.id} ${v.state} ${round1(v.duration_seconds)} s ${v.width ?? '?'}x${v.height ?? '?'} ${round1(v.size_bytes / 1_048_576)} MB issued ${v.issued_count}`
      );
  } else lines.push('Shared pool: unsupported (projection absent)');
  const runs = data.runs.summary;
  if (runs) {
    lines.push(
      `Tails in the period (journal): ${runs.runs} runs; by kind ${JSON.stringify(runs.by_kind)}; by source ${JSON.stringify(runs.by_source)}; failures ${JSON.stringify(runs.failure_codes)}`,
      `  fit cache hits ${runs.fit_cache_hits}, misses ${runs.fit_cache_misses}; fit from ${JSON.stringify(runs.by_fit_source)}; prepare p50 ${runs.prepare_ms_p50 ?? '-'} ms, p95 ${runs.prepare_ms_p95 ?? '-'} ms`
    );
  } else lines.push('Tails in the period: unsupported (agent journal not visible)');
  for (const spot of data.blind_spots) lines.push(`Blind spot: ${spot}`);
  return lines.join('\n');
}
