import { query } from './db.js';
import type { ResolvedPeriod } from './types.js';

/**
 * 093 W5: where accounts came from, and how many of them hold a plan now.
 *
 * Reads `public.analytics_acquisition` (one row per account: kind, label, first-sign-in day,
 * whether a live tariff exists). A source nobody told us about stays "unknown": accounts that
 * signed in before the source was recorded have no row, and they are not counted as direct.
 */
export interface AcquisitionRow {
  kind: 'code' | 'ref' | 'src' | 'direct';
  value: string;
  accounts: number;
  with_plan: number;
}
export interface AcquisitionData {
  supported: boolean;
  total_accounts: number;
  total_with_plan: number;
  by_source: AcquisitionRow[];
  blind_spots: string[];
}

const count = (value: unknown): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error('acquisition: malformed number in projection');
  return parsed;
};

export async function getAcquisition(period: ResolvedPeriod): Promise<AcquisitionData> {
  const [probe] = await query<{ present: boolean }>(
    `select exists (select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'analytics_acquisition') as present`,
    []
  );
  if (!probe?.present) {
    return {
      supported: false,
      total_accounts: 0,
      total_with_plan: 0,
      by_source: [],
      blind_spots: [
        'The projection public.analytics_acquisition is absent (migration 20270201300000) or the SELECT-only role lacks its grant; the sources are unknown, not zero.'
      ]
    };
  }
  const rows = await query<Record<string, unknown>>(
    `select kind, value, count(*)::int as accounts,
            count(*) filter (where has_live_tariff)::int as with_plan
       from public.analytics_acquisition
      where ($1::timestamptz is null or created_at >= $1::timestamptz)
        and created_at <= $2::timestamptz
      group by kind, value
      order by accounts desc, kind, value
      limit 500`,
    [period.start, period.end]
  );
  const by_source = rows.map(row => ({
    kind: row.kind as AcquisitionRow['kind'],
    value: String(row.value ?? ''),
    accounts: count(row.accounts),
    with_plan: count(row.with_plan)
  }));
  return {
    supported: true,
    total_accounts: by_source.reduce((sum, row) => sum + row.accounts, 0),
    total_with_plan: by_source.reduce((sum, row) => sum + row.with_plan, 0),
    by_source,
    blind_spots: [
      'Accounts are counted by the day the source was recorded (the first sign-in after the change). Accounts that signed in earlier have no source and are absent here, not direct.',
      '"with_plan" is a live tariff now (including its three extra days), not a payment: codes grant tariffs without one.'
    ]
  };
}

export function formatAcquisition(data: AcquisitionData): string {
  if (!data.supported) return `Acquisition: unsupported\n${data.blind_spots.join('\n')}`;
  const lines = [
    `Accounts with a recorded source: ${data.total_accounts}; with a plan now: ${data.total_with_plan}`,
    ...data.by_source.map(
      row =>
        `  ${row.kind}${row.value ? `:${row.value}` : ''}  accounts ${row.accounts}  with plan ${row.with_plan}`
    ),
    ...data.blind_spots.map(spot => `Blind spot: ${spot}`)
  ];
  return lines.join('\n');
}
