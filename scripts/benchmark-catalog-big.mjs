#!/usr/bin/env node
// One big R2 catalog, from the request to its feed, timed end to end (perf/catalog-big, 2026-12-07).
//
// It asks an Edge runtime for `/drive-ops/product-catalog/create` the way the dialog does, keeps
// asking while the step answers GROUP_RECONCILING, then reads the creation's timing receipt
// (`checkpoint.performance`) from the database and moves the catalog to the trash.
//
//   BENCH_JWT_SECRET=… node scripts/benchmark-catalog-big.mjs \
//     --url http://127.0.0.1:54398 --count 2000 --runs 3 \
//     --team <uuid> --actor <uuid> --video <uuid> --db-container supabase_db_r2beta045
//
// The JWT secret is the beta stack's own (never production); the script signs a short-lived
// token for the actor and keeps it in memory only. Beta only: it refuses any URL that is not local.

import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, value, index, all) => {
    if (value.startsWith('--')) pairs.push([value.slice(2), all[index + 1] ?? '']);
    return pairs;
  }, [])
);
const url = args.url ?? 'http://127.0.0.1:54398';
const count = Number(args.count ?? 2000);
const runs = Number(args.runs ?? 1);
const team = args.team;
const actor = args.actor;
const video = args.video;
const container = args['db-container'] ?? 'supabase_db_r2beta045';
const keep = args.keep === 'true';
const secret = process.env.BENCH_JWT_SECRET;
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/u.test(url)) throw new Error('local runtime only');
if (!secret || !team || !actor || !video)
  throw new Error('BENCH_JWT_SECRET, --team, --actor, --video');

const b64 = value => Buffer.from(value).toString('base64url');
function token() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64(
    JSON.stringify({
      sub: actor,
      role: 'authenticated',
      aud: 'authenticated',
      iat: now,
      exp: now + 3600
    })
  );
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

function sql(query) {
  return execFileSync(
    'docker',
    ['exec', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-Atc', query],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    }
  ).trim();
}

async function call(path, body, jwt) {
  const response = await fetch(`${url}/drive-ops${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const text = await response.text();
  try {
    return { status: response.status, json: JSON.parse(text) };
  } catch {
    return { status: response.status, json: { raw: text.slice(0, 500) } };
  }
}

const errorCode = json => json?.error?.code ?? json?.code ?? null;

async function one(run) {
  const jwt = token();
  const key = `product-catalog:${randomUUID()}`;
  const body = {
    teamId: team,
    videoMaterialId: video,
    creatives: [{ alias: 'clip-h264', copies: count, materialId: video }],
    sourceLink: `https://offer.example.test/perf-catalog-big-${run}`,
    creativeKind: 'video',
    productCount: count,
    idempotencyKey: key,
    restitchEnabled: false,
    videoPublication: { mode: 'immediate' },
    replacesMaterialId: null,
    randomLinkVariation: true,
    restitchOperationId: null,
    videoVariationCount: 1,
    catalogImageContractVersion: 3,
    catalogVideoProtocolVersion: 1,
    expectedActorId: actor
  };
  const started = performance.now();
  let calls = 0;
  let result;
  for (;;) {
    calls += 1;
    result = await call('/product-catalog/create', body, jwt);
    if (errorCode(result.json) !== 'GROUP_RECONCILING') break;
    if (performance.now() - started > 180_000) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  const wallMs = Math.round(performance.now() - started);
  const row = sql(
    `select id, state, round(extract(epoch from updated_at-created_at)*1000), coalesce(checkpoint->'performance','null'::jsonb)::text, coalesce(result#>>'{catalog,materialId}','') from private.catalog_generation_intents where team_id='${team}' and request_key='${key.replace(/'/gu, '')}'`
  );
  const [intentId, state, dbMs, perfText, materialId] = row.split('|');
  const perf = perfText ? JSON.parse(perfText) : null;
  const steps = Object.entries(perf?.steps ?? {})
    .sort((a, b) => b[1].total_ms - a[1].total_ms)
    .map(([name, value]) => `${name}=${value.total_ms}/${value.calls}`)
    .join(' ');
  console.log(
    JSON.stringify({
      run,
      count,
      status: result.status,
      code: errorCode(result.json),
      calls,
      wallMs,
      dbMs: Number(dbMs),
      state,
      intentId
    })
  );
  console.log(`  steps: ${steps}`);
  if (materialId && !keep) {
    const trashed = await call(
      '/trash',
      { teamId: team, materialId, idempotencyKey: `trash:${randomUUID()}`, confirmed: true },
      jwt
    );
    if (trashed.status !== 200)
      console.log(`  trash: ${trashed.status} ${JSON.stringify(trashed.json).slice(0, 200)}`);
  }
  return { wallMs, dbMs: Number(dbMs), perf };
}

const results = [];
for (let run = 1; run <= runs; run += 1) results.push(await one(run));
const walls = results.map(r => r.wallMs).sort((a, b) => a - b);
console.log(
  `median wall ${walls[Math.floor(walls.length / 2)]} ms over ${walls.length} run(s): ${walls.join(', ')}`
);
