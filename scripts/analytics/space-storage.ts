import { query } from './db.js';

/**
 * 057 T061: the storage of R2 spaces (US9/US10, research.md R13) — the ledger, reservations, the
 * purge queue and its delay, the last daily reconciliation (orphans, missing objects), the
 * derivative backfill queue and the commit → signal delay — read through the SELECT-only
 * projection `public.analytics_space_storage` (20261226390000). Deleted spaces appear by their
 * tombstone until their bytes are gone. Before the projection exists the answer is
 * `unsupported`, never a row of zeros: a missing projection proves nothing.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CATEGORIES = ['materials', 'catalogs', 'process', 'attachments', 'versions', 'trash'];
const RECONCILIATION_STATES = ['running', 'done', 'failed'];
const LIMIT = 100;

export interface SpaceStorageRow {
  team_id: string;
  space_state: 'live' | 'deleted';
  pilot: boolean | null;
  ledger: {
    capacity_bytes: string;
    used_bytes: string;
    shared_bytes: string;
    reserved_bytes: string;
    counted_objects: number;
    live_objects: number;
    uncertain_reservations: number;
    used_by_category: Record<string, string>;
  } | null;
  purge: {
    due: number;
    in_flight: number;
    failed: number;
    oldest_due_at: string | null;
    deleted_7d: number;
    delete_delay_p95_s: number | null;
    delete_delay_max_s: number | null;
  } | null;
  reconciliation: {
    state: string;
    started_at: string;
    finished_at: string | null;
    listed: number;
    ledger: number;
    orphans_found: number;
    orphans_deleted: number;
    orphans_waiting: number;
    missing: number;
    foreign_keys: number;
    error: string | null;
  } | null;
  derivatives: { pending: number; failed: number; oldest_pending_at: string | null } | null;
  commit_signal: { commits_7d: number; p95_ms: number | null } | null;
  removal: {
    queued_at: string;
    finished_at: string | null;
    deleted_objects: number;
    error: string | null;
  } | null;
}

export interface SpaceStorageDiagnosis {
  status: 'ok' | 'unsupported';
  spaces: SpaceStorageRow[];
  /** The clean copies public links give (20270314100000), all spaces together; null before it. */
  public_links: PublicLinkFiles | null;
  /**
   * The team's pool of the one space asked for (20270331120000): shares, room, asks and who gave what,
   * ids and numbers only. Null for all spaces, before that projection, and off the team's plan.
   */
  team_pool: Record<string, unknown> | null;
  /**
   * The team of spaces the one space asked for is in (101, 20270423130000): whose plan it lives on, its
   * share and since when, what it uses, its own plan underneath. Null for all spaces, off a team, and
   * before that projection.
   */
  crew: Record<string, unknown> | null;
  findings: string[];
  blind_spots: string[];
}

export interface PublicLinkFiles {
  queued: number;
  queued_waited_for: number;
  queued_in_ads: number;
  queued_failing: number;
  oldest_queued_at: string | null;
  error_code: string | null;
  unranked_spaces: number;
  ready_as_is: number;
  ready_copy: number;
  ready_refused: number;
  ready_unknown: number;
  copies: number;
  copy_bytes: string;
}

const BLIND_SPOTS = [
  'Realtime delivery to a browser is not observable: the commit → signal delay is the server side only.',
  'Objects R2 lists but the ledger never had are orphans only after the daily reconciliation pass; between passes they are unknown.',
  'Unfinished multipart uploads are not listed by R2; the bucket lifecycle rule aborts them after a day.'
];

const count = (value: unknown): number => {
  const parsed = typeof value === 'string' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error('space-storage: malformed count in projection');
  return parsed;
};
const bytes = (value: unknown): string => {
  const text = typeof value === 'bigint' ? value.toString() : String(value ?? '');
  if (!/^-?\d{1,20}$/u.test(text))
    throw new Error('space-storage: malformed byte count in projection');
  return text;
};
const time = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const parsed = Date.parse(value instanceof Date ? value.toISOString() : String(value));
  if (!Number.isFinite(parsed)) throw new Error('space-storage: malformed time in projection');
  return new Date(parsed).toISOString();
};
const decimal = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error('space-storage: malformed number in projection');
  return parsed;
};
const code = (value: unknown): string | null =>
  value === null || value === undefined
    ? null
    : /^[A-Z][A-Z0-9_]{0,95}$/u.test(String(value))
      ? String(value)
      : 'UNKNOWN';

async function hasProjection(name = 'analytics_space_storage'): Promise<boolean> {
  const rows = await query<{ present: boolean }>(
    `select exists (select 1 from information_schema.tables
      where table_schema = 'public' and table_name = $1) as present`,
    [name]
  );
  return rows[0]?.present === true;
}

async function publicLinks(): Promise<PublicLinkFiles | null> {
  if (!(await hasProjection('analytics_space_share_files'))) return null;
  const [raw] = await query<Record<string, unknown>>(
    'select * from public.analytics_space_share_files',
    []
  );
  if (!raw) return null;
  return {
    queued: count(raw.queued),
    queued_waited_for: count(raw.queued_waited_for),
    queued_in_ads: count(raw.queued_in_ads),
    queued_failing: count(raw.queued_failing),
    oldest_queued_at: time(raw.oldest_queued_at),
    error_code: code(raw.error_code),
    unranked_spaces: count(raw.unranked_spaces),
    ready_as_is: count(raw.ready_as_is),
    ready_copy: count(raw.ready_copy),
    ready_refused: count(raw.ready_refused),
    ready_unknown: count(raw.ready_unknown),
    copies: count(raw.copies),
    copy_bytes: bytes(raw.copy_bytes)
  };
}

function categories(value: unknown): Record<string, string> {
  const object = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
  if (object === null || object === undefined) return {};
  if (typeof object !== 'object' || Array.isArray(object))
    throw new Error('space-storage: malformed categories in projection');
  return Object.fromEntries(
    Object.entries(object as Record<string, unknown>)
      .filter(([category]) => CATEGORIES.includes(category))
      .map(([category, amount]) => [category, bytes(amount)])
  );
}

function row(raw: Record<string, unknown>): SpaceStorageRow {
  const teamId = String(raw.team_id ?? '');
  if (!UUID.test(teamId)) throw new Error('space-storage: malformed space id in projection');
  const state = raw.space_state === 'deleted' ? 'deleted' : 'live';
  if (state === 'deleted')
    return {
      team_id: teamId,
      space_state: 'deleted',
      pilot: null,
      ledger: null,
      purge: null,
      reconciliation: null,
      derivatives: null,
      commit_signal: null,
      removal: {
        queued_at: time(raw.removed_queued_at) ?? '',
        finished_at: time(raw.removed_finished_at),
        deleted_objects: count(raw.removed_deleted_objects ?? 0),
        error: code(raw.removed_error)
      }
    };
  const reconciliationState = raw.reconciliation_state;
  return {
    team_id: teamId,
    space_state: 'live',
    pilot: raw.pilot === true,
    ledger: {
      capacity_bytes: bytes(raw.capacity_bytes),
      used_bytes: bytes(raw.used_bytes),
      shared_bytes: bytes(raw.shared_bytes),
      reserved_bytes: bytes(raw.reserved_bytes),
      counted_objects: count(raw.counted_objects),
      live_objects: count(raw.live_objects),
      uncertain_reservations: count(raw.uncertain_reservations),
      used_by_category: categories(raw.used_by_category)
    },
    purge: {
      // What was erased from the trash is in here for a week before its time: `oldest_due_at` says
      // whether anything is late.
      due: count(raw.purges_due),
      in_flight: count(raw.purges_in_flight),
      failed: count(raw.purges_failed),
      oldest_due_at: time(raw.oldest_due_at),
      deleted_7d: count(raw.purges_deleted_7d),
      delete_delay_p95_s: decimal(raw.delete_delay_p95_s),
      delete_delay_max_s: decimal(raw.delete_delay_max_s)
    },
    reconciliation:
      typeof reconciliationState === 'string'
        ? {
            state: RECONCILIATION_STATES.includes(reconciliationState)
              ? reconciliationState
              : 'unknown',
            started_at: time(raw.reconciliation_started_at) ?? '',
            finished_at: time(raw.reconciliation_finished_at),
            listed: count(raw.reconciliation_listed),
            ledger: count(raw.reconciliation_ledger),
            orphans_found: count(raw.orphans_found),
            orphans_deleted: count(raw.orphans_deleted),
            orphans_waiting: count(raw.orphans_waiting),
            missing: count(raw.missing_objects),
            foreign_keys: count(raw.foreign_keys),
            error: code(raw.reconciliation_error)
          }
        : null,
    derivatives: {
      pending: count(raw.derivative_jobs_pending),
      failed: count(raw.derivative_jobs_failed),
      oldest_pending_at: time(raw.derivative_oldest_pending_at)
    },
    commit_signal: {
      commits_7d: count(raw.commits_7d ?? 0),
      p95_ms: decimal(raw.commit_signal_p95_ms)
    },
    removal: null
  };
}

/** What a person on call should look at first, from the rows alone. */
function findings(spaces: readonly SpaceStorageRow[], asOf: number): string[] {
  const out: string[] = [];
  for (const space of spaces) {
    const id = space.team_id;
    if (space.removal && space.removal.finished_at === null)
      out.push(
        `${id}: deleted space still has bytes in R2 (${space.removal.deleted_objects} deleted so far${space.removal.error ? `, last error ${space.removal.error}` : ''})`
      );
    if (!space.ledger || !space.purge) continue;
    if (BigInt(space.ledger.used_bytes) > BigInt(space.ledger.capacity_bytes))
      out.push(`${id}: over capacity`);
    if (space.purge.failed > 0) out.push(`${id}: ${space.purge.failed} purge(s) gave up`);
    if (space.purge.oldest_due_at && asOf - Date.parse(space.purge.oldest_due_at) > 15 * 60_000)
      out.push(`${id}: a purge has been due for more than 15 minutes (SC-014)`);
    const reconciliation = space.reconciliation;
    if (!reconciliation) out.push(`${id}: never reconciled`);
    else {
      if (reconciliation.missing > 0)
        out.push(`${id}: ${reconciliation.missing} committed object(s) missing from R2`);
      if (
        reconciliation.orphans_found >
        reconciliation.orphans_deleted + reconciliation.orphans_waiting
      )
        out.push(`${id}: orphan(s) past their grace not yet deleted`);
      if (asOf - Date.parse(reconciliation.started_at) > 36 * 3600_000)
        out.push(`${id}: last reconciliation is older than a day and a half`);
    }
    if (space.ledger.uncertain_reservations > 0)
      out.push(
        `${id}: ${space.ledger.uncertain_reservations} reservation(s) wait for their multipart`
      );
  }
  return out;
}

/** The same of the team of spaces; `present` as in `teamPool`. */
async function crewOf(
  id: string
): Promise<{ present: boolean; crew: Record<string, unknown> | null }> {
  if (!(await hasProjection('analytics_crew_spaces'))) return { present: false, crew: null };
  const [raw] = await query<{ crew: unknown }>(
    'select crew from public.analytics_crew_spaces where team_id = $1::uuid',
    [id]
  );
  return { present: true, crew: object(raw?.crew) };
}
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

function crewFindings(crew: Record<string, unknown> | null): string[] {
  if (!crew) return [];
  const out: string[] = [];
  const share = object(crew.share);
  const uses = object(crew.uses);
  if (crew.plan_held !== true)
    out.push(
      crew.head === true
        ? 'team of spaces: the head has no «Team» plan the spaces can live on; each is on its own'
        : 'team of spaces: the head’s plan is not in force; this space is on its own'
    );
  else if (crew.head !== true && !share)
    out.push(
      'team of spaces: the head’s plan is in force and this space is not on it yet (crew_sync)'
    );
  if (share && uses) {
    if (Number(uses.gb) > Number(share.gb))
      out.push(`team of spaces: ${uses.gb} GB used of a share of ${share.gb}; uploads are refused`);
    // Before 20270430100000 a share counted buyers and helpers apart.
    const places = Number(share.members ?? Number(share.buyers) + Number(share.helpers));
    if (Number(uses.people) > places)
      out.push(`team of spaces: ${uses.people} people on ${places} places`);
  }
  return out;
}

/** `present`: whether this database has the projection at all; without it "no pool" is not known. */
async function teamPool(
  id: string
): Promise<{ present: boolean; pool: Record<string, unknown> | null }> {
  if (!(await hasProjection('analytics_team_pools'))) return { present: false, pool: null };
  const [raw] = await query<{ pool: unknown }>(
    'select pool from public.analytics_team_pools where team_id = $1::uuid',
    [id]
  );
  const pool = raw?.pool;
  return {
    present: true,
    pool:
      typeof pool === 'object' && pool !== null && !Array.isArray(pool)
        ? (pool as Record<string, unknown>)
        : null
  };
}

/** Whoever cannot add anything now, or has started more catalogs than will fit. */
function poolFindings(pool: Record<string, unknown> | null): string[] {
  if (!pool) return [];
  if (pool.pool !== true)
    return ['team pool: not in force (paying is closed, or the plan ran out); one limit for all'];
  const shares = Array.isArray(pool.shares) ? (pool.shares as Record<string, unknown>[]) : [];
  return shares.flatMap(share => {
    const room = BigInt(bytes(share.room_bytes));
    const promised = BigInt(bytes(share.promised_bytes));
    if (room <= 0n)
      return [`team pool: buyer ${String(share.buyer_id)} has no room left in their share`];
    return promised > room
      ? [
          `team pool: buyer ${String(share.buyer_id)} has started catalogs for ${promised} bytes and has room for ${room}`
        ]
      : [];
  });
}

export async function getSpaceStorageDiagnosis(
  id: string | null,
  asOf: string = new Date().toISOString()
): Promise<SpaceStorageDiagnosis> {
  if (!(await hasProjection()))
    return {
      status: 'unsupported',
      spaces: [],
      public_links: null,
      team_pool: null,
      crew: null,
      findings: [],
      blind_spots: [
        'The space storage projection (analytics_space_storage, 057) is not in this database: nothing about R2 spaces can be said, not even zero.',
        ...BLIND_SPOTS
      ]
    };
  if (id !== null && !UUID.test(id))
    return {
      status: 'ok',
      spaces: [],
      public_links: null,
      team_pool: null,
      crew: null,
      findings: [],
      blind_spots: BLIND_SPOTS
    };
  const rows = await query<Record<string, unknown>>(
    `select * from public.analytics_space_storage
      where ($1::uuid is null or team_id = $1::uuid)
      order by space_state desc, team_id limit ${LIMIT + 1}`,
    [id]
  );
  const spaces = rows.slice(0, LIMIT).map(row);
  const links = id === null ? await publicLinks() : null;
  const shared = id === null ? null : await teamPool(id);
  const crew = id === null ? null : await crewOf(id);
  return {
    status: 'ok',
    spaces,
    public_links: links,
    team_pool: shared?.pool ?? null,
    crew: crew?.crew ?? null,
    findings: [
      ...findings(spaces, Date.parse(asOf)),
      ...poolFindings(shared?.pool ?? null),
      ...crewFindings(crew?.crew ?? null),
      ...(links && links.queued_failing > 0
        ? [
            `public links: ${links.queued_failing} file(s) failed to prepare and are tried again (${links.error_code ?? 'UNKNOWN'})`
          ]
        : [])
    ],
    blind_spots: [
      ...(rows.length > LIMIT ? [`Truncated at ${LIMIT} spaces; name one space to see it.`] : []),
      ...(shared && !shared.present
        ? [
            'The team pool projection (analytics_team_pools) is not in this database: whether shares hold anyone here is unknown.'
          ]
        : []),
      ...(crew && !crew.present
        ? [
            'The projection of teams of spaces (analytics_crew_spaces) is not in this database: whether the space lives on another’s plan is unknown.'
          ]
        : []),
      ...BLIND_SPOTS
    ]
  };
}
