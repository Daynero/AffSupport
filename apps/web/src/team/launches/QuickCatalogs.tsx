import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { useRestitchExecutor } from './useRestitchExecutor';
import { RestitchModeControl, useDefaultRestitchMode } from './RestitchModeControl';
import { Check, Copy, ExternalLink, Pencil, RotateCcw, Split, Trash2 } from 'lucide-react';
import { TeamApiError, launchApi, teamApi } from '../../api/team';
import { requireCompletedFileOperation } from '../materials/file-operation-outcome';
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import {
  CATALOG_VARIANT_COUNT_MAX,
  QUICK_CATALOG_BATCH_PRODUCTS_MAX,
  balanceCopies,
  catalogFileName,
  catalogNameValues,
  draftCreatives,
  productCatalogName,
  renderLaunchName,
  type CatalogNameField,
  type CatalogVideoPublicationRequest,
  type LaunchCatalogConfig,
  type LaunchDraft,
  type LaunchNameBlock,
  type TeamErrorCode
} from '@video-compressor/shared';
import { ICON } from '../../components/icons';
import { isR2Space } from '../../api/space-storage';
import { quickCatalogApi, type QuickCatalogReceipt } from '../../api/quick-catalogs';
import {
  Alert,
  Badge,
  Button,
  Collapse,
  FormField,
  IconButton,
  Input,
  Modal,
  type RestitchDurationValue
} from '../../components/ui/index';
import { LaunchCatalogVideoFields } from './LaunchCatalogVideoFields';
import { variationFieldLabelKey, variationSplitHint } from '../product-catalog/variationSplitHint';
import { useCatalogFeedSpace } from '../product-catalog/CatalogFeedAddress';
import {
  SPACE_VARIANTS_UNREACHABLE,
  stopVariantRuns,
  useSpaceCatalogVariantRunner,
  type SpaceVariantSetWork
} from '../product-catalog/spaceCatalogVariants';
import { launchPublicationTimePassed } from './launchPublicationTiming';
import { launchAction } from './analytics';
import { beginCatalogUiFlow, type CatalogUiFlow } from '../catalog-updater/analytics';
import './quick-catalogs.css';
import { LaunchRestitchDurationField } from './LaunchRestitchDurationField';
import { quickCatalogCountKey, useI18n, type TranslationKey } from '../../i18n';
import { teamErrorCodeOf, teamErrorMessage, teamErrorMessageFor } from '../errors';
import { LaunchCreativePicker } from './LaunchCreativePicker';
import { spaceRouteFor } from '../SpaceSettingsLink';
import { catalogManagerRoute } from '../routes';
import { navigateTo } from '../../lib/navigation';
import { crossfadePart } from '../../lib/auto-crossfade';
import { withSeedCreatives, type LaunchSeed } from './launchSeed';
import { creativesPatch } from './launchCreatives';
import { QuickCatalogTimer } from './QuickCatalogTimer';
import { useGenerateShortcut } from './useGenerateShortcut';
import { askCancellation, cancellationAsked, settleCancellations } from './quickCatalogCancel';
import { useOptionalTeam } from '../TeamContext';
import { useOptionalToasts } from '../../components/toast';
import { DeleteItemsDialog } from '../DeleteItemsDialog';
import { keptInTrash, keptMessage, type DeletionTold } from '../deletionEffect';
import { trackMaterialAction } from '../materials/materialActionAnalytics';
import {
  mergeComputerPresence,
  parseComputerPresence,
  stoppedForSilence,
  useComputerWait
} from './computerWait';
import { CatalogFixButton } from '../catalogFixActions';
import { RefusalAlert } from '../pool/RefusalAlert';
import {
  readQuickCatalogSettings,
  rememberQuickCatalogSettings,
  type QuickCatalogSettings
} from './quickCatalogMemory';
import { useDurationPreference } from '../product-catalog/useDurationPreference';
import { useRememberedCatalog } from '../product-catalog/useRememberedCatalog';
import {
  catalogPreferenceKey,
  readPersonalCatalogTemplate
} from '../product-catalog/catalogPreferences';
import { clampedCountText, SOURCE_LINK_MAX, validateWebLink } from '../product-catalog/limits';
import { localDay } from '../../updates/update-reminder';
import {
  batchSettled,
  changeQuickCatalogDraft,
  DRAFT_CHANGED,
  endSentTable,
  keepWindow,
  madeBefore,
  markOf,
  marksOf,
  noteSentTable,
  quickCatalogDraftKey,
  readQuickCatalogDraft,
  releaseSentTable,
  retryableRows,
  rowRetryable,
  sendTable,
  sendTableBriefly,
  sentTable,
  shortenSentTable,
  takenRows,
  unmadeRows,
  type QuickCatalogDraft,
  type QuickCatalogDraftRow
} from './quickCatalogDraft';
import { useProductCountMax } from '../product-catalog/useProductCountMax';
import {
  CatalogUpdateChoice,
  isUnknownUpdateKey,
  useCatalogUpdateChoice
} from '../product-catalog/CatalogUpdateChoice';
import { withoutUpdateProfile } from '../product-catalog/catalogUpdateRules';

type Row = { id: string; sourceLink: string; config: LaunchDraft; taskId?: string };

const blank = (productCount: number): Row => ({
  id: crypto.randomUUID(),
  sourceLink: '',
  config: {
    method: 'catalog',
    catalog: {
      productCount,
      restitchEnabled: false,
      finalDurationMode: 'random-30-40',
      customFinalDurationSeconds: null
    }
  }
});

/**
 * Every row of several creatives becomes one row per creative, its link kept (owner,
 * 2026-12-05): two links of two videos each are four catalogs, two per link, one video in each.
 * A row of one creative stays as it is, in its place.
 */
export function splitRowsByCreative(rows: readonly Row[]): Row[] {
  return rows.flatMap(row => {
    const creatives = draftCreatives(row.config);
    if (creatives.length < 2) return [row];
    return creatives.map(creative => ({
      ...row,
      id: crypto.randomUUID(),
      config: {
        ...row.config,
        ...creativesPatch(
          row.config,
          [{ ...creative, pinned: null }],
          row.config.creativeKind ?? null
        )
      }
    }));
  });
}

const ROWS_MAX = 100;
/**
 * How often an open batch is read. Behind another tab it is read less, not never: its answer
 * also tells this page which variations to make.
 */
const POLL_MS = 1_500;
const HIDDEN_POLL_MS = 10_000;
/** Typing settles this long before the draft is written. */
const DRAFT_SETTLE_MS = 250;
/** The pauses before a batch that did not get through is sent again. */
const RESEND_MS = [2_000, 5_000, 10_000, 30_000];
/** A table sent this lately may still be on its way from a window that is open. */
const SENT_FRESH_MS = 2 * 60_000;
/** Earlier batches are asked after in this many lines, each waiting so long for one answer. */
const SETTLE_LINES = 4;
const SETTLE_ONE_MS = 10_000;

/** `offer.com/?sub=1`: an address typed without its scheme. */
const BARE_LINK = /^[\p{L}\d-]+(?:\.[\p{L}\d-]+)*\.\p{L}{2,}(?::\d+)?(?:[/?#]\S*)?$/u;

/**
 * The links of a pasted column: every web address in it, in order. A column of nothing but
 * addresses may leave out the scheme, as the field and the server let it; beside other words
 * only a full address is surely a link.
 */
export function pastedLinks(text: string): string[] {
  const parts = text.split(/\s+/u).filter(Boolean);
  const full = (part: string) => /^https?:\/\/\S+$/iu.test(part);
  if (parts.every(part => full(part) || BARE_LINK.test(part)))
    return parts.map(part => (full(part) ? part : `https://${part}`));
  return parts.filter(full);
}

/**
 * One video, many catalogs: a pasted column of links fills this row and those under it that
 * have no link yet, then adds rows holding this row's creatives. A row that already has a
 * link is never written over, and one with creatives of its own keeps them.
 */
export function spreadLinks(
  rows: readonly Row[],
  rowId: string,
  links: readonly string[],
  max = ROWS_MAX
): Row[] {
  const at = rows.findIndex(row => row.id === rowId);
  if (at < 0 || !links.length) return [...rows];
  const source = rows[at]!;
  const next = [...rows];
  next[at] = { ...source, sourceLink: links[0]! };
  let taken = 1;
  let end = at + 1;
  for (; end < next.length && taken < links.length; end++) {
    const row = next[end]!;
    if (row.sourceLink.trim()) break;
    next[end] = {
      ...row,
      config: draftCreatives(row.config).length ? row.config : source.config,
      sourceLink: links[taken++]!
    };
  }
  const added = links
    .slice(taken, taken + Math.max(0, max - next.length))
    .map(sourceLink => ({ ...source, id: crypto.randomUUID(), sourceLink }));
  next.splice(end, 0, ...added);
  return next;
}

/** A row as the draft keeps it, and back (quickCatalogDraft.ts). */
const keepRow = (row: Row, publication: CatalogVideoPublicationRequest): QuickCatalogDraftRow => ({
  id: row.id,
  sourceLink: row.sourceLink,
  kind: row.config.creativeKind ?? null,
  creatives: draftCreatives(row.config),
  ...(publication.mode === 'scheduled' ? { schedule: publication } : {}),
  ...(row.taskId ? { taskId: row.taskId } : {})
});
const keptRow = (kept: QuickCatalogDraftRow, productCount: number): Row => {
  const row = blank(productCount);
  return {
    ...row,
    id: kept.id,
    sourceLink: kept.sourceLink,
    config: kept.creatives.length
      ? { ...row.config, ...creativesPatch(row.config, kept.creatives, kept.kind) }
      : row.config,
    ...(kept.taskId ? { taskId: kept.taskId } : {})
  };
};

const idsOf = (...tables: (readonly { id: string }[])[]) =>
  new Set(tables.flatMap(table => table.map(row => row.id)));
const scheduleOf = (rows: readonly QuickCatalogDraftRow[]) =>
  rows.find(row => row.schedule)?.schedule;

/** The tasks these rows were started from. */
const tasksOf = (rows: readonly { taskId?: string }[]) => [
  ...new Set(rows.flatMap(row => row.taskId ?? []))
];

const filled = (row: Row) => Boolean(row.sourceLink.trim() || draftCreatives(row.config).length);
/** What keeps a started row from generating; a fully empty row is simply skipped. */
const problemsOf = (row: Row) =>
  filled(row)
    ? {
        link: !validateWebLink(row.sourceLink, SOURCE_LINK_MAX).ok,
        creative: draftCreatives(row.config).length === 0
      }
    : { link: false, creative: false };

/**
 * The name the server will give this row's catalog: the same renderer and values as
 * drive-ops/quick-catalogs.ts, the space's catalog template (or the standing default when the
 * space has none), the first creative and `+N` for the rest. Offer and buyer are not known
 * here, so a template that uses them shows those parts only once the catalog exists.
 * The variant reads `N`: it is the video's next number across the whole space, taken when the
 * catalog is made, so rows of one batch and other launches share it (beta 2026-12-02: a row
 * and its duplicate both previewed `_v1_` and got v2 and v1). The result row shows the real one.
 */
const VARIANT_PROBE = 987_654_321;
const unknownVariant = (name: string) => name.split(String(VARIANT_PROBE)).join('N');

export function quickCatalogName(
  row: Row,
  ordinal: number,
  template: readonly LaunchNameBlock<CatalogNameField>[] | null,
  date: string
): string | null {
  const creatives = draftCreatives(row.config);
  const first = creatives[0]?.alias.trim();
  if (!first) return null;
  if (!template)
    return unknownVariant(productCatalogName(first, VARIANT_PROBE, creatives.length - 1));
  const { name } = renderLaunchName(
    template,
    catalogNameValues({
      fileName: first,
      creativeCount: creatives.length,
      variant: VARIANT_PROBE,
      ordinal,
      date
    }),
    512
  );
  return name ? unknownVariant(catalogFileName(name)) : null;
}

type ReceiptRow = QuickCatalogReceipt['rows'][number];

/** The row's variations: as reported, or counted from its sets before the first report. */
function rowVideos(row: Pick<ReceiptRow, 'videoProgress' | 'videoSets'>) {
  const sets = row.videoSets ?? [];
  return (
    row.videoProgress ??
    (sets.length
      ? {
          done: sets.reduce(
            (sum, set) => sum + Math.min(set.registeredCount, set.requestedCount),
            0
          ),
          total: sets.reduce((sum, set) => sum + set.requestedCount, 0)
        }
      : null)
  );
}

const PICTURES_NOT_READY = /^(?:GLOBAL_IMAGE_|IMAGE_PROVIDER_|IMAGE_PUBLIC_VERIFICATION_)/u;
/** Two passes and their pauses: what one repeat mends is not worth a word. */
const TROUBLE_SAID_AFTER_MS = 45_000;

/** Why a catalog is not made, said to a person; null leaves the code's general sentence. */
const quickRowReason = (code: string | null): TranslationKey | null =>
  code && PICTURES_NOT_READY.test(code) ? 'quickCatalogPicturesNotReady' : null;

/**
 * Why a row that is still being made stands. The server puts it back in line by itself (up to 24
 * passes, about an hour) and keeps the code of the last refusal: without it the row said
 * «Створюється» all that time (beta 1.8.9). Videos still being made speak for themselves.
 */
export function quickRowTrouble(
  row: Pick<ReceiptRow, 'videoProgress' | 'videoSets' | 'errorCode'>,
  state: string,
  sentAt: string | undefined,
  now: number
): TranslationKey | null {
  if ((state !== 'pending' && state !== 'running') || !row.errorCode) return null;
  const video = rowVideos(row);
  if (video && video.done < video.total) return null;
  if (sentAt && now - Date.parse(sentAt) < TROUBLE_SAID_AFTER_MS) return null;
  return quickRowReason(row.errorCode) ?? 'quickCatalogServerNotReady';
}

/** What a working row says: the computer it waits for, else the server's own stage. */
export function quickRowStatus(
  row: Pick<ReceiptRow, 'videoProgress' | 'videoSets' | 'stage'>,
  state: string,
  waitsComputer: boolean,
  movedOn: boolean
): { key: TranslationKey; count?: { done: number; total: number } } {
  const reported = row.videoProgress;
  if (waitsComputer)
    return reported ? { key: 'computerWaitRow', count: reported } : { key: 'computerWaitTitle' };
  const video = row.stage === 'restitching' ? rowVideos(row) : reported;
  const unfinished = video && video.done < video.total ? video : null;
  if (row.stage === 'copying')
    return unfinished
      ? { key: 'quickCatalogCopyingOf', count: unfinished }
      : { key: 'quickCatalogCopying' };
  if (unfinished) return { key: 'quickCatalogRestitching', count: unfinished };
  // All variations ready: what is left is the catalog itself.
  if (row.stage === 'registering') return { key: 'quickCatalogRegistering' };
  return { key: state === 'pending' && !movedOn ? 'quickCatalogQueued' : 'quickCatalogPending' };
}

/**
 * How far a row of a sent batch has come, for the green fill behind it — the catalog manager's
 * re-stitch fill (CatalogProgressRow), so the two read the same (owner, 2026-12-05). Stage-based:
 * queued is a sliver, the re-stitch fills by variations made, building the table is most of the
 * way. Never a timer that pretends the server moved. Null once the row is settled.
 */
export function quickRowProgress(
  row: Pick<ReceiptRow, 'state' | 'videoProgress' | 'videoSets'>,
  state: string = row.state
): { value: number; motion: 'live' | 'waiting' } | null {
  if (state !== 'pending' && state !== 'running') return null;
  // A row that re-stitches is measured by its videos from the start: before its first pass
  // reported them it read «running» at 0.6 — half a bar for minutes — and then fell to a sliver
  // once «0 of 1» came (owner, 2026-12-05). The receipt names its sets from admission.
  const video = rowVideos(row);
  if (video && video.done < video.total)
    return { value: 0.08 + 0.72 * (video.done / video.total), motion: 'live' };
  if (state === 'pending') return { value: 0.04, motion: 'waiting' };
  return { value: video ? 0.88 : 0.6, motion: 'live' };
}

/** The sets a sent batch still has to make, for this computer's Soty. */
export function quickCatalogVariantSets(
  rows: readonly Pick<ReceiptRow, 'ordinal' | 'state' | 'videoSets'>[],
  stateOf: (row: Pick<ReceiptRow, 'ordinal' | 'state'>) => string = row => row.state
): SpaceVariantSetWork[] {
  return rows.flatMap(row =>
    ['pending', 'running'].includes(stateOf(row))
      ? (row.videoSets ?? [])
          .filter(set => set.registeredCount < set.requestedCount)
          .map(set => ({ setId: set.setId, count: set.requestedCount }))
      : []
  );
}

/** Stops with nothing to say: Soty not reachable here, or sets this person may not hand over. */
const QUIET_VARIANT_STOPS = new Set([SPACE_VARIANTS_UNREACHABLE, 'NOT_FOUND', 'PERMISSION_DENIED']);

const REACHED_KEY = 'soty.quick-catalog-reached';

function readReached(): Map<string, number> {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(REACHED_KEY) ?? '[]');
    if (!Array.isArray(raw)) return new Map();
    return new Map(
      raw.filter(
        (entry): entry is [string, number] =>
          Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number'
      )
    );
  } catch {
    return new Map();
  }
}

function keepReached(reached: Map<string, number>) {
  try {
    // The latest 400 rows are plenty: a batch holds 100 at most.
    sessionStorage.setItem(REACHED_KEY, JSON.stringify([...reached].slice(-400)));
  } catch {
    // Not kept: the fill starts from what the server says next time.
  }
}

/**
 * A refusal the server will repeat word for word: retrying it only burns requests.
 * `INVALID_RESPONSE` is left out on purpose — the request may have landed and only its
 * answer was unreadable, so the attempt key is still the way to find it again.
 */
function isFinalRefusal(cause: unknown): boolean {
  return cause instanceof TeamApiError && !cause.retryable && cause.code !== 'INVALID_RESPONSE';
}

export function QuickCatalogs({
  onNameTemplate,
  teamId,
  actorId,
  defaults,
  canRename,
  templateRevision = 0,
  openAttempt,
  seed,
  onClose
}: {
  /** A batch opened from the list (US1.9), instead of the one this browser remembers. */
  openAttempt?: string;
  /** Explorer's selection: a new batch, its first row holding these files as creatives. */
  seed?: LaunchSeed;
  onNameTemplate?: () => void;
  /** Bumped when the name template was just changed, so the row names are read again. */
  templateRevision?: number;
  teamId: string;
  actorId: string;
  defaults: LaunchDraft['catalog'];
  canRename: boolean;
  /** `unsent`: closed before anything was sent, so the form leaves nothing behind. */
  onClose: (result: { unsent: boolean }) => void;
}) {
  const { t, language } = useI18n();
  /** A Drive space's catalogs hold 400, an R2 space's 2 500; the field never goes past it. */
  const countMax = useProductCountMax(teamId);
  const [remembered] = useState(() => readQuickCatalogSettings(teamId, actorId, defaults));
  /** The batch settings the person set themselves; only these are remembered. */
  const chosen = useRef<QuickCatalogSettings>({ ...remembered });
  /**
   * A setting is kept the moment it changes, as the duration always was: kept only on
   * «Згенерувати», a count changed and then canceled was lost while the duration stayed
   * (1.8.2 QA). «Скасувати» only closes the window.
   */
  const choose = (change: QuickCatalogSettings) => {
    Object.assign(chosen.current, change);
    rememberQuickCatalogSettings(teamId, actorId, defaults, chosen.current);
  };
  const defaultCount = Math.min(
    remembered.productCount ?? defaults?.productCount ?? 100,
    countMax.max
  );
  /** «Скільки товарів», one for every row of the batch (owner, 2026-12-05). */
  const [countText, setCountText] = useState(String(defaultCount));
  const countValid =
    /^\d{1,6}$/u.test(countText) && Number(countText) >= 1 && Number(countText) <= countMax.max;
  const productCount = countValid ? Number(countText) : defaultCount;
  /** As many different videos as products, and never more than a catalog shows. */
  const variationLimit = Math.min(productCount, CATALOG_VARIANT_COUNT_MAX);
  const countInput = useRef<HTMLInputElement | null>(null);
  const storageKey = `soty.quick-catalogs.${teamId}.${actorId}`;
  /** Whether this row's videos are re-stitched: pictures never are. */
  const restitchApplies = (row: Row) => (row.config.creativeKind ?? 'video') === 'video';
  /**
   * What the form opens with. The table left unsent last time comes back; when the window opens
   * for something else — files brought from Explorer, a batch from the list — it waits beside
   * the form instead, one press away.
   */
  const [opened] = useState(() => {
    const draft = readQuickCatalogDraft(teamId, actorId);
    const attempt = openAttempt ?? (seed ? null : localStorage.getItem(storageKey));
    const underWay = sentTable(draft, attempt);
    const stored = { sent: draft.sent, known: idsOf(draft.rows, draft.parked) };
    // Kept by its marks alone (no room), a table has no rows to show.
    if (underWay?.rows.length)
      return {
        ...stored,
        rows: underWay.rows.map(row => keptRow(row, productCount)),
        parked: [...draft.rows, ...draft.parked],
        schedule: scheduleOf(underWay.rows),
        rowsSentAs: attempt
      };
    if (seed) {
      const first = blank(productCount);
      return {
        ...stored,
        rows: [
          {
            ...first,
            config: withSeedCreatives(first.config, seed.materials, seed.kind),
            ...(seed.taskId ? { taskId: seed.taskId } : {})
          }
        ],
        parked: [...draft.rows, ...draft.parked],
        schedule: undefined,
        rowsSentAs: null
      };
    }
    return {
      ...stored,
      schedule: scheduleOf(draft.rows),
      rows: draft.rows.length
        ? draft.rows.slice(0, ROWS_MAX).map(row => keptRow(row, productCount))
        : [blank(productCount)],
      // What was cleared stays beside the form: opened again, it is not filled with it anew.
      parked: [...draft.rows.slice(ROWS_MAX), ...draft.parked],
      rowsSentAs: null
    };
  });
  const [rows, setRows] = useState<Row[]>(opened.rows);
  /** The rows as they are now, for an answer that comes long after the press. */
  const latestRows = useRef(rows);
  latestRows.current = rows;
  /** Rows waiting beside the form; «Add» brings them in, as many as fit. */
  const [parked, setParked] = useState<readonly QuickCatalogDraftRow[]>(opened.parked);
  /**
   * The batch the form's rows went out with. While it is on screen they are its rows and no
   * draft; canceling it makes them the table again, «New batch» leaves them behind.
   */
  const [rowsSentAs, setRowsSentAs] = useState<string | null>(opened.rowsSentAs);
  /**
   * The deferred link, one for the batch. A new form starts immediate: a remembered schedule is
   * a moment that has usually passed. Rows filled for a moment come back with it — published at
   * once they could not be taken back; one already past keeps «Create» shut until it is chosen.
   */
  const [publication, setPublication] = useState<CatalogVideoPublicationRequest>(
    opened.schedule ?? { mode: 'immediate' }
  );
  /**
   * 062 US3.3: at least one variation per video. A row of several videos gets that many
   * anyway, and the field showed 1 over it (beta 2026-12-02); it now shows what will be made.
   */
  const minVariations = Math.max(
    1,
    ...rows.filter(restitchApplies).map(row => draftCreatives(row.config).length)
  );
  const [restitch, setRestitch] = useState(
    remembered.restitch ?? defaults?.restitchEnabled ?? false
  );
  // 086: what follows the video. The person's pick wins, then the profile's, then the space's own
  // end kind; a Drive space has no video pool and always takes the picture.
  const spaceTail = useDefaultRestitchMode(teamId);
  const [tailChoice, setTailChoice] = useState<'image' | 'video' | null>(remembered.tail ?? null);
  const tail: 'image' | 'video' | null = !isR2Space(teamId)
    ? 'image'
    : (tailChoice ?? defaults?.restitchTail ?? spaceTail);
  // 077: who would re-stitch, known before Start instead of from the rows after it.
  const agentLock = useAgentLock();
  const executor = useRestitchExecutor(teamId, restitch);
  const [variationCount, setVariationCount] = useState(
    remembered.variationCount ?? defaults?.videoVariationCount ?? 1
  );
  /** What is being typed in the field; null when it is not being edited (it shows the count). */
  const [variationText, setVariationText] = useState<string | null>(null);
  /**
   * 1.8.2: over several videos the count is each catalog's total, handed to its videos in turn
   * («3» over 3 videos read as 3 each, prod 2026-12-08). The rows' sizes decide the split: one
   * size is said as numbers, rows of different sizes are said in general.
   */
  const variationHintId = useId();
  const publicationRef = useRef<HTMLDivElement>(null);
  const variationLabelKey =
    minVariations > 1 ? variationFieldLabelKey(minVariations) : 'quickCatalogVariations';
  const variationHint = (() => {
    if (minVariations <= 1) return null;
    const sizes = new Set(
      rows
        .filter(restitchApplies)
        .map(row => draftCreatives(row.config).length)
        .filter(size => size > 1)
    );
    if (sizes.size !== 1) return t('launchVariationsSplitRows');
    const row = rows.find(
      candidate =>
        restitchApplies(candidate) && draftCreatives(candidate.config).length === minVariations
    )!;
    const copies = balanceCopies(
      draftCreatives(row.config),
      Math.max(productCount, minVariations)
    ).map(creative => creative.copies);
    return variationSplitHint(t, copies, Math.max(variationCount, minVariations), variationLimit);
  })();
  // A selection brought from Explorer is a new batch: the remembered one stays in the list.
  const [attempt, setAttemptState] = useState<string | null>(
    () => openAttempt ?? (seed ? null : localStorage.getItem(storageKey))
  );
  /** Rows canceled here and not yet canceled in a read: shown canceled at once (US2.6). */
  const [canceledRows, setCanceledRows] = useState<ReadonlySet<number>>(new Set());
  // The names the form showed when the batch was sent, by ordinal, so a row being made is named
  // at once rather than only when ready (beta, 2026-12-05: eight bare «Каталог N» lines).
  const [sentNames, setSentNames] = useState<{ key: string; names: (string | null)[] } | null>(
    null
  );
  const currentAttempt = useRef(attempt);
  const setAttempt = (key: string | null) => {
    currentAttempt.current = key;
    setAttemptState(key);
  };
  /*
   * The draft follows the form (quickCatalogDraft.ts). A form that only holds the files it was
   * opened with is no work to keep: closing it leaves nothing behind.
   */
  const untouched =
    Boolean(seed) &&
    rows.length === 1 &&
    rows[0]!.config === opened.rows[0]!.config &&
    !rows[0]!.sourceLink.trim();
  const keep = (row: Row) => keepRow(row, publication);
  const draft: Pick<QuickCatalogDraft, 'rows' | 'parked'> = {
    rows: untouched || (rowsSentAs && rowsSentAs === attempt) ? [] : rows.filter(filled).map(keep),
    parked: [...parked]
  };
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const draftDue = useRef<number | null>(null);
  /** The rows this window has seen in the draft; any other there belongs to another tab. */
  const known = useRef<ReadonlySet<string>>(opened.known);
  const changeDraft = (change: (stored: QuickCatalogDraft) => QuickCatalogDraft) =>
    changeQuickCatalogDraft(teamId, actorId, change);
  /** The browser has no room for the draft: closing the window would lose the table. */
  const [unkept, setUnkept] = useState(false);
  /** The batch whose table found no room: only this window can give its rows back. */
  const [brief, setBrief] = useState<string | null>(null);
  const keepDraft = () => {
    if (draftDue.current === null) return;
    clearTimeout(draftDue.current);
    draftDue.current = null;
    const own = latestDraft.current;
    const written = changeDraft(stored => keepWindow(stored, own, known.current));
    if (written) known.current = idsOf(own.rows, own.parked);
    setUnkept(!written);
  };
  /** Rows of this form went out from another tab, and are here no more. */
  const [sentElsewhere, setSentElsewhere] = useState(false);
  /**
   * The draft changed under the window. Rows another tab has sent leave the form — left there,
   * the same catalogs were made twice; rows set aside meanwhile wait here too.
   */
  const syncDraft = (madeHere = false): boolean => {
    const stored = readQuickCatalogDraft(teamId, actorId);
    const taken = takenRows(stored);
    const own = latestDraft.current;
    const lost = idsOf(own.rows.filter(taken));
    const mine = idsOf(own.rows, own.parked);
    const there = idsOf(stored.rows, stored.parked);
    // Let go in another tab. What this one has not written yet is not there for its own reason.
    const settled = draftDue.current === null;
    const stays = (row: QuickCatalogDraftRow) =>
      !taken(row) && !(settled && known.current.has(row.id) && !there.has(row.id));
    const arrived = stored.parked.filter(row => !mine.has(row.id) && !known.current.has(row.id));
    if (lost.size) {
      // The person may be typing in a row that leaves: the caret goes to one that stays.
      const ids = own.rows.map(row => row.id);
      const typing = ids.findIndex(
        id =>
          lost.has(id) && inputs.current.get(id)?.closest('li')?.contains(document.activeElement)
      );
      if (typing >= 0) {
        // The next one down, else the last one above: at the first row, the list leapt to the top.
        const stay = (id: string) => !lost.has(id);
        const next = ids.slice(typing).find(stay) ?? ids.slice(0, typing).reverse().find(stay);
        requestAnimationFrame(() =>
          (inputs.current.get(next ?? '') ?? inputs.current.values().next().value)?.focus()
        );
      }
      setRows(current => {
        const left = current.filter(row => !lost.has(row.id));
        return left.length ? left : [blank(productCount)];
      });
      if (madeHere) tellMade(lost.size);
      else setSentElsewhere(true);
    }
    if (arrived.length || !own.parked.every(stays)) {
      known.current = new Set([...known.current, ...idsOf(arrived)]);
      setParked(current => [
        ...arrived,
        ...current.filter(row => stays(row) && !arrived.some(added => added.id === row.id))
      ]);
    }
    return lost.size > 0;
  };
  /** Rows a canceled batch had made before the cancel reached it: not to be made once more. */
  function tellMade(count: number) {
    toasts?.push({ tone: 'info', text: t('quickCatalogAlreadyMade', { count }) });
  }
  const latestSync = useRef(syncDraft);
  latestSync.current = syncDraft;
  useEffect(() => {
    const changed = (event: Event) => {
      const key = event instanceof StorageEvent ? event.key : null;
      if (key === null || key === quickCatalogDraftKey(teamId, actorId))
        latestSync.current(!(event instanceof StorageEvent));
    };
    window.addEventListener('storage', changed);
    window.addEventListener(DRAFT_CHANGED, changed);
    return () => {
      window.removeEventListener('storage', changed);
      window.removeEventListener(DRAFT_CHANGED, changed);
    };
  }, [teamId, actorId]);
  const draftOpened = useRef(false);
  useEffect(() => {
    // Opening the window changes nothing: a second tab does not write over the first one's.
    if (!draftOpened.current) {
      draftOpened.current = true;
      return;
    }
    if (draftDue.current !== null) clearTimeout(draftDue.current);
    draftDue.current = window.setTimeout(keepDraft, DRAFT_SETTLE_MS);
  }, [rows, parked, publication, rowsSentAs, attempt]);
  useEffect(() => {
    // The last keystroke before Esc, «Back» or a reload is inside the pause above.
    window.addEventListener('pagehide', keepDraft);
    return () => {
      window.removeEventListener('pagehide', keepDraft);
      keepDraft();
    };
  }, []);
  useEffect(() => {
    // Tables that went out from an earlier window: the server knows what became of them. What
    // it has not made waits beside the form; what it never got it is told to refuse first, or a
    // request still on its way would make the same catalogs once more.
    const timers = new Set<number>();
    const settle = async (key: string) => {
      const table = sentTable(readQuickCatalogDraft(teamId, actorId), key);
      if (!table || currentAttempt.current === key || cancellationAsked(teamId, actorId, key))
        return;
      const fresh = table.accepted ? 0 : table.at + SENT_FRESH_MS - Date.now();
      if (fresh > 0) {
        const timer = window.setTimeout(() => {
          timers.delete(timer);
          void settle(key);
        }, fresh);
        timers.add(timer);
        return;
      }
      // No answer, or no access: asked again at the next opening.
      const found = await quickCatalogApi.read(teamId, key).catch(() => undefined);
      if (found === undefined || currentAttempt.current === key) return;
      // It got there though its window never heard: its task has not been told either.
      if (found && !table.accepted) linkTasks(key, tasksOf(table.rows));
      if (found === null) askCancellation(teamId, actorId, key);
      else {
        if (batchSettled(found)) releaseSentTable(teamId, actorId, key, found);
        changeDraft(stored => noteSentTable(stored, key, { accepted: true }));
      }
    };
    // A few at a time: there may be many of them, and one with no answer does not hold the rest.
    let closed = false;
    const waiting = opened.sent.map(table => table.key);
    const settleNext = async (): Promise<void> => {
      const key = waiting.shift();
      if (closed || key === undefined) return;
      await Promise.race([
        settle(key),
        new Promise(resolve => window.setTimeout(resolve, SETTLE_ONE_MS))
      ]);
      return settleNext();
    };
    for (let line = 0; line < SETTLE_LINES; line++) void settleNext();
    return () => {
      closed = true;
      for (const timer of timers) clearTimeout(timer);
    };
  }, []);
  const [rename, setRename] = useState<{ id: string; name: string; key: string } | null>(null);
  /**
   * The furthest each sent row's fill has come, by batch and row: it never goes back, not even
   * when the window is closed and opened again (owner, 2026-12-05).
   */
  const rowReached = useRef<Map<string, number>>(readReached());
  const [renaming, setRenaming] = useState(false);
  /** A made catalog about to be deleted, from its own row. */
  const [trashAsk, setTrashAsk] = useState<{
    ordinal: number;
    id: string;
    name: string;
    key: string;
  } | null>(null);
  const [trashing, setTrashing] = useState(false);
  const canDelete = useOptionalTeam()?.can('delete') !== false;
  const toasts = useOptionalToasts();
  const [receipt, setReceipt] = useState<QuickCatalogReceipt | null>(null);
  const [error, setError] = useState<unknown>();
  /**
   * What an action of the person's own ended with. Apart from `error`, which a good read of the
   * batch clears: read every second and a half, it took the answer to «Retry» away with it.
   */
  const [actionError, setActionError] = useState<unknown>();
  /** The server has no attempt under the remembered key: it never arrived. */
  const [missing, setMissing] = useState(false);
  /** The server would not say: no access. Whether it has the batch is not known. */
  const [barred, setBarred] = useState(false);
  /** Set by the first refused «Згенерувати»: from then on a row says what it still lacks. */
  const [checked, setChecked] = useState(false);
  /** What the user chose last wins over the space's defaults, in every launch and dialog. */
  const rememberedDuration = useDurationPreference(teamId);
  /** The «add video later» time this person used last, shared with the launch editor. */
  const rememberedCatalog = useRememberedCatalog(teamId);
  const [duration, setDuration] = useState<RestitchDurationValue>(
    () =>
      rememberedDuration.read() ??
      remembered.duration ?? {
        finalDurationMode: defaults?.finalDurationMode ?? 'random-30-40',
        customFinalDurationSeconds: defaults?.customFinalDurationSeconds ?? 2700,
        ...(defaults?.finalDurationRangeSeconds
          ? { finalDurationRangeSeconds: defaults.finalDurationRangeSeconds }
          : {})
      }
  );
  const [copiedAll, setCopiedAll] = useState<'copied' | 'failed' | null>(null);
  const [copiedRow, setCopiedRow] = useState<{
    ordinal: number;
    outcome: 'copied' | 'failed';
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const generateSlot = useGenerateShortcut<HTMLSpanElement>();
  /** `undefined` while unknown: then no row shows a name rather than a wrong one. */
  const [template, setTemplate] = useState<
    readonly LaunchNameBlock<CatalogNameField>[] | null | undefined
  >();
  useEffect(() => {
    let current = true;
    setTemplate(undefined);
    void launchApi
      .nameTemplates(teamId)
      .then(value => {
        // The member's own catalog template, when they keep one, names their catalogs (1.8.2).
        if (current)
          setTemplate(
            readPersonalCatalogTemplate(catalogPreferenceKey('name', actorId, teamId)) ??
              value?.catalog ??
              null
          );
      })
      .catch(() => {
        // Without the space's templates the own one still names the rows.
        const own = readPersonalCatalogTemplate(catalogPreferenceKey('name', actorId, teamId));
        if (current && own) setTemplate(own);
      });
    return () => {
      current = false;
    };
  }, [teamId, actorId, templateRevision]);
  // The person's own day: it goes with the batch, so the server dates the names the same way.
  const today = localDay(Date.now());
  const previewNames = rows.map((row, index) =>
    template === undefined || !filled(row)
      ? null
      : quickCatalogName(row, rows.slice(0, index + 1).filter(filled).length, template, today)
  );
  const filledRows = rows.filter(filled);
  const filledCount = filledRows.length;
  /** What the batch writes together: each catalog holds its count, or one product a creative. */
  const batchTooLarge =
    countValid &&
    filledRows.reduce(
      (sum, row) => sum + Math.max(productCount, draftCreatives(row.config).length),
      0
    ) > QUICK_CATALOG_BATCH_PRODUCTS_MAX;
  const publicationInvalid =
    publication.mode === 'scheduled' &&
    (!publication.dueAt || launchPublicationTimePassed({ videoPublication: publication }));
  /** The batch's settings in the shape the launch editor's schedule field reads and writes. */
  const shared: LaunchCatalogConfig = {
    productCount,
    restitchEnabled: restitch,
    ...(restitch && tail ? { restitchTail: tail } : {}),
    videoVariationCount: variationCount,
    catalogVideoProtocolVersion: 1,
    videoPublication: publication,
    finalDurationMode: duration.finalDurationMode,
    customFinalDurationSeconds: duration.customFinalDurationSeconds ?? null
  };
  const allImages = filledCount > 0 && filledRows.every(row => !restitchApplies(row));
  // 091 US6: what the new catalogs update, and when.
  const updateChoice = useCatalogUpdateChoice({
    teamId,
    remembered: remembered.update,
    remember: update => choose({ update }),
    restitch,
    rows: filledRows.map(row => ({
      kind: row.config.creativeKind ?? 'video',
      creatives: draftCreatives(row.config).length
    }))
  });
  const active = useRef<string | null>(null);
  // Opened → sent, or closed with nothing sent (091). A batch opened to be looked at is neither.
  const createFlow = useRef<CatalogUiFlow | null>(null);
  /** The batch sent and not answered: «Retry» sends the same key, so it is the same flow. */
  const sentFlow = useRef<{ key: string; flow: CatalogUiFlow } | null>(null);
  const windowClosed = useRef(false);
  const openedForNew = useRef(attempt === null);
  /** An empty form is on screen for the next batch. */
  const countNewForm = () => {
    createFlow.current?.cancel();
    createFlow.current = beginCatalogUiFlow('create');
  };
  /**
   * Started from a task's file: the batch is that task's result, and the task is now in progress
   * (089). A link that fails costs the task a line, never the batch. The server keeps one link
   * however often it is told.
   */
  const linked = useRef(new Set<string>());
  function linkTasks(key: string, tasks: readonly string[]) {
    if (linked.current.has(key)) return;
    linked.current.add(key);
    for (const taskId of tasks)
      void teamApi
        .linkTaskWork(teamId, taskId, { attemptKey: key })
        .catch(() => teamApi.linkTaskWork(teamId, taskId, { attemptKey: key }))
        .catch(() => undefined);
  }
  /** The server holds the batch, by the send's own answer or by a read that came first. */
  const countConfirmed = (key: string, count: number) => {
    if (!linked.current.has(key)) {
      // After a reload the batch is known only by its table on disk.
      const table = sentTable(readQuickCatalogDraft(teamId, actorId), key);
      if (frozen.current?.key === key) linkTasks(key, frozen.current.tasks);
      else if (table && !table.accepted) linkTasks(key, tasksOf(table.rows));
    }
    changeDraft(stored => noteSentTable(stored, key, { accepted: true }));
    setUndelivered(0);
    if (sentFlow.current?.key !== key) return;
    const { flow } = sentFlow.current;
    sentFlow.current = null;
    flow.stage('save_confirmed');
    flow.complete(count);
  };
  /** Nothing was admitted: the flow goes on in the form, or ends with a window already left. */
  const countRefused = (key: string, code: TeamErrorCode | 'UNKNOWN') => {
    if (sentFlow.current?.key !== key) return;
    const { flow } = sentFlow.current;
    sentFlow.current = null;
    flow.stage('conflict', code);
    if (windowClosed.current || active.current !== key) flow.cancel();
    else createFlow.current = flow;
  };
  useEffect(() => {
    windowClosed.current = false;
    if (openedForNew.current) countNewForm();
    // Once sent the flow is the send's own: sent and unanswered is unknown, not cancelled.
    return () => {
      windowClosed.current = true;
      createFlow.current?.cancel();
    };
  }, []);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  /** What dissolves when the form becomes the batch and back. */
  const body = useRef<HTMLDivElement>(null);
  const frozen = useRef<{
    key: string;
    rows: Record<string, unknown>[];
    nameDate: string;
    nameTemplate: readonly unknown[] | null;
    /** Whose work the batch is, once the server has it. */
    tasks: readonly string[];
    /** Sent at least once without an answer: the server may have it. */
    unanswered?: boolean;
  } | null>(null);
  /** How many times in a row this batch did not get through; the server may still have it. */
  const [undelivered, setUndelivered] = useState(0);
  const idle = Boolean(attempt) && !receipt && !frozen.current && !busy;
  const shutOut = idle && barred;
  const stuck = idle && missing && !barred;
  const rowState = (row: { ordinal: number; state: string }) =>
    canceledRows.has(row.ordinal) ? 'canceled' : row.state;
  /** A row of the batch on screen with no catalog, and not taken out by the person. */
  const unmade = (ordinal: number) => {
    const row = receipt?.rows.find(item => item.ordinal === ordinal);
    return !row || !['ready', 'canceled'].includes(rowState(row));
  };
  const terminal =
    receipt?.canceled ||
    Boolean(receipt?.rows.every(row => ['ready', 'failed', 'canceled'].includes(rowState(row))));
  /** Ready rows that still have a catalog: a deleted one has no name or link to copy. */
  const linkCount =
    receipt?.rows.filter(row => rowState(row) === 'ready' && row.name && row.url).length ?? 0;
  /**
   * An R2 batch's variations are handed to this computer's Soty while the batch is open, as a
   * Launch's are (T119): before, they waited for the background worker, one claim at a time with
   * half a minute between claims, while this page stood idle (owner, 2026-12-05). Background
   * work, when there is any, continues them with the page closed; the server keeps each
   * variation to one machine.
   */
  const r2Space = useCatalogFeedSpace(teamId);
  const [variantsRefused, setVariantsRefused] = useState<string | null>(null);
  const [readNudge, setReadNudge] = useState(0);
  /** This window's runner, named to `stopVariantRuns` when the person cancels here. */
  const [variantOwner] = useState(() => ({}));
  const variantSets =
    r2Space && receipt && !terminal && variantsRefused !== attempt
      ? quickCatalogVariantSets(receipt.rows, rowState)
      : [];
  const presence = mergeComputerPresence(receipt?.rows ?? []);
  const awaitsComputer = variantSets.length > 0 || presence !== null;
  const quietWait = useComputerWait({
    teamId,
    pending: awaitsComputer,
    made: awaitsComputer
      ? JSON.stringify(receipt?.rows.map(row => row.videoSets?.map(set => set.registeredCount)))
      : '',
    presence,
    setIds: variantSets.map(set => set.setId)
  });
  const sotyAway = useSpaceCatalogVariantRunner({
    owner: variantOwner,
    active: variantSets.length > 0,
    teamId,
    sets: variantSets,
    // A variation made: read the batch now rather than at the next poll.
    onMade: () => {
      setActionError(undefined);
      setReadNudge(value => value + 1);
    },
    onStopped: code => {
      if (code === 'NOT_FOUND' || code === 'PERMISSION_DENIED') setVariantsRefused(attempt);
      if (!QUIET_VARIANT_STOPS.has(code)) setActionError({ code });
    }
  });
  // This page's own passes have found no Soty on this computer for five seconds, or lost it
  // with runs in its hands for as long: known a minute or two before the server's word on the
  // computer, and whether or not background work exists. The rows say they wait instead of
  // counting «0 of 1» (owner, 2026-12-07), until a pass reaches Soty again.
  const computerWait = sotyAway ? (quietWait ?? 'waiting') : quietWait;
  /** The words the folding warning keeps while it closes. */
  const waitShown = useRef(computerWait);
  if (computerWait) waitShown.current = computerWait;

  useEffect(() => {
    if (!attempt || terminal) return;
    let disposed = false;
    let timer: number | undefined;
    let refused = false;
    const observe = async () => {
      try {
        const result = await quickCatalogApi.read(teamId, attempt);
        if (!disposed && currentAttempt.current === attempt) {
          setMissing(result === null);
          setBarred(false);
          if (refused) setError(undefined);
          refused = false;
          if (result) {
            setReceipt(result);
            setError(undefined);
            countConfirmed(attempt, result.rows.length);
          }
        }
      } catch (cause) {
        if (!disposed && currentAttempt.current === attempt) {
          setError(cause);
          // Not «the server has no such batch»: it may be making it, so its rows are not
          // offered again. The way out is a new batch.
          refused = isFinalRefusal(cause);
          if (refused) setBarred(true);
        }
      } finally {
        if (!disposed && currentAttempt.current === attempt)
          timer = window.setTimeout(
            () => void observe(),
            document.hidden || refused ? HIDDEN_POLL_MS : POLL_MS
          );
      }
    };
    void observe();
    const seen = () => {
      if (!document.hidden) setReadNudge(value => value + 1);
    };
    document.addEventListener('visibilitychange', seen);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [attempt, teamId, terminal, readNudge]);

  // A finished batch stays in the launch list; remembered, it came back over the form every
  // time «Швидкі каталоги» was opened for a new one (beta 2026-12-02). Still shown here.
  useEffect(() => {
    if (terminal && attempt && localStorage.getItem(storageKey) === attempt)
      localStorage.removeItem(storageKey);
    // Every row made or taken out: the table is nobody's work any more.
    if (
      terminal &&
      attempt &&
      receipt &&
      !receipt.canceled &&
      !receipt.rows.some(row => unmade(row.ordinal))
    )
      changeDraft(stored => endSentTable(stored, attempt, () => false));
  }, [attempt, storageKey, terminal]);

  const update = (id: string, change: (row: Row) => Row) => {
    setSentElsewhere(false);
    setRows(current => current.map(row => (row.id === id ? change(row) : row)));
  };

  async function submit() {
    // A batch already put together is only sent again; nothing it waits for is read anew.
    if (active.current || (!frozen.current && updateChoice.waiting)) return;
    if (!frozen.current) {
      // Asked of the draft itself: the other tab's word may not have come here yet.
      if (syncDraft()) return;
      setSentElsewhere(false);
      const invalid = filledRows
        .filter(row => {
          const problems = problemsOf(row);
          return problems.link || problems.creative;
        })
        .map(row => row.id);
      setChecked(true);
      if (invalid.length || !filledRows.length) {
        inputs.current.get(invalid[0] ?? rows[0]!.id)?.focus();
        return;
      }
      if (!countValid || batchTooLarge) {
        countInput.current?.focus();
        return;
      }
      // The schedule's own field says what is wrong with it; nothing is sent meanwhile. A
      // schedule switched on with no date said nothing at all, and Generate seemed dead
      // (1.8.2): `checked` now makes the field speak, and the view goes to it.
      if (publicationInvalid) {
        publicationRef.current?.scrollIntoView({ block: 'nearest' });
        return;
      }
      const requestRows = filledRows.map(row => {
        const creativeKind = row.config.creativeKind ?? 'video';
        const picked = draftCreatives(row.config);
        const link = validateWebLink(row.sourceLink, SOURCE_LINK_MAX);
        const rowCount = Math.max(productCount, picked.length);
        const creatives = balanceCopies(picked, rowCount).map(({ materialId, alias, copies }) => ({
          materialId,
          alias,
          copies
        }));
        const makeVariants = restitch && restitchApplies(row);
        return {
          sourceLink: link.ok ? link.value : row.sourceLink.trim(),
          videoMaterialId: creatives[0]!.materialId,
          creatives,
          creativeKind,
          productCount: rowCount,
          catalogImageContractVersion: 3,
          catalogVideoProtocolVersion: 1,
          restitchEnabled: makeVariants,
          // Not known yet: the server takes the person's own end.
          ...(makeVariants && tail && isR2Space(teamId) ? { restitchTail: tail } : {}),
          videoVariationCount: makeVariants ? Math.max(variationCount, creatives.length) : 1,
          videoPublication: publication,
          ...updateChoice.requestKey({
            kind: creativeKind,
            creatives: picked.length,
            restitch: makeVariants
          }),
          ...(makeVariants
            ? {
                restitchDuration: {
                  finalDurationMode: duration.finalDurationMode,
                  customFinalDurationSeconds: duration.customFinalDurationSeconds ?? 2700,
                  ...(duration.finalDurationRangeSeconds
                    ? { finalDurationRangeSeconds: duration.finalDurationRangeSeconds }
                    : {})
                }
              }
            : {})
        };
      });
      const sendingKey = crypto.randomUUID();
      // The template too: changed between two sends, it made the second one another request
      // under the same key, which the server refuses.
      frozen.current = {
        key: sendingKey,
        rows: requestRows,
        nameDate: today,
        nameTemplate: readPersonalCatalogTemplate(catalogPreferenceKey('name', actorId, teamId)),
        tasks: tasksOf(filledRows)
      };
      // On disk before the request leaves: a tab closed in between still has the table.
      setRowsSentAs(sendingKey);
      dropPendingDraft();
      const table = filledRows.map(keep);
      const goOut = (how: typeof sendTable) =>
        changeDraft(stored =>
          how(keepWindow(stored, latestDraft.current, known.current), sendingKey, table)
        );
      if (!goOut(sendTable)) {
        goOut(sendTableBriefly);
        setBrief(sendingKey);
      }
      known.current = idsOf(latestDraft.current.parked);
      setSentNames({
        key: frozen.current.key,
        names: rows.flatMap((row, index) => (filled(row) ? [previewNames[index] ?? null] : []))
      });
    }
    const { key, rows: submitted, nameDate, nameTemplate, unanswered } = frozen.current;
    active.current = key;
    setBusy(true);
    // Sent again by itself, the reason stays until there is an answer: it blinked every try.
    if (unanswered) changeDraft(stored => noteSentTable(stored, key, { at: Date.now() }));
    else {
      setError(undefined);
      setActionError(undefined);
    }
    if (sentFlow.current?.key !== key) {
      const flow = createFlow.current ?? beginCatalogUiFlow('create');
      createFlow.current = null;
      sentFlow.current = { key, flow };
      flow.sent(submitted.length, updateChoice.summary());
    }
    try {
      try {
        localStorage.setItem(storageKey, key);
      } catch {
        // No room to remember it: the batch goes out all the same and is found in the list. Taken
        // for a send with no answer, it was «sent again» for ever and never left the browser.
      }
      if (currentAttempt.current !== key) crossfadePart(body.current, { brief: true });
      setAttempt(key);
      const canceling = settleCancellations(teamId, actorId);
      if (canceling) {
        await canceling;
        // Canceled meanwhile: nothing of it goes out.
        if (active.current !== key) return;
      }
      // Before every send: that cancel may have been heard between two tries of this one.
      if (leaveOutMade(key)) {
        active.current = null;
        // Under its new key the rest goes round again; with nothing left, the form is back.
        if (frozen.current) return await submit();
        setBusy(false);
        return;
      }
      const send = (sent: readonly Record<string, unknown>[]) =>
        quickCatalogApi.submit(teamId, actorId, key, sent, nameTemplate, nameDate);
      const confirmed = await send(submitted).catch(async cause => {
        // An older server refuses the update choice as malformed: once more without it.
        const plain = isUnknownUpdateKey(cause) ? withoutUpdateProfile(submitted) : null;
        if (!plain) throw cause;
        if (frozen.current?.key === key) frozen.current = { ...frozen.current, rows: plain };
        updateChoice.markUnset();
        return send(plain);
      });
      if (currentAttempt.current === key) {
        setReceipt(current => (current?.attemptKey === key ? current : confirmed));
        setError(undefined);
      }
      countConfirmed(key, submitted.length);
    } catch (cause) {
      const refused = isFinalRefusal(cause);
      // Refused at the first send, nothing was admitted. After one that never answered the
      // batch may be there all the same, and only a read of the key can tell.
      const held =
        refused && (unanswered || teamErrorCodeOf(cause) === 'REQUEST_REUSE_CONFLICT')
          ? await quickCatalogApi.read(teamId, key).then(
              found => found ?? ('none' as const),
              reason => (isFinalRefusal(reason) ? ('barred' as const) : ('unknown' as const))
            )
          : 'none';
      if (refused && typeof held !== 'string') {
        if (currentAttempt.current === key) {
          setReceipt(held);
          setError(undefined);
        }
        countConfirmed(key, held.rows.length);
        return;
      }
      if (refused && held !== 'unknown') countRefused(key, teamErrorCodeOf(cause) ?? 'UNKNOWN');
      if (active.current === key) {
        setError(cause);
        if (refused && held === 'none') {
          // The rows go back to the form to be fixed rather than leaving a "pending" that no
          // server will ever answer; a send still on its way is refused when it lands.
          if (unanswered) askCancellation(teamId, actorId, key, marksOf(sentTableOf(key)));
          takeBack(key, () => true);
          discardAttempt();
        } else if (refused && held === 'barred') {
          frozen.current = null;
          setUndelivered(0);
          setBarred(true);
        } else {
          if (frozen.current?.key === key) frozen.current.unanswered = true;
          setUndelivered(count => count + 1);
        }
      }
    } finally {
      if (active.current === key) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  /*
   * A batch that did not get through goes again by itself, under the same key: the server makes
   * it once however often it is asked. Before, the rows read «Queued» while nothing was sent.
   */
  const resend = useRef(submit);
  resend.current = submit;
  useEffect(() => {
    if (!undelivered || busy || receipt || frozen.current?.key !== attempt) return;
    const again = () => void resend.current();
    const timer = window.setTimeout(again, RESEND_MS[Math.min(undelivered, RESEND_MS.length) - 1]);
    window.addEventListener('online', again);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', again);
    };
  }, [undelivered, busy, receipt, attempt]);

  /** The form's own write is about to be overtaken by one made now. */
  function dropPendingDraft() {
    if (draftDue.current !== null) clearTimeout(draftDue.current);
    draftDue.current = null;
  }

  const sentTableOf = (key: string | null) =>
    sentTable(readQuickCatalogDraft(teamId, actorId), key);

  /**
   * A batch canceled here may have made some of its rows by the time it heard. Sent on in this
   * one, they were made twice: they leave it, and the rest goes out under a new key — the old one
   * takes no other rows, if the server has it. False: there were none.
   */
  function leaveOutMade(key: string): boolean {
    const batch = frozen.current;
    const { ordinals, ids } = madeBefore(readQuickCatalogDraft(teamId, actorId), key);
    if (!ordinals.size || batch?.key !== key) return false;
    const newKey = crypto.randomUUID();
    const left = (_: unknown, index: number) => !ordinals.has(index + 1);
    if (batch.unanswered) askCancellation(teamId, actorId, key, marksOf(sentTableOf(key)));
    changeDraft(stored => shortenSentTable(stored, key, ordinals, newKey));
    setRows(current => {
      const stay = current.filter(row => !ids.has(row.id));
      return stay.length ? stay : [blank(productCount)];
    });
    tellMade(ordinals.size);
    const rest = batch.rows.filter(left);
    const flow = sentFlow.current?.key === key ? sentFlow.current.flow : null;
    if (!rest.length) {
      flow?.cancel();
      sentFlow.current = null;
      discardAttempt();
      if (!windowClosed.current) countNewForm();
      return true;
    }
    if (flow) sentFlow.current = { key: newKey, flow };
    frozen.current = { ...batch, key: newKey, rows: rest, unanswered: false };
    setSentNames(current =>
      current?.key === key ? { key: newKey, names: current.names.filter(left) } : current
    );
    setBrief(current => (current === key ? newKey : current));
    setRowsSentAs(newKey);
    setUndelivered(0);
    // What was read is the old key's: with it here the new one was not sent again.
    setReceipt(null);
    setMissing(false);
    return true;
  }

  /**
   * The batch's rows that `wanted` names are the table again, on screen and in the draft. False
   * when the browser would not keep them: only this window has them then.
   */
  function takeBack(key: string, wanted: (ordinal: number) => boolean): boolean {
    if (rowsSentAs !== null && rowsSentAs !== key && frozen.current?.key !== key) return true;
    const left = latestRows.current.filter(filled).filter((_, index) => wanted(index + 1));
    setRows(left.length ? left : [blank(productCount)]);
    // Written now: «Cancel» closes the window before the form could follow.
    dropPendingDraft();
    // From the window too: a table that found no room left only its marks in the draft.
    const own = { rows: left.map(keep), parked: latestDraft.current.parked };
    const written = changeDraft(stored =>
      keepWindow(endSentTable(stored, key, wanted, 'rows'), own, known.current)
    );
    if (written) known.current = idsOf(own.rows, own.parked);
    // No room for the rows: at least they are no longer «sent», or the form dropped them next.
    else changeDraft(stored => endSentTable(stored, key, wanted, 'rows'));
    setUnkept(!written);
    return written;
  }

  /**
   * Fence the attempt (R2 spaces), so a late admission makes nothing more, then forget it. False
   * when the rows it gives back are kept by nothing but this window.
   */
  function cancelAttempt(): boolean {
    const sent = sentTableOf(attempt);
    let written = true;
    // When people cancel a quick batch, and how far it was (096): a flow without a launch id.
    if (attempt) launchAction({ flowId: attempt }, 'cancel', 'success');
    // What this computer is making for the batch stops now, not after its 5–90 s run (096).
    // Only for the rows still being made: a ready catalog stays and keeps what it has.
    stopVariantRuns(
      teamId,
      (receipt?.rows ?? [])
        .filter(row => rowState(row) === 'pending' || rowState(row) === 'running')
        .flatMap(row => (row.videoSets ?? []).map(set => set.setId)),
      variantOwner
    );
    active.current = null;
    setBusy(false);
    setError(undefined);
    // What was not made is the table again; a ready catalog or a row taken out is not made twice.
    if (attempt && rowsSentAs === attempt) {
      if (receipt || missing || !sent?.accepted || sent.marks)
        written = takeBack(attempt, ordinal => unmade(ordinal) && !sent?.back?.includes(ordinal));
      // The server has the batch and this window has not read it yet: the answer to the cancel
      // says what was made, and the rest comes back beside the form.
      else setRows([blank(productCount)]);
    }
    // With no room for even its marks, the window still knows what went out.
    const own = rowsSentAs === attempt ? latestRows.current.filter(filled).map(keep) : [];
    if (attempt) askCancellation(teamId, actorId, attempt, sent ? marksOf(sent) : own.map(markOf));
    discardAttempt();
    return written;
  }

  /** A row the server stopped but can still take up: back in the queue, with what it had made. */
  async function retryRow(ordinal: number) {
    if (!attempt) return;
    const key = attempt;
    setActionError(undefined);
    try {
      const result = await quickCatalogApi.retryRow(teamId, actorId, key, ordinal);
      if (currentAttempt.current === key) setReceipt(result);
    } catch (cause) {
      if (currentAttempt.current === key) setActionError(cause);
    }
  }

  /** One row out: it shows canceled at once; the server cleans up what it made. */
  async function cancelRow(ordinal: number) {
    if (!attempt) return;
    const key = attempt;
    setActionError(undefined);
    setCanceledRows(current => new Set(current).add(ordinal));
    stopVariantRuns(
      teamId,
      (receipt?.rows[ordinal - 1]?.videoSets ?? []).map(set => set.setId),
      variantOwner
    );
    setRename(current =>
      current && receipt?.rows[ordinal - 1]?.catalogId === current.id ? null : current
    );
    try {
      const result = await quickCatalogApi.cancelRow(teamId, actorId, key, ordinal);
      launchAction({ flowId: key }, 'cancel', 'success');
      changeDraft(stored =>
        noteSentTable(stored, key, {
          out: [...(sentTable(stored, key)?.out ?? []), ordinal]
        })
      );
      if (currentAttempt.current === key) setReceipt(result);
    } catch (cause) {
      launchAction(
        { flowId: key },
        'cancel',
        'failure',
        cause instanceof TeamApiError ? cause.code : undefined
      );
      if (currentAttempt.current !== key) return;
      // NOT_FOUND: the row is gone already — nothing left to undo on screen.
      if (cause instanceof TeamApiError && cause.code === 'NOT_FOUND') return;
      setCanceledRows(current => {
        const next = new Set(current);
        next.delete(ordinal);
        return next;
      });
      setActionError(cause);
    }
  }

  /** The words the folding error keeps while it closes. */
  const problem = error ?? actionError;
  const errorShown = useRef(problem);
  if (problem !== undefined) errorShown.current = problem;
  /** The count the folding line keeps while it closes. */
  const parkedShown = useRef(parked.length);
  if (parked.length) parkedShown.current = parked.length;
  /** Rows there from the start stand still; one added later slides into its place. */
  const [openedRows] = useState(() => new Set(opened.rows.map(row => row.id)));

  const closeWindow = () => onClose({ unsent: attempt === null });
  /** Forget the attempt and return to the (still filled) form, where a refused batch is fixed. */
  function discardAttempt() {
    crossfadePart(body.current, { brief: true });
    // A batch opened from the list is not the one this browser remembers.
    if (localStorage.getItem(storageKey) === currentAttempt.current)
      localStorage.removeItem(storageKey);
    setCanceledRows(new Set());
    setActionError(undefined);
    setUndelivered(0);
    setRowsSentAs(null);
    frozen.current = null;
    setMissing(false);
    setBarred(false);
    setReceipt(null);
    setAttempt(null);
  }

  /**
   * «Новий пакет»: a clean form. The finished batch's links and videos stayed in it, to be
   * removed by hand before the next one (1.8.2 QA); the settings stay, they are remembered.
   * Rows that did not go out with this batch are a table not sent yet, and stay; what the batch
   * could not make waits beside the form.
   */
  function startNew() {
    // Kept by its marks alone, the table is only in this window: what was not made moves over.
    const left =
      terminal && receipt && brief === attempt && rowsSentAs === attempt
        ? latestRows.current
            .filter(filled)
            .filter((_, index) => unmade(index + 1) && !retryableRows(receipt)(index + 1))
            .map(keep)
        : [];
    // A send with no answer yet, and what was wrong with it, are the old batch's.
    active.current = null;
    setBusy(false);
    setError(undefined);
    if (rowsSentAs && rowsSentAs === attempt) setRows([blank(productCount)]);
    if (terminal && attempt) {
      changeDraft(stored =>
        endSentTable(
          stored,
          attempt,
          receipt?.canceled ? unmadeRows(receipt, sentTable(stored, attempt)?.out) : unmade,
          'parked',
          receipt ? retryableRows(receipt) : undefined
        )
      );
      syncDraft();
    }
    if (left.length)
      setParked(current => [
        ...left,
        ...current.filter(row => !left.some(moved => moved.id === row.id))
      ]);
    discardAttempt();
    countNewForm();
    setChecked(false);
    setVariationText(null);
  }

  /** The rows waiting beside the form come into it: after what is there, up to a full table. */
  function takeParked() {
    const room = Math.max(0, ROWS_MAX - filledCount);
    const taken = parked.slice(0, room);
    setRows([...filledRows, ...taken.map(row => keptRow(row, productCount))]);
    setParked(parked.slice(room));
    const schedule = scheduleOf(taken);
    if (schedule && publication.mode === 'immediate') setPublication(schedule);
    setChecked(false);
  }
  /** The rows beside the form let go; the toast brings them back, the window open or closed. */
  function removeParked() {
    const gone = parked;
    setParked([]);
    toasts?.push({
      tone: 'info',
      text: t('quickCatalogParkedRemoved', { count: gone.length }),
      action: {
        label: t('teamUndo'),
        run: () => {
          const without = (rows: readonly QuickCatalogDraftRow[]) => [
            ...gone,
            ...rows.filter(row => !gone.some(back => back.id === row.id))
          ];
          if (!windowClosed.current) return setParked(without);
          changeDraft(stored => ({ ...stored, parked: without(stored.parked) }));
          window.dispatchEvent(new Event(DRAFT_CHANGED));
        }
      }
    });
  }
  /** An empty table; what was in it waits beside the form until it is wanted or replaced. */
  function clearTable() {
    setParked([...filledRows.map(keep), ...parked]);
    setRows([blank(productCount)]);
    setChecked(false);
  }
  function pasteLinks(rowId: string, links: readonly string[]) {
    const next = spreadLinks(rows, rowId, links, Number.POSITIVE_INFINITY);
    setRows(next.slice(0, ROWS_MAX));
    // Past a full table nothing is dropped: the next batch starts from these.
    const over = next.slice(ROWS_MAX).filter(filled).map(keep);
    if (over.length) setParked([...over, ...parked]);
  }

  /** A row's link to the clipboard; the button says copied, or that it could not. */
  async function copyLink(ordinal: number, url: string) {
    let outcome: 'copied' | 'failed' = 'copied';
    try {
      await navigator.clipboard.writeText(url);
      mark(`link:${ordinal}`);
    } catch {
      outcome = 'failed';
    }
    setCopiedRow({ ordinal, outcome });
    window.setTimeout(
      () => setCopiedRow(current => (current?.ordinal === ordinal ? null : current)),
      1500
    );
  }

  async function copyAll() {
    const ready =
      receipt?.rows.filter(row => rowState(row) === 'ready' && row.name && row.url) ?? [];
    try {
      await navigator.clipboard.writeText(ready.map(row => `${row.name} — ${row.url}`).join('\n'));
      ready.forEach(row => mark(`link:${row.ordinal}`));
      setCopiedAll('copied');
    } catch {
      setCopiedAll('failed');
    }
    window.setTimeout(() => setCopiedAll(null), 1500);
  }

  /**
   * What was copied from this batch, kept per batch in this browser (owner, 2026-12-05): the
   * name and link go green as a launch's results do, until «Скинути позначки».
   */
  const marksKey = attempt ? `soty.quick-catalog-copied.${teamId}.${attempt}` : null;
  const [marks, setMarks] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!marksKey) return setMarks(new Set());
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(marksKey) ?? '[]');
      setMarks(new Set(Array.isArray(stored) ? stored.filter(x => typeof x === 'string') : []));
    } catch {
      setMarks(new Set());
    }
  }, [marksKey]);
  const keepMarks = (next: ReadonlySet<string>) => {
    setMarks(next);
    if (!marksKey) return;
    try {
      if (next.size) localStorage.setItem(marksKey, JSON.stringify([...next]));
      else localStorage.removeItem(marksKey);
    } catch {
      // Marks are a help on this screen, not a record: a refused write keeps them for the visit.
    }
  };
  function mark(id: string) {
    setMarks(current => {
      const next = new Set(current).add(id);
      if (marksKey)
        try {
          localStorage.setItem(marksKey, JSON.stringify([...next]));
        } catch {
          // As above.
        }
      return next;
    });
  }
  async function copyName(ordinal: number, name: string) {
    try {
      await navigator.clipboard.writeText(name);
      mark(`name:${ordinal}`);
    } catch {
      // The name stays as it was; nothing is marked that was not copied.
    }
  }

  /** The batch as the server has it now; a finished one is no longer polled. */
  async function rereadBatch(key: string) {
    const refreshed = await quickCatalogApi.read(teamId, key).catch(() => null);
    if (currentAttempt.current === key && refreshed) setReceipt(refreshed);
  }

  /**
   * A made catalog goes to the trash as any material does — never `cancelRow`, which belongs
   * to what is not made yet — so the toast can bring it back with the same link.
   */
  async function trashReady(permanent: boolean, told: DeletionTold) {
    if (!attempt || !trashAsk || trashing) return;
    const key = attempt;
    const ask = trashAsk;
    setTrashing(true);
    setActionError(undefined);
    try {
      const result = await teamApi.trashMaterial({
        teamId,
        materialId: ask.id,
        idempotencyKey: ask.key,
        ...(permanent ? { permanent: true, withCatalogs: told.withCatalogs } : {})
      });
      requireCompletedFileOperation(result);
      trackMaterialAction({ action: 'trash', surface: 'inline', count: 1, teamId });
      // Shown as deleted at once; the read below says the same.
      if (currentAttempt.current === key)
        setReceipt(current =>
          current
            ? {
                ...current,
                rows: current.rows.map(row =>
                  row.ordinal === ask.ordinal ? { ...row, name: null, url: null } : row
                )
              }
            : current
        );
      if (permanent) {
        toasts?.push(
          keptInTrash(result.deletion)
            ? { tone: 'info', text: keptMessage(t, result.deletion, told.standing) }
            : { tone: 'success', text: t('teamToastDeletedForever') }
        );
      } else {
        const restoreKey = crypto.randomUUID();
        toasts?.push({
          tone: 'success',
          text: t('teamToastDeleted'),
          action: {
            label: t('teamUndo'),
            run: () =>
              void teamApi
                .restoreMaterial({ teamId, materialId: ask.id, idempotencyKey: restoreKey })
                .then(async restored => {
                  requireCompletedFileOperation(restored);
                  toasts.push({ tone: 'success', text: t('teamToastRestored') });
                  await rereadBatch(key);
                })
                .catch(cause => toasts.push({ tone: 'error', text: teamErrorMessageFor(cause, t) }))
          }
        });
      }
      await rereadBatch(key);
    } catch (cause) {
      if (currentAttempt.current === key) setActionError(cause);
    } finally {
      setTrashing(false);
      setTrashAsk(null);
    }
  }

  async function saveName() {
    if (!attempt || !rename || !rename.name.trim() || renaming) return;
    setRenaming(true);
    setActionError(undefined);
    try {
      requireCompletedFileOperation(
        await teamApi.renameMaterial({
          teamId,
          materialId: rename.id,
          newName: rename.name.trim(),
          conflictMode: 'cancel',
          idempotencyKey: rename.key
        })
      );
      const refreshed = await quickCatalogApi.read(teamId, attempt);
      if (currentAttempt.current === attempt && refreshed) setReceipt(refreshed);
      setRename(null);
    } catch (cause) {
      if (currentAttempt.current === attempt) setActionError(cause);
    } finally {
      setRenaming(false);
    }
  }

  return (
    <Modal
      title={t('quickLaunchTitle')}
      knowledgePlace="quick-launch"
      headerAction={
        marks.size > 0 || (attempt && receipt?.createdAt) ? (
          <span className="flex items-center gap-2">
            {attempt && receipt?.attemptKey === attempt && (
              <QuickCatalogTimer createdAt={receipt.createdAt} finishedAt={receipt.finishedAt} />
            )}
            {marks.size > 0 && (
              <Button variant="ghost" size="sm" onClick={() => keepMarks(new Set())}>
                <RotateCcw {...ICON} />
                {t('launchesCopyMarksReset')}
              </Button>
            )}
          </span>
        ) : undefined
      }
      className="launch-name-modal quick-catalogs-modal"
      size="xl"
      // Not the strip above the table: Enter on its first button let the kept rows go.
      initialFocus=".quick-catalog-list input"
      onClose={closeWindow}
      // Videos brought from Explorer, a typed link, a batch being sent: a click beside the
      // window closed it and all of that was gone (owner, 2026-12-05).
      closeOnBackdrop={!busy && !(attempt === null && rows.some(filled))}
      footer={
        attempt ? (
          <>
            {linkCount > 0 && (
              <Button className="mr-auto" variant="ghost" onClick={() => void copyAll()}>
                {copiedAll === 'copied' ? <Check {...ICON} /> : <Copy {...ICON} />}
                {t(
                  copiedAll === 'copied'
                    ? 'launchesCopied'
                    : copiedAll === 'failed'
                      ? 'quickCatalogCopyAllFailed'
                      : 'quickCatalogCopyAll'
                )}
              </Button>
            )}
            {!receipt && frozen.current && (undelivered > 0 || !busy) && (
              <Button variant="ghost" disabled={busy} onClick={() => void submit()}>
                {t('retry')}
              </Button>
            )}
            {!terminal && !stuck && !shutOut && isR2Space(teamId) && (
              // Canceled, the batch is done with: the window closes instead of showing an empty
              // form (owner, 2026-12-05).
              <Button
                variant="ghost"
                onClick={() => {
                  if (cancelAttempt()) closeWindow();
                  else countNewForm();
                }}
              >
                {t('cancel')}
              </Button>
            )}
            {/* Done too: links copied, the way out is plain, not only «another batch». */}
            <Button variant="ghost" onClick={closeWindow}>
              {t('quickCatalogClose')}
            </Button>
            {/* Under way it goes on by itself, in the list: the next batch need not wait for it. */}
            {((receipt && (terminal || brief !== attempt)) || shutOut) && (
              <Button variant={terminal || shutOut ? 'primary' : 'ghost'} onClick={startNew}>
                {t('quickCatalogNew')}
              </Button>
            )}
          </>
        ) : (
          <>
            {onNameTemplate && (
              <Button className="mr-auto" variant="ghost" onClick={onNameTemplate}>
                <Pencil {...ICON} />
                {t('quickCatalogNameTemplate')}
              </Button>
            )}
            <Button variant="ghost" onClick={closeWindow}>
              {t('cancel')}
            </Button>
            <span ref={generateSlot} className="contents">
              <Button
                variant="primary"
                aria-keyshortcuts="Meta+Enter Control+Enter"
                disabled={busy || updateChoice.waiting}
                locked={restitch && executor === 'none'}
                onClick={() =>
                  restitch && executor === 'none'
                    ? agentLock.explain({ subject: t('quickCatalogRestitch') })
                    : void submit()
                }
              >
                {filledCount > 0
                  ? t(quickCatalogCountKey(language, filledCount), { count: filledCount })
                  : t('quickCatalogGenerate')}
              </Button>
            </span>
          </>
        )
      }
    >
      <div ref={body} className="flex flex-col gap-3">
        {updateChoice.notice}
        {/* A fold keeps its gap inside, so a closed one takes no room in the column. */}
        <Collapse open={problem !== undefined} className="-mb-3">
          {errorShown.current !== undefined && (
            <div className="pb-3">
              <RefusalAlert teamId={teamId} cause={errorShown.current} live="alert">
                {teamErrorMessageFor(errorShown.current, t)}
              </RefusalAlert>
            </div>
          )}
        </Collapse>
        <Collapse
          open={unkept || (brief !== null && brief === attempt && !terminal)}
          className="-mb-3"
        >
          <div className="pb-3">
            <Alert color="warning">{t('quickCatalogDraftNotKept')}</Alert>
          </div>
        </Collapse>
        {attempt ? (
          <>
            <Collapse open={Boolean(computerWait)} className="-mb-3">
              {waitShown.current && (
                <div className="pb-3">
                  <Alert
                    color="warning"
                    action={<CatalogFixButton teamId={teamId} code="AGENT_REQUIRED" />}
                  >
                    {t(waitShown.current === 'silent' ? 'computerSilent' : 'computerWaiting')}
                  </Alert>
                </div>
              )}
            </Collapse>
            {receipt ? (
              <ol className="quick-catalog-list" aria-live="polite">
                {receipt.rows.map(row => {
                  const state = rowState(row);
                  // Forward only (owner, 2026-12-05): a row waiting a few seconds for its video's
                  // copy reads «pending» again, and the fill went back to a sliver and «У черзі»,
                  // twice or three times per catalog. What a row has reached it keeps.
                  const reached = rowReached.current;
                  const rowKey = `${receipt.attemptKey}:${row.ordinal}`;
                  const raw = quickRowProgress(row, state);
                  // Its videos wait for the computer: the fill stands still and says so.
                  const waitsComputer = Boolean(
                    raw &&
                    computerWait &&
                    (parseComputerPresence(row.computer) ||
                      row.videoSets?.some(set => set.registeredCount < set.requestedCount))
                  );
                  const progress = raw
                    ? {
                        ...raw,
                        ...(waitsComputer ? { motion: 'waiting' as const } : {}),
                        value: Math.max(raw.value, reached.get(rowKey) ?? 0)
                      }
                    : null;
                  if (progress && progress.value !== reached.get(rowKey)) {
                    reached.set(rowKey, progress.value);
                    keepReached(reached);
                  }
                  const movedOn = (reached.get(rowKey) ?? 0) > 0.04;
                  const status = quickRowStatus(row, state, waitsComputer, movedOn);
                  const trouble = waitsComputer
                    ? null
                    : quickRowTrouble(row, state, receipt.createdAt, Date.now());
                  const refusal = quickRowReason(row.errorCode);
                  const editingName = rename !== null && rename.id === row.catalogId;
                  // Ready with no name: its catalog was deleted for good, and the server's
                  // LEFT JOIN finds nothing to name or link (1.8.2 QA).
                  const deleted = state === 'ready' && !row.name;
                  const name =
                    state === 'ready'
                      ? row.name
                      : // A refused row too: «Каталог 1» alone does not say which video it was.
                        sentNames?.key === receipt.attemptKey
                        ? (sentNames.names[row.ordinal - 1] ?? null)
                        : null;
                  return (
                    <li
                      key={row.ordinal}
                      className="quick-catalog-result"
                      data-state={state}
                      data-deleted={deleted || undefined}
                      data-work-motion={progress?.motion}
                      aria-busy={progress && !waitsComputer ? true : undefined}
                      style={
                        progress
                          ? ({ '--catalog-row-progress': progress.value } as CSSProperties)
                          : undefined
                      }
                    >
                      <span className="quick-catalog-row-title">
                        <strong>{t('quickCatalogRowTitle', { number: row.ordinal })}</strong>
                        {deleted && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="quick-catalog-row-deleted text-ink-muted">
                              {t('quickCatalogDeleted')}
                            </span>
                          </>
                        )}
                        {name && (
                          <>
                            <span aria-hidden="true">·</span>
                            {state === 'ready' && row.name ? (
                              <Button
                                variant="link"
                                color="neutral"
                                size="sm"
                                className={`quick-catalog-row-name quick-catalog-copyable${marks.has(`name:${row.ordinal}`) ? ' is-copied' : ''}`}
                                title={t('quickCatalogCopyName')}
                                onClick={() => void copyName(row.ordinal, row.name!)}
                              >
                                {name}
                              </Button>
                            ) : (
                              <span className="quick-catalog-row-name" title={name}>
                                {name}
                              </span>
                            )}
                          </>
                        )}
                      </span>
                      <div className="quick-catalog-result-main">
                        {editingName ? (
                          <form
                            className="flex min-w-0 flex-1 items-center gap-2"
                            onSubmit={event => {
                              event.preventDefault();
                              void saveName();
                            }}
                          >
                            <Input
                              size="sm"
                              className="min-w-0 flex-1"
                              aria-label={t('launchNameCatalog')}
                              value={rename.name}
                              disabled={renaming}
                              onChange={event =>
                                setRename({
                                  ...rename,
                                  name: event.currentTarget.value,
                                  key: crypto.randomUUID()
                                })
                              }
                            />
                            <Button
                              type="submit"
                              size="sm"
                              variant="primary"
                              // The buttons keep their words; the name field gives way (owner,
                              // 2026-12-05: «Зберегти» was cut in half).
                              className="shrink-0"
                              disabled={renaming || !rename.name.trim()}
                            >
                              {t('launchNameSave')}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="shrink-0"
                              disabled={renaming}
                              onClick={() => setRename(null)}
                            >
                              {t('cancel')}
                            </Button>
                          </form>
                        ) : state === 'ready' && row.url && !deleted ? (
                          // A feed a browser only downloads: pressed, it is copied, as a launch's
                          // result fields are, and stays green (owner, 2026-12-05).
                          <Button
                            variant="link"
                            color="neutral"
                            size="sm"
                            title={t('productCatalogCopyLink')}
                            className={`quick-catalog-result-link quick-catalog-copyable${marks.has(`link:${row.ordinal}`) ? ' is-copied' : ''}`}
                            onClick={() => void copyLink(row.ordinal, row.url!)}
                          >
                            {row.url}
                          </Button>
                        ) : state === 'failed' ? (
                          <Badge color="error">
                            {row.retry === true
                              ? t('computerNoAnswer')
                              : refusal
                                ? t(refusal)
                                : row.errorCode
                                  ? teamErrorMessage(
                                      row.errorCode,
                                      t,
                                      isR2Space(teamId) ? 'r2' : undefined
                                    )
                                  : t('quickCatalogFailed')}
                          </Badge>
                        ) : state === 'canceled' ? (
                          stoppedForSilence(row) ? (
                            <Badge color="warning">{t('computerStoppedTitle')}</Badge>
                          ) : (
                            <Badge>{t('quickCatalogCanceled')}</Badge>
                          )
                        ) : state === 'ready' ? null : trouble ? (
                          <Badge color="warning">
                            {t('quickCatalogTryingAgain', { reason: t(trouble) })}
                          </Badge>
                        ) : (
                          <span className="quick-catalog-result-status">
                            {t(status.key, status.count)}
                          </span>
                        )}
                      </div>
                      <div className="quick-catalog-row-actions">
                        {state === 'failed' && row.errorCode === 'CATALOG_IMAGE_POOL_EMPTY' && (
                          <CatalogFixButton teamId={teamId} code={row.errorCode} />
                        )}
                        {state === 'failed' && rowRetryable(row) && !receipt.canceled && (
                          <Button
                            size="sm"
                            color="neutral"
                            onClick={() => void retryRow(row.ordinal)}
                          >
                            {t('retry')}
                          </Button>
                        )}
                        {state === 'ready' && row.url && !deleted && !editingName && (
                          <>
                            <IconButton
                              size="sm"
                              label={t(
                                copiedRow?.ordinal !== row.ordinal
                                  ? 'productCatalogCopyLink'
                                  : copiedRow.outcome === 'copied'
                                    ? 'launchesCopied'
                                    : 'quickCatalogCopyAllFailed'
                              )}
                              onClick={() => void copyLink(row.ordinal, row.url!)}
                            >
                              {copiedRow?.ordinal === row.ordinal &&
                              copiedRow.outcome === 'copied' ? (
                                <Check {...ICON} />
                              ) : (
                                <Copy {...ICON} />
                              )}
                            </IconButton>
                            <IconButton
                              size="sm"
                              label={t('quickCatalogOpenInManager')}
                              onClick={() =>
                                navigateTo(catalogManagerRoute(teamId, row.catalogId!))
                              }
                            >
                              <ExternalLink {...ICON} />
                            </IconButton>
                          </>
                        )}
                        {state === 'ready' &&
                          row.name &&
                          !editingName &&
                          canRename &&
                          isR2Space(teamId) &&
                          row.catalogId && (
                            <IconButton
                              size="sm"
                              label={t('quickCatalogRename', { name: row.name })}
                              disabled={renaming}
                              onClick={() =>
                                setRename({
                                  id: row.catalogId!,
                                  name: row.name!,
                                  key: crypto.randomUUID()
                                })
                              }
                            >
                              <Pencil {...ICON} />
                            </IconButton>
                          )}
                        {isR2Space(teamId) &&
                          !receipt.canceled &&
                          state !== 'canceled' &&
                          // A made catalog is deleted like any other, by who may delete.
                          // A deleted one has nothing left to trash: its bin takes the row away.
                          (state !== 'ready' || deleted || (canDelete && row.catalogId)) && (
                            <IconButton
                              size="sm"
                              label={t('quickCatalogRemoveRow', { number: row.ordinal })}
                              disabled={trashing}
                              onClick={() => {
                                if (state !== 'ready' || deleted)
                                  return void cancelRow(row.ordinal);
                                setRename(null);
                                setTrashAsk({
                                  ordinal: row.ordinal,
                                  id: row.catalogId!,
                                  name: row.name!,
                                  key: crypto.randomUUID()
                                });
                              }}
                            >
                              <Trash2 {...ICON} />
                            </IconButton>
                          )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            ) : stuck ? (
              // After a reload the rows of a submit that never arrived are gone and the server
              // has nothing under the key: without this the page would wait for ever.
              <Alert
                color="warning"
                action={
                  <Button
                    size="sm"
                    onClick={() => {
                      cancelAttempt();
                      countNewForm();
                    }}
                  >
                    {t(rows.some(filled) ? 'quickCatalogBackToTable' : 'quickCatalogStartOver')}
                  </Button>
                }
              >
                {t(rows.some(filled) ? 'quickCatalogNotReceivedKept' : 'quickCatalogNotReceived')}
              </Alert>
            ) : shutOut ? null : (
              // Sent, not yet answered: the rows it will be, already in their place and queued.
              // One line «Створюємо каталог» here, then rows «У черзі», then «Створюємо…» read
              // as the work going backwards and the window rebuilding itself (096, beta walk).
              <ol className="quick-catalog-list" aria-busy="true">
                {(sentNames?.key === attempt ? sentNames.names : [null]).map((name, index) => (
                  <li
                    key={index + 1}
                    className="quick-catalog-result"
                    data-state="pending"
                    data-work-motion="waiting"
                    style={{ '--catalog-row-progress': 0.04 } as CSSProperties}
                  >
                    <span className="quick-catalog-row-title">
                      <strong>{t('quickCatalogRowTitle', { number: index + 1 })}</strong>
                      {name && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="quick-catalog-row-name" title={name}>
                            {name}
                          </span>
                        </>
                      )}
                    </span>
                    <div className="quick-catalog-result-main">
                      <span className="quick-catalog-result-status" role="status">
                        {t(undelivered ? 'quickCatalogResending' : 'quickCatalogQueued')}
                      </span>
                    </div>
                    <div className="quick-catalog-row-actions" />
                  </li>
                ))}
              </ol>
            )}
          </>
        ) : (
          <>
            <Collapse open={sentElsewhere} className="-mb-3">
              <div className="pb-3">
                <Alert>{t('quickCatalogSentElsewhere')}</Alert>
              </div>
            </Collapse>
            <Collapse open={parked.length > 0} className="quick-catalog-parked -mb-3">
              <div className="pb-3">
                <Alert
                  action={
                    <>
                      <Button variant="ghost" size="sm" onClick={removeParked}>
                        {t('quickCatalogRemove')}
                      </Button>
                      <Button
                        size="sm"
                        disabled={busy || filledCount >= ROWS_MAX}
                        onClick={takeParked}
                      >
                        {t('quickCatalogParkedAdd')}
                      </Button>
                    </>
                  }
                >
                  {t('quickCatalogParked', { count: parked.length || parkedShown.current })}
                </Alert>
              </div>
            </Collapse>
            <ol className="quick-catalog-list" aria-label={t('quickCatalogs')}>
              {rows.map((row, index) => {
                const name = previewNames[index] ?? null;
                const problems = checked ? problemsOf(row) : { link: false, creative: false };
                return (
                  <li
                    key={row.id}
                    className="quick-catalog-row"
                    data-arrived={openedRows.has(row.id) ? undefined : true}
                  >
                    <span className="quick-catalog-row-title">
                      <strong>{t('quickCatalogRowTitle', { number: index + 1 })}</strong>
                      {name && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            className="quick-catalog-row-name"
                            title={name}
                            data-testid="quick-catalog-name"
                          >
                            {name}
                          </span>
                        </>
                      )}
                    </span>
                    <Input
                      ref={input => {
                        if (input) inputs.current.set(row.id, input);
                        else inputs.current.delete(row.id);
                      }}
                      className="quick-catalog-row-link"
                      type="url"
                      placeholder={t('quickCatalogLinkPlaceholder')}
                      aria-label={`${t('quickCatalogLink')} ${index + 1}`}
                      value={row.sourceLink}
                      invalid={problems.link}
                      onChange={event => {
                        const sourceLink = event.currentTarget.value;
                        update(row.id, current => ({ ...current, sourceLink }));
                      }}
                      onPaste={event => {
                        const links = pastedLinks(event.clipboardData.getData('text'));
                        if (links.length < 2 || busy) return;
                        event.preventDefault();
                        pasteLinks(row.id, links);
                      }}
                    />
                    <div className="quick-catalog-row-actions">
                      <IconButton
                        size="sm"
                        label={t('quickCatalogDuplicate')}
                        disabled={rows.length >= ROWS_MAX}
                        onClick={() => {
                          setRows(current => {
                            if (current.length >= ROWS_MAX) return current;
                            const from = current.findIndex(candidate => candidate.id === row.id);
                            if (from < 0) return current;
                            const copy = { ...current[from]!, id: crypto.randomUUID() };
                            return [
                              ...current.slice(0, from + 1),
                              copy,
                              ...current.slice(from + 1)
                            ];
                          });
                        }}
                      >
                        <Copy {...ICON} />
                      </IconButton>
                      <IconButton
                        size="sm"
                        label={t('quickCatalogRemove')}
                        disabled={rows.length === 1}
                        onClick={() => {
                          setRows(current =>
                            current.length > 1
                              ? current.filter(candidate => candidate.id !== row.id)
                              : current
                          );
                        }}
                      >
                        <Trash2 {...ICON} />
                      </IconButton>
                    </div>
                    <div className="quick-catalog-row-creatives">
                      <LaunchCreativePicker
                        compact
                        teamId={teamId}
                        config={row.config}
                        disabled={busy}
                        onChange={patch =>
                          update(row.id, current => ({
                            ...current,
                            config: { ...current.config, ...patch }
                          }))
                        }
                      />
                    </div>
                    {(problems.link || problems.creative) && (
                      <p className="quick-catalog-row-note is-error" role="alert">
                        {[
                          problems.link && t('quickCatalogNeedLink'),
                          problems.creative && t('quickCatalogNeedCreative')
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}
                    {restitch && row.config.creativeKind === 'image' && (
                      <p className="quick-catalog-row-note">{t('quickCatalogImagesNoRestitch')}</p>
                    )}
                  </li>
                );
              })}
            </ol>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={rows.length >= ROWS_MAX}
                onClick={() => {
                  setRows(current =>
                    current.length < ROWS_MAX ? [...current, blank(productCount)] : current
                  );
                }}
              >
                {t('quickCatalogAdd')}
              </Button>
              {rows.some(row => draftCreatives(row.config).length > 1) && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || splitRowsByCreative(rows).length > ROWS_MAX}
                  title={t('quickCatalogSplitHint')}
                  onClick={() => setRows(current => splitRowsByCreative(current))}
                >
                  <Split {...ICON} />
                  {t('quickCatalogSplit')}
                </Button>
              )}
              {filledCount > 1 && (
                <Button variant="ghost" size="sm" disabled={busy} onClick={clearTable}>
                  {t('quickCatalogClear')}
                </Button>
              )}
            </div>
            {/* What every row of the batch shares, said once at the foot (owner, 2026-12-05). */}
            <section className="quick-catalog-settings" aria-label={t('quickCatalogSettings')}>
              <h3 className="quick-catalog-settings-title">{t('quickCatalogSettings')}</h3>
              <div className="quick-catalog-settings-line">
                <FormField
                  label={t('launchesCatalogProductCount')}
                  error={
                    !countValid
                      ? t('launchesProductCountInvalid', { max: countMax.text })
                      : batchTooLarge
                        ? t('quickCatalogBatchTooLarge')
                        : undefined
                  }
                >
                  <Input
                    ref={countInput}
                    inputMode="numeric"
                    width="narrow"
                    aria-label={t('launchesCatalogProductCount')}
                    value={countText}
                    invalid={!countValid || batchTooLarge}
                    disabled={busy}
                    onChange={event => {
                      const text = clampedCountText(event.currentTarget.value, countMax.max);
                      setCountText(text);
                      if (Number(text) >= 1) choose({ productCount: Number(text) });
                    }}
                  />
                </FormField>
                <div className="quick-catalog-settings-restitch">
                  <RestitchModeControl
                    teamId={teamId}
                    label={t('quickCatalogRestitch')}
                    value={restitch ? tail : 'off'}
                    onChange={mode => {
                      setRestitch(mode !== 'off');
                      if (mode === 'off') choose({ restitch: false });
                      else {
                        setTailChoice(mode);
                        choose({ restitch: true, tail: mode });
                      }
                    }}
                  />
                  {restitch && (
                    <label className="flex items-center gap-2 text-caption">
                      <span>{t(variationLabelKey)}</span>
                      <Input
                        type="number"
                        width="narrow"
                        aria-label={t(variationLabelKey)}
                        aria-describedby={variationHint ? variationHintId : undefined}
                        min={minVariations}
                        max={variationLimit}
                        value={variationText ?? Math.max(variationCount, minVariations)}
                        onChange={event => {
                          // Typing may pass through an empty field: «1» must be erasable before
                          // «3» is typed. The count only follows values that are valid.
                          const text = event.currentTarget.value;
                          setVariationText(text);
                          const value = Number(text);
                          if (
                            text !== '' &&
                            Number.isSafeInteger(value) &&
                            value >= minVariations &&
                            value <= variationLimit
                          ) {
                            setVariationCount(value);
                            choose({ variationCount: value });
                          }
                        }}
                        onBlur={() => {
                          // Left empty: back to the least there can be (1, or one per video).
                          if (variationText === '') {
                            setVariationCount(minVariations);
                            // Cleared is a choice too: the batch's memory must not bring the
                            // earlier number back next time.
                            choose({ variationCount: 1 });
                          }
                          setVariationText(null);
                        }}
                      />
                      <span className="text-ink-muted">
                        {t('quickCatalogVariationsMax', { max: variationLimit })}
                      </span>
                    </label>
                  )}
                  {restitch && (
                    // 079 US1.5: the rest of the re-stitch comes from the space's settings (071);
                    // they open over this dialog, which keeps the table as it is.
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        navigateTo(spaceRouteFor(teamId, { kind: 'settings', tab: 'restitch' }))
                      }
                    >
                      {t('quickCatalogRestitchSettings')}
                    </Button>
                  )}
                </div>
              </div>
              {restitch && variationHint && (
                <p id={variationHintId} className="m-0 text-caption text-ink-muted">
                  {variationHint}
                </p>
              )}
              {restitch && (executor === 'none' || executor === 'background') && (
                <p className="m-0 text-caption text-ink-muted" role="status">
                  {t(executor === 'none' ? 'restitchExecutorNone' : 'restitchExecutorBackground')}
                </p>
              )}
              {restitch && (
                <LaunchRestitchDurationField
                  value={duration}
                  onChange={value => {
                    setDuration(value);
                    choose({ duration: value });
                    rememberedDuration.save(value);
                  }}
                  disabled={busy}
                />
              )}
              <CatalogUpdateChoice model={updateChoice} disabled={busy} />
              <div className="quick-catalog-settings-publication" ref={publicationRef}>
                <LaunchCatalogVideoFields
                  part="publication"
                  attempted={checked}
                  media={allImages ? 'image' : 'video'}
                  value={shared}
                  remembered={rememberedCatalog.read().publication}
                  disabled={busy}
                  onChange={next => {
                    const after = next.videoPublication ?? { mode: 'immediate' };
                    rememberedCatalog.rememberPublication(after);
                    setPublication(after);
                  }}
                />
              </div>
            </section>
          </>
        )}
      </div>
      {trashAsk && (
        <DeleteItemsDialog
          nested
          teamId={teamId}
          ids={[trashAsk.id]}
          names={[trashAsk.name]}
          busy={trashing}
          onCancel={() => setTrashAsk(null)}
          onConfirm={(permanent, told) => void trashReady(permanent, told)}
        />
      )}
    </Modal>
  );
}
