import { query } from './db.js';

/**
 * Where a deleted space stands between «deleted» and «nothing left»: its week, the erasing of its
 * rows and what refuses to go (public.analytics_space_removals, 20270309110000). Its files are the
 * other half: `space-storage <team-id>` shows them by the tombstone the last step leaves. Before the
 * projection exists the answer is `unsupported`, never an empty list.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const STATES = ['waiting', 'due', 'erasing', 'erased', 'restored'] as const;
const LIMIT = 100;
const LATE_MS = 60 * 60_000;

export interface SpaceRemovalRow {
  team_id: string;
  state: (typeof STATES)[number] | 'unknown';
  removed_at: string | null;
  purge_after: string | null;
  restored_at: string | null;
  erasing_at: string | null;
  erased_at: string | null;
  erased_rows: number;
  last_refusal: string | null;
  last_error: string | null;
  attempts: number;
  retry_after: string | null;
  /** When the last step last met a row somebody else held; it looks again half a minute later. */
  held_at: string | null;
}

export interface SpaceRemovalDiagnosis {
  status: 'ok' | 'unsupported';
  spaces: SpaceRemovalRow[];
  findings: string[];
  blind_spots: string[];
}

const BLIND_SPOTS = [
  'A space deleted before 20270309100000 has no row here: it stays archived and is never erased on its own.',
  'Erased rows do not prove the files are gone from R2: read space-storage and the purge queues of catalog videos and pictures.',
  'Whether Facebook still read a table or a video during the week is not observable here.'
];

const time = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const parsed = Date.parse(value instanceof Date ? value.toISOString() : String(value));
  if (!Number.isFinite(parsed)) throw new Error('space-removals: malformed time in projection');
  return new Date(parsed).toISOString();
};
const count = (value: unknown): number => {
  const parsed = Number(value ?? 0);
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error('space-removals: malformed count in projection');
  return parsed;
};
const matching = (value: unknown, shape: RegExp): string | null =>
  value === null || value === undefined
    ? null
    : shape.test(String(value))
      ? String(value)
      : 'UNKNOWN';

function row(raw: Record<string, unknown>): SpaceRemovalRow {
  return {
    team_id: String(raw.team_id),
    state: STATES.find(state => state === raw.state) ?? 'unknown',
    removed_at: time(raw.removed_at),
    purge_after: time(raw.purge_after),
    restored_at: time(raw.restored_at),
    erasing_at: time(raw.erasing_at),
    erased_at: time(raw.erased_at),
    erased_rows: count(raw.erased_rows),
    last_refusal: matching(
      raw.last_refusal,
      /^[a-z0-9_.]+ [0-9A-Z]{5}(, [a-z0-9_.]+ [0-9A-Z]{5})*/u
    ),
    last_error: matching(raw.last_error, /^[A-Z][A-Z0-9_]{0,95}$/u),
    attempts: count(raw.attempts),
    retry_after: time(raw.retry_after),
    held_at: time(raw.held_at)
  };
}

function findings(spaces: readonly SpaceRemovalRow[], asOf: number): string[] {
  return spaces.flatMap(space => {
    if (space.state !== 'due' && space.state !== 'erasing') return [];
    if (space.last_error)
      return [
        `${space.team_id}: erasing stopped ${space.attempts} time(s), ${space.last_error}${space.last_refusal ? ` at ${space.last_refusal}` : ''}`
      ];
    return space.purge_after && asOf - Date.parse(space.purge_after) > LATE_MS
      ? [
          `${space.team_id}: its week ended over an hour ago and it is still ${space.state}${space.held_at ? `; somebody held a row of it at ${space.held_at}` : ''}`
        ]
      : [];
  });
}

export async function getSpaceRemovals(
  id: string | null,
  asOf: string = new Date().toISOString()
): Promise<SpaceRemovalDiagnosis> {
  const [projection] = await query<{ present: boolean }>(
    `select exists (select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'analytics_space_removals') as present`,
    []
  );
  if (projection?.present !== true)
    return {
      status: 'unsupported',
      spaces: [],
      findings: [],
      blind_spots: [
        'The projection analytics_space_removals is not in this database: nothing about deleted spaces can be said, not even that there are none.',
        ...BLIND_SPOTS
      ]
    };
  if (id !== null && !UUID.test(id))
    return { status: 'ok', spaces: [], findings: [], blind_spots: BLIND_SPOTS };
  const rows = await query<Record<string, unknown>>(
    `select * from public.analytics_space_removals
      where ($1::uuid is null or team_id = $1::uuid)
      order by removed_at desc, team_id limit ${LIMIT + 1}`,
    [id]
  );
  const spaces = rows.slice(0, LIMIT).map(row);
  return {
    status: 'ok',
    spaces,
    findings: findings(spaces, Date.parse(asOf)),
    blind_spots: [
      ...(rows.length > LIMIT ? [`Truncated at ${LIMIT} spaces; name one space to see it.`] : []),
      ...BLIND_SPOTS
    ]
  };
}
