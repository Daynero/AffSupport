import type { ReactNode } from 'react';
import type { TeamMaterialRow, ThumbnailSession } from '@video-compressor/shared';
import type { TeamMaterialSummary } from '../../api/team';
import {
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  LoadingState,
  Reveal,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../components/ui/index';
import { ICON_STROKE } from '../../components/icons';
import { FolderOpen, Paperclip } from 'lucide-react';
import { useI18n } from '../../i18n';
import { OpenLinkMark } from '../materials/OpenLinkMark';
import { QueueMark } from './QueueMark';
import { displayedSize, formatDate } from '../../format';
import { KIND_REASON, PREVIEWABLE_KINDS, kindLabelKey, previewSummary } from './rowKinds';
import { useExplorer } from './ExplorerProvider';
import { MorePages } from './MorePages';
import { sortByColumn, type ExplorerSort, type SortKey } from './sort';
import type { FolderPageState } from './useFolderPage';
import { ExplorerKindIcon } from './ExplorerKindIcon';
import { RowThumbnail, hasRowPicture } from './RowThumbnail';
import { useThumbnailSession, type ThumbnailSessionClient } from './useThumbnailSession';
import { KindNote } from './KindNote';
import { companionOf } from './companions';
import { useMaterialDrag } from './materialDrag';
import { suppressShiftTextSelection, useRowPress } from './useSelectionGestures';
import type { Modifiers } from './selectionGestures';
import { RowActions, type RowActionsProps } from './RowActions';
import { RowName } from './RowName';
import { useReturnToViewedFile } from './useReturnToViewedFile';
import { MaterialTags } from '../labels/MaterialTags';
import { RankEmblem } from '../ranks/RankEmblem';
import { launchCountText, rankFactsText } from '../ranks/RankFacts';
import {
  carriesRank,
  emptyRank,
  freshnessOf,
  leagueOf,
  type CreativeRank
} from '../ranks/creativeRanks';
import type { CreativeRanksState } from '../ranks/useCreativeRanks';
import { placeholderCount } from './placeholderCount';

/**
 * The open folder's rows (011, FR-009/FR-010): first screen and total at once,
 * more on request, folders first. Every row shows its kind; a kind Soty cannot
 * open says why instead of pretending.
 */
export function ContentList({
  page,
  client,
  rows = page.rows,
  onPreview,
  actions,
  canTag = false,
  emptyAction,
  emptyState,
  expectedCount,
  companionCounts,
  partialId,
  openedCompanions,
  onToggleCompanions,
  onDropMaterials,
  ranks,
  sort,
  onSortChange
}: {
  /** The folder's rows, held by the shell so one listing serves everything. */
  page: FolderPageState;
  /**
   * Where the pictures come from. A name is introduced by a small picture of its file, the
   * tile's own, when this is given; without it every row keeps its kind icon.
   */
  client?: ThumbnailSessionClient;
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
  /** Per-row file actions; absent when the member may do nothing (011, FR-025). */
  actions?: RowActionsProps;
  /** Whoever may edit may put tags on, from the row itself (081). */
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
  /** How many companions each video holds, folded away until opened (024, US25). */
  companionCounts?: ReadonlyMap<string, number>;
  /** The video whose files are not all read yet: its count is shown as a lower bound. */
  partialId?: string | null;
  openedCompanions?: ReadonlySet<string>;
  onToggleCompanions?: (rowId: string) => void;
  /** Files dropped on a folder here move into it; absent for a reader who may not move them. */
  onDropMaterials?: (folderDriveId: string, materialIds: string[]) => void;
  /** 059 — the videos' honey leagues; a row shows one only once the video was launched. */
  ranks?: CreativeRanksState;
  /** The order the rows are in, and the way to change it from a header (070, FR-005). */
  sort?: ExplorerSort;
  onSortChange?: (sort: ExplorerSort) => void;
}) {
  const { t } = useI18n();
  const { teamId, openFolder, selectedId, selectedIds, toggleSelected } = useExplorer();
  useReturnToViewedFile();
  const drag = useMaterialDrag({ selectedIds, rows, onDropMaterials });
  /* The team's one thumbnail session, shared with the tiles: asked for only when some row here
     has a picture to show. */
  const pictures = Boolean(client) && rows.some(hasRowPicture);
  const session = useThumbnailSession({
    teamId,
    client: client ?? NO_PICTURES,
    enabled: pictures
  });
  /* Names start at one x down the list (070): when any video here holds its own files, every
     row keeps the expander's slot, the rows without one an empty slot of the same width. */
  const expanderSlot =
    Boolean(onToggleCompanions) &&
    (rows.some(row => (companionCounts?.get(row.id) ?? 0) > 0) ||
      // Kept from the first page on while a video's files wait for it: no sideways step later.
      (page.hasMore && page.rows.some(row => companionOf(row) !== null)));
  /* The rank's column is named, and drawn only where a file on the page has earned one: a
     column of videos that were never launched was a header over nothing (090, FR-037). */
  const rankColumn =
    Boolean(ranks?.known) &&
    rows.some(
      row => carriesRank(row) && leagueOf(ranks?.ranks.get(row.id)?.rankCredit ?? 0) !== null
    );
  const press = useRowPress(rows);
  const sortable = (key: SortKey) =>
    sort && onSortChange
      ? {
          sort:
            sort.key !== key
              ? ('none' as const)
              : sort.direction === 'asc'
                ? ('ascending' as const)
                : ('descending' as const),
          onSort: () => onSortChange(sortByColumn(sort, key))
        }
      : {};
  /*
   * The page comes from the shell, which is the only place that can hold it:
   * this component used to run its own `useFolderPage` with the same arguments,
   * so every folder was listed twice and only this copy ever paged. Everything
   * the shell decides — the preview pane, the arrow keys, Delete, the upload's
   * name-clash check — read the shell's copy, which stopped at the first
   * hundred rows and never grew.
   */

  return (
    <section className="team-explorer-content" aria-labelledby="team-explorer-content-title">
      <div className="team-explorer-content-heading">
        <h2 id="team-explorer-content-title" className="visually-hidden">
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
      <Reveal
        busy={
          (page.loading && page.rows.length === 0) ||
          (rows.length === 0 && page.hasMore && !page.error)
        }
        placeholder={
          placeholderCount(expectedCount, 4) > 0 && (
            <LoadingState
              label={t('teamMaterialsLoading')}
              shape="row"
              count={placeholderCount(expectedCount, 4)}
              className="team-explorer-placeholder"
            />
          )
        }
      >
        {rows.length > 0 && (
          <Table
            stickyHeader
            size="sm"
            className="team-explorer-rows"
            aria-labelledby="team-explorer-content-title"
          >
            {/* The columns were ruled to read as a table before they were one;
                now they are named, so a reader arriving at "17.2 MB" is told
                which column that is. */}
            <TableHeader>
              <TableHeaderCell className="team-explorer-row-check" />
              {/* The names sort the list (070, FR-005), through the same order the sort menu
                  sets: pressed, a column sorts; pressed again, the other way. */}
              <TableHeaderCell className="team-explorer-row-name" {...sortable('name')}>
                {t('teamExplorerSortName')}
              </TableHeaderCell>
              {/* The honey league and its launch count, under a name of their own (070): an
                  unlabelled number mid-row was a guess, and the column sorts like the rest. */}
              {/* A column no row of this page has anything in takes no room (090, FR-037). */}
              {rankColumn && (
                <TableHeaderCell className="team-explorer-row-rank" {...sortable('rank')}>
                  {t('teamExplorerColumnRank')}
                </TableHeaderCell>
              )}
              <TableHeaderCell className="team-explorer-row-kind" {...sortable('kind')}>
                {t('teamExplorerPaneKind')}
              </TableHeaderCell>
              <TableHeaderCell className="team-explorer-row-date" {...sortable('modified')}>
                {t('teamExplorerSortModified')}
              </TableHeaderCell>
              <TableHeaderCell className="team-explorer-row-meta" {...sortable('size')}>
                {t('teamExplorerPaneSize')}
              </TableHeaderCell>
              {actions && (
                <TableHeaderCell className="team-explorer-row-actions">
                  {/* Named for a screen reader; a sighted reader sees the "…" (Drive
                      does not caption its row actions either). */}
                  <span className="visually-hidden">{t('teamAccountColumnActions')}</span>
                </TableHeaderCell>
              )}
            </TableHeader>
            {rows.map(row => (
              <Row
                key={row.id}
                row={row}
                selected={selectedId === row.id}
                checked={selectedIds.has(row.id)}
                drag={drag.dragProps(row)}
                dropTarget={drag.dropTarget === row.id}
                onPress={press}
                onToggle={toggleSelected}
                onOpenFolder={openFolder}
                onPreview={onPreview}
                actions={actions}
                canTag={canTag}
                companions={companionCounts?.get(row.id) ?? 0}
                moreCompanions={row.id === partialId}
                companionsOpen={openedCompanions?.has(row.id) ?? false}
                onToggleCompanions={onToggleCompanions}
                nested={Boolean(companionOf(row))}
                expanderSlot={expanderSlot}
                rankColumn={rankColumn}
                rank={
                  ranks?.known && carriesRank(row)
                    ? (ranks.ranks.get(row.id) ?? emptyRank(row.id))
                    : null
                }
                rankNow={ranks?.now ?? 0}
                client={client}
                session={session}
                pictures={pictures}
              />
            ))}
          </Table>
        )}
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

/** Stands in for a client when the list is drawn without pictures; never asked. */
const NO_PICTURES: ThumbnailSessionClient = {
  mintThumbnailSession: () => Promise.reject(new Error('no pictures')),
  thumbnailUrl: () => null
};

function Row({
  row,
  selected,
  checked,
  onPress,
  onToggle,
  onOpenFolder,
  onPreview,
  actions,
  canTag = false,
  drag,
  dropTarget,
  companions = 0,
  moreCompanions = false,
  companionsOpen = false,
  onToggleCompanions,
  nested = false,
  expanderSlot = false,
  rankColumn = false,
  rank = null,
  rankNow = 0,
  client,
  session = null,
  pictures = false
}: {
  row: TeamMaterialRow;
  client?: ThumbnailSessionClient;
  /** Some row of the list shows a picture: the rows without one keep its slot. */
  pictures?: boolean;
  session?: ThumbnailSession | null;
  drag: ReturnType<ReturnType<typeof useMaterialDrag>['dragProps']>;
  dropTarget: boolean;
  selected: boolean;
  checked: boolean;
  /** A press in the file manager's grammar: plain focuses, ⌘/Ctrl toggles, Shift takes a run. */
  onPress: (row: TeamMaterialRow, modifiers: Modifiers) => void;
  onToggle: (row: TeamMaterialRow) => void;
  onOpenFolder: (folderId: string) => void;
  onPreview?: (material: TeamMaterialSummary) => void;
  actions?: RowActionsProps;
  canTag?: boolean;
  /** Its own companions, folded away (024, US25), and whether this row is one of them. */
  companions?: number;
  moreCompanions?: boolean;
  companionsOpen?: boolean;
  onToggleCompanions?: (rowId: string) => void;
  nested?: boolean;
  /** Some row of the list has an expander: this one keeps its slot, empty or not. */
  expanderSlot?: boolean;
  /** The list has a rank column at all; without one the cell is not drawn. */
  rankColumn?: boolean;
  rank?: CreativeRank | null;
  rankNow?: number;
}) {
  const { t, language } = useI18n();
  const rankLeague = rank ? leagueOf(rank.rankCredit) : null;
  const reason = KIND_REASON[row.kind];
  const previewable = PREVIEWABLE_KINDS.has(row.kind);
  const open = () => {
    if (row.kind === 'folder') onOpenFolder(row.driveFileId);
    else if (previewable) onPreview?.(previewSummary(row));
  };
  return (
    <TableRow
      /*
       * Two states, said two ways (024, FR-092). `selected` is where you are —
       * one row, the one the pane is describing and the arrows move from.
       * `is-checked` is what you are about to act on, which can be forty rows
       * and most of them off screen. The list said the second one only on the
       * tick box, so a checked row you had scrolled past looked exactly like a
       * row nobody had touched.
       */
      className={`team-explorer-row is-${row.kind}${checked ? ' is-checked' : ''}${dropTarget ? ' is-drop-target' : ''}`}
      data-material-id={row.id}
      selected={selected}
      interactive
      {...drag}
      /*
       * A file manager's own grammar: one press selects, two open. The name
       * used to be a button — a highlighted, underlined strip across most of
       * the row — so selecting a row meant finding the gap beside it, and every
       * press that missed opened something. The row is the target now, and
       * opening asks for the second press. Enter does it from the keyboard
       * (the shell's own handler), which is why nothing here is focusable.
       */
      /*
       * One grammar, in both views and for every row (024, FR-091): a press
       * selects, a second press opens — a folder too. Enter opens from the
       * keyboard (the shell's handler).
       */
      onMouseDown={suppressShiftTextSelection}
      onClick={event => onPress(row, event)}
      onDoubleClick={open}
    >
      {/* The inventory's checkbox, the one the search results tick (070, phase 8б); the cell
          keeps the press to itself, so ticking never also selects or opens the row. */}
      <TableCell className="team-explorer-row-check" onClick={event => event.stopPropagation()}>
        <Checkbox
          size="sm"
          className="team-explorer-row-box"
          aria-label={t('teamExplorerSelectNamed', { name: row.name })}
          checked={checked}
          onChange={() => onToggle(row)}
        />
      </TableCell>
      <TableCell className={`team-explorer-row-name${nested ? ' is-nested' : ''}`}>
        {companions > 0 && onToggleCompanions ? (
          /* The video's own files, on a press (024, US25). */
          <Button
            size="xs"
            variant="ghost"
            className="team-explorer-row-companions"
            aria-expanded={companionsOpen}
            aria-label={t(
              companionsOpen ? 'teamExplorerCompanionsHide' : 'teamExplorerCompanions',
              {
                count: moreCompanions ? `${companions}+` : companions
              }
            )}
            onClick={event => {
              event.stopPropagation();
              onToggleCompanions(row.id);
            }}
          >
            {/* The tile's own paperclip with its count (090, FR-037); the open state is
                said by aria-expanded and the aria-label, not by a second glyph. */}
            <Paperclip size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <span>{moreCompanions ? `${companions}+` : companions}</span>
          </Button>
        ) : expanderSlot ? (
          <span className="team-explorer-row-companions is-empty" aria-hidden="true" />
        ) : null}
        {/* Where the list shows pictures, every row keeps the picture's slot — a row with none
            (a folder, a document, a video still being prepared) centres its icon in it — so the
            names stay in one column. */}
        {client && hasRowPicture(row) ? (
          <RowThumbnail row={row} client={client} session={session} />
        ) : pictures ? (
          <span className="team-explorer-row-thumb is-icon">
            <ExplorerKindIcon kind={row.kind} teamId={row.teamId} id={row.id} />
          </span>
        ) : (
          <ExplorerKindIcon kind={row.kind} teamId={row.teamId} id={row.id} />
        )}{' '}
        <RowName row={row} actions={actions}>
          <Button
            variant="ghost"
            className="team-explorer-row-open"
            /* The list's own keys walk the files; a tab stop on each name would take Space and Enter. */
            tabIndex={-1}
            /* The name selects like the rest of the row, and opens on the
             second press like the rest of the row (024): it used to open on
             the first, so the same row did two things depending on where the
             press landed. */
            onClick={event => {
              event.stopPropagation();
              onPress(row, event);
            }}
          >
            {/* A double press reaches the row's own, which opens. */}
            {row.name}
          </Button>
        </RowName>
        {/* Its tags follow the name (081), where the colour dot was: one line, so a long
            list keeps one row height. */}
        <MaterialTags teamId={row.teamId} material={row} labels={row.labels} canEdit={canTag} />
        {/* A fact about the kind, not about this file: an icon that says it on
            hover and focus, rather than a second line under every such row. */}
        {reason && <KindNote text={t(reason)} />}
        {row.kind !== 'folder' && <QueueMark id={row.id} />}
        {row.kind !== 'folder' && <OpenLinkMark teamId={row.teamId} id={row.id} />}
      </TableCell>
      {/* Its own column right after the names, so the combs line up down the list; the launch
          count sits beside the comb, the date on hover. A video with no rank (never launched) is left
          blank: that is every video's starting state. */}
      {rankColumn && (
        <TableCell className="team-explorer-row-rank">
          {rankLeague && rank && (
            <span className="creative-rank-list-mark">
              <RankEmblem
                league={rankLeague}
                freshness={freshnessOf(rank.lastLaunchedAt, rankNow)}
                size="list"
                facts={rankFactsText(rank, t, language, rankNow)}
              />
              <span className="creative-rank-list-count">{launchCountText(rank)}</span>
            </span>
          )}
        </TableCell>
      )}
      <TableCell className="team-explorer-row-kind">{t(kindLabelKey(row))}</TableCell>
      <TableCell className="team-explorer-row-date">
        {formatDate(row.modifiedAt, language)}
      </TableCell>
      {/* The tag rides with the size, on the far side of it — the last thing
          before the row's own buttons, which is where the eye already ends its
          run across the row. */}
      <TableCell className="team-explorer-row-meta">
        {row.kind === 'folder' ? '' : (displayedSize(row.sizeBytes, row.mimeType, language) ?? '')}
      </TableCell>
      {actions && (
        <TableCell className="team-explorer-row-actions" onClick={event => event.stopPropagation()}>
          {/* Share lives in the menu beside copy-link (024, FR-093): a share
              icon next to a "…" that also shares was the same action twice on
              every row. */}
          <RowActions {...actions} row={row} />
        </TableCell>
      )}
    </TableRow>
  );
}
