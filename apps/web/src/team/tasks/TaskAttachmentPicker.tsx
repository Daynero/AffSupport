import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  FileVideo,
  Folder,
  Image,
  LayoutGrid,
  List,
  Plus
} from 'lucide-react';
import type {
  CatalogMaterialItem,
  MaterialCategory,
  ThumbnailSession
} from '@video-compressor/shared';
import { CATEGORY_LABEL } from '../explorer/rowKinds';
import {
  teamApi,
  type TeamMaterialSummary,
  type TeamTaskAttachmentMutationResult
} from '../../api/team';
import { Modal } from '../../components/Modal';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  FadeImage,
  FileName,
  SearchField,
  SegmentedControl
} from '../../components/ui/index';
import { compareNames } from '../explorer/sort';
import { retryTileOnce } from '../explorer/tileRetry';
import { useThumbnailSession, type ThumbnailSessionClient } from '../explorer/useThumbnailSession';
import { r2ResultPicture, useR2ResultFacts } from '../explorer/r2ResultPictures';
import { oneOf, persistedViewKey, usePersistedState } from '../persistedView';
import { crossfadePart, leaveCopy } from '../../lib/auto-crossfade';
import { BeforeChange } from '../../lib/before-change';
import { searchWithLayoutFallback } from '../../lib/layoutFallback';
import { useSustained } from '../../lib/useSustained';
import { formatStorage } from '../../format';
import { useI18n } from '../../i18n';
import { useOptionalTeam } from '../TeamContext';
import { MaterialTagChips } from '../labels/MaterialTagChips';
import { AttachmentGridMotion } from './AttachmentGridMotion';

export interface TaskAttachmentCandidate {
  id: string;
  name: string;
  category: MaterialCategory | null;
  previewState?: string;
  sizeBytes?: number | null;
  /** The folder it was picked in: its path is known before the server is asked for it. */
  parentFolderId?: string | null;
  /** Tag ids, shown wherever a file is picked (081): the one made for something else says so. */
  labels?: readonly string[];
}

export interface TaskAttachmentPickerClient {
  listMaterials: (teamId: string, parentFolderId: string | null) => Promise<TeamMaterialSummary[]>;
  /**
   * Looks through the whole space rather than the open folder. Optional: a
   * caller without it gets folder browsing alone, and the field is not shown.
   */
  searchCatalog?: (
    teamId: string,
    request: { query: string; page: number; pageSize: number }
  ) => Promise<{ items: CatalogMaterialItem[]; total: number }>;
  /** Ids of the videos re-stitching itself made; optional, a client without it hides nothing. */
  listRestitchOutputs?: (teamId: string) => Promise<Set<string>>;
  attachTaskMaterials(input: {
    teamId: string;
    taskId: string;
    materialIds: string[];
  }): Promise<TeamTaskAttachmentMutationResult>;
}

const defaultClient: TaskAttachmentPickerClient = teamApi;

/** The client draws pictures when it can mint a thumbnail session; a test client may not. */
const thumbnailClientOf = (client: object): ThumbnailSessionClient | null =>
  'mintThumbnailSession' in client && 'thumbnailUrl' in client
    ? (client as ThumbnailSessionClient)
    : null;
const VIEWS = ['list', 'grid'] as const;

/* The server's largest page, and how many of them one search reads: a thousand rows. */
const SEARCH_PAGE_SIZE = 100;
const SEARCH_PAGE_LIMIT = 10;
const SEARCH_PAGES_AT_ONCE = 3;

/** An answer sooner than this replaces the list in one step; a later one is waited for in view. */
const LISTING_PATIENCE_MS = 200;

/**
 * Every match, not the first page of them: the list is sorted by name and has no pages, so a
 * file beyond the first answer was simply not there (owner, 13.12: «TR_24» missing from «tr»).
 */
async function searchEveryPage(
  searchCatalog: NonNullable<TaskAttachmentPickerClient['searchCatalog']>,
  teamId: string,
  term: string,
  wanted: () => boolean
): Promise<{ items: CatalogMaterialItem[]; total: number }> {
  const ask = async (query: string, page: number) => ({
    query,
    ...(await searchCatalog(teamId, { query, page, pageSize: SEARCH_PAGE_SIZE }))
  });
  const first = await searchWithLayoutFallback(term, query => ask(query, 1));
  const pages = Math.min(Math.ceil((first.total ?? 0) / SEARCH_PAGE_SIZE), SEARCH_PAGE_LIMIT);
  const items = [...first.items];
  for (let page = 2; page <= pages && wanted(); page += SEARCH_PAGES_AT_ONCE) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(SEARCH_PAGES_AT_ONCE, pages - page + 1) }, (_, offset) =>
        ask(first.query, page + offset)
      )
    );
    items.push(...batch.flatMap(answer => answer.items));
  }
  // A file saved between two reads can come twice.
  return { items: [...new Map(items.map(item => [item.id, item])).values()], total: first.total };
}

/** Folders first, then by name as people count: TR_2 before TR_10. */
const byName = (a: TeamMaterialSummary, b: TeamMaterialSummary): number =>
  Number(b.kind === 'folder') - Number(a.kind === 'folder') || compareNames(a.name, b.name);

/**
 * A file that never has a picture: a line on the tiles, not an empty frame (owner, 2026-12-22).
 * Told by its kind and not by the picture itself, so a video whose picture is on its way or did
 * not come keeps its place.
 */
const isPlainFile = (material: TeamMaterialSummary): boolean =>
  material.kind !== 'folder' && material.category !== 'image' && material.category !== 'video';

export async function attachTaskMaterialsInChunks(input: {
  client: Pick<TaskAttachmentPickerClient, 'attachTaskMaterials'>;
  teamId: string;
  taskId: string;
  materialIds: readonly string[];
}): Promise<TeamTaskAttachmentMutationResult> {
  const unique = [...new Set(input.materialIds)];
  const result: TeamTaskAttachmentMutationResult = {
    attached: [],
    alreadyAttached: [],
    rejected: []
  };
  for (let offset = 0; offset < unique.length; offset += 100) {
    const chunk = unique.slice(offset, offset + 100);
    if (chunk.length === 0) continue;
    const next = await input.client.attachTaskMaterials({
      teamId: input.teamId,
      taskId: input.taskId,
      materialIds: chunk
    });
    result.attached.push(...next.attached);
    result.alreadyAttached.push(...next.alreadyAttached);
    result.rejected.push(...next.rejected);
  }
  return result;
}

/**
 * A file's picture on a tile: the one address the explorer asks for, and for an R2 file whose
 * tile the folder read did not know, the tile by its content. One that did not come is the
 * kind's glyph again.
 */
function pictureFor(
  client: ThumbnailSessionClient | null,
  session: ThumbnailSession | null,
  material: TeamMaterialSummary,
  broken: ReadonlySet<string>
): string | null {
  if (!client || !session || broken.has(material.id)) return null;
  if (material.category !== 'image' && material.category !== 'video') return null;
  return (
    client.thumbnailUrl(session, material.id) ??
    r2ResultPicture(session, material as unknown as CatalogMaterialItem)
  );
}

/** The same icon set the rest of the space draws with, at the same weight. */
function MediaIcon({ category }: { category: MaterialCategory | null }) {
  if (category === 'video') return <FileVideo size={18} strokeWidth={ICON_STROKE} />;
  if (category === 'image') return <Image size={18} strokeWidth={ICON_STROKE} />;
  return <FileText size={18} strokeWidth={ICON_STROKE} />;
}

function toCandidate(material: TeamMaterialSummary): TaskAttachmentCandidate {
  return {
    id: material.id,
    name: material.name,
    category: material.category,
    previewState: material.previewState,
    sizeBytes: material.sizeBytes,
    parentFolderId: material.parentFolderId,
    labels: material.labels
  };
}

export function TaskAttachmentPicker({
  teamId,
  client = defaultClient,
  attachedMaterialIds,
  uploads,
  onAdd,
  startTrail,
  pathOf,
  trailTo,
  accept,
  trigger,
  nested = true,
  title,
  confirmLabel,
  showVideoDetails = false,
  single = false,
  unavailableWith,
  hideRestitchOutputs = false
}: {
  teamId: string;
  client?: TaskAttachmentPickerClient;
  attachedMaterialIds: ReadonlySet<string>;
  /** What is on its way up beside the cell, for the grid's motion. */
  uploads?: string;
  onAdd: (materials: TaskAttachmentCandidate[]) => void;
  /** The folder to open in — the one the task's files are already in (024). */
  startTrail?: { id: string; name: string }[];
  /** A found file's folder path, so same-named results say where each lives. */
  pathOf?: (parentFolderId: string | null | undefined) => string;
  /** The folders above a found folder, top down, so opening it from a search lands at its place. */
  trailTo?: (folderId: string | null | undefined) => { id: string; name: string }[];
  /** Only these files are offered (folders are always there to open). */
  accept?: (material: TeamMaterialSummary) => boolean;
  /** Draws the control that opens the picker, instead of the attachment tile. */
  trigger?: (open: () => void) => ReactNode;
  /** Opened from a dialog, whose veil is already there; false when a page opens it. */
  nested?: boolean;
  /** The dialog's title and its confirm button's words, when not attaching to a task. */
  title?: string;
  confirmLabel?: (count: number) => string;
  /** Reuse the same media browser for a single Creative selection. */
  showVideoDetails?: boolean;
  single?: boolean;
  /**
   * Why a file cannot join what is already ticked, or null. Such a file is shown unavailable
   * with the reason, instead of being accepted and the whole choice refused at the end.
   */
  unavailableWith?: (
    material: TeamMaterialSummary,
    chosen: TaskAttachmentCandidate[]
  ) => string | null;
  /**
   * Leave out what re-stitching made — its «Restitched» folder and every video the server
   * knows as a re-stitch output: those are results, not creatives to choose from.
   */
  hideRestitchOutputs?: boolean;
}) {
  const { t, language } = useI18n();
  const addTile = useRef<HTMLButtonElement>(null);
  const details = (m: TeamMaterialSummary) => showVideoDetails && m.category === 'video';
  /** Takes of one file differ at the end of a long name: as much of it as fits, and that end. */
  const displayName = (m: TeamMaterialSummary, lines: number) =>
    m.kind !== 'folder' ? (
      <FileName
        name={m.name}
        lines={lines}
        className={lines > 1 ? 'team-task-picker-name' : undefined}
      />
    ) : (
      m.name
    );
  const sizeOf = (m: TeamMaterialSummary) =>
    details(m) && m.sizeBytes != null ? ' · ' + formatStorage(m.sizeBytes, language) : '';
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState<{ id: string; name: string }[]>([]);
  /** Every folder read since the picker appeared: gone back into, it is there at once. */
  const [listings, setListings] = useState<ReadonlyMap<string, TeamMaterialSummary[]>>(
    () => new Map()
  );
  /** What stood on screen when another folder was opened: it stays until that one answers. */
  const [left, setLeft] = useState<TeamMaterialSummary[] | null>(null);
  const [selected, setSelected] = useState<Map<string, TaskAttachmentCandidate>>(new Map());
  /** The folder whose read failed, so that another folder never shows its error. */
  const [failed, setFailed] = useState<string | null>(null);
  /**
   * Looking for one file by name, instead of opening folders until it turns up.
   * A space's media sits several folders deep and the picker opened at the
   * root, so attaching one known file was four presses of guesswork.
   */
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<TeamMaterialSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  /** Pressing "Try again" asks the same question again: a busy server answers the second time. */
  const [attempt, setAttempt] = useState(0);
  /** How many matched, when that is more than the search read. */
  const [cut, setCut] = useState<{ count: number; total: number } | null>(null);
  const term = search.normalize('NFC').trim();
  const searchable = typeof client.searchCatalog === 'function';
  const parentId = path.at(-1)?.id ?? null;
  const place = `${teamId}:${parentId ?? ''}`;
  const listed = listings.get(place) ?? null;
  const searchOn = searchable && term.length >= 2;
  /*
   * «Not read yet» is told from the folder itself, not from a flag an effect raises a frame later:
   * the window opened as «empty», then the placeholder, then the list — three pictures in a row
   * (owner, 2026-12-22). Until the answer comes, what stood here stays; the placeholder is for
   * an answer that is really late.
   */
  const waiting = open && (searchOn ? searching : listed === null && failed !== place);
  const late = useSustained(waiting, LISTING_PATIENCE_MS);
  const error = searchOn ? searchFailed : listed === null && failed === place;
  const source = found ?? listed ?? left;
  const placeholder = waiting && late && found === null;
  const pickerTitleId = 'team-task-attachment-picker-title';
  /** What the list shows: search answers while a term is typed, the folder otherwise. */
  /*
   * A space whose storage needs its owner lists nothing to attach (the server reads only a
   * connected Drive), and the picker said «this folder is empty» (070 T069). It says what the
   * space header says instead.
   */
  const team = useOptionalTeam();
  const connectionState = team?.teams.find(space => space.id === teamId)?.connectionState;
  const storageGone =
    connectionState === 'needs_reauth'
      ? ({ title: 'teamStorageChipNeedsReauth', body: 'teamStorageBodyNeedsReauth' } as const)
      : connectionState === 'root_missing'
        ? ({ title: 'teamStorageChipRootMissing', body: 'teamStorageBodyRootMissing' } as const)
        : null;
  const [restitchOutputs, setRestitchOutputs] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!open || !hideRestitchOutputs || !client.listRestitchOutputs) return;
    let active = true;
    client
      .listRestitchOutputs(teamId)
      .then(ids => {
        if (active) setRestitchOutputs(ids);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client, hideRestitchOutputs, open, teamId]);
  const shown = useMemo(
    () =>
      (source ?? [])
        .filter(material => {
          if (hideRestitchOutputs) {
            if (material.kind === 'folder' && material.name === 'Restitched') return false;
            if (restitchOutputs.has(material.id)) return false;
          }
          return material.kind === 'folder' || !accept || accept(material);
        })
        .sort(byName),
    [accept, hideRestitchOutputs, restitchOutputs, source]
  );
  /** The tiles in three runs: folders, pictures, then the files that are a line each. */
  const tiles = useMemo(
    () => [
      ...shown.filter(material => !isPlainFile(material)),
      ...shown.filter(material => isPlainFile(material))
    ],
    [shown]
  );
  /*
   * List or tiles, as in the explorer (owner, 2026-12-04): a creative is looked for by its
   * picture, and the picker showed only names. The choice is the picker's own, kept per space.
   */
  const [view, setView] = usePersistedState<'list' | 'grid'>(
    persistedViewKey(teamId, 'picker.view'),
    'list',
    oneOf(VIEWS)
  );
  const thumbnailClient = thumbnailClientOf(client);
  const session = useThumbnailSession({
    teamId,
    client: thumbnailClient ?? teamApi,
    enabled: open && (view === 'grid' || showVideoDetails) && thumbnailClient !== null
  });
  // An R2 space's search answer does not say which content a file is: read once, as the
  // explorer's results do.
  useR2ResultFacts(
    open && (view === 'grid' || showVideoDetails) ? teamId : null,
    shown as unknown as CatalogMaterialItem[]
  );
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const tileRetried = useRef<Set<string>>(new Set());
  const [, setRetry] = useState(0);
  const pictureOf = (material: TeamMaterialSummary): string | null =>
    pictureFor(thumbnailClient, session, material, broken);

  useEffect(() => {
    setPath([]);
    setSelected(new Map());
    setListings(new Map());
    setLeft(null);
  }, [teamId]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setFailed(null);
    void client
      .listMaterials(teamId, parentId)
      .then(value => {
        if (!active) return;
        const own = value.filter(material => material.teamId === teamId);
        setListings(current => new Map(current).set(place, own));
        setLeft(null);
      })
      .catch(() => {
        if (!active) return;
        setFailed(place);
        setLeft(null);
      });
    return () => {
      active = false;
    };
  }, [attempt, client, open, parentId, place, teamId]);

  // Another list starts from its top: the one before it no longer leaves the screen in between,
  // so its scroll would stay.
  const results = useRef<HTMLDivElement>(null);
  const arrived = found ?? (listed === null ? null : place);
  useLayoutEffect(() => {
    if (arrived !== null && results.current) results.current.scrollTop = 0;
  }, [arrived]);
  // One list gives way to another by dissolving into it: a search's answer used to take the place
  // of the open folder in one frame, and of its path above it. So did the placeholder of a late one.
  const trail = useRef<HTMLDivElement>(null);
  const answer = placeholder ? 'late' : error ? 'error' : arrived;
  const dissolve = () => {
    if (answer === null || !results.current?.firstElementChild) return;
    crossfadePart(results.current, { brief: true });
    if (found !== null && trail.current?.dataset.searchActive === 'false')
      leaveCopy(trail.current, 'is-leaving');
  };

  // Typing settles before the space is asked: one request per pause, not per
  // keystroke. Under two characters there is nothing worth searching for.
  useEffect(() => {
    const searchCatalog = client.searchCatalog;
    if (!open || !searchCatalog) return;
    if (term.length < 2) {
      setFound(null);
      setCut(null);
      setSearching(false);
      setSearchFailed(false);
      return;
    }
    let active = true;
    setSearchFailed(false);
    const timer = window.setTimeout(() => {
      // From here, not from the key: the pause alone outlasted the list's patience, and every
      // search showed the placeholder between the folder and the answer.
      setSearching(true);
      void searchEveryPage(searchCatalog, teamId, term, () => active)
        .then(response => {
          if (!active) return;
          setCut(
            response.total > SEARCH_PAGE_SIZE * SEARCH_PAGE_LIMIT
              ? { count: response.items.length, total: response.total }
              : null
          );
          setFound(
            response.items.map(item => ({
              ...(item as unknown as TeamMaterialSummary),
              teamId
            }))
          );
        })
        .catch(() => {
          if (active) setSearchFailed(true);
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [attempt, client, open, teamId, term]);

  const stage = (candidates: readonly TaskAttachmentCandidate[]) => {
    const unique = new Map<string, TaskAttachmentCandidate>();
    for (const candidate of candidates) {
      if (!attachedMaterialIds.has(candidate.id)) unique.set(candidate.id, candidate);
    }
    if (unique.size > 0) onAdd([...unique.values()]);
  };

  const toggle = (material: TeamMaterialSummary) => {
    if (material.kind === 'folder' || attachedMaterialIds.has(material.id)) return;
    const candidate = toCandidate(material);
    setSelected(current => {
      const next = new Map(current);
      if (next.has(candidate.id)) next.delete(candidate.id);
      else {
        if (single) next.clear();
        next.set(candidate.id, candidate);
      }
      return next;
    });
  };

  const goTo = (next: { id: string; name: string }[]) => {
    if (next.at(-1)?.id === path.at(-1)?.id) return;
    setLeft(source);
    setPath(next);
  };

  /** A folder is gone into, a file is ticked or unticked: the same in a row and on a tile. */
  const press = (material: TeamMaterialSummary) => {
    const isFolder = material.kind === 'folder';
    if (isFolder) {
      const entry = {
        id: material.providerId ?? material.id,
        name: material.name
      };
      if (found || (searchOn && trailTo)) {
        /* A folder found by name opens at its own place and leaves the
             search (owner, 25.11): the search kept answering over it, so
             each press stacked the same folder onto the trail again —
             «Туреччина / Туреччина / Туреччина…» — and nothing opened. The
             folder's own list stays up until the search answers, so a press
             on it then is the same press. */
        goTo([...(trailTo?.(material.parentFolderId) ?? []), entry]);
      } else {
        goTo([...path, entry]);
      }
      // Also for a word just typed whose answer is not in yet: it would land over the folder.
      setSearch('');
      setFound(null);
    } else {
      toggle(material);
    }
  };

  const close = () => {
    setOpen(false);
    // The next opening starts where it should (the task's folder, or the root), not inside
    // whatever was walked into this time.
    setPath([]);
    setLeft(null);
    setSelected(new Map());
    setSearch('');
    setFound(null);
  };

  return (
    <>
      {!trigger && (
        <AttachmentGridMotion ids={attachedMaterialIds} uploads={uploads} add={addTile} />
      )}
      {trigger ? (
        trigger(() => {
          if (startTrail && startTrail.length > 0) setPath(startTrail);
          setOpen(true);
        })
      ) : (
        <Button
          ref={addTile}
          // No drop handling: the only thing that ever produced this payload was
          // the browser's dead drag plumbing, so advertising a drop target here
          // promised something nothing could deliver.
          variant="ghost"
          className="team-task-attachment-add"
          onClick={() => {
            // Where this task's files already are, not the root four folders up (024).
            if (startTrail && startTrail.length > 0) setPath(startTrail);
            setOpen(true);
          }}
        >
          <span className="team-task-attachment-add-icon">
            <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </span>
          <strong>{t('teamTaskAttachMedia')}</strong>
          <small>{t('teamTaskAttachmentAddHint')}</small>
        </Button>
      )}
      {open && (
        <Modal
          layout="search"
          nested={nested}
          labelledBy={pickerTitleId}
          onClose={close}
          closeLabel={t('teamCancel')}
          initialFocus="#team-task-picker-root"
          size="lg"
        >
          <div className="team-task-picker-dialog">
            <div className="team-task-picker-dialog-heading">
              <h2 id={pickerTitleId}>{title ?? t('teamTaskAttachmentPickerTitle')}</h2>
              {/* The explorer's own choice of two, with its words (021, T088). */}
              <SegmentedControl<'list' | 'grid'>
                className="team-task-picker-view-toggle"
                label={t('teamExplorerViewLabel')}
                value={view}
                onChange={setView}
                options={[
                  {
                    value: 'list',
                    label: <List size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                    title: t('teamExplorerViewList')
                  },
                  {
                    value: 'grid',
                    label: (
                      <LayoutGrid size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    ),
                    title: t('teamExplorerViewGrid')
                  }
                ]}
              />
            </div>
            {searchable && (
              /* The inventory's search box (070, T079): Escape clears a word and, with
                 nothing left to clear, reaches the dialog, which closes. */
              <SearchField
                className="team-task-picker-search-field"
                value={search}
                aria-label={t('teamTaskAttachmentSearch')}
                placeholder={t('teamTaskAttachmentSearch')}
                clearLabel={t('teamSearchClear')}
                onChange={setSearch}
              />
            )}
            <BeforeChange of={answer} run={dissolve} />
            {/* The trail is about the open folder, and a search is not in one. */}
            <div
              ref={trail}
              className="team-task-picker-path"
              data-search-active={found !== null}
              aria-hidden={found !== null || undefined}
              inert={found !== null}
              aria-label={t('teamTaskAttachmentPickerTitle')}
            >
              {/* "Root" used to appear twice: once as a standalone action and
                  again as the first crumb. The standalone one was also the
                  dialog's initial-focus target while being disabled at the
                  root, so opening the picker focused nothing. One root, in the
                  trail, where a path reads. */}
              {path.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  className="team-task-picker-path-action"
                  onClick={() => goTo(path.slice(0, -1))}
                >
                  <ChevronLeft size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  {t('teamTaskFolderBack')}
                </Button>
              )}
              <nav aria-label={t('teamTaskAttachmentPickerTitle')}>
                <Button
                  id="team-task-picker-root"
                  size="sm"
                  variant="ghost"
                  className="team-task-picker-crumb"
                  onClick={() => goTo([])}
                >
                  {t('teamTaskFolderRoot')}
                </Button>
                {path.map((folder, index) => (
                  <span key={folder.id}>
                    <i aria-hidden="true">/</i>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="team-task-picker-crumb"
                      onClick={() => goTo(path.slice(0, index + 1))}
                    >
                      {folder.name}
                    </Button>
                  </span>
                ))}
              </nav>
            </div>
            <div
              ref={results}
              className="modal-search-results"
              aria-busy={waiting || undefined}
              // The folder left behind is only a picture of itself until the next one answers.
              inert={waiting && found === null && listed === null}
            >
              {placeholder && (
                <LoadingState shape="row" count={5} label={t('teamTaskLoadingPickable')} />
              )}
              {error && (
                <ErrorState
                  message={t('teamTaskSearchFailed')}
                  retryLabel={t('tryAgain')}
                  onRetry={() => setAttempt(value => value + 1)}
                />
              )}
              {!placeholder && !error && source !== null && shown.length === 0 && (
                <EmptyState
                  size="sm"
                  title={
                    storageGone
                      ? t(storageGone.title)
                      : found === null
                        ? t('teamTaskFolderEmpty')
                        : t('teamTaskSearchEmpty')
                  }
                  description={storageGone ? t(storageGone.body) : undefined}
                />
              )}
              {!error && found !== null && cut && (
                <p className="m-0 px-3 py-2 text-caption text-ink-muted" role="status">
                  {t('teamTaskSearchCut', cut)}
                </p>
              )}
              {!placeholder && !error && shown.length > 0 && view === 'grid' && (
                <ul className="team-explorer-grid team-task-picker-grid" role="list">
                  {tiles.map(material => {
                    const isFolder = material.kind === 'folder';
                    const isPlain = isPlainFile(material);
                    const isAttached = attachedMaterialIds.has(material.id);
                    const isChecked = selected.has(material.id);
                    const unavailable =
                      !isFolder && !isChecked && unavailableWith
                        ? unavailableWith(material, [...selected.values()])
                        : null;
                    const picture = isFolder ? null : pictureOf(material);
                    const note = isAttached
                      ? t('teamTaskAttachmentAlreadyAdded')
                      : unavailable
                        ? unavailable
                        : isFolder
                          ? null
                          : found && pathOf
                            ? pathOf(material.parentFolderId)
                            : isPlain
                              ? null
                              : t(CATEGORY_LABEL[material.category ?? 'other']);
                    return (
                      <li
                        key={material.id}
                        className={`team-explorer-tile team-task-picker-tile${
                          isFolder ? ' is-folder' : isPlain ? ' is-plain' : ''
                        }${isChecked ? ' is-checked is-selected' : ''}${
                          isAttached || unavailable ? ' is-unavailable' : ''
                        }`}
                        data-material-id={material.id}
                        // The whole tile is the target, caption included (bug 1.8.2): only the
                        // picture was a button, so a press on the name or the facts did nothing
                        // and, bubbling on through the dialog's portal, reached the launch's
                        // drop zone. The picture button stays the one control for the keyboard.
                        onClick={event => {
                          if (isAttached || unavailable !== null) return;
                          if (event.target instanceof Element && event.target.closest('button'))
                            return;
                          event.stopPropagation();
                          press(material);
                        }}
                      >
                        <Button
                          variant="ghost"
                          className="team-explorer-tile-visual"
                          aria-label={material.name}
                          aria-pressed={isFolder ? undefined : isChecked}
                          disabled={isAttached || unavailable !== null}
                          onClick={() => press(material)}
                        >
                          {picture ? (
                            <FadeImage
                              src={picture}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              onError={() => {
                                // One more try under a fresh address, as the explorer's tiles do.
                                if (
                                  retryTileOnce(
                                    teamId,
                                    material.id,
                                    `${material.id}:${session?.expiresAt ?? ''}`,
                                    tileRetried
                                  )
                                ) {
                                  setRetry(value => value + 1);
                                  return;
                                }
                                setBroken(current => new Set(current).add(material.id));
                              }}
                            />
                          ) : (
                            <span className="team-explorer-tile-icon" aria-hidden="true">
                              {isFolder ? (
                                <Folder size={32} strokeWidth={ICON_STROKE} />
                              ) : (
                                <MediaIcon category={material.category} />
                              )}
                            </span>
                          )}
                          {material.category === 'video' && picture && (
                            <span className="team-explorer-tile-play" aria-hidden="true">
                              <svg viewBox="0 0 24 24" focusable="false">
                                <path d="M9 7.4v9.2l7.4-4.6z" fill="currentColor" />
                              </svg>
                            </span>
                          )}
                        </Button>
                        {isChecked && (
                          <span className="team-explorer-tile-check" aria-hidden="true">
                            <Check size={16} strokeWidth={ICON_STROKE} />
                          </span>
                        )}
                        <div className="team-explorer-tile-caption">
                          <span className="team-explorer-tile-name" title={material.name}>
                            {displayName(material, 2)}
                          </span>
                          <MaterialTagChips
                            teamId={teamId}
                            materialId={material.id}
                            labels={material.labels}
                          />
                          {note !== null && (
                            <span className="team-explorer-tile-facts">
                              {note}
                              {sizeOf(material)}
                            </span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              {!placeholder && !error && shown.length > 0 && view === 'list' && (
                <ul className="team-task-picker-results team-task-picker-folder-results">
                  {shown.map(material => {
                    const isFolder = material.kind === 'folder';
                    const isAttached = attachedMaterialIds.has(material.id);
                    const selectedMaterial = selected.has(material.id);
                    const thumbnail = details(material) ? pictureOf(material) : null;
                    const unavailable =
                      !isFolder && !selectedMaterial && unavailableWith
                        ? unavailableWith(material, [...selected.values()])
                        : null;
                    const note = isAttached
                      ? t('teamTaskAttachmentAlreadyAdded')
                      : unavailable
                        ? unavailable
                        : isFolder
                          ? null
                          : found && pathOf
                            ? `${pathOf(material.parentFolderId)} · ${t(CATEGORY_LABEL[material.category ?? 'other'])}`
                            : t(CATEGORY_LABEL[material.category ?? 'other']);
                    return (
                      <li key={material.id}>
                        <Button
                          variant="ghost"
                          block
                          className={`team-task-picker-row ${selectedMaterial ? 'is-selected' : ''} ${
                            isAttached ? 'is-attached' : ''
                          } ${isFolder ? 'is-folder' : ''}`.trim()}
                          // The drawn name may be cut, so the row is named with the whole one.
                          aria-label={
                            isFolder
                              ? undefined
                              : details(material)
                                ? material.name + sizeOf(material)
                                : [material.name, note].filter(Boolean).join(' ')
                          }
                          title={isFolder ? undefined : material.name}
                          aria-pressed={isFolder ? undefined : selectedMaterial}
                          disabled={isAttached || unavailable !== null}
                          onClick={() => press(material)}
                        >
                          <span className="team-task-picker-item-type" aria-hidden="true">
                            {isFolder ? (
                              <Folder size={18} strokeWidth={ICON_STROKE} />
                            ) : thumbnail ? (
                              <FadeImage
                                src={thumbnail}
                                alt=""
                                className="size-8 object-cover"
                                loading="lazy"
                                onError={() =>
                                  setBroken(current => new Set(current).add(material.id))
                                }
                              />
                            ) : (
                              <MediaIcon category={material.category} />
                            )}
                          </span>
                          <span className="team-task-picker-item-copy">
                            <strong>{displayName(material, 1)}</strong>
                            {note !== null && (
                              <small>
                                {note}
                                {sizeOf(material)}
                              </small>
                            )}
                          </span>
                          <MaterialTagChips
                            teamId={teamId}
                            materialId={material.id}
                            labels={material.labels}
                          />
                          <span className="team-task-picker-check" aria-hidden="true">
                            {isFolder ? (
                              <ChevronRight size={14} strokeWidth={ICON_STROKE} />
                            ) : selectedMaterial ? (
                              <Check size={14} strokeWidth={ICON_STROKE} />
                            ) : null}
                          </span>
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <div className="team-dialog-actions team-task-picker-dialog-actions">
              <Button type="button" variant="ghost" onClick={close}>
                {t('teamCancel')}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={selected.size === 0}
                onClick={() => {
                  stage([...selected.values()]);
                  close();
                }}
              >
                <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                {confirmLabel
                  ? confirmLabel(selected.size)
                  : t('teamTaskAddSelected', { count: selected.size })}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
