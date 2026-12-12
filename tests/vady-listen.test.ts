import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKOFF_MAX_MS,
  buildLine,
  createAnnouncer,
  createListener,
  createLogger,
  createStateStore,
  FALLBACK_ADDRESS,
  listenProblem,
  MAX_ANNOUNCES,
  redact,
  REMIND_MS,
  WAKE_GAP_MS,
  WATCH_MS
} from '../scripts/vady-listen.mjs';

/**
 * `scripts/vady-listen.mjs`: a listener on an injected pg client with fake NOTIFY events, an
 * injected announcer, a temporary state file and a fake clock. Nothing here touches a database,
 * the network or `hc`.
 */
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const T0 = Date.parse('2026-12-12T12:00:00Z');

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  class: 'catalog.r2_reconciliation_stuck',
  title_uk: 'Заголовок',
  owner_line: 'Каталоги R2 не оновлюються',
  status_at: '2026-12-12T11:55:00Z',
  first_seen_at: '2026-12-12T07:12:00Z',
  ...over
});

class FakeClient extends EventEmitter {
  queries: Array<{ sql: string; params?: unknown[] }> = [];
  ended = false;
  connectError: Error | null = null;
  constructor(private readonly world: World) {
    super();
  }
  connect() {
    return this.connectError ? Promise.reject(this.connectError) : Promise.resolve();
  }
  query(sql: string, params?: unknown[]) {
    this.queries.push({ sql, params });
    if (sql.startsWith('LISTEN')) return Promise.resolve({ rows: [] });
    if (this.world.queryError) return Promise.reject(this.world.queryError);
    const only = params?.[0];
    const rows = this.world.approved.filter(item => (only ? item.id === only : true));
    return Promise.resolve({ rows });
  }
  end() {
    this.ended = true;
    return Promise.resolve();
  }
  /** The reads only, not LISTEN. */
  reads() {
    return this.queries.filter(q => !q.sql.startsWith('LISTEN'));
  }
}

interface World {
  approved: ReturnType<typeof row>[];
  queryError: Error | null;
}

interface Timer {
  at: number;
  fn: () => void;
  live: boolean;
}

function harness(options: { announceOk?: () => boolean } = {}) {
  const world: World = { approved: [], queryError: null };
  const clients: FakeClient[] = [];
  const lines: string[] = [];
  const logs: string[] = [];
  const timers: Timer[] = [];
  let clock = T0;
  let stored: { announced: Record<string, { at: string; count: number; last: number }> } = {
    announced: {}
  };
  let saves = 0;
  const listener = createListener({
    connect: () => {
      const client = new FakeClient(world);
      clients.push(client);
      return client;
    },
    announce: (line: string) => {
      if (options.announceOk && !options.announceOk()) return Promise.resolve(false);
      lines.push(line);
      return Promise.resolve(true);
    },
    state: {
      load: () => structuredClone(stored),
      save: (value: typeof stored) => {
        saves += 1;
        stored = structuredClone(value);
      }
    },
    now: () => clock,
    schedule: (fn: () => void, ms: number) => {
      const timer = { at: clock + ms, fn, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    log: (message: string) => logs.push(message)
  });
  /** Moves the clock and runs what is due, in order, as often as it takes. */
  const advance = async (ms: number, { wake = false } = {}) => {
    const target = clock + ms;
    for (;;) {
      const due = timers.filter(t => t.live && t.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.live = false;
      clock = Math.max(clock, due.at);
      due.fn();
      await settle();
    }
    // A sleeping Mac: the clock jumps, the timers fire late, all at once.
    clock = target;
    if (wake) await settle();
  };
  const pending = () => timers.filter(t => t.live);
  return {
    world,
    clients,
    lines,
    logs,
    listener,
    advance,
    pending,
    stored: () => stored,
    saves: () => saves,
    set clock(value: number) {
      clock = value;
    },
    get clock() {
      return clock;
    },
    last: () => clients.at(-1)!,
    notify: (client: FakeClient, id: string) =>
      client.emit('notification', { channel: 'vady_approved', payload: id })
  };
}
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise(resolve => setImmediate(resolve));
};

describe('announcing', () => {
  it('on start reads once what is approved and announces each, once', async () => {
    const h = harness();
    h.world.approved = [row(A), row(B)];
    await h.listener.start();
    await settle();
    expect(h.last().queries[0]!.sql).toBe('LISTEN vady_approved');
    expect(h.last().reads()).toHaveLength(1);
    expect(h.lines).toHaveLength(2);
    expect(h.lines[0]).toContain(A);
    expect(h.lines[0]).toContain('catalog.r2_reconciliation_stuck');
    expect(h.lines[0]).toContain('Каталоги R2 не оновлюються');
    expect(h.lines[0]).toContain(`npm run vady -- take ${A}`);
    expect(h.lines.every(line => !line.includes('\n'))).toBe(true);
    expect(Object.keys(h.stored().announced).sort()).toEqual([A, B]);
  });

  it('says nothing and asks nothing when nothing waits', async () => {
    const h = harness();
    await h.listener.start();
    await settle();
    expect(h.lines).toEqual([]);
    expect(h.last().reads()).toHaveLength(1);
    // No reminder is set for nothing, so an hour of idling is zero queries.
    expect(h.pending().filter(t => t.at > h.clock + WATCH_MS)).toEqual([]);
    await h.advance(60 * 60_000);
    expect(h.last().reads()).toHaveLength(1);
    expect(h.clients).toHaveLength(1);
    expect(h.lines).toEqual([]);
  });

  it('a notification reads that finding with one query and announces it', async () => {
    const h = harness();
    await h.listener.start();
    await settle();
    h.world.approved = [row(A)];
    h.notify(h.last(), A);
    await settle();
    const reads = h.last().reads();
    expect(reads).toHaveLength(2);
    expect(reads[1]!.params).toEqual([A]);
    expect(h.lines).toHaveLength(1);
    // The same notification twice, the same approval: still one announcement.
    h.notify(h.last(), A);
    await settle();
    expect(h.lines).toHaveLength(1);
  });

  it('ignores a payload that is not a finding id and other channels; a taken finding is not announced', async () => {
    const h = harness();
    await h.listener.start();
    await settle();
    h.last().emit('notification', { channel: 'other', payload: A });
    h.notify(h.last(), 'not-a-uuid');
    h.notify(h.last(), A); // not approved any more: the read finds nothing
    await settle();
    expect(h.lines).toEqual([]);
    expect(h.last().reads()).toHaveLength(2);
  });

  it('a finding approved again after another status is announced again', async () => {
    const h = harness();
    h.world.approved = [row(A)];
    await h.listener.start();
    await settle();
    expect(h.lines).toHaveLength(1);
    h.world.approved = [row(A, { status_at: '2026-12-12T12:30:00Z' })];
    h.notify(h.last(), A);
    await settle();
    expect(h.lines).toHaveLength(2);
    expect(h.lines[1]).not.toContain('нагадування');
  });

  it('repeats after 30 minutes only if still approved, three announcements at most', async () => {
    const h = harness();
    h.world.approved = [row(A)];
    await h.listener.start();
    await settle();
    expect(h.lines).toHaveLength(1);
    await h.advance(REMIND_MS - 1000);
    expect(h.lines).toHaveLength(1);
    await h.advance(2000);
    expect(h.lines).toHaveLength(2);
    expect(h.lines[1]).toContain(`нагадування 2/${MAX_ANNOUNCES}`);
    await h.advance(REMIND_MS + 1000);
    expect(h.lines).toHaveLength(3);
    expect(h.lines[2]).toContain(`нагадування 3/${MAX_ANNOUNCES}`);
    await h.advance(5 * REMIND_MS);
    expect(h.lines).toHaveLength(3);
    // Each reminder is one read; after the last there is nothing left to ask.
    expect(h.last().reads()).toHaveLength(3);
  });

  it('a finding taken before its reminder is not reminded, and is forgotten', async () => {
    const h = harness();
    h.world.approved = [row(A)];
    await h.listener.start();
    await settle();
    h.world.approved = [];
    await h.advance(REMIND_MS + 1000);
    expect(h.lines).toHaveLength(1);
    expect(h.stored().announced).toEqual({});
    expect(h.pending().filter(t => t.at > h.clock + WATCH_MS)).toEqual([]);
  });

  it('a failed announcement is not remembered and is tried again later', async () => {
    let up = false;
    const h = harness({ announceOk: () => up });
    h.world.approved = [row(A)];
    await h.listener.start();
    await settle();
    expect(h.stored().announced).toEqual({});
    up = true;
    await h.advance(5 * 60_000 + 1000);
    expect(h.lines).toHaveLength(1);
    expect(Object.keys(h.stored().announced)).toEqual([A]);
  });

  it('remembers across a restart: the same approval is not announced twice', async () => {
    const h = harness();
    h.world.approved = [row(A)];
    await h.listener.start();
    await settle();
    h.listener.stop();
    expect(h.lines).toHaveLength(1);
    const again = harness();
    again.world.approved = [row(A)];
    // A second process with the first one's memory:
    const memory = h.stored();
    const second = createListener({
      connect: () => new FakeClient(again.world),
      announce: (line: string) => {
        again.lines.push(line);
        return Promise.resolve(true);
      },
      state: { load: () => structuredClone(memory), save: () => undefined },
      now: () => h.clock,
      schedule: () => () => undefined,
      log: () => undefined
    });
    await second.start();
    await settle();
    expect(again.lines).toEqual([]);
  });
});

describe('reconnecting', () => {
  it('an error or an end event reconnects with backoff and reads once again', async () => {
    const h = harness();
    h.world.approved = [row(A)];
    await h.listener.start();
    await settle();
    const first = h.last();
    first.emit('error', new Error('terminating connection'));
    await settle();
    expect(h.clients).toHaveLength(1);
    await h.advance(1000);
    expect(h.clients).toHaveLength(2);
    expect(h.last().reads()).toHaveLength(1);
    // The finding was announced before: a reconnect does not announce it again.
    expect(h.lines).toHaveLength(1);
    h.last().emit('end');
    await h.advance(1000);
    expect(h.clients).toHaveLength(3);
    expect(first.ended).toBe(true);
  });

  it('an old client that speaks after it was dropped is ignored', async () => {
    const h = harness();
    await h.listener.start();
    await settle();
    const old = h.last();
    old.emit('end');
    await h.advance(1000);
    h.world.approved = [row(A)];
    old.emit('notification', { channel: 'vady_approved', payload: A });
    old.emit('error', new Error('late'));
    old.emit('end');
    await settle();
    expect(h.lines).toEqual([]);
    expect(h.clients).toHaveLength(2);
    expect(h.pending().filter(t => t.at > h.clock + WATCH_MS)).toEqual([]);
  });

  it('backs off 1 s, 2 s, 4 s … up to five minutes, and starts over once connected', async () => {
    const h = harness();
    await h.listener.start();
    await settle();
    const attempts = async () => {
      let waited = 0;
      const before = h.clients.length;
      while (h.clients.length === before && waited < 10 * 60_000) {
        await h.advance(500);
        waited += 500;
      }
      return waited;
    };
    const failing = h.last();
    failing.emit('end');
    const waits: number[] = [];
    // Every new client fails to connect.
    const original = h.clients.push.bind(h.clients);
    h.clients.push = (...items: FakeClient[]) => {
      for (const item of items) item.connectError = new Error('ECONNREFUSED');
      return original(...items);
    };
    for (let i = 0; i < 11; i += 1) waits.push(await attempts());
    expect(waits.slice(0, 4)).toEqual([1000, 2000, 4000, 8000]);
    expect(Math.max(...waits)).toBeLessThanOrEqual(BACKOFF_MAX_MS + 500);
    expect(waits.at(-1)).toBe(BACKOFF_MAX_MS);
    // It connects at last: the next failure waits one second again.
    h.clients.push = original;
    await attempts();
    await settle();
    h.last().emit('end');
    expect(await attempts()).toBe(1000);
  });

  it('a read that fails drops the connection instead of going quiet', async () => {
    const h = harness();
    await h.listener.start();
    await settle();
    h.world.queryError = new Error('canceling statement due to statement timeout');
    h.notify(h.last(), A);
    await settle();
    h.world.queryError = null;
    await h.advance(1000);
    expect(h.clients).toHaveLength(2);
    expect(h.logs.join('\n')).toContain('read failed');
  });
});

describe('sleep and wake', () => {
  it('a clock gap above two minutes reconnects and reads again, without asking the database itself', async () => {
    const h = harness();
    h.world.approved = [row(A)];
    await h.listener.start();
    await settle();
    const before = h.last().reads().length;
    // Ordinary ticks add no query.
    await h.advance(10 * WATCH_MS);
    expect(h.last().reads()).toHaveLength(before);
    expect(h.clients).toHaveLength(1);
    // The Mac sleeps for an hour: the next tick finds the gap.
    h.clock = h.clock + 60 * 60_000;
    await h.advance(WATCH_MS);
    await h.advance(2000);
    expect(h.clients).toHaveLength(2);
    expect(h.logs.join('\n')).toMatch(/clock gap/u);
    expect(h.last().reads()).toHaveLength(1);
    expect(h.clients[0]!.ended).toBe(true);
  });

  it('a gap just under two minutes is a slow timer, not a sleep', async () => {
    const h = harness();
    await h.listener.start();
    await settle();
    h.clock = h.clock + WAKE_GAP_MS - WATCH_MS - 1000;
    await h.advance(WATCH_MS);
    await h.advance(5000);
    expect(h.clients).toHaveLength(1);
  });

  it('stop cancels every timer and ends the connection', async () => {
    const h = harness();
    h.world.approved = [row(A)];
    await h.listener.start();
    await settle();
    h.listener.stop();
    expect(h.pending()).toEqual([]);
    expect(h.last().ended).toBe(true);
  });
});

describe('the line', () => {
  it('is one line with id, class, owner line, since when (Kyiv) and how to take it', () => {
    const line = buildLine(row(A, { owner_line: 'два\nрядки\n  тут' }));
    expect(line).toContain(A);
    expect(line).toContain('catalog.r2_reconciliation_stuck');
    expect(line).toContain('«два рядки тут»');
    expect(line).toContain('з 12.12 13:55 (Київ)');
    expect(line).toContain(`npm run vady -- take ${A}`);
    expect(line).toContain(`npm run analytics -- vady --id ${A}`);
    expect(line).not.toMatch(/[\r\n]/u);
    expect(buildLine(row(A), 2)).toContain('нагадування 2/3');
  });

  it('falls back to the class title and tolerates a missing time', () => {
    const line = buildLine(row(A, { owner_line: null, status_at: null, first_seen_at: null }));
    expect(line).toContain('«Заголовок»');
    expect(line).toContain('невідомо коли');
  });
});

describe('where it goes', () => {
  const run = (answers: { ls?: unknown; sendFails?: boolean } = {}) => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const exec = (file: string, args: string[]) => {
      calls.push({ file, args });
      if (args[0] === 'ls')
        return answers.ls === undefined
          ? Promise.reject(new Error('no hc'))
          : Promise.resolve(JSON.stringify(answers.ls));
      return answers.sendFails ? Promise.reject(new Error('boom')) : Promise.resolve('');
    };
    return { calls, exec };
  };
  const live = { terminals: [{ address: 't3f' }, { address: 't3s' }] };
  const announcer = (
    file: () => string,
    r: ReturnType<typeof run>,
    log: (m: string) => void = () => undefined
  ) =>
    createAnnouncer({
      exec: r.exec,
      readFile: file,
      home: '/nonexistent-home',
      fixerFile: '/x/fixer-address',
      log
    });

  it('sends to the address in the file, trimmed, with execFile arguments (no shell string)', async () => {
    const r = run({ ls: live });
    expect(await announcer(() => ' t3s\n', r)('одна "рядок" $(не оболонка)')).toBe(true);
    const send = r.calls.find(c => c.args[0] === 'send')!;
    expect(send.file).toBe('hc');
    expect(send.args).toEqual(['send', 't3s', 'одна "рядок" $(не оболонка)']);
  });

  it('reads the file at every announcement', async () => {
    const r = run({ ls: live });
    let content = 't3s';
    const send = announcer(() => content, r);
    await send('a');
    content = 't3f';
    await send('b');
    expect(r.calls.filter(c => c.args[0] === 'send').map(c => c.args[1])).toEqual(['t3s', 't3f']);
  });

  it('falls back to the coordinator when the file is missing, empty or malformed', async () => {
    for (const read of [
      () => {
        throw new Error('ENOENT');
      },
      () => '',
      () => '  \n',
      () => 'Олівер; rm -rf /'
    ]) {
      const r = run({ ls: live });
      await announcer(read, r)('x');
      expect(r.calls.find(c => c.args[0] === 'send')!.args[1]).toBe(FALLBACK_ADDRESS);
    }
    expect(FALLBACK_ADDRESS).toBe('t3f');
  });

  it('falls back when the address is not a live terminal; trusts the file when hc ls cannot answer', async () => {
    const gone = run({ ls: { terminals: [{ address: 't3f' }] } });
    const logged: string[] = [];
    await announcer(
      () => 't3s',
      gone,
      m => logged.push(m)
    )('x');
    expect(gone.calls.find(c => c.args[0] === 'send')!.args[1]).toBe('t3f');
    expect(logged.join('\n')).toContain('t3s is not live');
    const unknown = run();
    await announcer(() => 't3s', unknown)('x');
    expect(unknown.calls.find(c => c.args[0] === 'send')!.args[1]).toBe('t3s');
  });

  it('reports a failed send as not announced', async () => {
    const r = run({ ls: live, sendFails: true });
    const logged: string[] = [];
    expect(
      await announcer(
        () => 't3s',
        r,
        m => logged.push(m)
      )('x')
    ).toBe(false);
    expect(logged.join('\n')).toContain('hc send failed');
  });
});

describe('files', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vady-listen-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('the state survives a restart, in a directory made on demand, and a damaged file is empty', () => {
    const file = join(dir, 'nested', 'state.json');
    const store = createStateStore(file);
    expect(store.load()).toEqual({ announced: {} });
    store.save({ announced: { [A]: { at: 'x', count: 2, last: 5 } } });
    expect(createStateStore(file).load()).toEqual({
      announced: { [A]: { at: 'x', count: 2, last: 5 } }
    });
    writeFileSync(file, '{not json');
    expect(store.load()).toEqual({ announced: {} });
    writeFileSync(file, '[]');
    expect(store.load()).toEqual({ announced: {} });
  });

  it('the log rotates at the size, keeps three files, and never holds a url', () => {
    const file = join(dir, 'logs', 'listen.log');
    const log = createLogger({ file, maxBytes: 200, keep: 3, now: () => T0 });
    for (let i = 0; i < 40; i += 1) log(`line ${i} ${'x'.repeat(20)}`);
    expect(existsSync(file)).toBe(true);
    expect(existsSync(`${file}.1`)).toBe(true);
    expect(existsSync(`${file}.2`)).toBe(true);
    expect(existsSync(`${file}.3`)).toBe(false);
    for (const name of [file, `${file}.1`, `${file}.2`])
      expect(statSync(name).size).toBeLessThanOrEqual(400);
    log('failed: postgresql://wishly_analytics_ro.abc:SECRET@host:5432/postgres broke');
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain('SECRET');
    expect(text).toContain('[url]');
    expect(text).toMatch(/^2026-12-12T12:00:00\.000Z /u);
    expect(redact('see https://x.example/a?b=c ok')).toBe('see [url] ok');
  });

  it('a log that cannot be written never throws', () => {
    const log = createLogger({
      file: '/proc/none/x.log',
      fs: {
        mkdirSync: () => {
          throw new Error('read-only');
        }
      }
    });
    expect(() => log('x')).not.toThrow();
  });
});

describe('the address it listens with', () => {
  it('stays down, saying why, for what cannot listen', () => {
    expect(listenProblem(undefined)).toContain('not set');
    expect(listenProblem('not a url')).toContain('not a valid');
    expect(
      listenProblem('postgresql://u.ref:p@aws-0-eu.pooler.supabase.com:6543/postgres')
    ).toContain('transaction pooler (port 6543)');
    expect(
      listenProblem('postgresql://u.ref:p@aws-0-eu.pooler.supabase.com:5432/postgres')
    ).toBeNull();
    expect(listenProblem('postgresql://u:p@127.0.0.1:54322/postgres')).toBeNull();
    // The sentence never repeats the address.
    expect(listenProblem('postgresql://u.ref:SECRET@h:6543/postgres')).not.toContain('SECRET');
  });
});
