/**
 * Launch speed benchmarks against the local beta (R2 space).
 *
 *   node scripts/perf/launch-bench.mjs <scenario> [--label x] [--runs 1] [--videos id,id]
 *        [--rows n] [--products n] [--variations n] [--restitch | --no-restitch] [--keep]
 *
 * Scenarios (defaults):
 *   same-video-5  5 quick rows over one video, each re-stitched once
 *   quick-10      10 quick rows of 100 products at once, no re-stitch
 *   big-2000      1 catalog of 2000 products, no re-stitch
 *   launch        one full launch: save, generate, re-stitch (3 variations), catalog
 *   cleanup       --since <ISO time>: trash what an interrupted run left behind
 *
 * The product's own web modules are called inside a headless Chromium on the beta's Vite,
 * so the "click" runs the same code the buttons run, including the browser-driven
 * variation loop. A branch under test is measured by restarting the beta's web, agent
 * and functions from that branch; this file does not need to change.
 *
 * Stages come from two sources: network calls seen by the page, and state changes seen by
 * polling the beta database every 400 ms. All times are seconds after the click.
 *
 * Local beta only: it refuses any non-loopback Supabase URL.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const DOCKER_HOST =
  process.env.DOCKER_HOST ?? 'unix:///Volumes/LaCie/DevData/Colima/soty-beta-047/docker.sock';
const OUT = process.env.BENCH_OUT ?? '/Volumes/LaCie/DevData/Soty/perf-team/bench';
const TEAM = process.env.BENCH_TEAM ?? '09f9ee21-ea68-427d-9000-2760e3d23315';
const EMAIL = 'beta@soty.local';
/** A real work creative already in the bench space (53 MB, H.264). */
const DEFAULT_VIDEO = '7d0418bd-a422-463a-9aaa-38efcc5047b9';
const POLL_MS = 400;
const LIMIT_MS = 30 * 60_000;

const SCENARIOS = {
  'same-video-5': { rows: 5, products: 100, variations: 1, restitch: true },
  'quick-10': { rows: 10, products: 100, variations: 1, restitch: false },
  'big-2000': { rows: 1, products: 2000, variations: 1, restitch: false },
  launch: { rows: 1, products: 100, variations: 3, restitch: true },
  cleanup: {}
};

function options(argv) {
  const [name, ...rest] = argv;
  if (!SCENARIOS[name]) {
    console.error(`Unknown scenario. One of: ${Object.keys(SCENARIOS).join(', ')}`);
    process.exit(2);
  }
  const value = flag => {
    const at = rest.indexOf(flag);
    return at < 0 ? null : rest[at + 1];
  };
  const base = SCENARIOS[name];
  return {
    name,
    rows: Number(value('--rows') ?? base.rows),
    products: Number(value('--products') ?? base.products),
    variations: Number(value('--variations') ?? base.variations),
    restitch: rest.includes('--restitch')
      ? true
      : rest.includes('--no-restitch')
        ? false
        : base.restitch,
    runs: Number(value('--runs') ?? 1),
    videos: (value('--videos') ?? DEFAULT_VIDEO).split(','),
    label: value('--label') ?? 'base',
    keep: rest.includes('--keep'),
    since: value('--since')
  };
}

const env = Object.fromEntries(
  readFileSync('.env.beta', 'utf8')
    .split('\n')
    .filter(line => /^[A-Z_]+=/.test(line))
    .map(line => [
      line.slice(0, line.indexOf('=')),
      line.slice(line.indexOf('=') + 1).replace(/^"|"$/g, '')
    ])
);
const SUPABASE = env.VITE_SUPABASE_URL;
const WEB = env.VITE_SITE_URL;
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(SUPABASE ?? ''))
  throw new Error('The bench runs against the local beta only.');

const project = /^project_id\s*=\s*"([^"]+)"/m.exec(
  readFileSync('supabase/config.toml', 'utf8')
)[1];

const psqlArgs = [
  'exec',
  '-i',
  `supabase_db_${project}`,
  'psql',
  '-U',
  'postgres',
  '-d',
  'postgres',
  '-XqAt',
  '-v',
  'ON_ERROR_STOP=1'
];

/** One psql kept open: a `docker exec` per poll costs more than the poll interval. */
function openDatabase() {
  const child = spawn('docker', psqlArgs, {
    env: { ...process.env, DOCKER_HOST },
    stdio: ['pipe', 'pipe', 'inherit']
  });
  let buffer = '';
  const waiting = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n--end--\n')) >= 0) {
      const text = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 9);
      waiting.shift()?.resolve(text);
    }
  });
  child.on('exit', code => {
    for (const one of waiting.splice(0)) one.reject(new Error(`psql exited ${code}`));
  });
  return {
    query(sql) {
      return new Promise((resolve, reject) => {
        waiting.push({ resolve, reject });
        child.stdin.write(`${sql.trim().replace(/;$/, '')};\n\\echo --end--\n`);
      });
    },
    async json(sql) {
      const text = await this.query(sql);
      return text ? JSON.parse(text) : null;
    },
    close: () => child.stdin.end()
  };
}

const literal = value => `'${String(value).replaceAll("'", "''")}'`;

async function session() {
  const status = execFileSync('npx', ['supabase', 'status', '-o', 'env'], {
    env: { ...process.env, DOCKER_HOST },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const key = /^SERVICE_ROLE_KEY="?([^"\n]+)"?/m.exec(status)?.[1];
  if (!key) throw new Error('No local service role key.');
  const link = await fetch(`${SUPABASE}/auth/v1/admin/generate_link`, {
    method: 'POST',
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'magiclink', email: EMAIL })
  }).then(response => response.json());
  const signedIn = await fetch(`${SUPABASE}/auth/v1/verify`, {
    method: 'POST',
    headers: { apikey: env.VITE_SUPABASE_PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'magiclink', token_hash: link.hashed_token })
  }).then(response => response.json());
  if (!signedIn.access_token) throw new Error('Beta sign-in failed.');
  return signedIn;
}

function agentToken() {
  const file = path.join(os.homedir(), 'Library/Application Support/Soty Beta/session-token.json');
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  return typeof parsed === 'string' ? parsed : (parsed.token ?? parsed.sessionToken);
}

async function openPage(signedIn) {
  const browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'uk-UA' });
  await context.addInitScript(
    ([key, value]) => localStorage.setItem(key, value),
    [`sb-${new URL(SUPABASE).hostname.split('.')[0]}-auth-token`, JSON.stringify(signedIn)]
  );
  const page = await context.newPage();
  // A cold Vite on the USB disk takes minutes for the first page. The error is replaced
  // because Playwright's own message carries the whole URL, token included.
  await page
    .goto(`${WEB}/tool#agentToken=${agentToken()}`, { waitUntil: 'load', timeout: 600_000 })
    .catch(() => {
      throw new Error('The beta web did not load.');
    });
  await page.waitForTimeout(6000);
  return { browser, page };
}

/** Calls worth a line in the report; everything else is polling noise. */
const INTERESTING = [
  [/drive-ops\/quick-catalogs\/admit/, 'admit'],
  [/drive-ops\/launches\/generate/, 'generate'],
  [/drive-ops\/launches\/sources\/refresh/, 'sources.refresh'],
  [/rpc\/save_launch_draft/, 'save_draft'],
  [/space-storage\/catalog-variants\/run/, 'variant.run'],
  [/\/api\/team\/process/, 'agent.process']
];

function recordNetwork(page, calls, clock) {
  const open = new Map();
  page.on('request', request => {
    if (request.method() === 'OPTIONS') return;
    const hit = INTERESTING.find(([pattern]) => pattern.test(request.url()));
    if (hit) open.set(request, { name: hit[1], from: clock() });
  });
  const done = async request => {
    const call = open.get(request);
    if (!call) return;
    open.delete(request);
    const entry = { ...call, to: clock() };
    calls.push(entry);
    // A refusal's code is the finding (NAME_CONFLICT, WRONG_STATE); keep it by name only.
    const response = await request.response().catch(() => null);
    const body = await response?.text().catch(() => '');
    const code = /"(?:code|error)"\s*:\s*"([A-Z_]{3,})"/.exec(body ?? '')?.[1];
    if (!response) entry.name += ' (no answer)';
    else if (code || response.status() >= 400)
      entry.name += ` (${response.status()}${code ? ` ${code}` : ''})`;
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
}

/**
 * The browser side of a quick batch, the same calls QuickCatalogs.tsx makes: submit, poll
 * every 1.5 s, and hand every pending set to this computer's Soty (retry after 20 s).
 */
async function quickInPage({ teamId, actor, key, rows, limitMs }) {
  const { quickCatalogApi } = await import('/src/api/quick-catalogs.ts');
  const variants = await import('/src/team/product-catalog/spaceCatalogVariants.ts');
  const { quickCatalogVariantSets } = await import('/src/team/launches/QuickCatalogs.tsx');
  const started = Date.now();
  let receipt = await quickCatalogApi.submit(teamId, actor, key, rows);
  let running = null;
  let notBefore = 0;
  let unreachable = 0;
  let latest = [];
  const stops = [];
  while (receipt.rows.some(row => ['pending', 'running'].includes(row.state))) {
    if (Date.now() - started > limitMs) break;
    const sets = quickCatalogVariantSets(receipt.rows);
    latest = sets;
    if (sets.length && !running && Date.now() >= notBefore)
      running = variants
        .runSpaceVariantSets({
          teamId,
          // A newer pass reads the list as it goes, as the page's hook gives it.
          sets: variants.spaceVariantsRetryMs ? () => latest : sets,
          signal: new AbortController().signal
        })
        .then(outcome => {
          if (outcome.kind === 'stopped') stops.push(outcome.code);
          unreachable =
            outcome.kind === 'stopped' && outcome.code === 'AGENT_UNREACHABLE'
              ? unreachable + 1
              : 0;
          if (outcome.kind !== 'waiting' && outcome.kind !== 'stopped') return;
          // Newer web code decides the wait from the outcome; older has one constant.
          notBefore =
            Date.now() +
            (variants.spaceVariantsRetryMs?.(outcome, unreachable) ??
              variants.SPACE_VARIANTS_RETRY_MS);
        })
        .finally(() => {
          running = null;
        });
    await new Promise(resolve => setTimeout(resolve, 1500));
    receipt = (await quickCatalogApi.read(teamId, key)) ?? receipt;
  }
  return {
    doneMs: Date.now() - started,
    stops,
    results: receipt.rows.map(row => ({
      state: row.state,
      error: row.errorCode,
      id: row.catalogId
    }))
  };
}

/** One launch as the Generate button makes it: sources, save, health, generate, variations. */
async function launchInPage({ teamId, config, limitMs }) {
  const { launchApi } = await import('/src/api/launches.ts');
  const { agentCanRunSpaceVariants } = await import('/src/api/client.ts');
  const variants = await import('/src/team/product-catalog/spaceCatalogVariants.ts');
  const { spaceLaunchVariantSets } = await import('/src/team/launches/useSpaceLaunchVariants.ts');
  const started = Date.now();
  const sources = await launchApi.refreshSources(teamId, config);
  const saved = await launchApi.save({
    teamId,
    id: null,
    version: null,
    requestKey: crypto.randomUUID(),
    config,
    sources
  });
  const foreground = config.catalog.restitchEnabled && (await agentCanRunSpaceVariants()) === 'yes';
  await launchApi.generate(
    teamId,
    saved.id,
    saved.version,
    crypto.randomUUID(),
    undefined,
    undefined,
    foreground ? true : undefined
  );
  let detail = await launchApi.detail(teamId, saved.id);
  let running = null;
  let notBefore = 0;
  let unreachable = 0;
  let latest = [];
  const stops = [];
  const final = ['succeeded', 'failed', 'canceled', 'canceled_with_cleanup_pending'];
  while (!final.includes(detail.generation?.state)) {
    if (Date.now() - started > limitMs) break;
    const sets = spaceLaunchVariantSets(detail.generation);
    latest = sets;
    if (sets.length && !running && Date.now() >= notBefore)
      running = variants
        .runSpaceVariantSets({
          teamId,
          // A newer pass reads the list as it goes, as the page's hook gives it.
          sets: variants.spaceVariantsRetryMs ? () => latest : sets,
          signal: new AbortController().signal
        })
        .then(outcome => {
          if (outcome.kind === 'stopped') stops.push(outcome.code);
          unreachable =
            outcome.kind === 'stopped' && outcome.code === 'AGENT_UNREACHABLE'
              ? unreachable + 1
              : 0;
          if (outcome.kind !== 'waiting' && outcome.kind !== 'stopped') return;
          // Newer web code decides the wait from the outcome; older has one constant.
          notBefore =
            Date.now() +
            (variants.spaceVariantsRetryMs?.(outcome, unreachable) ??
              variants.SPACE_VARIANTS_RETRY_MS);
        })
        .finally(() => {
          running = null;
        });
    await new Promise(resolve => setTimeout(resolve, 2000));
    detail = await launchApi.detail(teamId, saved.id);
  }
  return {
    doneMs: Date.now() - started,
    stops,
    launchId: saved.id,
    results: [{ state: detail.generation?.state, error: detail.generation?.safeErrorCode ?? null }]
  };
}

/** Everything the pipeline wrote for this space since the click. */
const snapshotSql = since => `
with t as (select ${literal(TEAM)}::uuid team, ${literal(since)}::timestamptz since)
select coalesce(jsonb_agg(e), '[]') from (
  select 'row' kind, r.ordinal::text id, r.state state, null::text stage,
         jsonb_build_object('claims', r.claims, 'videoDone', r.video_done) extra
    from private.quick_catalog_rows r
    join private.quick_catalog_attempts a on a.id = r.attempt_id, t
   where r.team_id = t.team and a.created_at >= t.since
  union all
  select 'set', left(s.id::text, 8), s.state, null, null
    from private.space_catalog_variant_sets s, t
   where s.team_id = t.team and s.created_at >= t.since
  union all
  select 'operation', left(o.id::text, 8), o.state, o.stage, jsonb_build_object('kind', o.kind)
    from public.team_operations o, t
   where o.team_id = t.team and o.created_at >= t.since
  union all
  select 'copy', left(c.id::text, 8), c.state, null,
         jsonb_build_object('invocation', c.fence, 'held', c.lease_owner is not null)
    from private.catalog_video_r2_copies c, t
   where c.team_id = t.team and c.created_at >= t.since
  union all
  select 'intent', left(i.id::text, 8), i.state, null, null
    from private.catalog_generation_intents i, t
   where i.team_id = t.team and i.created_at >= t.since
  union all
  select 'launch', left(g.id::text, 8), g.state, g.stage, null
    from public.team_launch_generations g, t
   where g.team_id = t.team and g.created_at >= t.since
) e`;

const detailSql = since => `
with t as (select ${literal(TEAM)}::uuid team, ${literal(since)}::timestamptz since),
s as (select extract(epoch from since) at from t)
select jsonb_build_object(
  'operations', (select coalesce(jsonb_agg(jsonb_build_object('kind', o.kind, 'state', o.state,
      'from', round((extract(epoch from o.created_at) - s.at)::numeric, 2),
      'to', round((extract(epoch from coalesce(o.finished_at, o.updated_at)) - s.at)::numeric, 2),
      'bytes', o.bytes_total) order by o.created_at), '[]')
    from public.team_operations o, t, s where o.team_id = t.team and o.created_at >= t.since),
  'copies', (select coalesce(jsonb_agg(jsonb_build_object('state', c.state, 'attempts', c.attempts,
      'from', round((extract(epoch from c.created_at) - s.at)::numeric, 2),
      'to', round((extract(epoch from c.ready_at) - s.at)::numeric, 2)) order by c.created_at), '[]')
    from private.catalog_video_r2_copies c, t, s where c.team_id = t.team and c.created_at >= t.since),
  'intents', (select coalesce(jsonb_agg(jsonb_build_object('state', i.state,
      'from', round((extract(epoch from i.created_at) - s.at)::numeric, 2),
      'to', round((extract(epoch from i.updated_at) - s.at)::numeric, 2),
      'performance', i.checkpoint -> 'performance') order by i.created_at), '[]')
    from private.catalog_generation_intents i, t, s where i.team_id = t.team and i.created_at >= t.since)
)`;

/** What the run made: its catalogs and the re-stitched videos, to the space's trash. */
const madeSql = since => `
select coalesce(jsonb_agg(id order by created_at desc), '[]') from public.team_materials
 where team_id = ${literal(TEAM)} and created_at >= ${literal(since)}::timestamptz
   and lifecycle = 'active' and kind <> 'folder'`;

async function trashInPage({ teamId, ids }) {
  const { teamApi } = await import('/src/api/team.ts');
  let failed = 0;
  let code = null;
  for (const materialId of ids)
    await teamApi
      .trashMaterial({ teamId, materialId, idempotencyKey: crypto.randomUUID() })
      .catch(error => {
        failed += 1;
        code ??= error?.code ?? error?.message ?? 'unknown';
      });
  return { failed, code };
}

/** Per copy: when each state began, how many worker invocations it took and where it yielded. */
function copyLines(events) {
  const copies = new Map();
  for (const one of events.filter(event => event.kind === 'copy')) {
    const copy = copies.get(one.id) ?? { first: {}, invocations: 0, yields: [], held: false };
    copy.first[one.state] ??= one.at;
    copy.invocations = Math.max(copy.invocations, one.extra?.invocation ?? 0);
    if (copy.held && !one.extra?.held && one.state !== 'ready')
      copy.yields.push(`${one.state}@${one.at.toFixed(1)}`);
    copy.held = Boolean(one.extra?.held);
    copies.set(one.id, copy);
  }
  const at = value => (value == null ? '—' : value.toFixed(1));
  const span = (from, to) => (from == null || to == null ? '—' : (to - from).toFixed(1));
  return [...copies].map(
    ([id, { first, invocations, yields }]) =>
      `${id}  planned ${at(first.planned)}  uploading ${at(first.uploading)}  verifying ${at(first.verifying)}  ready ${at(first.ready)}` +
      `  | upload ${span(first.uploading, first.verifying)} s, verify ${span(first.verifying, first.ready)} s` +
      `  | invocations ${invocations}, yields ${yields.join(' ') || 'none'}`
  );
}

/** The agent's object transfers during the run (see agent-fetch-log.mjs). */
function transfers(from, to) {
  let lines;
  try {
    lines = readFileSync(path.join(OUT, 'beta-agent-transfers.jsonl'), 'utf8').split('\n');
  } catch {
    return [];
  }
  return lines
    .filter(Boolean)
    .map(line => JSON.parse(line))
    .filter(one => one.at >= from && one.at <= to);
}

/** Per object and direction: requests, bytes and how many started at the object's first byte. */
function transferLines(list) {
  const sum = new Map();
  for (const one of list) {
    const key = `${one.method} …${one.path.slice(-12)}`;
    const at = sum.get(key) ?? { requests: 0, bytes: 0, fromStart: 0 };
    sum.set(key, {
      requests: at.requests + 1,
      bytes: at.bytes + (one.bytes ?? 0),
      fromStart: at.fromStart + (!one.range || one.range.startsWith('bytes=0-') ? 1 : 0)
    });
  }
  return [...sum].map(
    ([key, v]) =>
      `${key}  requests ${v.requests}, from byte 0: ${v.fromStart}, ${(v.bytes / 1e6).toFixed(1)} MB`
  );
}

/** Stretches of at least a second in which no call, operation or catalog step was running. */
function idleGaps(spans, total) {
  const sorted = spans.filter(one => one.to > one.from).sort((a, b) => a.from - b.from);
  const gaps = [];
  let end = 0;
  let before = 'click';
  for (const span of sorted) {
    if (span.from - end >= 1)
      gaps.push({ from: end, to: span.from, after: before, next: span.name });
    if (span.to > end) {
      end = span.to;
      before = span.name;
    }
  }
  if (total - end >= 1) gaps.push({ from: end, to: total, after: before, next: 'done seen' });
  return gaps;
}

/** `checkpoint.performance` summed over the catalogs, in whatever shape it keeps its stages. */
function catalogStages(intents) {
  const sum = new Map();
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    for (const [name, value] of Object.entries(node)) {
      const ms = value?.total_ms ?? value?.totalMs;
      if (typeof ms === 'number') {
        const at = sum.get(name) ?? { calls: 0, ms: 0 };
        sum.set(name, { calls: at.calls + (value.calls ?? 1), ms: at.ms + ms });
      } else visit(value);
    }
  };
  intents.forEach(intent => visit(intent.performance));
  return [...sum].map(([name, value]) => ({ name, ...value })).sort((a, b) => b.ms - a.ms);
}

const seconds = value => `${value.toFixed(1).padStart(7)} s`;

function report(option, result, calls, events, detail) {
  const total = result.page.doneMs / 1000;
  const lines = [
    `# ${option.name} · ${option.label} · ${result.startedAt}`,
    `revision ${result.revision} · rows ${option.rows} · products ${option.products} · ` +
      `variations ${option.variations} · restitch ${option.restitch}`,
    `load before/after ${result.loadBefore} / ${result.loadAfter}`,
    '',
    `TOTAL click → done: ${seconds(total)}`,
    `results: ${result.page.results.map(one => one.state + (one.error ? `:${one.error}` : '')).join(' ')}`,
    ...(result.page.stops.length ? [`variant loop stops: ${result.page.stops.join(' ')}`] : []),
    '',
    '## Browser calls (from → to, duration)'
  ];
  for (const call of calls.sort((a, b) => a.from - b.from))
    lines.push(
      `${seconds(call.from)} → ${seconds(call.to)}  ${seconds(call.to - call.from)}  ${call.name}`
    );
  lines.push('', '## Operations (database)');
  for (const one of detail.operations)
    lines.push(
      `${seconds(one.from)} → ${seconds(one.to)}  ${seconds(one.to - one.from)}  ${one.kind} ${one.state}`
    );
  lines.push('', '## Agent object transfers', ...transferLines(result.transfers ?? []));
  lines.push('', '## R2 video copies');
  for (const one of detail.copies)
    lines.push(
      `${seconds(one.from)} → ${one.to == null ? '      —' : seconds(one.to)}  ${one.state} (attempts ${one.attempts})`
    );
  lines.push('', '## R2 copy timeline (400 ms poll)', ...copyLines(events));
  lines.push('', '## Catalog intents (created → last write)');
  for (const one of detail.intents)
    lines.push(
      `${seconds(one.from)} → ${seconds(one.to)}  ${seconds(one.to - one.from)}  ${one.state}`
    );
  lines.push('', '## Catalog stages, summed over catalogs (checkpoint.performance)');
  for (const one of catalogStages(detail.intents))
    lines.push(`${seconds(one.ms / 1000)}  ×${String(one.calls).padEnd(4)} ${one.name}`);
  const spans = [
    ...calls.map(call => ({ ...call })),
    ...detail.operations.map(one => ({
      name: `operation ${one.kind}`,
      from: one.from,
      to: one.to
    })),
    // A catalog intent's lifetime is mostly waiting, so it is not counted as work. An R2
    // copy is work from its first upload until it is ready, queue time inside included.
    ...events
      .filter(event => event.kind === 'copy' && event.state === 'uploading')
      .map(event => ({
        name: 'r2 copy',
        from: event.at,
        to:
          events.find(one => one.kind === 'copy' && one.id === event.id && one.state === 'ready')
            ?.at ?? total
      }))
  ];
  const gaps = idleGaps(spans, total);
  lines.push(
    '',
    `## Idle (no call, operation or R2 copy ≥ 1 s): ${seconds(gaps.reduce((a, g) => a + g.to - g.from, 0))} in total`
  );
  for (const gap of gaps)
    lines.push(
      `${seconds(gap.from)} → ${seconds(gap.to)}  ${seconds(gap.to - gap.from)}  after ${gap.after}, before ${gap.next}`
    );
  lines.push('', '## State changes as first seen (400 ms poll)');
  for (const event of events)
    lines.push(
      `${seconds(event.at)}  ${event.kind} ${event.id} ${event.state}${event.stage ? `/${event.stage}` : ''}` +
        (event.extra?.claims != null
          ? ` claims=${event.extra.claims} videos=${event.extra.videoDone}`
          : '')
    );
  return lines.join('\n') + '\n';
}

async function launchInput(database, option) {
  const template = await database.json(`
    select jsonb_build_object('config', config, 'sources', sources) from public.team_launch_revisions
     where team_id = ${literal(TEAM)} and config->>'method' = 'catalog' and result_kind = 'generated'
       and config->>'originalUrl' like 'https://offer.example.test/bench-%'
     order by created_at desc limit 1`);
  if (!template) throw new Error('The bench space has no catalog launch to copy.');
  const video = option.videos[0];
  const alias = `bench-${Date.now().toString(36)}`;
  const config = {
    ...template.config,
    materialId: video,
    creativeAlias: alias,
    creatives: [{ materialId: video, alias, copies: option.products, pinned: null }],
    originalUrl: `https://offer.example.test/${alias}`,
    catalog: {
      ...template.config.catalog,
      productCount: option.products,
      restitchEnabled: option.restitch,
      videoVariationCount: option.restitch ? option.variations : 1,
      finalDurationMode: 'random-30-40',
      customFinalDurationSeconds: null
    }
  };
  return config;
}

function quickRows(option, stamp) {
  return Array.from({ length: option.rows }, (_, index) => {
    const video = option.videos[index % option.videos.length];
    return {
      sourceLink: `https://offer.example.test/bench-${stamp}-${index + 1}`,
      videoMaterialId: video,
      creatives: [{ materialId: video, alias: `bench${index + 1}`, copies: option.products }],
      creativeKind: 'video',
      productCount: option.products,
      catalogImageContractVersion: 3,
      catalogVideoProtocolVersion: 1,
      restitchEnabled: option.restitch,
      videoVariationCount: option.restitch ? option.variations : 1,
      videoPublication: { mode: 'immediate' },
      ...(option.restitch
        ? {
            restitchDuration: {
              finalDurationMode: 'random-30-40',
              customFinalDurationSeconds: 2700
            }
          }
        : {})
    };
  });
}

async function once(option, database, run) {
  const signedIn = await session();
  const { browser, page } = await openPage(signedIn);
  const trashSince = async since => {
    const ids = await database.json(madeSql(since));
    const { failed, code } = await page.evaluate(trashInPage, { teamId: TEAM, ids });
    const why = code ? ` (first refusal: ${code})` : '';
    process.stdout.write(
      `cleanup: ${ids.length - failed} of ${ids.length} files to the trash${why}\n`
    );
  };
  try {
    if (option.name === 'cleanup') {
      if (!option.since) throw new Error('cleanup needs --since <ISO time>.');
      // The space decides which trash route is used, and the app knows it only once open.
      await page.goto(`${WEB}/team/${TEAM}`, { waitUntil: 'load', timeout: 600_000 });
      await page.waitForTimeout(20_000);
      await trashSince(option.since);
      return;
    }
    // The modules load before the click: Vite's transform time is not the product's.
    await page.evaluate(async () => {
      await import('/src/api/quick-catalogs.ts');
      await import('/src/api/launches.ts');
      await import('/src/api/client.ts');
      await import('/src/team/product-catalog/spaceCatalogVariants.ts');
      await import('/src/team/launches/QuickCatalogs.tsx');
      await import('/src/team/launches/useSpaceLaunchVariants.ts');
    });
    let started = 0;
    const clock = () => (Date.now() - started) / 1000;
    const calls = [];
    recordNetwork(page, calls, clock);
    const config = option.name === 'launch' ? await launchInput(database, option) : null;
    // The database's clock, not this machine's: the VM drifts after sleep.
    const since = await database.query(`select to_jsonb(clock_timestamp())#>>'{}'`);
    const loadBefore = os.loadavg()[0].toFixed(1);
    started = Date.now();

    const events = [];
    const seen = new Map();
    let polling = true;
    const poller = (async () => {
      while (polling) {
        for (const item of (await database.json(snapshotSql(since))) ?? []) {
          const key = `${item.kind} ${item.id}`;
          const value = `${item.state}/${item.stage}/${JSON.stringify(item.extra)}`;
          if (seen.get(key) === value) continue;
          seen.set(key, value);
          events.push({ ...item, at: clock() });
        }
        await new Promise(resolve => setTimeout(resolve, POLL_MS));
      }
    })();

    const outcome =
      option.name === 'launch'
        ? await page.evaluate(launchInPage, {
            teamId: TEAM,
            config,
            limitMs: LIMIT_MS
          })
        : await page.evaluate(quickInPage, {
            teamId: TEAM,
            actor: signedIn.user.id,
            key: crypto.randomUUID(),
            rows: quickRows(option, Date.now()),
            limitMs: LIMIT_MS
          });
    polling = false;
    await poller;

    const detail = await database.json(detailSql(since));
    const result = {
      scenario: option.name,
      option,
      startedAt: since,
      revision: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(),
      loadBefore,
      loadAfter: os.loadavg()[0].toFixed(1),
      page: outcome,
      transfers: transfers(started, Date.now())
    };
    const text = report(option, result, calls, events, detail);
    mkdirSync(OUT, { recursive: true });
    const stem = path.join(OUT, `${option.name}-${option.label}-${run}-${Date.now()}`);
    writeFileSync(`${stem}.txt`, text);
    writeFileSync(`${stem}.json`, JSON.stringify({ ...result, calls, events, detail }, null, 1));
    process.stdout.write(`${text}\nsaved ${stem}.txt\n`);
    if (!option.keep) await trashSince(since);
  } finally {
    await browser.close();
  }
}

const option = options(process.argv.slice(2));
const database = openDatabase();
try {
  for (let run = 1; run <= option.runs; run += 1) await once(option, database, run);
} finally {
  database.close();
}
