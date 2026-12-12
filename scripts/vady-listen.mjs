#!/usr/bin/env node
import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  appendFileSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * `vady-listen` — tells the coordinator the moment the owner presses «Фіксити», without polling.
 *
 * One persistent connection to the database with `LISTEN vady_approved` (the trigger of migration
 * 20261231996920 sends the finding's id when a finding becomes `approved`). It READS only: it never
 * writes and never changes a status. Taking and closing a finding stays `npm run vady`.
 *
 *  - On start and after EVERY reconnect: one read of the findings that are `approved` (not taken).
 *  - On a notification: one read of that finding.
 *  - Idle: no query at all. The one timer that exists for a waiting finding (a reminder after
 *    30 minutes, at most 3 announcements in all) ends in one read, and only while something waits.
 *  - A dead socket or a sleeping Mac: the 'error' / 'end' events, and an in-process timer whose
 *    wall-clock gap above two minutes means the machine slept; both reconnect (backoff, 5 min cap)
 *    and read again.
 *  - Announcing: `hc send <address> "<one line>"`, address from the one-line file
 *    `…/fleur/vady/fixer-address`, read on every announcement; the coordinator's `t3f` when the file is
 *    empty or the address is not among `hc ls`.
 *
 * The credential is the one of `npm run vady` and the analytics CLI: ANALYTICS_DATABASE_URL from the
 * environment or `.env` / `.env.local` of the working directory. It must be the SESSION pooler
 * (port 5432) or a direct connection: the transaction pooler (port 6543) accepts LISTEN and then
 * delivers nothing. No secret is written into any file, the log or the launchd plist.
 */
export const CHANNEL = 'vady_approved';
export const REMIND_MS = 30 * 60_000;
export const MAX_ANNOUNCES = 3;
export const WAKE_GAP_MS = 2 * 60_000;
export const WATCH_MS = 30_000;
export const BACKOFF_MAX_MS = 5 * 60_000;
export const RETRY_MS = 5 * 60_000;
export const FALLBACK_ADDRESS = 't3f';
export const FIXER_FILE = '/Volumes/LaCie/DevData/Soty/fleur/vady/fixer-address';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const SELECT_APPROVED = `select f.id, f.class, f.title_uk, f.owner_line, f.status_at, f.first_seen_at
  from public.analytics_vady_findings f where f.status = 'approved'`;

/** «code message» of whatever was thrown; never a URL (the logger redacts them too). */
const why = error => {
  const e = /** @type {{ code?: unknown, message?: unknown } | null} */ (
    error && typeof error === 'object' ? error : null
  );
  return `${e?.code ?? ''} ${e?.message ?? error ?? ''}`.trim();
};

const iso = value => {
  if (value === null || value === undefined) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
};

const KYIV = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});
/** «12.12 14:03» in Kyiv. */
const kyiv = value => {
  const at = iso(value);
  if (!at) return 'невідомо коли';
  const part = Object.fromEntries(KYIV.formatToParts(new Date(at)).map(p => [p.type, p.value]));
  return `${part.day}.${part.month} ${part.hour}:${part.minute}`;
};

/** One line for the coordinator: what, since when, and how to take it. */
export function buildLine(row, count = 1) {
  const said = String(row.owner_line ?? row.title_uk ?? '')
    .replace(/\s+/gu, ' ')
    .trim();
  const again = count > 1 ? ` (нагадування ${count}/${MAX_ANNOUNCES})` : '';
  return (
    `Власник сказав «Фіксити»${again}: вада ${row.id}, клас ${row.class}, «${said}», ` +
    `з ${kyiv(row.status_at ?? row.first_seen_at)} (Київ). ` +
    `Звіт: npm run analytics -- vady --id ${row.id}. ` +
    `Взяти: npm run vady -- take ${row.id} (потім check, fixed --sha).`
  )
    .replace(/\s+/gu, ' ')
    .trim();
}

/* ------------------------------------------------------------------ log */

const SECRET_URL = /[a-z][a-z0-9+.-]*:\/\/\S+/giu;
/** A message that may carry an address with a password becomes a message without it. */
export const redact = text => String(text).replace(SECRET_URL, '[url]');

/** Appends lines; at `maxBytes` the file becomes `.1`, `.1` becomes `.2`, and so on up to `keep`. */
export function createLogger({ file, maxBytes = 1_000_000, keep = 3, now = Date.now, fs = {} }) {
  const io = {
    mkdirSync,
    appendFileSync,
    statSync,
    renameSync,
    unlinkSync,
    existsSync,
    ...fs
  };
  let prepared = false;
  const rotate = () => {
    try {
      if (!io.existsSync(file) || io.statSync(file).size < maxBytes) return;
      if (io.existsSync(`${file}.${keep - 1}`)) io.unlinkSync(`${file}.${keep - 1}`);
      for (let i = keep - 2; i >= 1; i -= 1)
        if (io.existsSync(`${file}.${i}`)) io.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
      io.renameSync(file, `${file}.1`);
    } catch {
      // A log that cannot rotate must not stop the listener.
    }
  };
  return message => {
    const line = `${new Date(now()).toISOString()} ${redact(message).replace(/\s+/gu, ' ')}\n`;
    try {
      if (!prepared) {
        io.mkdirSync(dirname(file), { recursive: true });
        prepared = true;
      }
      rotate();
      io.appendFileSync(file, line);
    } catch {
      // Same: no log, no stop.
    }
  };
}

/* ------------------------------------------------------------ state file */

/** `{ announced: { <finding id>: { at, count, last } } }`, written whole through a temporary file. */
export function createStateStore(file) {
  return {
    load() {
      try {
        const value = JSON.parse(readFileSync(file, 'utf8'));
        if (
          value &&
          typeof value === 'object' &&
          value.announced &&
          typeof value.announced === 'object'
        )
          return value;
      } catch {
        // Missing or damaged: nothing is remembered, so what waits is announced again once.
      }
      return { announced: {} };
    },
    save(state) {
      mkdirSync(dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(state)}\n`);
      renameSync(temporary, file);
    }
  };
}

/* -------------------------------------------------------------- announce */

const run = (file, args, env) =>
  new Promise((resolveRun, rejectRun) => {
    execFile(file, args, { env, timeout: 20_000, maxBuffer: 1_000_000 }, (error, stdout) =>
      error ? rejectRun(error) : resolveRun(String(stdout))
    );
  });

/**
 * `hc send <address> <line>`. The address is read from the file on each call; when it is empty,
 * malformed or not a live terminal in `hc ls`, the coordinator's is used. execFile, never a shell.
 */
export function createAnnouncer({
  exec = run,
  readFile = file => readFileSync(file, 'utf8'),
  home = homedir(),
  fixerFile = FIXER_FILE,
  log = /** @type {(message: string) => unknown} */ (() => undefined)
} = {}) {
  const hc = existsSync(join(home, '.local', 'bin', 'hc'))
    ? join(home, '.local', 'bin', 'hc')
    : 'hc';
  const env = {
    ...process.env,
    PATH: [
      join(home, '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin'
    ].join(':')
  };
  async function address() {
    let wanted = '';
    try {
      wanted = String(readFile(fixerFile)).trim();
    } catch {
      wanted = '';
    }
    if (!/^t[0-9a-z]{1,8}$/u.test(wanted)) {
      if (wanted) log('fixer-address is not a terminal address; using the coordinator');
      return FALLBACK_ADDRESS;
    }
    try {
      const listed = JSON.parse(await exec(hc, ['ls'], env));
      const terminals = Array.isArray(listed) ? listed : (listed.terminals ?? []);
      if (!terminals.some(terminal => terminal?.address === wanted)) {
        log(`terminal ${wanted} is not live; using the coordinator`);
        return FALLBACK_ADDRESS;
      }
    } catch {
      // `hc ls` itself did not answer: the file is all there is to go by.
    }
    return wanted;
  }
  return async line => {
    try {
      await exec(hc, ['send', await address(), line], env);
      return true;
    } catch (error) {
      log(`hc send failed: ${why(error)}`);
      return false;
    }
  };
}

/* -------------------------------------------------------------- listener */

/**
 * `connect()` makes a pg-like client (connect, query, end, and the events error, end,
 * notification); `schedule(fn, ms)` returns a function that cancels it; `now()` is the wall clock.
 */
export function createListener({
  connect,
  announce,
  state,
  now = Date.now,
  schedule,
  log = /** @type {(message: string) => unknown} */ (() => undefined)
}) {
  let client = null;
  let generation = 0;
  let attempt = 0;
  let reconnectTimer = null;
  let reminderTimer = null;
  let stopWatch = null;
  let stopped = false;
  let lastTick = now();
  let queue = Promise.resolve();

  const serial = work => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  function cancelReminder() {
    reminderTimer?.();
    reminderTimer = null;
  }

  /** Announces what is due, forgets what no longer waits (full reads), and sets the one reminder. */
  async function apply(rows, { full }) {
    const memory = state.load();
    const waiting = new Set(rows.map(row => row.id));
    if (full)
      for (const id of Object.keys(memory.announced))
        if (!waiting.has(id)) delete memory.announced[id];
    let failed = false;
    for (const row of rows) {
      const at = iso(row.status_at) ?? 'unknown';
      const seen = memory.announced[row.id];
      const sameApproval = seen && seen.at === at;
      const due = !sameApproval || (seen.count < MAX_ANNOUNCES && now() - seen.last >= REMIND_MS);
      if (!due) continue;
      const count = sameApproval ? seen.count + 1 : 1;
      if (await announce(buildLine(row, count)))
        memory.announced[row.id] = { at, count, last: now() };
      else failed = true;
    }
    state.save(memory);

    cancelReminder();
    let next = Infinity;
    for (const id of waiting) {
      const seen = memory.announced[id];
      if (seen && seen.count < MAX_ANNOUNCES) next = Math.min(next, seen.last + REMIND_MS - now());
    }
    if (failed) next = Math.min(next, RETRY_MS);
    if (Number.isFinite(next) && !stopped)
      reminderTimer = schedule(
        () => {
          reminderTimer = null;
          if (client) void serial(resync);
        },
        Math.max(1000, next)
      );
  }

  async function resync() {
    const mine = generation;
    const c = client;
    if (!c) return;
    try {
      const { rows } = await c.query(SELECT_APPROVED);
      if (mine === generation) await apply(rows, { full: true });
    } catch (error) {
      log(`read failed: ${why(error)}`);
      if (mine === generation) drop('read failed');
    }
  }

  async function onNotify(payload) {
    const id = String(payload ?? '').trim();
    if (!UUID.test(id)) return;
    const mine = generation;
    const c = client;
    if (!c) return;
    try {
      const { rows } = await c.query(`${SELECT_APPROVED} and f.id = $1::uuid`, [id]);
      if (mine === generation && rows.length > 0) await apply(rows, { full: false });
    } catch (error) {
      log(`read failed: ${why(error)}`);
      if (mine === generation) drop('read failed');
    }
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    const delay = Math.min(1000 * 2 ** attempt, BACKOFF_MAX_MS);
    attempt += 1;
    log(`reconnecting in ${Math.round(delay / 1000)} s`);
    reconnectTimer = schedule(() => {
      reconnectTimer = null;
      void open();
    }, delay);
  }

  function drop(why) {
    if (stopped) return;
    generation += 1;
    const old = client;
    client = null;
    cancelReminder();
    log(`connection lost: ${why}`);
    try {
      old?.end?.()?.catch?.(() => undefined);
    } catch {
      // A dead socket may refuse to end.
    }
    scheduleReconnect();
  }

  async function open() {
    if (stopped) return;
    generation += 1;
    const mine = generation;
    const c = connect();
    client = c;
    const lost = why => {
      if (mine === generation) drop(why);
    };
    c.on('error', error => lost(why(error) || 'error'));
    c.on('end', () => lost('end'));
    c.on('notification', message => {
      if (mine === generation && message?.channel === CHANNEL)
        void serial(() => onNotify(message.payload));
    });
    try {
      await c.connect();
      await c.query(`LISTEN ${CHANNEL}`);
    } catch (error) {
      lost(why(error) || 'connect');
      return;
    }
    if (mine !== generation) return;
    attempt = 0;
    log('listening');
    await serial(resync);
  }

  /** A gap in the wall clock larger than the tick is the Mac asleep, not a slow timer. */
  function watch() {
    const t = now();
    const gap = t - lastTick;
    lastTick = t;
    if (gap > WAKE_GAP_MS && !stopped) {
      log(`clock gap ${Math.round(gap / 1000)} s: reconnecting`);
      attempt = 0;
      if (client) drop('wake');
      else {
        reconnectTimer?.();
        reconnectTimer = null;
        scheduleReconnect();
      }
    }
    stopWatch = schedule(watch, WATCH_MS);
  }

  return {
    async start() {
      lastTick = now();
      stopWatch = schedule(watch, WATCH_MS);
      await open();
    },
    stop() {
      stopped = true;
      generation += 1;
      stopWatch?.();
      reconnectTimer?.();
      cancelReminder();
      try {
        client?.end?.()?.catch?.(() => undefined);
      } catch {
        // Stopping.
      }
      client = null;
    },
    /** For tests: what the listener holds. */
    inspect: () => ({ connected: client !== null, attempt, generation })
  };
}

/* ------------------------------------------------------------------ main */

/** The same files the analytics CLI reads: `.env`, then `.env.local`, of the working directory. */
function loadEnvFiles() {
  for (const name of ['.env', '.env.local']) {
    const path = resolve(process.cwd(), name);
    if (existsSync(path) && typeof process.loadEnvFile === 'function') {
      try {
        process.loadEnvFile(path);
      } catch {
        // A malformed optional file is the same as an absent one.
      }
    }
  }
}

/** Null when the URL can LISTEN; otherwise the one sentence that says what is needed. */
export function listenProblem(url) {
  if (!url)
    return 'ANALYTICS_DATABASE_URL is not set (docs/ANALYTICS_CLI.md): nothing to listen with';
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'ANALYTICS_DATABASE_URL is not a valid address';
  }
  if (parsed.port === '6543')
    return 'ANALYTICS_DATABASE_URL uses the transaction pooler (port 6543), which cannot LISTEN: use the session pooler (port 5432) or a direct connection';
  return null;
}

async function main() {
  const home = homedir();
  const log = createLogger({ file: join(home, 'Library', 'Logs', 'soty-vady-listen.log') });
  loadEnvFiles();
  const url = process.env.ANALYTICS_DATABASE_URL?.trim();
  const problem = listenProblem(url);
  if (problem) {
    // One line, then stay down: a restart would only repeat it. Exit 0 is not restarted (plist).
    log(`not started: ${problem}`);
    return;
  }
  const { default: pg } = await import('pg');
  const listener = createListener({
    connect: () =>
      new pg.Client({
        connectionString: url,
        // A read-only session whatever the role is; LISTEN is allowed in one.
        options: '-c default_transaction_read_only=on -c statement_timeout=30000',
        ssl: process.env.ANALYTICS_DB_NO_SSL === '1' ? undefined : { rejectUnauthorized: false },
        keepAlive: true,
        keepAliveInitialDelayMillis: 30_000,
        connectionTimeoutMillis: 15_000,
        query_timeout: 30_000
      }),
    announce: createAnnouncer({ log }),
    state: createStateStore(join(home, '.local', 'state', 'soty-vady-listen.json')),
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    log
  });
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.on(signal, () => {
      listener.stop();
      process.exit(0);
    });
  log('started');
  await listener.start();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    process.stderr.write(`${redact(why(error))}\n`);
    process.exitCode = 1;
  });
}
