import { privateCacheActor, registerPrivateCache } from '../team/private-cache-scope';
import { onPageWrite } from '../lib/fetch-activity';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';
import { throwRpc } from './team';

/**
 * One read cache for a space (092, FR-002).
 *
 * Three sections asked the server the same question when a space opened — the folder tree three
 * times, the accounts three times — because each hook kept its own answer. Here a read is keyed by
 * the signed-in person, the space, the read and its arguments: callers asking together share one
 * request, and an answer stays fresh for 30 s. Freshness ends sooner, never later: any write this
 * page sends (seen where every request passes, `lib/fetch-activity`), a Realtime signal and a new
 * person or access scope all drop the answers they can change. A failure is never kept.
 *
 * A read that starts in a hidden tab waits for the tab to come back (FR-003): nothing is on screen
 * to use it, and the request would only run out of time in the background.
 */
export type SpaceReadDomain =
  'files' | 'tasks' | 'labels' | 'accounts' | 'members' | 'launches' | 'catalogs' | 'storage';

const ALL: readonly SpaceReadDomain[] = [
  'files',
  'tasks',
  'labels',
  'accounts',
  'members',
  'launches',
  'catalogs',
  'storage'
];
export const SPACE_READ_FRESH_MS = 30_000;
/** A request still open after this long is not joined: a hung one must not hold every retry. */
const JOIN_MAX_AGE_MS = 10_000;
/** After a write that only queues work, its domains are not kept: the work is still moving. */
const HOT_MS = 10_000;

interface Entry {
  team: string;
  domains: readonly SpaceReadDomain[];
  promise: Promise<unknown>;
  controller: AbortController;
  /** Callers still waiting that can leave; a caller without a signal never leaves. */
  users: number;
  settledAt: number | null;
  startedAt: number;
  fresh: number;
}

const entries = new Map<string, Entry>();
const hot: Array<{ team: string | null; domains: readonly SpaceReadDomain[]; until: number }> = [];
let entriesActor: string | null = null;

function dropAll() {
  entries.clear();
  hot.length = 0;
}
registerPrivateCache(dropAll);

/** Drops the answers a change can touch. A null team means every space; no domains, every set. */
export function invalidateSpaceReads(
  team: string | null,
  domains: readonly SpaceReadDomain[] = ALL
): void {
  for (const [key, entry] of entries)
    if (
      (team === null || entry.team === team || entry.team === '') &&
      entry.domains.some(domain => domains.includes(domain))
    )
      entries.delete(key);
}

function aborted(): Error {
  return Object.assign(new Error('AbortError'), { name: 'AbortError' });
}

function whenVisible(signal: AbortSignal): Promise<void> {
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden')
    return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => {
      document.removeEventListener('visibilitychange', change);
      signal.removeEventListener('abort', stop);
    };
    const change = () => {
      if (document.visibilityState === 'hidden') return;
      done();
      resolve();
    };
    const stop = () => {
      done();
      reject(aborted());
    };
    document.addEventListener('visibilitychange', change);
    signal.addEventListener('abort', stop, { once: true });
  });
}

/**
 * Reads through the space cache. `fresh: 0` only joins callers asking at the same moment — for
 * pages, cursors and progress that a poll must see change.
 */
export function spaceRead<T>(
  team: string,
  name: string,
  args: unknown,
  domains: readonly SpaceReadDomain[],
  run: (signal: AbortSignal) => Promise<T>,
  options: { signal?: AbortSignal; fresh?: number } = {}
): Promise<T> {
  const { signal } = options;
  if (signal?.aborted) return Promise.reject(aborted());
  const actor = privateCacheActor();
  if (actor !== entriesActor) {
    entriesActor = actor;
    dropAll();
  }
  if (!actor) return run(signal ?? new AbortController().signal);
  const key = JSON.stringify([actor, team, name, args ?? null], (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value
  );
  const now = Date.now();
  for (const [stale, entry] of entries)
    if (entry.settledAt !== null && now - entry.settledAt >= entry.fresh) entries.delete(stale);
  let entry = entries.get(key);
  if (entry && entry.settledAt === null && now - entry.startedAt >= JOIN_MAX_AGE_MS) {
    entries.delete(key);
    if (!(entry.users > 0 && Number.isFinite(entry.users))) entry.controller.abort();
    entry = undefined;
  }
  if (!entry) {
    const controller = new AbortController();
    const created: Entry = {
      team,
      domains,
      controller,
      users: 0,
      settledAt: null,
      startedAt: now,
      fresh: options.fresh ?? SPACE_READ_FRESH_MS,
      promise: whenVisible(controller.signal).then(() => {
        // The person changed while the tab was hidden: this answer is not for the new one.
        if (privateCacheActor() !== actor) throw aborted();
        return run(controller.signal);
      })
    };
    created.promise.then(
      () => {
        created.settledAt = Date.now();
        const cold = hot.some(
          h =>
            h.until > created.settledAt! &&
            (h.team === null || h.team === created.team || created.team === '') &&
            h.domains.some(domain => created.domains.includes(domain))
        );
        if ((created.fresh <= 0 || cold) && entries.get(key) === created) entries.delete(key);
      },
      () => {
        if (entries.get(key) === created) entries.delete(key);
      }
    );
    entries.set(key, created);
    entry = created;
  }
  const shared = entry;
  if (!signal) {
    shared.users = Number.POSITIVE_INFINITY;
    return shared.promise as Promise<T>;
  }
  shared.users += 1;
  return new Promise<T>((resolve, reject) => {
    const leave = () => {
      shared.users -= 1;
      // The last caller to leave ends the request; while anyone still waits, it goes on.
      if (shared.users <= 0 && shared.settledAt === null) {
        shared.controller.abort();
        if (entries.get(key) === shared) entries.delete(key);
      }
      reject(aborted());
    };
    signal.addEventListener('abort', leave, { once: true });
    shared.promise.then(
      value => {
        signal.removeEventListener('abort', leave);
        resolve(value as T);
      },
      cause => {
        signal.removeEventListener('abort', leave);
        reject(cause);
      }
    );
  });
}

type UntypedRpc = {
  rpc: (
    name: string,
    args: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
};

/** One RPC read through the cache: its raw answer, with the errors every RPC read has. */
export function cachedRpc(
  team: string,
  name: string,
  args: Record<string, unknown>,
  domains: readonly SpaceReadDomain[],
  fresh?: number
): Promise<unknown> {
  return spaceRead(
    team,
    name,
    args,
    domains,
    async () => {
      const client = requireSupabaseClient() as unknown as UntypedRpc;
      const { data, error } = await withFreshSession(() => client.rpc(name, args));
      throwRpc(error);
      return data;
    },
    { fresh }
  );
}

/*
 * What a write can change. A request whose name says nothing known drops the whole space:
 * one read too many is cheaper than a list older than the change.
 */
const NEUTRAL =
  /^(?:ingest_|touch_|assistant_(?:open|new)_dialog$)|space-storage\/(?:read-grant|sprites\/)/u;
/** Writes that answer before their work is done (queued trash, restitch, catalog refresh). */
const ASYNC = /bulk_trash|restitch|empty_trash|catalog-(?:updater|sync)|space-copy/u;
/** Reads by name that still write: it claims tariffs, so the tariff reads are older than it. */
const CLAIMING = /^get_my_space_access$/u;
const READ = /^(?:list|get|is|has|count|search|my|read|find|check|preview)_|^ai_credits_status$/u;
const WRITE_DOMAINS: Array<[RegExp, SpaceReadDomain[]]> = [
  [
    /folder|material|file|upload|trash|move|rename|library|drive|storage|restitch|transcript/u,
    ['files', 'storage']
  ],
  [/task/u, ['tasks', 'labels']],
  [/label|tag/u, ['labels', 'files', 'tasks']],
  [/account|agent|social|two_factor|finance/u, ['accounts', 'tasks']],
  [/member|invit|role|permission|access|profile/u, ['members', 'tasks', 'storage']],
  [/launch/u, ['launches', 'accounts', 'catalogs', 'files', 'storage']],
  [/catalog|updater/u, ['catalogs', 'files']],
  [/tariff|quota|plan/u, ['storage', 'members']]
];

/** The space a request names in its JSON body, or null when it names none. */
function teamOf(body: unknown): string | null {
  if (typeof body !== 'string' || body.length > 65_536 || !body.startsWith('{')) return null;
  try {
    const value = JSON.parse(body) as Record<string, unknown>;
    const team = value.p_team ?? value.p_team_id ?? value.team_id ?? value.teamId;
    return typeof team === 'string' ? team : null;
  } catch {
    return null;
  }
}

/** For tests and for the page's fetch observer: what a sent request makes stale. */
export function spaceWriteSeen(method: string, url: string, body: unknown): void {
  const rpc = /\/rest\/v1\/rpc\/([a-z0-9_]+)/iu.exec(url)?.[1]?.toLowerCase();
  const path = rpc ?? /\/(?:functions|rest)\/v1\/([^?#]+)/iu.exec(url)?.[1]?.toLowerCase();
  if (!path) return;
  if (rpc && CLAIMING.test(rpc)) return invalidateSpaceReads(teamOf(body), ['storage', 'members']);
  if (rpc ? READ.test(rpc) : /^(?:get|head|options)$/iu.test(method)) return;
  if (NEUTRAL.test(path)) return;
  const touched = new Set<SpaceReadDomain>();
  for (const [pattern, domains] of WRITE_DOMAINS)
    if (pattern.test(path)) domains.forEach(domain => touched.add(domain));
  const team = teamOf(body);
  const set = touched.size > 0 ? [...touched] : ALL;
  if (ASYNC.test(path)) {
    const now = Date.now();
    hot.splice(0, hot.length, ...hot.filter(h => h.until > now));
    hot.push({ team, domains: set, until: now + HOT_MS });
  }
  if (entries.size > 0) invalidateSpaceReads(team, set);
}

onPageWrite(spaceWriteSeen);
