/**
 * The witness of the claimed-work qualification run (`recovery-claim`).
 *
 * The case asks what an update does to background work this computer has already taken
 * from a team space, and whether the computer is still that space's worker afterwards.
 * No script can stand in for that work: the agent takes it only for a signed-in member
 * of a real space, from the beta backend, under a claim it sealed itself. So this opens
 * the packaged beta's own page in an owned headless Chromium, signs in with the local
 * beta account that owns the qualification space, and asks for the work the way a
 * person does -- «update now» on two catalogs whose videos are re-stitched in the
 * background. Then it only watches, and writes what it saw:
 *
 *   - what the agent said about the space's background work, at every change;
 *   - what the agent answered a new enrollment before, during and after the update;
 *   - the agent's own checkpoints of that work at five moments (ids and stages only);
 *   - the space's operations of the run, as the beta's database has them.
 *
 * It tells the capture two things through marker files: that claimed work is running
 * (consent may be given now), and that it has nothing more to see. It decides nothing
 * about the run; scripts/qualify/verdicts.mjs does, later, from the agent's journal
 * first and from this trace second.
 *
 * The page must not take the work itself -- a member's open page does, and the case is
 * about a computer with no page open in the space. Its request for that is refused
 * here, and it leaves the space as soon as the work is asked for.
 *
 * When it is done it turns the computer's background work for the space off again, the
 * way the product's own switch does, so the app is nobody's worker in the runs that
 * follow.
 *
 * It never prints or stores a token: the agent's session and the member's own are kept
 * in memory and end with the process. The database is read in a transaction that cannot
 * write, one select of the columns the rules read.
 *
 * Usage: node scripts/qualify/claimed-work-witness.mjs --out=<dir> --state=<dir>
 *          --support=<dir> [--stop-file=<file>] [--give-up-file=<file>] [--space=<name>]
 *          [--timeout-ms=N]
 * --give-up-file is written when the witness gives up: the runner hands it the capture's
 * own stop file, so a run that cannot be judged ends there.
 */
import { execFile } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import playwright from 'playwright-core';
import { chromePath } from '../lib/accounts-browser.mjs';
import { CLAIM_AGAIN, CLAIM_RUNNING, CLAIM_SPACE, CLAIM_TRACE } from './claimed-work.mjs';

const option = name =>
  process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
/** @param {string} name */
const required = name => {
  const value = option(name);
  if (!value) throw new Error('QUALIFY_WITNESS_ARGUMENTS');
  return value;
};
const out = required('out');
const state = required('state');
const support = required('support');
const stopFile = option('stop-file');
const giveUpFile = option('give-up-file');
const spaceName = option('space') ?? CLAIM_SPACE;
const timeoutMs = Number(option('timeout-ms') ?? 14 * 60_000);
mkdirSync(out, { recursive: true });
mkdirSync(state, { recursive: true });

const origin = 'http://127.0.0.1:43140';
const exec = promisify(execFile);
const started = Date.now();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const expired = () => Date.now() - started > timeoutMs || Boolean(stopFile && existsSync(stopFile));
const trace = entry =>
  appendFileSync(
    path.join(state, CLAIM_TRACE),
    `${JSON.stringify({ at: Date.now(), ...entry })}\n`
  );
const log = entry =>
  appendFileSync(
    path.join(out, 'ui-events.ndjson'),
    `${JSON.stringify({ at: Date.now(), ...entry })}\n`
  );
/** A marker says when, and whether what it stands for happened. */
const mark = (name, ok) =>
  writeFileSync(path.join(state, name), JSON.stringify({ at: Date.now(), ok }));
// An address may carry a signature in its query; none of it belongs in evidence.
const bare = value =>
  String(value)
    .replace(/\?[^\s"')]*/gu, '?…')
    .slice(0, 300);
const text = value => (typeof value === 'string' ? value : null);

let token = null;
const pair = async () => {
  const response = await fetch(`${origin}/pair`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(5000)
  });
  token = /#agentToken=([a-f0-9]{64})/u.exec(response.headers.get('location') ?? '')?.[1] ?? null;
  return token;
};
/**
 * One bounded request to the agent that answers now; a restarted agent is paired once.
 *
 * @param {string} route
 * @param {{method?: string, body?: string}} [init]
 * @returns {Promise<{status: number, json: any}>}
 */
const agent = async (route, init = {}) => {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(`${origin}${route}`, {
        ...init,
        headers: {
          'x-session-token': token ?? '',
          ...(init.body ? { 'content-type': 'application/json' } : {})
        },
        signal: AbortSignal.timeout(4000)
      });
      if (response.status === 401 && attempt === 0) {
        await pair().catch(() => null);
        continue;
      }
      return { status: response.status, json: await response.json().catch(() => null) };
    } catch {
      return { status: 0, json: null };
    }
  }
  return { status: 401, json: null };
};

/**
 * The agent's own checkpoints of this space's background work: ids and stages. The file
 * also names the member's account and the backend; neither is copied. The sealed claims
 * are counted, never opened.
 */
function checkpoints(teamId) {
  let sealedClaims = null;
  try {
    sealedClaims = readdirSync(path.join(support, 'Recovery/claims')).length;
  } catch {
    // No sealed claim was ever written.
  }
  let saved;
  try {
    saved = JSON.parse(readFileSync(path.join(support, 'Recovery/beta/recovery.json'), 'utf8'));
  } catch {
    return { readable: false, sealedClaims };
  }
  const list = value => (Array.isArray(value) ? value : []);
  const registrations = list(saved.registrations).filter(entry => entry?.teamId === teamId);
  const mine = new Set(registrations.map(entry => entry.delegationId));
  return {
    readable: true,
    sealedClaims,
    registrations: registrations.map(entry => ({
      delegationId: text(entry.delegationId),
      installationId: text(entry.installationId)
    })),
    checkpoints: list(saved.checkpoints)
      .filter(entry => mine.has(entry?.delegationId))
      .map(entry => ({
        delegationId: text(entry.delegationId),
        requestId: text(entry.requestId),
        operationId: text(entry.operationId),
        stage: text(entry.stage),
        reason: text(entry.reason),
        updatedAt: text(entry.updatedAt)
      }))
  };
}

/** What the agent answers someone who asks to make this computer a worker right now. */
async function askEnrollment(phase) {
  // No space is named: an agent that admits new work answers «invalid», one that holds
  // it for an update answers «update pending», and neither starts anything.
  const answer = await agent('/api/team/recovery/enroll', { method: 'POST', body: '{}' });
  trace({
    event: 'enrollment-asked',
    phase,
    status: answer.status,
    error: text(answer.json?.error)
  });
}

while (!expired()) {
  try {
    if (await pair()) break;
  } catch {
    // The host is not up yet.
  }
  await wait(500);
}
if (!token) {
  trace({ event: 'gave-up', reason: 'agent-unreachable' });
  mark(CLAIM_RUNNING, false);
  mark(CLAIM_AGAIN, false);
  if (giveUpFile) writeFileSync(giveUpFile, '');
  process.exit(2);
}

/** @type {import('playwright-core').Browser | null} */
let browser = null;
/** Why the witness stopped before the end; the run is judged without it. */
let gaveUp = null;
/** The member's own session with the backend, as the page presents it. Memory only. */
let backend = null;
let teamId = null;
let installationId = null;
let shots = 0;

/**
 * The space's operations of this run, as the beta's database has them. A member may not
 * read them -- the table grants a signed-in user no select -- and the rules must know what
 * the backend did with the work. So the database is asked directly, the way the beta is
 * looked at by hand: `psql` in its container, in a transaction that cannot write, one
 * select of the columns the rules read. The container is the one the Supabase CLI names
 * after this repo's project, on whichever local Docker of this machine runs it.
 */
async function operations() {
  if (!teamId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(teamId))
    return { readable: false, reason: 'no-space' };
  let project = null;
  try {
    project = /^project_id\s*=\s*"([a-zA-Z0-9_-]+)"/mu.exec(
      readFileSync('supabase/config.toml', 'utf8')
    )?.[1];
  } catch {
    // Not run from the repo.
  }
  if (!project) return { readable: false, reason: 'no-project' };
  const since = new Date(started - 5 * 60_000).toISOString();
  const query =
    "select coalesce(json_agg(row_to_json(o) order by o.created_at), '[]') from (" +
    'select id, kind, state, error_code, result_material_id, created_at, finished_at ' +
    `from public.team_operations where team_id = '${teamId}' and created_at >= '${since}' ` +
    'order by created_at limit 50) o';
  const local = endpoint => /^(?:unix:\/\/|tcp:\/\/(?:127\.0\.0\.1|localhost)[:/])/u.test(endpoint);
  const contexts = await exec(
    'docker',
    ['context', 'ls', '--format', '{{.Name}}\t{{.DockerEndpoint}}'],
    {
      timeout: 15_000
    }
  )
    .then(({ stdout }) =>
      stdout
        .split('\n')
        .map(line => line.trim().split('\t'))
        .filter(
          ([name, endpoint]) => /^[a-zA-Z0-9._-]+$/u.test(name ?? '') && local(endpoint ?? '')
        )
        .map(([name]) => name)
    )
    .catch(() => []);
  for (const context of contexts) {
    try {
      const { stdout } = await exec(
        'docker',
        [
          '--context',
          context,
          'exec',
          '-e',
          'PGOPTIONS=-c default_transaction_read_only=on',
          `supabase_db_${project}`,
          'psql',
          '-U',
          'postgres',
          '-d',
          'postgres',
          '-XAt',
          '-c',
          query
        ],
        { timeout: 30_000, maxBuffer: 1024 * 1024 }
      );
      const rows = JSON.parse(stdout.trim());
      if (Array.isArray(rows)) return { readable: true, source: 'database', operations: rows };
    } catch {
      // Not this Docker.
    }
  }
  return { readable: false, reason: 'database-unreachable' };
}

/** As the product's «turn off on this computer»: revoked on the backend, forgotten here. */
async function retire() {
  if (!backend || !teamId || !installationId) return { revoked: null, forgotten: null };
  const revoked = await fetch(`${backend.base}/functions/v1/team-recovery`, {
    method: 'POST',
    headers: {
      apikey: backend.apikey,
      authorization: backend.authorization,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ action: 'revoke', teamId, installationId }),
    signal: AbortSignal.timeout(20_000)
  })
    .then(response => response.status)
    .catch(() => 0);
  const forgotten = await agent(`/api/team/recovery/${teamId}`, { method: 'DELETE' });
  return { revoked, forgotten: forgotten.status };
}

try {
  // Inside the try: a browser that does not start is a run that gives up and says so, not
  // a witness gone without a word while the capture waits out its bound for it (a loaded
  // Mac took over three minutes to start one, 08.12.2026).
  browser = await playwright.chromium.launch({
    headless: true,
    executablePath: chromePath(),
    args: ['--renderer-process-limit=1'],
    timeout: 300_000
  });
  const context = await browser.newContext({
    locale: 'uk-UA',
    serviceWorkers: 'block',
    viewport: { width: 1440, height: 800 }
  });
  // The page's own request for the work. Refused: the computer is to take it.
  await context.route('**/functions/v1/space-storage/updater/claim', route => {
    trace({ event: 'page-claim-refused' });
    return route.abort();
  });
  const page = await context.newPage();
  const shot = async name => {
    const file = `ui-${String(++shots).padStart(2, '0')}-${name}.png`;
    await page
      .screenshot({ path: path.join(out, file) })
      .catch(error => log({ event: 'screenshot-failed', message: bare(error.message) }));
  };
  page.on('pageerror', error => log({ event: 'pageerror', message: bare(error.message) }));
  page.on('request', request => {
    const headers = request.headers();
    if (/\/rest\/v1\//u.test(request.url()) && headers.authorization && headers.apikey)
      backend = {
        base: new URL(request.url()).origin,
        apikey: headers.apikey,
        authorization: headers.authorization
      };
  });
  page.on('response', response => {
    if (teamId || !/\/rpc\/list_my_teams(?:_v2)?$/u.test(new URL(response.url()).pathname)) return;
    void response
      .json()
      .then(rows => {
        const found = (Array.isArray(rows) ? rows : []).find(row => row?.name === spaceName);
        teamId = text(found?.id ?? found?.team_id ?? found?.teamId);
      })
      .catch(() => {});
  });

  await page.goto(`${origin}/login#agentToken=${token}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000
  });
  const login = page.getByRole('button', {
    name: /Beta: new user without a space|Бета: новий користувач без простору/u
  });
  await login.waitFor({ timeout: 60_000 });
  await login.click();
  await page.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 60_000 });
  trace({ event: 'signed-in' });
  for (let tick = 0; tick < 120 && !teamId && !expired(); tick++) {
    // The list of spaces is asked for on the spaces page, if nothing has asked yet.
    if (tick === 20)
      await page.goto(`${origin}/team#agentToken=${token}`, { waitUntil: 'domcontentloaded' });
    await wait(500);
  }
  if (!teamId) throw new Error('QUALIFY_CLAIM_SPACE_MISSING');

  await page.goto(`${origin}/team/${teamId}?updater=1#agentToken=${token}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000
  });
  const manager = page.getByRole('dialog').first();
  const restitch = manager.locator('[data-catalog-field="restitch"]');
  const updateNow = manager.getByRole('button', { name: /^Оновити .+ зараз$|^Update .+ now$/u });
  await updateNow.first().waitFor({ timeout: 60_000 });
  const catalogs = await updateNow.count();
  trace({ event: 'space', teamId, catalogs });
  // Two: one to be running when consent is given, one to wait on the backend through the
  // update, where the old app must not take it and the new one must.
  if (catalogs < 2) throw new Error('QUALIFY_CLAIM_SPACE_CATALOGS');
  for (const index of [0, 1]) {
    const control = restitch.nth(index);
    if ((await control.getAttribute('aria-pressed')) === 'true') continue;
    const saved = page
      .waitForResponse(
        response => response.url().includes('/rpc/patch_team_catalog_update_profile_as_actor'),
        { timeout: 30_000 }
      )
      .catch(() => null);
    await control.click();
    trace({ event: 'restitch-turned-on', catalog: index, status: (await saved)?.status() ?? 0 });
  }

  let lastWork = '';
  const readWork = async () => {
    const answer = await agent(`/api/team/recovery/${teamId}`);
    const told = answer.status === 200 && answer.json ? answer.json : {};
    const said = {
      answered: answer.status,
      enabled: told.enabled === true,
      setup: text(told.automaticSetup),
      state: text(told.state),
      reason: text(told.reason)
    };
    if (JSON.stringify(said) !== lastWork) trace({ event: 'work', ...said });
    lastWork = JSON.stringify(said);
    return { ...said, installationId: text(told.installationId) };
  };
  let stage = '';
  const readStage = async () => {
    const answer = await agent('/api/app-update');
    const now = (answer.status === 200 && text(answer.json?.stage)) || 'unavailable';
    if (now !== stage)
      trace({ event: 'stage', stage: now, revision: answer.json?.revision ?? null });
    stage = now;
    return now;
  };

  // The work is asked for once the update waits for consent -- by then it has, a page
  // takes minutes to sign in -- and before this computer is the space's worker: its first
  // request for work then finds both pieces waiting. Asked for after, the first request
  // finds nothing and the next comes a minute later (the second run of 08.12.2026 waited
  // through its bound for it).
  while ((await readStage()) !== 'prepared') {
    if (expired()) throw new Error('QUALIFY_CLAIM_TIMEOUT at prepared');
    await wait(250);
  }
  await askEnrollment('before');
  // The two buttons themselves, found before either is pressed: a catalog that is being
  // updated may stop offering its button, and «the second one» would then be nobody, or
  // the first one again.
  const buttons = await updateNow.elementHandles();
  for (const index of [0, 1]) {
    const answered = page
      .waitForResponse(
        response => response.url().includes('/rpc/request_team_catalog_update_command'),
        { timeout: 30_000 }
      )
      .catch(() => null);
    const pressed = await buttons[index]
      .click({ timeout: 20_000 })
      .then(() => true)
      .catch(() => false);
    trace({
      event: 'update-asked',
      catalog: index,
      pressed,
      status: pressed ? ((await answered)?.status() ?? 0) : 0
    });
  }
  await shot('asked');
  // The page of a member who may process makes this computer the space's worker by
  // itself; nothing here asks for it.
  for (let tick = 0; tick < 2400 && !installationId && !expired(); tick++) {
    const said = await readWork();
    if (said.enabled && said.setup === 'ready') installationId = said.installationId;
    else await wait(250);
  }
  if (!installationId) throw new Error('QUALIFY_CLAIM_NOT_ENROLLED');
  // No page of this member stays in the space: what is taken now, the computer takes. The
  // way out is not waited for -- a loaded Mac took 13 s over it, as long as the work runs.
  void page
    .goto(`${origin}/compressor#agentToken=${token}`, { waitUntil: 'domcontentloaded' })
    .then(
      () => trace({ event: 'page-left-space' }),
      error => log({ event: 'leave-failed', message: bare(error.message) })
    );

  // claim → consent → update → again → done
  let step = 'claim';
  let ranAgain = false;
  while (step !== 'done') {
    if (expired()) throw new Error(`QUALIFY_CLAIM_TIMEOUT at ${step}`);
    const current = await readStage();
    const work = current === 'unavailable' ? null : (await readWork()).state;
    if (step === 'claim' && work === 'running') {
      trace({ event: 'checkpoints', phase: 'running', ...checkpoints(teamId) });
      mark(CLAIM_RUNNING, true);
      step = 'consent';
    } else if (
      step === 'consent' &&
      ['consented', 'draining', 'drained', 'install_committed'].includes(current)
    ) {
      await askEnrollment('waiting');
      trace({ event: 'checkpoints', phase: 'waiting', ...checkpoints(teamId) });
      step = 'update';
    } else if (step === 'update' && ['native_ready', 'ui_visible'].includes(current)) {
      await askEnrollment('after');
      trace({ event: 'checkpoints', phase: 'updated', ...checkpoints(teamId) });
      step = 'again';
    } else if (step === 'again' && work === 'running' && !ranAgain) {
      ranAgain = true;
      trace({ event: 'checkpoints', phase: 'running-again', ...checkpoints(teamId) });
    } else if (step === 'again' && ranAgain && work === 'settled') {
      trace({ event: 'checkpoints', phase: 'settled-again', ...checkpoints(teamId) });
      step = 'done';
    }
    if (step !== 'done') await wait(200);
  }
  await shot('final');
} catch (error) {
  gaveUp = bare(error instanceof Error ? error.message : error);
} finally {
  // Whatever happened: what the backend shows, the computer no longer a worker, and the
  // capture not left waiting for a marker that will not come. The last marker is written
  // last -- the runner collects the trace the moment the capture ends.
  trace({ event: 'operations', ...(await operations()) });
  trace({ event: 'retired', ...(await retire()) });
  trace(gaveUp ? { event: 'gave-up', reason: gaveUp } : { event: 'done' });
  if (!existsSync(path.join(state, CLAIM_RUNNING))) mark(CLAIM_RUNNING, false);
  mark(CLAIM_AGAIN, !gaveUp);
  // A witness that gave up ends the capture as well: the run is judged without its trace
  // anyway, and the capture otherwise waited out its fifteen minutes for a page to see the
  // update (twice on 08.12.2026). A witness that went to the end keeps its page until the
  // capture is over -- that page is what tells the app its update was seen.
  if (gaveUp && giveUpFile) writeFileSync(giveUpFile, '');
  while (!expired()) await wait(500);
  await browser?.close();
  writeFileSync(path.join(out, 'ui-done.json'), JSON.stringify({ finishedAt: Date.now() }));
}
