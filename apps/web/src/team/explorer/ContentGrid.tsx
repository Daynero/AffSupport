import { useAgentMode } from '../../lib/agent-mode';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  LandingRenderPointer,
  RenderArtifactRef,
  TeamMaterialRow,
  ThumbnailSession
} from '@video-compressor/shared';
import type { TeamMaterialSummary } from '../../api/team';
import {
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  FadeImage,
  IconButton,
  LoadingState,
  Popover,
  Reveal
} from '../../components/ui/index';
import { ICON_STROKE } from '../../components/icons';
import { ExternalLink, FolderOpen, Paperclip } from 'lucide-react';
import { useI18n, type TranslationKey } from '../../i18n';
import { OpenLinkMark } from '../materials/OpenLinkMark';
import { QueueMark } from './QueueMark';
import { RankEmblem } from '../ranks/RankEmblem';
import { RankFacts } from '../ranks/RankFacts';
import {
  carriesRank,
  emptyRank,
  freshnessOf,
  leagueOf,
  type CreativeRank
} from '../ranks/creativeRanks';
import type { CreativeRanksState } from '../ranks/useCreativeRanks';
import { placeholderCount } from './placeholderCount';
import { displayedSize, formatDate } from '../../format';
import { isR2Space, spaceMaterialOf, spaceMaterialUrl } from '../../api/space-storage';
import { forgetSpaceMediaUrl } from '../storage/spaceMediaUrls';
import { retryTileOnce } from './tileRetry';
import { TileHoverFrames } from './TileHoverFrames';
import { useSpriteRecipesVersion } from '../storage/spriteRecipes';
import { KIND_REASON, kindLabelKey, previewSummary } from './rowKinds';
import { knownBroken, markBroken } from './brokenPictures';
import { ExplorerKindIcon } from './ExplorerKindIcon';
import { KindNote } from './KindNote';
import { useMaterialDrag } from './materialDrag';
import { suppressShiftTextSelection, useRowPress } from './useSelectionGestures';
import type { Modifiers } from './selectionGestures';
import { RowActions, type RowActionsProps } from './RowActions';
import { RowName } from './RowName';
import { useReturnToViewedFile } from './useReturnToViewedFile';
import { useExplorer } from './ExplorerProvider';
import { MorePages } from './MorePages';
import { MaterialTags } from '../labels/MaterialTags';
import type { FolderPageClient, FolderPageState } from './useFolderPage';
import { useThumbnailSession, type ThumbnailSessionClient } from './useThumbnailSession';
import { rememberPreviewPoster } from '../preview/previewPoster';

/**
 * Tiles (011, FR-014/FR-016): a prepared image or video shows its provider
 * thumbnail through the team's one session; a landing shows the first segment
 * of its render; everything else shows its kind and, where Soty cannot open
 * it, the one-line reason. Nothing here asks the provider directly.
 */
export interface ContentGridClient extends FolderPageClient, ThumbnailSessionClient {
  listLandingRenders?: (
    teamId: string,
    materialIds: string[],
    preset: string
  ) => Promise<LandingRenderPointer[]>;
  landingRenderImageUrl?: (artifact: RenderArtifactRef, segment: number) => string;
}

const RENDER_LABEL: Record<NonNullable<TeamMaterialRow['landingRender']>['state'], TranslationKey> =
  {
    ready: 'teamExplorerRenderReady',
    rendering: 'teamExplorerRenderRendering',
    stale: 'teamExplorerRenderStale',
    failed: 'teamExplorerRenderFailed',
    none: 'teamExplorerRenderNone'
  };

export function ContentGrid({
  client,
  page,
  rows = page.rows,
  onPreview,
  actions,
  canTag = false,
  emptyAction,
  emptyState,
  expectedCount,
  onDropMaterials,
  companionRows,
  partialId,
  ranks
}: {
  client: ContentGridClient;
  /** The folder's rows, held by the shell so one listing serves everything. */
  page: FolderPageState;
  /**
   * The rows to draw, already in order (024).
   *
   * The shell sorts once — it has to, because the arrow keys walk the list in
   * the order the reader sees — and this used to sort the same array again on
   * every render with the same comparator. Two sorts that agreed by accident:
   * the day they stopped agreeing, Down would have moved to a different row
   * from the one below.
   *
   * Defaults to the page's own rows so this view can still be rendered on its
   * own — by a test, or by a surface that has no sort of its own — without
   * having to know what order the shell would have put them in.
   */
  rows?: readonly TeamMaterialRow[];
  onPreview?: (material: TeamMaterialSummary) => void;
  actions?: RowActionsProps;
  /** Whoever may edit may put tags on, from the tile itself (081). */
  canTag?: boolean;
  /**
   * The control that fills an empty folder — the shell's own Add files, since
   * that is where the file input lives. Absent for a member who may not upload,
   * which is the same rule as the toolbar's (FR-021, FR-004).
   */
  emptyAction?: ReactNode;
  emptyState?: 'uploading' | 'syncing' | 'unchecked';
  /** What the tree already counts in this folder: the placeholder draws that many, not a fixed
      handful (owner, 25.11 — three bright bars over a folder of six read as wrong). */
  expectedCount?: number | null;
  /** An unconfirmed catalog is not an empty folder. */
  /** Each video's own files — its text, its catalogs — listed on its tile (024, US25). */
  companionRows?: ReadonlyMap<string, readonly TeamMaterialRow[]>;
  /** The video whose files are not all read yet: its count is shown as a lower bound. */
  partialId?: string | null;
  /** Files dropped on a folder here move into it; absent for a reader who may not move them. */
  onDropMaterials?: (folderDriveId: string, materialIds: string[]) => void;
  /** 059 — the videos' honey leagues; nothing is drawn until the first answer. */
  ranks?: CreativeRanksState;
}) {
  const { t } = useI18n();
  const { teamId, openFolder, selectedId, select, selectedIds, toggleSelected } = useExplorer();
  useReturnToViewedFile();
  const drag = useMaterialDrag({ selectedIds, rows, onDropMaterials });
  const press = useRowPress(rows);
  /*
   * The page comes from the shell, which is the only place that can hold it:
   * this component used to run its own `useFolderPage` with the same arguments,
   * so every folder was listed twice and only this copy ever paged. Everything
   * the shell decides — the preview pane, the arrow keys, Delete, the upload's
   * name-clash check — read the shell's copy, which stopped at the first
   * hundred rows and never grew.
   */
  const session = useThumbnailSession({ teamId, client });
  /* 057: a space on R2 makes its own pictures; one still on its way says so (T047). */
  const onR2 = isR2Space(teamId);
  const landingIds = useMemo(
    () =>
      page.rows
        .filter(row => row.kind === 'landing' && row.landingRender?.state === 'ready')
        .map(row => row.id),
    [page.rows]
  );
  const [renders, setRenders] = useState<Map<string, RenderArtifactRef>>(new Map());

  // One render-token read per page of ready landings.
  useEffect(() => {
    if (landingIds.length === 0 || !client.listLandingRenders) {
      setRenders(new Map());
      return;
    }
    let active = true;
    void client
      .listLandingRenders(teamId, landingIds, 'default')
      .then(pointers => {
        if (!active) return;
        const next = new Map<string, RenderArtifactRef>();
        for (const pointer of pointers) {
          if (pointer.state === 'ready' && pointer.artifact)
            next.set(pointer.materialId, pointer.artifact);
        }
        setRenders(next);
      })
      .catch(() => {
        if (active) setRenders(new Map());
      });
    return () => {
      active = false;
    };
  }, [client, landingIds, teamId]);

  return (
    <section className="team-explorer-content" aria-labelledby="team-explorer-grid-title">
      <div className="team-explorer-content-heading">
        <h2 id="team-explorer-grid-title" className="visually-hidden">
          {t('teamMaterials')}
        </h2>
        {/* No "Items: N" (024, FR-096): the tree beside it already counts the folder. */}
      </div>
      {/* What failed, and the one thing that may fix it (070, FR-009): the folder is read
          again. It said what failed and left the reader to find a refresh. */}
      {page.error && (
        <ErrorState
          message={t('teamExplorerLoadFailed')}
          onRetry={() => void page.reload()}
          retryLabel={t('tryAgain')}
        />
      )}
      {/* One sentence, centred in a content area that keeps its shape. It was
          "Елементів: 0" and "Ця папка порожня." stacked flush left, saying the
          same thing twice above a card that had collapsed to a strip. */}
      {!page.error && page.rows.length === 0 && !page.loading && (
        <EmptyState
          className="team-explorer-empty"
          icon={<FolderOpen size={26} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          title={t(
            emptyState === 'uploading'
              ? 'teamExplorerAddingContents'
              : emptyState === 'syncing'
                ? 'teamExplorerSyncingContents'
                : emptyState === 'unchecked'
                  ? 'teamExplorerUncheckedContents'
                  : 'teamExplorerEmpty'
          )}
          action={emptyState ? undefined : emptyAction}
        />
      )}
      {/* Tiles stand in for tiles (058): rows here made the grid change shape twice. */}
      <Reveal
        busy={
          (page.loading && page.rows.length === 0) ||
          (rows.length === 0 && page.hasMore && !page.error)
        }
        placeholder={
          placeholderCount(expectedCount, 8) > 0 && (
            <LoadingState
              label={t('teamMaterialsLoading')}
              shape="tile"
              count={placeholderCount(expectedCount, 8)}
              className="team-explorer-grid team-explorer-placeholder"
            />
          )
        }
      >
        {(() => {
          const tiles = (list: readonly TeamMaterialRow[]) =>
            list.map(row => (
              <Tile
                key={row.id}
                row={row}
                onR2={onR2}
                session={session}
                client={client}
                render={renders.get(row.id) ?? null}
                selected={selectedId === row.id}
                checked={selectedIds.has(row.id)}
                drag={drag.dragProps(row)}
                dropTarget={drag.dropTarget === row.id}
                onOpenFolder={openFolder}
                onSelect={select}
                onPress={press}
                onToggle={toggleSelected}
                onPreview={onPreview}
                actions={actions}
                canTag={canTag}
                companions={companionRows?.get(row.id) ?? NO_COMPANIONS}
                moreCompanions={row.id === partialId}
                rank={
                  ranks?.known && carriesRank(row)
                    ? (ranks.ranks.get(row.id) ?? emptyRank(row.id))
                    : null
                }
                rankNow={ranks?.now ?? 0}
                rankLine={Boolean(ranks) && carriesRank(row)}
                companionSelected={Boolean(
                  companionRows?.get(row.id)?.some(companion => companion.id === selectedId)
                )}
              />
            ));
          // Folders stand in their own strip above the files (090, FR-030) — but only when the
          // order already puts them first. With "folders first" turned off the arrow keys walk
          // the rows as sorted, and a strip that reordered them would send Down somewhere else.
          const folderCount = rows.findIndex(row => row.kind !== 'folder');
          const lead = folderCount === -1 ? rows.length : folderCount;
          const separate = lead > 0 && rows.slice(lead).every(row => row.kind !== 'folder');
          if (!separate) {
            return (
              <ul className="team-explorer-grid" role="list">
                {tiles(rows)}
              </ul>
            );
          }
          return (
            <>
              <ul className="team-explorer-folders" role="list">
                {tiles(rows.slice(0, lead))}
              </ul>
              {lead < rows.length && (
                <ul className="team-explorer-grid" role="list">
                  {tiles(rows.slice(lead))}
                </ul>
              )}
            </>
          );
        })()}
      </Reveal>
      <MorePages
        hasMore={page.hasMore}
        loaded={page.rows.length}
        loading={page.loading}
        onLoadMore={() => void page.loadMore()}
      />
    </section>
  );
}

function Tile({
  row,
  onR2 = false,
  session,
  client,
  render,
  selected,
  checked,
  onOpenFolder,
  onSelect,
  onPress,
  onToggle,
  onPreview,
  actions,
  canTag = false,
  drag,
  dropTarget,
  companions = NO_COMPANIONS,
  moreCompanions = false,
  companionSelected = false,
  rank = null,
  rankNow = 0,
  rankLine = false
}: {
  row: TeamMaterialRow;
  /** The space keeps its files on R2 (057): its pictures are its own, and kept by address. */
  onR2?: boolean;
  drag: ReturnType<ReturnType<typeof useMaterialDrag>['dragProps']>;
  dropTarget: boolean;
  session: ThumbnailSession | null;
  client: ContentGridClient;
  render: RenderArtifactRef | null;
  selected: boolean;
  checked: boolean;
  onOpenFolder: (folderId: string) => void;
  onSelect: (materialId: string | null) => void;
  /** A press in the file manager's grammar: plain focuses, ⌘/Ctrl toggles, Shift takes a run. */
  onPress: (row: TeamMaterialRow, modifiers: Modifiers) => void;
  onToggle: (row: TeamMaterialRow) => void;
  onPreview?: (material: TeamMaterialSummary) => void;
  actions?: RowActionsProps;
  canTag?: boolean;
  /** Its own files, listed from a badge on the picture (024, US25). */
  companions?: readonly TeamMaterialRow[];
  moreCompanions?: boolean;
  /** 059 — a video's league, or null where none is drawn. */
  rank?: CreativeRank | null;
  rankNow?: number;
  /** The tile keeps a line for the rank's facts, whether they are known yet or not. */
  rankLine?: boolean;
  /** The file open in the pane is one of them: the tile says whose it is. */
  companionSelected?: boolean;
}) {
  // A sprite made again (recipe 2) has an address of its own: build it again when told.
  useSpriteRecipesVersion();
  const { t, language } = useI18n();
  const { nodeOf } = useExplorer();
  /* Everything inside a folder, as the tree counts it; nothing is shown when it is empty. */
  const folderNode = row.kind === 'folder' ? nodeOf(row.driveFileId) : null;
  const folderCount = folderNode ? folderNode.childFolderCount + folderNode.childFileCount : 0;
  const pictureKey = `${row.id}:${row.driveVersion}${onR2 ? `:${session?.expiresAt ?? ''}` : ''}`;
  const tileRetried = useRef<string | null>(null);
  const [broken, setBroken] = useState(() => knownBroken(pictureKey));
  /** It failed while this tile was on screen: the icon arrives, rather than was there. */
  const [fellBack, setFellBack] = useState(false);
  /** A refused R2 picture is asked for once more under a fresh address; this re-renders it. */
  const [, setRetry] = useState(0);
  /** The sprite's one retry under a fresh address (T123); a clip without one stops there. */
  const spriteRetried = useRef(false);
  const previewStartUrl = useCallback(
    async () => (await spaceMaterialUrl({ teamId: row.teamId, materialId: row.id })).url,
    [row.teamId, row.id]
  );
  useEffect(() => {
    setBroken(knownBroken(pictureKey));
    setFellBack(false);
  }, [pictureKey]);
  const rankLeague = rank ? leagueOf(rank.rankCredit) : null;

  const thumbnail =
    !broken && session && row.thumbnailReady && (row.kind === 'image' || row.kind === 'video')
      ? client.thumbnailUrl(session, row.id)
      : null;
  const renderImage =
    !broken && render && client.landingRenderImageUrl
      ? client.landingRenderImageUrl(render, 0)
      : null;
  const image = thumbnail ?? renderImage;
  // A landing's picture is its own render; Drive's thumbnail has nothing to
  // add, so "no thumbnail in Google Drive yet" under a rendered page is noise.
  /*
   * Who is missing, when a picture is (077). A video Drive made no thumbnail for, and an R2
   * file the uploading browser could not read, both get their picture from Soty on a
   * computer and from nobody else. With Soty away the tile said "Google Drive gave no
   * thumbnail" or "preview on its way" — one blames a third party, the other promises
   * something nobody is making. It says who will make it.
   */
  const agentMode = useAgentMode();
  const sotyAway = agentMode !== 'ready' && agentMode !== 'pending';
  const sotyMakesPoster =
    sotyAway && !onR2 && row.kind === 'video' && row.previewState === 'unavailable';
  const reason =
    KIND_REASON[row.kind] ??
    (sotyMakesPoster
      ? ('teamExplorerPreviewBySoty' as TranslationKey)
      : row.kind !== 'landing' && row.previewState === 'unavailable' && row.previewReason
        ? (`teamExplorerThumbnail_${row.previewReason}` as TranslationKey)
        : undefined);
  /* 057 (FR-038): an R2 picture or video whose pictures are still being made — by an agent,
     for a format the uploading browser could not read. The file itself is already there. */
  const previewPending =
    onR2 &&
    !image &&
    row.previewState === 'pending' &&
    (row.kind === 'image' || row.kind === 'video');

  const open = () => {
    if (row.kind === 'folder') onOpenFolder(row.driveFileId);
    else onPreview?.(previewSummary(row));
  };

  return (
    <li
      className={`team-explorer-tile is-${row.kind}${selected ? ' is-selected' : ''}${
        checked ? ' is-checked' : ''
      }${dropTarget ? ' is-drop-target' : ''}${companionSelected ? ' has-selected-companion' : ''}`}
      data-material-id={row.id}
      aria-selected={selected}
      {...drag}
      onMouseDown={suppressShiftTextSelection}
      onClick={event => onPress(row, event)}
      onDoubleClick={open}
    >
      <Button
        variant="ghost"
        className="team-explorer-tile-visual"
        /* The list's own keys walk the files; a tab stop on each name would take Space and Enter. */
        tabIndex={-1}
        aria-label={t('teamExplorerOpenNamed', { name: row.name })}
        /*
         * One press chooses, two open — a folder as much as a file (the owner,
         * 024: "the same for every file"). A folder that opened on the first
         * press could not be selected to act on at all, and the list and the
         * grid disagreed about which gesture meant what.
         */
        onClick={event => {
          event.stopPropagation();
          onPress(row, event);
        }}
      >
        {/* A double press reaches the tile's own, which opens. */}
        {image ? (
          <FadeImage
            src={image}
            alt=""
            loading="lazy"
            decoding="async"
            // The viewer opens in this picture's shape, on this picture (070, phase 9е).
            onLoad={event => {
              if (row.kind === 'video') rememberPreviewPoster(row.id, event.currentTarget);
            }}
            onError={() => {
              // An R2 picture's kept address may carry a grant the browser's cache no longer
              // covers: forget it once and take the next from the current grant (T051).
              if (retryTileOnce(row.teamId, row.id, pictureKey, tileRetried)) {
                setRetry(value => value + 1);
                return;
              }
              markBroken(pictureKey);
              setBroken(true);
              setFellBack(true);
            }}
          />
        ) : (
          <span
            className={`team-explorer-tile-icon${fellBack ? ' is-fallback' : ''}${
              previewPending ? ' is-pending' : ''
            }`}
            aria-hidden={previewPending || row.kind === 'folder' ? undefined : 'true'}
          >
            <ExplorerKindIcon kind={row.kind} teamId={row.teamId} id={row.id} />
            {previewPending && (
              <span className="team-explorer-tile-pending">
                {t(sotyAway ? 'teamExplorerPreviewBySoty' : 'teamExplorerPreviewPending')}
              </span>
            )}
          </span>
        )}
        {/* 057 T123: an R2 video's frames under the pointer, from its sprite. */}
        {onR2 && row.kind === 'video' && thumbnail && session && client.spriteUrl && (
          <TileHoverFrames
            url={client.spriteUrl(session, row.id)}
            startUrl={previewStartUrl}
            onUnavailable={() => {
              const contentId = spaceMaterialOf(row.teamId, row.id)?.contentId;
              if (spriteRetried.current || !contentId) return;
              spriteRetried.current = true;
              if (forgetSpaceMediaUrl(row.teamId, contentId, 'sprite'))
                setRetry(value => value + 1);
            }}
          />
        )}
        {row.kind === 'video' && image && (
          <span className="team-explorer-tile-play" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false">
              <path d="M9 7.4v9.2l7.4-4.6z" fill="currentColor" />
            </svg>
          </span>
        )}
      </Button>
      {companions.length > 0 && (
        <TileCompanions
          owner={row}
          rows={companions}
          more={moreCompanions}
          onSelect={onSelect}
          onPreview={onPreview}
        />
      )}
      {rankLeague && rank && (
        // Bottom right of the picture, always (070, phase 9е): top left it shared a corner with
        // the checkbox and had to step aside whenever the tile was pointed at or chosen — the
        // owner: "if it gets in the way of selection, just move it". Nothing else lives there:
        // the checkbox and the menu hold the top, the companions' count the bottom left.
        // A picture, not a control — presses go to the tile beneath.
        <span className="team-explorer-tile-badge-layer creative-rank-tile-layer">
          <RankEmblem
            league={rankLeague}
            freshness={freshnessOf(rank.lastLaunchedAt, rankNow)}
            size="tile"
          />
        </span>
      )}
      {/* Selection and the menu sit over the picture, the way every file
          manager puts them: out of the caption, where they competed with the
          name, and out of the flow, where the bare checkbox floated loose. */}
      {/* The inventory's checkbox on the picture (070, phase 8б); its plate keeps the press to
          itself, so ticking never also selects or opens the tile. */}
      <div className="team-explorer-tile-check" onClick={event => event.stopPropagation()}>
        <Checkbox
          size="sm"
          aria-label={t('teamExplorerSelectNamed', { name: row.name })}
          checked={checked}
          onChange={() => onToggle(row)}
        />
      </div>
      {actions && (
        <div className="team-explorer-tile-actions" onClick={event => event.stopPropagation()}>
          <RowActions {...actions} row={row} />
        </div>
      )}
      <div className="team-explorer-tile-caption">
        <span className="team-explorer-tile-name" title={row.name}>
          <RowName row={row} actions={actions}>
            {row.name}
          </RowName>
        </span>
        {/* One quiet line under the name, as Drive and Frame.io draw it (024):
            the picture already says "image" or "video", so the kind is named
            only where there is no picture; then size and date. Tags, when there
            are some, take their own line above it (081). */}
        <span className="team-explorer-tile-meta">
          <MaterialTags teamId={row.teamId} material={row} labels={row.labels} canEdit={canTag} />
          {row.kind !== 'folder' && <QueueMark id={row.id} />}
          <span className="team-explorer-tile-facts">
            {[
              row.kind === 'folder' && folderCount > 0 ? String(folderCount) : null,
              image || row.kind === 'folder' ? null : t(kindLabelKey(row)),
              row.kind === 'folder' ? null : displayedSize(row.sizeBytes, row.mimeType, language),
              row.modifiedAt ? formatDate(row.modifiedAt, language) : null
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {row.kind !== 'folder' && <OpenLinkMark teamId={row.teamId} id={row.id} />}
        </span>
        {row.kind === 'landing' && row.landingRender && (
          <span className={`team-explorer-tile-render is-${row.landingRender.state}`}>
            {t(RENDER_LABEL[row.landingRender.state])}
          </span>
        )}
        {/* The ranks answer after the rows: their line is held from the start, or every row of
            tiles below moved down by it when they came. */}
        {rankLine && (
          <span className="team-explorer-tile-rank">
            {rank && <RankFacts rank={rank} now={rankNow} quietWhenNever />}
          </span>
        )}
        {reason && <KindNote text={t(reason)} />}
      </div>
    </li>
  );
}

const NO_COMPANIONS: readonly TeamMaterialRow[] = [];

/** What a companion is, in a word: the name says "catalog", the kind says "transcript". */
function companionLabel(row: TeamMaterialRow): TranslationKey {
  if (/_catalog$/iu.test(row.name.trim())) return 'teamExplorerCompanionCatalog';
  return kindLabelKey(row);
}

/**
 * A video's own files, on its tile (024, US25).
 *
 * The list unfolds them as rows under the video, which a list can do for free. A grid cannot: the
 * first attempt was a line of micro text under the caption — nobody saw it, and it made that one
 * tile taller than its row — and pressing it dealt the catalogs out as full-size grey tiles that
 * pushed every video after them down and looked like strangers in the folder.
 *
 * So the tile carries a badge on its picture — a paperclip and a count, where Frame.io puts a
 * version stack's — and the badge opens a short list anchored to the tile. Nothing in the grid
 * moves. A press on a line chooses that file, so the pane beside the grid shows what it is and
 * everything that can be done with it; two presses, or the arrow, open it.
 */
function TileCompanions({
  owner,
  rows,
  more,
  onSelect,
  onPreview
}: {
  owner: TeamMaterialRow;
  rows: readonly TeamMaterialRow[];
  more: boolean;
  onSelect: (id: string) => void;
  onPreview?: (material: TeamMaterialSummary) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const badge = useRef<HTMLButtonElement>(null);
  const count = more ? `${rows.length}+` : rows.length;
  const label = t('teamExplorerCompanions', { count });

  return (
    <>
      {/* The picture's own box, laid over it: the badge sits in the picture's corner without
          being inside the button that is the picture. */}
      <span
        className="team-explorer-tile-badge-layer"
        /* A double press on the badge is two presses on the badge, not "open the video". */
        onDoubleClick={event => event.stopPropagation()}
      >
        <Button
          ref={badge}
          size="xs"
          variant="ghost"
          className="team-explorer-tile-badge"
          aria-label={`${owner.name}: ${label}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={label}
          leading={<Paperclip size={14} strokeWidth={ICON_STROKE} />}
          onClick={event => {
            event.stopPropagation();
            setOpen(value => !value);
          }}
        >
          {count}
        </Button>
      </span>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={badge}
        placement="bottom-start"
        frequent
        label={label}
        className="team-explorer-companions"
      >
        <p className="team-explorer-companions-title">{t('teamExplorerCompanionsOf')}</p>
        <ul role="list" onClick={event => event.stopPropagation()}>
          {rows.map(row => (
            <li key={row.id} onDoubleClick={() => onPreview?.(previewSummary(row))}>
              <Button
                variant="ghost"
                className="team-explorer-companion"
                onClick={() => {
                  onSelect(row.id);
                  setOpen(false);
                }}
              >
                <ExplorerKindIcon kind={row.kind} teamId={row.teamId} id={row.id} />
                <span className="team-explorer-companion-copy">
                  <span className="team-explorer-companion-name" title={row.name}>
                    {row.name}
                  </span>
                  <span className="team-explorer-companion-kind">{t(companionLabel(row))}</span>
                </span>
              </Button>
              {onPreview && (
                <IconButton
                  size="sm"
                  className="team-explorer-companion-open"
                  label={t('teamExplorerOpenNamed', { name: row.name })}
                  onClick={() => {
                    onPreview(previewSummary(row));
                    setOpen(false);
                  }}
                >
                  <ExternalLink size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      </Popover>
    </>
  );
}
