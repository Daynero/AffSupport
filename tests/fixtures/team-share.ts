import {
  parseSpaceStorageSummary,
  SPACE_STORAGE_CATEGORIES,
  type SpaceStorageSummary
} from '../../packages/shared/src/team/space-storage';
import { parseTeamPool, type TeamPoolShare } from '../../packages/shared/src/team/team-pool';
import { KATIA, POOL_SPACE, ZHEKA } from './team-pool';

/** A buyer's share as the server tells it: the view of the pool and the scale of the storage. */
export const GB = 1_000_000_000;
export const gb = (value: number) => String(Math.round(value * GB));
const file = (n: number) => `05791360-0000-4000-8000-${String(100 + n).padStart(12, '0')}`;

export interface FakeShare {
  gb: number;
  /** GB by kind, in the order of the categories. */
  used: number[];
  reserved: number;
  wantsGb: number;
  wantsSeats: number;
  helpers: { id: string; name: string | null }[];
  seats: number;
  /** Gigabytes in the trash: kept, in none of the numbers. */
  trash?: number;
  largest: { id: string; name: string; bytes: string; category: string }[];
}

/** Zheka of the mockup: 41 of 60 GB, Katia helps, one place more. */
export const calmShare = (rest: Partial<FakeShare> = {}): FakeShare => ({
  gb: 60,
  used: [30, 8, 2, 0, 0, 1],
  reserved: 0,
  wantsGb: 0,
  wantsSeats: 0,
  helpers: [{ id: KATIA, name: 'Катя' }],
  seats: 2,
  largest: [
    { id: file(1), name: 'clip.mp4', bytes: gb(6.2), category: 'materials' },
    { id: file(2), name: 'cover.png', bytes: gb(1.4), category: 'materials' },
    { id: file(3), name: 'old.mp4', bytes: gb(0.9), category: 'trash' }
  ],
  ...rest
});

const total = (share: FakeShare) => share.used.reduce((sum, item) => sum + item, 0);
const segments = (share: FakeShare) =>
  SPACE_STORAGE_CATEGORIES.map((category, index) => ({
    category,
    bytes: gb(share.used[index]!),
    objects: share.used[index]! > 0 ? 1 : 0,
    sharedBytes: '0'
  }));

export function shareView(share: FakeShare): TeamPoolShare {
  const parsed = parseTeamPool({
    pool: true,
    scope: 'share',
    teamId: POOL_SPACE,
    buyerId: ZHEKA,
    place: 2,
    gb: share.gb,
    usedBytes: gb(total(share)),
    reservedBytes: gb(share.reserved),
    freeBytes: gb(Math.max(0, share.gb - total(share) - share.reserved)),
    segments: segments(share),
    largest: share.largest,
    seatsTaken: share.helpers.length,
    seats: share.seats,
    helpers: share.helpers,
    wantsGb: share.wantsGb,
    wantsSeats: share.wantsSeats
  });
  if (!parsed.ok || !parsed.value.pool || parsed.value.scope !== 'share')
    throw new Error('the fake share answers in a shape the screen does not read');
  return parsed.value;
}

/** The space the share is part of, as large as it is told beside the share. */
const SPACE_TOTAL = { capacityBytes: gb(200), usedBytes: gb(150), reservedBytes: '0' };

/** The storage scale: of the share, or of a whole space as large where there is no pool. */
export function shareSummary(share: FakeShare, scope?: 'share'): SpaceStorageSummary {
  const parsed = parseSpaceStorageSummary({
    capacityBytes: gb(share.gb),
    usedBytes: gb(total(share)),
    reservedBytes: gb(share.reserved),
    poolBytes: '0',
    trashBytes: gb(share.trash ?? 0),
    revision: 1,
    segments: segments(share),
    // Beside a share the server says what the whole space holds and has.
    ...(scope ? { scope, space: SPACE_TOTAL } : {})
  });
  if (!parsed.ok) throw new Error('the fake scale answers in a shape the screen does not read');
  return parsed.value;
}
