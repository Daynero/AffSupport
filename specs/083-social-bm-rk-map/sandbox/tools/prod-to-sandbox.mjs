#!/usr/bin/env node
// One space from production → a sandbox import file (format soty-083-sandbox, schema 1, CONTRACT.md v1.3).
//
// Read-only. Every query is one SELECT/WITH, checked like scripts/analytics/db.ts assertReadOnlySql,
// and sent to the Supabase Management API with read_only: true — the same road as
// scripts/analytics/database-health.ts managementQuery. No RPC, no function with side effects.
//
// The output holds production data. It is written outside the repository only, with mode 600,
// and the script prints counts, never names or IDs of the space's content.
//
//   node specs/083-social-bm-rk-map/sandbox/tools/prod-to-sandbox.mjs \
//     [--team-name Goor | --team-id <uuid>] [--days 7] \
//     [--out /Volumes/LaCie/DevData/Soty/083-team/data/goor-week.json] \
//     [--keys-dir <dir with supabase-release-cli.env>] [--repo <checkout with a built packages/shared>]
//
//   --raw-in <file>   convert rows saved earlier (or a synthetic fixture) instead of reading production
//   --raw-out <file>  also keep the raw rows (outside the repository) to convert again without production
//
// Token: SUPABASE_ACCESS_TOKEN from the environment, else from <keys-dir>/supabase-release-cli.env.
// Project: activeBinding().supabaseProject (scripts/lib/release/bindings.mjs), production pinned.
// bindings.mjs needs packages/shared/dist; a worktree without a build points --repo at a checkout
// that has one (the main checkout). --keys-dir then defaults to <repo>/config/keys.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SANDBOX = resolve(HERE, '..');
const REPO = resolve(HERE, '../../../..');

/* ------------------------------------------------------------------ arguments */

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const TEAM_NAME = opt('team-name', 'Goor');
const TEAM_ID = opt('team-id', null);
const DAYS = Number(opt('days', 7));
const OUT = resolve(opt('out', '/Volumes/LaCie/DevData/Soty/083-team/data/goor-week.json'));
const BINDING_REPO = resolve(opt('repo', REPO));
const KEYS_DIR = resolve(opt('keys-dir', resolve(BINDING_REPO, 'config/keys')));
const BINDINGS = resolve(BINDING_REPO, 'scripts/lib/release/bindings.mjs');
const RAW_IN = opt('raw-in', null);
const RAW_OUT = opt('raw-out', null);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (TEAM_ID && !UUID.test(TEAM_ID)) fail('--team-id is not a UUID');
if (!Number.isInteger(DAYS) || DAYS < 1 || DAYS > 90) fail('--days must be 1–90');
for (const p of [OUT, RAW_OUT].filter(Boolean)) {
  const rel = relative(REPO, resolve(p));
  if (!rel.startsWith('..') && !isAbsolute(rel)) fail(`refusing to write production data inside the repository: ${p}`);
}

function fail(message) {
  console.error('prod-to-sandbox: ' + message);
  process.exit(1);
}

/* ------------------------------------------------------------------ read-only production access */

const WRITE_KEYWORDS =
  /\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|comment|copy|merge|call|do|vacuum|reindex|refresh|set|reset|lock)\b/i;

/** Same rule as scripts/analytics/db.ts: one statement, SELECT/WITH only, no write or DDL keyword. */
function assertReadOnlySql(sql) {
  const trimmed = sql.trim().replace(/;\s*$/, '');
  if (trimmed.includes(';')) throw new Error('Refusing multi-statement SQL.');
  if (!/^(select|with)\b/i.test(trimmed)) throw new Error('Only SELECT/WITH queries are allowed.');
  if (WRITE_KEYWORDS.test(trimmed)) throw new Error('Refusing SQL containing a write/DDL keyword.');
  return trimmed;
}

const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const uuidLit = (s) => {
  if (!UUID.test(s)) throw new Error('not a UUID');
  return lit(s) + '::uuid';
};

let credentials = null;
async function managementCredentials() {
  if (credentials) return credentials;
  let token = process.env.SUPABASE_ACCESS_TOKEN?.trim();
  if (!token) {
    const file = resolve(KEYS_DIR, 'supabase-release-cli.env');
    if (!existsSync(file)) fail(`no SUPABASE_ACCESS_TOKEN and no ${file}`);
    token = /^SUPABASE_ACCESS_TOKEN=(.+)$/mu.exec(readFileSync(file, 'utf8'))?.[1]?.trim();
  }
  if (!token) fail('Supabase management token is unavailable.');
  if (!existsSync(resolve(BINDING_REPO, 'packages/shared/dist/release.js')))
    fail(`${BINDING_REPO} has no packages/shared/dist — build it there or pass --repo <checkout with a build>`);
  const { activeBinding } = await import(BINDINGS);
  credentials = { token, ref: activeBinding().supabaseProject };
  return credentials;
}

async function managementQuery(sql) {
  const text = assertReadOnlySql(sql);
  const { token, ref } = await managementCredentials();
  const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: text, read_only: true }),
    signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) throw new Error(`Read-only query HTTP ${response.status}`);
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error('Invalid query response.');
  return rows;
}

/* ------------------------------------------------------------------ what we read */

async function readProduction() {
  const teams = await managementQuery(`
    select t.id, t.status, t.created_at,
           (select count(*) from public.team_account_agents a where a.team_id = t.id)::int as agents
    from public.teams t
    where ${TEAM_ID ? `t.id = ${uuidLit(TEAM_ID)}` : `lower(btrim(t.name)) = lower(btrim(${lit(TEAM_NAME)}))`}
    order by t.created_at`);
  const active = teams.filter((t) => t.status === 'active');
  if (teams.length === 0) fail(`no space ${TEAM_ID ? 'with this id' : 'named exactly «' + TEAM_NAME + '»'}`);
  if (active.length !== 1)
    fail(
      `${teams.length} spaces match (${active.length} active). Pick one with --team-id:\n` +
        teams.map((t) => `  ${t.id}  ${t.status}  created ${String(t.created_at).slice(0, 10)}  ${t.agents} RK`).join('\n')
    );
  const team = active[0].id;
  const T = uuidLit(team);
  const since = `current_date - ${DAYS}`;

  const socials = await managementQuery(`
    select id, name, sort_rank, archived_at, created_at
    from public.team_accounts where team_id = ${T}`);
  const agents = await managementQuery(`
    select id, account_id, agent_id, sort_rank, archived_at, created_at
    from public.team_account_agents where team_id = ${T}`);
  const runs = await managementQuery(`
    select id, agent_row_id, note, marker, created_at
    from public.team_agent_runs where team_id = ${T}`);
  const finance = await managementQuery(`
    select id, agent_row_id, entry_date::text as entry_date, metric, amount_cents::text as amount_cents, currency
    from public.team_agent_finance_values
    where team_id = ${T} and entry_date >= ${since} and (amount_cents is not null or metric = 'balance')`);

  // Launches of Soty linked to an RK. They live partly in the private schema; a read-only role may not see it.
  let launches = [];
  let launchesError = null;
  try {
    launches = await managementQuery(`
      select l.id, l.created_at, l.effective_launch_date::text as launch_date,
             coalesce(a.agent_row_id, a.source_agent_row_id,
                      case when l.draft_config->>'agentRowId' ~* '^[0-9a-f-]{36}$' then (l.draft_config->>'agentRowId')::uuid end) as agent_row_id,
             a.state, a.updated_at as state_at,
             coalesce(r.sources->>'offer', o.name, '') as offer,
             coalesce(r.config->>'creativeAlias', l.draft_config->>'creativeAlias', '') as alias
      from public.team_launches l
      left join private.team_launch_assignments a on a.launch_id = l.id and a.team_id = l.team_id
      left join public.team_launch_revisions r on r.id = l.active_revision_id
      left join public.team_launch_offers o
        on o.team_id = l.team_id and l.draft_config->>'offerId' ~* '^[0-9a-f-]{36}$' and o.id = (l.draft_config->>'offerId')::uuid
      where l.team_id = ${T} and l.archived_at is null
        and coalesce(l.effective_launch_date, l.created_at::date) >= ${since}`);
  } catch (e) {
    launchesError = e.message;
  }
  // Assignments still holding an RK, whatever their age: they make the RK busy.
  let holding = [];
  try {
    holding = await managementQuery(`
      select agent_row_id, count(*)::int as n from private.team_launch_assignments
      where team_id = ${T} and state in ('assigned', 'legacy_unknown') and agent_row_id is not null
      group by agent_row_id`);
  } catch (e) {
    launchesError = launchesError || e.message;
  }

  return { readAt: new Date().toISOString(), days: DAYS, socials, agents, runs, finance, launches, holding, launchesError };
}

/* ------------------------------------------------------------------ conversion */

const clen = (s) => [...s].length;
const cut = (s, n) => [...s].slice(0, n).join('');
const iso = (v) => (v ? new Date(v).toISOString() : null);
const short = (uuid) => String(uuid).replace(/-/g, '');
const MARKERS = { green: 'green', amber: 'yellow', red: 'red' };

function convert(raw) {
  const log = [];
  const note = (kind, text) => log.push({ kind, text });
  const state = {
    schema: 1, socials: [], bms: [], bmAccess: [], rks: [], runs: [], finance: [],
    purchases: [], shops: [], accountTypes: [], markEvents: [], structureEvents: []
  };

  // Socials: names as in production, cleaned to the sandbox rule (1–40 code points, no [ ], unique without case).
  const socId = new Map();
  const taken = new Set();
  for (const s of [...raw.socials].sort((a, b) => a.sort_rank - b.sort_rank || String(a.created_at).localeCompare(String(b.created_at)))) {
    let name = String(s.name ?? '').replace(/[[\]]/g, '').trim();
    if (name !== String(s.name ?? '').trim()) note('social-name', 'дужки [ ] прибрано з назви соца');
    if (clen(name) > 40) { name = cut(name, 40).trim(); note('social-name', 'назву соца обрізано до 40 символів'); }
    if (!name) { name = 'Соц'; note('social-name', 'порожня назва соца → «Соц»'); }
    let unique = name, n = 2;
    while (taken.has(unique.toLowerCase())) unique = cut(name, 40 - String(n).length - 1) + ' ' + n++;
    if (unique !== name) note('social-name', 'однакова назва соца без регістру → додано номер');
    taken.add(unique.toLowerCase());
    const id = 'soc_' + short(s.id);
    socId.set(s.id, id);
    state.socials.push({
      id, name: unique, note: '', accessState: 'working', accessStateAt: null, accessStateBy: null,
      archivedAt: iso(s.archived_at), sortRank: Number(s.sort_rank) || 0, createdAt: iso(s.created_at), createdBy: null
    });
  }

  // RKs: real ad account IDs, straight in their social (production has no BM yet).
  const busy = new Map(raw.holding.map((h) => [h.agent_row_id, h.n]));
  const rkId = new Map();
  const rkNames = new Map(); // socialId → Set(lower name)
  for (const a of [...raw.agents].sort((x, y) => x.sort_rank - y.sort_rank || String(x.created_at).localeCompare(String(y.created_at)))) {
    const socialId = socId.get(a.account_id);
    if (!socialId) { note('rk-skipped', 'РК без соца в цьому просторі — пропущено'); continue; }
    let name = String(a.agent_id ?? '').replace(/\s+/g, '');
    if (name !== a.agent_id) note('rk-name', 'пробіли прибрано з ID кабінету');
    if (clen(name) > 64) { name = cut(name, 64); note('rk-name', 'ID кабінету обрізано до 64 символів'); }
    if (!name) { name = 'rk-' + short(a.id).slice(0, 8); note('rk-name', 'порожній ID кабінету → службова назва'); }
    const set = rkNames.get(socialId) || new Set();
    let unique = name, n = 2;
    while (set.has(unique.toLowerCase())) unique = cut(name, 64 - String(n).length - 1) + '-' + n++;
    if (unique !== name) note('rk-name', 'ID кабінету повторюється в соці без регістру → додано номер');
    set.add(unique.toLowerCase());
    rkNames.set(socialId, set);
    const id = 'rk_' + short(a.id);
    rkId.set(a.id, id);
    state.rks.push({
      id, name: unique, externalId: '', note: '', socialId, bmId: null,
      mark: null, markReason: null, markText: '', markAt: null,
      busy: busy.has(a.id), tags: [],
      archivedAt: iso(a.archived_at), sortRank: Number(a.sort_rank) || 0, createdAt: iso(a.created_at), createdBy: null
    });
  }

  // Runs: the manual run notes of 038 (current) and Soty launches of the window linked to an RK.
  for (const r of raw.runs) {
    const rk = rkId.get(r.agent_row_id);
    if (!rk) { note('run-skipped', 'нотатка запуску без РК — пропущено'); continue; }
    let text = String(r.note ?? '').trim();
    if (clen(text) > 300) { text = cut(text, 300); note('run-text', 'текст запуску обрізано до 300 символів'); }
    state.runs.push({
      id: 'run_' + short(r.id), rkId: rk, text: text || 'Запуск', marker: MARKERS[r.marker] ?? '',
      active: true, startedAt: iso(r.created_at), startedBy: null, endedAt: null, endedBy: null
    });
  }
  for (const l of raw.launches) {
    const rk = l.agent_row_id && rkId.get(l.agent_row_id);
    if (!rk) { note('launch-skipped', 'запуск Soty без РК цього простору — пропущено'); continue; }
    const active = l.state === 'assigned' || l.state === 'legacy_unknown' || l.state == null;
    let text = [l.offer, l.alias].map((x) => String(x ?? '').trim()).filter(Boolean).join(' · ') || 'Запуск Soty';
    if (clen(text) > 300) text = cut(text, 300);
    const startedAt = iso(l.launch_date ? l.launch_date + 'T00:00:00Z' : l.created_at);
    const endedAt = active ? null : iso(l.state_at) ?? startedAt;
    state.runs.push({
      id: 'run_' + short(l.id), rkId: rk, text, marker: '', active,
      startedAt, startedBy: null, endedAt: endedAt && endedAt < startedAt ? startedAt : endedAt, endedBy: null
    });
  }

  // Finance of the window (USD only — the only currency of 038).
  for (const f of raw.finance) {
    const rk = rkId.get(f.agent_row_id);
    if (!rk) { note('finance-skipped', 'фінансовий запис без РК — пропущено'); continue; }
    if (f.currency && f.currency !== 'USD') { note('finance-skipped', 'фінанси не в USD — пропущено'); continue; }
    // A balance row without a sum is 038's "clear balance" for that day: from this day the
    // balance is unknown (sandbox v1.11, amountCents: null). Top-up or spend without a sum
    // is simply no value, as in 038's totals — the sandbox has no such record.
    if (f.amount_cents === null || f.amount_cents === undefined) {
      if (f.metric === 'balance') state.finance.push({ id: 'fin_' + short(f.id), rkId: rk, date: f.entry_date, metric: 'balance', amountCents: null });
      continue;
    }
    const cents = Number(f.amount_cents);
    if (!Number.isSafeInteger(cents) || cents < 0) { note('finance-skipped', 'сума поза межами — пропущено'); continue; }
    state.finance.push({ id: 'fin_' + short(f.id), rkId: rk, date: f.entry_date, metric: f.metric, amountCents: cents });
  }

  // BM rule (owner, 09.12): ID БМ is required and unique in the space without case; the name is optional.
  // Production has no BM table yet, so state.bms stays empty. Guard the rule in case rows ever arrive.
  const bmIds = new Set();
  for (const b of state.bms) {
    const key = String(b.externalId ?? '').trim().toLowerCase();
    if (!key || /\s/.test(key) || bmIds.has(key)) throw new Error('BM without a unique ID БМ');
    bmIds.add(key);
  }

  if (raw.launchesError) note('launches-unavailable', 'запуски Soty не прочитано: ' + raw.launchesError);
  note('not-in-production', 'БМ, позначки «вимкнений/неактивний» з причинами, покупки, магазини й типи в проді ще не існують — у файлі порожні');
  return { state, log };
}

/* ------------------------------------------------------------------ validation with the real store.js */

const storeModule = await import(resolve(SANDBOX, 'store.js'));
function memoryStore() {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  return storeModule.createStore({ storage, key: 'soty.083.sandbox.import-check', listenStorage: false });
}
// store.js before CONTRACT v1.11 refuses a balance without a sum; such a store gets the file
// without those records (the balance then falls back to the previous sum — said in the log).
const STORE_KNOWS_CLEARED_BALANCE = typeof memoryStore().clearBalance === 'function';

async function validate(text) {
  const mod = storeModule;
  const store = memoryStore();
  const result = store.importJSON(text);
  const problems = mod.sel.validate(store.getState());
  if (problems.length) throw new Error('sel.validate after import: ' + problems.slice(0, 5).join('; '));
  return result?.counts ?? null;
}

/* ------------------------------------------------------------------ main */

const raw = RAW_IN ? JSON.parse(readFileSync(RAW_IN, 'utf8')) : await readProduction();
if (RAW_OUT) {
  mkdirSync(dirname(RAW_OUT), { recursive: true });
  writeFileSync(RAW_OUT, JSON.stringify(raw), { mode: 0o600 });
}
const { state, log } = convert(raw);
if (!STORE_KNOWS_CLEARED_BALANCE) {
  const before = state.finance.length;
  state.finance = state.finance.filter(f => f.amountCents !== null);
  if (state.finance.length < before)
    console.log(`Увага: store.js тут старіший за v1.11 — очищені баланси не перенесено: ${before - state.finance.length}.`);
}
const text = JSON.stringify({ format: 'soty-083-sandbox', schema: 1, exportedAt: new Date().toISOString(), source: { kind: 'production', days: raw.days, readAt: raw.readAt }, state }, null, 2);

let counts;
try {
  counts = await validate(text);
} catch (e) {
  fail('store.js refused the file: ' + (e.code ? e.code + ' ' : '') + e.message);
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, text, { mode: 0o600 });

const tally = log.reduce((m, x) => ((m[x.text] = (m[x.text] || 0) + 1), m), {});
const live = (xs) => xs.filter((x) => !x.archivedAt).length;
console.log(`Записано: ${OUT}`);
console.log(`Вікно: ${raw.days} днів до ${String(raw.readAt).slice(0, 10)}`);
console.log(`Соци: ${state.socials.length} (в архіві ${state.socials.length - live(state.socials)})`);
console.log(`РК: ${state.rks.length} (в архіві ${state.rks.length - live(state.rks)}, зайнятих ${state.rks.filter((r) => r.busy).length})`);
console.log(`Запуски: ${state.runs.length} (активних ${state.runs.filter((r) => r.active).length}; нотаток 038 ${raw.runs.length}, запусків Soty у вікні ${raw.launches.length})`);
const byMetric = state.finance.reduce((m, f) => ((m[f.metric] = (m[f.metric] || 0) + 1), m), {});
console.log(`Фінанси: ${state.finance.length} записів (${Object.entries(byMetric).map(([k, v]) => k + ' ' + v).join(', ') || '—'})`);
console.log(`store.js importJSON: ок${counts ? ' ' + JSON.stringify(counts) : ''}; sel.validate: порушень 0`);
if (Object.keys(tally).length) {
  console.log('Що змінено або не перенесено:');
  for (const [t, n] of Object.entries(tally)) console.log(`  ${n} × ${t}`);
}
