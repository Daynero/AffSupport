/** Civil time for daily/weekly runs; an elapsed cadence anchor for hour intervals. */
export interface CatalogUpdateSchedule {
  timeZone: string;
  /** ISO weekday: Monday = 1, Sunday = 7. */
  weekday: number;
  time: string;
}

/** The change choices copied to each catalog when it is created (039). */
export interface CatalogUpdateProfile {
  catalogId: string;
  refreshImages: boolean;
  refreshTexts: boolean;
  growProducts: boolean;
  /**
   * How many products an update adds while `growProducts` is on: 1–50, or null for the 1–5
   * draw. Absent on servers before 20261226960000.
   */
  growCount?: number | null;
  /**
   * Whether an update gives the products new IDs (the default) or keeps the ones they carry.
   * Absent on servers before 20261226970000, where every update changes them.
   */
  changeIds?: boolean;
  randomLinkVariation: boolean;
  restitch: boolean;
  /** Missing on legacy servers; defaults to one physical variant. */
  videoVariantCount?: number;
  version: number;
  updatedAt: string;
  /** Missing on legacy servers; null retains the legacy elapsed schedule. */
  schedule?: CatalogUpdateSchedule | null;
  lastErrorAt?: string | null;
  /** Absent on older servers; null means no recorded attempt/success. */
  lastResult?: CatalogUpdateResult | null;
  latestAttemptAt?: string | null;
  lastSuccessfulAt?: string | null;
  restitchStatus?: 'ready' | 'preparing' | 'blocked' | 'waiting';
  restitchBlockedCode?: string | null;
  reconciliationRequired?: boolean;
  /** 062: absent on older servers and for single-video catalogs made before 062. */
  creativeKind?: 'video' | 'image';
  /** 062: the catalog's creatives in row order; absent or one for a single video. */
  creatives?: ReadonlyArray<{ alias: string; kind: 'video' | 'image' }>;
}

export type CatalogUpdateField =
  'restitch' | 'randomLinkVariation' | 'refreshImages' | 'refreshTexts' | 'growProducts';

/**
 * 062 (FR-022): a catalog of several videos keeps only restitch and text refresh
 * (R2 is its own control); an image catalog keeps only text refresh. A single
 * video keeps everything.
 *
 * 20261231991000: in an R2 space several videos also add products, together with their
 * re-stitches — each new product takes a new video of its own creative — so only while
 * re-stitching is on.
 */
export function catalogUpdateFieldAllowed(
  profile: Pick<CatalogUpdateProfile, 'creativeKind' | 'creatives'> &
    Partial<Pick<CatalogUpdateProfile, 'restitch'>>,
  field: CatalogUpdateField,
  space: { r2?: boolean } = {}
): boolean {
  if (profile.creativeKind === 'image') return field === 'refreshTexts';
  if ((profile.creatives?.length ?? 1) > 1)
    return (
      field === 'restitch' ||
      field === 'refreshTexts' ||
      (field === 'growProducts' && space.r2 === true && profile.restitch === true)
    );
  return true;
}

/** 062: video replacement and link verification assume one video per catalog. */
export function catalogHasOneVideo(
  profile: Pick<CatalogUpdateProfile, 'creativeKind' | 'creatives'>
): boolean {
  return profile.creativeKind !== 'image' && (profile.creatives?.length ?? 1) <= 1;
}

export type CatalogUpdateProfilePatch = Partial<
  Pick<
    CatalogUpdateProfile,
    | 'refreshImages'
    | 'refreshTexts'
    | 'growProducts'
    | 'growCount'
    | 'changeIds'
    | 'randomLinkVariation'
    | 'restitch'
    | 'videoVariantCount'
  >
> & { updateInterval?: '1d' | '1w' | `${number}h` | null; schedule?: CatalogUpdateSchedule | null };

export type CatalogUpdateResult =
  'running' | 'success' | 'partial' | 'failed' | 'cancelled' | 'unknown';

export interface CatalogUpdateAttempt {
  attemptId: string;
  catalogId: string;
  trigger: 'schedule' | 'manual' | 'retry' | 'unknown';
  startedAt: string;
  endedAt: string | null;
  stage: string | null;
  stages?: Array<{
    stage: 'preparing' | 'refreshing' | 'building' | 'uploading' | 'verifying' | 'finalizing';
    at: string;
  }>;
  result: CatalogUpdateResult;
  failureCode: string | null;
  deliveryVerifiedAt: string | null;
  profileVersion?: number | null;
  sourceAttemptId?: string | null;
  profileSnapshot?: Pick<
    CatalogUpdateProfile,
    | 'refreshImages'
    | 'refreshTexts'
    | 'growProducts'
    | 'growCount'
    | 'changeIds'
    | 'randomLinkVariation'
    | 'restitch'
  > | null;
  actualChanges?: {
    productIds?: boolean;
    linksVaried?: boolean;
    imagesRefreshed?: boolean;
    textsRefreshed?: boolean;
    productsAdded?: boolean;
    videoReplaced?: boolean;
    /** Why a round kept the previous video; absent when its new one is simply not ready yet. */
    videoKeptReason?:
      | 'PUBLICATION_HELD'
      | 'COMPUTER_SILENT'
      | 'RESTITCH_UNCHANGED'
      | 'RESTITCH_INTERVAL'
      | 'RESTITCH_IN_PROGRESS'
      | 'RESTITCH_STORAGE_FULL';
    /** With `COMPUTER_SILENT`: when the computer was last seen; absent if it never was. */
    computerSeenAt?: string;
  } | null;
}
