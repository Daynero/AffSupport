import { filterBySearchQuery } from '@video-compressor/shared';
import {
  ArrowDownWideNarrow,
  ChevronDown,
  Copy,
  Film,
  ListChecks,
  ListTodo,
  MoreHorizontal,
  PenLine,
  Plus,
  Trash2
} from 'lucide-react';
import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react';
import { ICON, ICON_SIZE, ICON_STROKE } from '../components/icons';
import { SelectionAct } from '../team/SelectionAct';
import { useCardListSelection } from '../team/useCardListSelection';
import { useCardMarqueeSelection } from '../team/useCardMarqueeSelection';
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  EmptyState,
  ErrorState,
  IconButton,
  SearchField,
  SegmentedControl,
  SelectionBar,
  Skeleton,
  type MenuEntry
} from '../components/ui/index';
import { studioRemoveTitleKey, useI18n, type TranslationKey } from '../i18n';
import { BeforeChange } from '../lib/before-change';
import { askToUnlock } from '../lib/feature-flags';
import { moveFromPlaces, rememberPlaces } from '../lib/layout-move';
import { boundedText, oneOf, persistedViewKey, usePersistedState } from '../team/persistedView';
import { privateCacheActor } from '../team/private-cache-scope';
import { LANDING_TOOL } from '../team/routes';
import { useStudioPercent } from './activity';
import {
  HOME_ORDERS,
  groupKey,
  inOrder,
  momentOf,
  monthTitle,
  timeGroup,
  type HomeItem,
  type HomeOrder,
  type TimeGroup
} from './home-order';
import type { LandingCard } from './landings';
import { useFactsOf } from './media/hooks';
import type { MediaLibrary } from './montage/types';
import { readyShelf, type ReadyEntry } from './project/store';
import type { StudioProjectSummary } from './project/types';
import { askStitch, useStitchesAsked } from './stitch/asks';
import { ProjectCard, ReadyCard, RecentLandingCard, type CardActs } from './StudioHomeCards';
import { StudioGroupLine } from './StudioGroupLine';
import type { StudioTool } from './tools';
import { useProjectBatch, type ProjectActs } from './useProjectBatch';

/** The space's own viewer of a file. */
export type VideoViewer = ComponentType<{
  teamId: string;
  material: { id: string; name: string; category: 'video' };
  onClose: () => void;
}>;

/** Cards from which a search box is worth having. */
export const SEARCH_FROM = 9;
export type Shelf = 'projects' | 'ready';
const NO_LANDINGS: readonly LandingCard[] = [];
const NOTHING: ReadonlySet<string> = new Set();
/** Cards that fill the window, drawn whole at once; the rest as they come near. */
const CARD_AREA = 60_000;
const firstScreen = () => Math.ceil((window.innerWidth * window.innerHeight) / CARD_AREA);
/** What a card or a heading is found by when it travels to its new place. */
const MOVERS = '.studio-project, .studio-group';
const EVERY_KIND = 'all';

interface HomeEntry extends HomeItem {
  project?: StudioProjectSummary;
  landing?: LandingCard;
}

const ORDER_LABEL: Record<HomeOrder, TranslationKey> = {
  recent: 'studioOrderRecent',
  new: 'studioOrderNew',
  name: 'teamExplorerSortName'
};
const GROUP_LABEL: Record<Extract<TimeGroup, string>, TranslationKey> = {
  today: 'teamTasksToday',
  yesterday: 'teamTasksYesterday',
  week: 'studioThisWeek',
  earlier: 'studioEarlier'
};

/** A press anywhere on the Studio's panel: a rectangle starts in its margins too. */
export type PanelPress = RefObject<((event: ReactPointerEvent<HTMLElement>) => void) | null>;

/**
 * The Studio's home: the person's projects as a quiet grid of frames, the way a folder of work is
 * drawn in Drive. One press narrows it to a kind of work, another orders it (home-order.ts); both
 * stay with the person in this space, and a search goes on within them. A card is one link to its
 * project; the menu on it carries what is done to a project from outside (rename, copy, delete).
 * Beside the montages there is a second shelf, the finished videos they made, drawn with the same
 * card; it appears with the first one.
 */

interface HomeProps {
  teamId: string;
  tools: readonly StudioTool[];
  Viewer: VideoViewer;
  /** Null while the list is being read. */
  projects: readonly StudioProjectSummary[] | null;
  /** The landing editor's part of the home; absent in a build without the editor. */
  landings?:
    | {
        items: readonly LandingCard[];
        href: (id: string) => string;
        onCreate: () => void;
      }
    | undefined;
  /** The list could not be read: no word from the server, or no storage in the browser. */
  failed: boolean;
  media: MediaLibrary;
  /** What each working project is doing, by id; shown in place of the date. */
  work: ReadonlyMap<string, string>;
  /** The shelf in the address. */
  shelf: Shelf;
  /** True once the space was asked which finished videos are still there. */
  readyChecked: boolean;
  routeFor: (tool: string, project: string) => string;
  onShelf: (shelf: Shelf) => void;
  onCreate: (tool: StudioTool) => void;
  onRename: (project: StudioProjectSummary, name: string) => void;
  onDuplicate: (project: StudioProjectSummary) => void;
  /** «Створити завдання» on a project; absent for someone who may not edit (089). */
  onCreateTask?: (project: StudioProjectSummary) => void;
  onRemove: (project: StudioProjectSummary) => void;
  /** The same acts for the selected ones: each rejects when it did not happen. */
  acts: ProjectActs;
  /** One task for all of them; true once it is made. Absent for someone who may not edit. */
  onCreateTaskFor?: ((projects: readonly StudioProjectSummary[]) => Promise<boolean>) | undefined;
  panelPress: PanelPress;
  onRetry: () => void;
}

export function StudioHome({
  teamId,
  tools,
  Viewer,
  projects,
  failed,
  media,
  work,
  shelf,
  readyChecked,
  routeFor,
  onShelf,
  onCreate,
  onRename,
  onDuplicate,
  onCreateTask,
  onRemove,
  acts,
  onCreateTaskFor,
  panelPress,
  onRetry,
  landings
}: HomeProps) {
  const { t, language } = useI18n();
  const percents = useStudioPercent(teamId);
  const [removing, setRemoving] = useState<StudioProjectSummary | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [previewing, setPreviewing] = useState<ReadyEntry | null>(null);
  const toolsAnchor = useRef<HTMLDivElement>(null);

  const recent = landings?.items ?? NO_LANDINGS;
  const root = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLUListElement>(null);
  // Whatever moves the cards (Soty's answer, a new order, a search), they travel to their places.
  useLayoutEffect(() => {
    moveFromPlaces(grid.current);
  });
  // The ones that were there when the home was opened do not arrive.
  const opened = useRef(false);
  useEffect(() => {
    if (projects) opened.current = true;
  }, [projects]);

  const stitches = useStitchesAsked();
  const everyReady = useMemo(() => readyShelf(projects ?? []), [projects]);
  const readyIds = useMemo(() => everyReady.map(video => video.id), [everyReady]);
  const facts = useFactsOf(media, readyIds);
  // A file the space no longer has is not shown. Until the space was asked, one that was never
  // read is shown as it was saved; after, only what the space confirmed.
  const ready = useMemo(() => {
    const known = new Map(facts.map(entry => [entry.key, entry]));
    return everyReady.filter(video => {
      const entry = known.get(video.id);
      return readyChecked ? Boolean(entry) && !entry?.gone : !entry?.gone;
    });
  }, [everyReady, facts, readyChecked]);
  // A shelf with nothing on it is not one: the address may name it after the last video went.
  const current: Shelf = shelf === 'ready' && ready.length > 0 ? 'ready' : 'projects';

  const shownReady = useMemo(
    () => filterBySearchQuery(ready, query, item => [item.name]).items,
    [ready, query]
  );
  // Everything on the shelf, montages and landings alike.
  const entries = useMemo<HomeEntry[]>(
    () => [
      ...(projects ?? []).map(project => ({
        id: project.id,
        kind: project.tool,
        name: project.name,
        changedAt: project.updatedAt,
        createdAt: project.createdAt || project.updatedAt,
        project
      })),
      ...recent.map(landing => {
        const changedAt = landing.savedAt ?? (Date.parse(landing.openedAt) || 0);
        return {
          id: landing.id,
          kind: LANDING_TOOL,
          name: landing.name,
          changedAt,
          createdAt: landing.since ?? changedAt,
          landing
        };
      })
    ],
    [projects, recent]
  );
  const viewKey = (name: string) =>
    persistedViewKey(teamId, `studio.${name}.${privateCacheActor() ?? ''}`);
  const [order, setOrder] = usePersistedState<HomeOrder>(
    viewKey('order'),
    'recent',
    oneOf(HOME_ORDERS)
  );
  const [wantedKind, setKind] = usePersistedState(viewKey('kind'), EVERY_KIND, boundedText(40));
  const found = useMemo(
    () => filterBySearchQuery(entries, query, item => [item.name]).items,
    [entries, query]
  );
  // A kind is offered while there is a card of it, and says how many of them the search left.
  const kinds = [
    ...tools.map(tool => ({ id: tool.id, title: tool.title })),
    { id: LANDING_TOOL, title: 'homeGroupLanding' as const }
  ].filter(kind => entries.some(entry => entry.kind === kind.id));
  const kind = kinds.some(one => one.id === wantedKind) ? wantedKind : EVERY_KIND;
  const countOf = (id: string) =>
    id === EVERY_KIND ? found.length : found.filter(entry => entry.kind === id).length;
  const shown = useMemo(
    () => inOrder(kind === EVERY_KIND ? found : found.filter(one => one.kind === kind), order),
    [found, kind, order]
  );
  // A new day regroups them the next time the home is drawn.
  const today = new Date().toDateString();
  const parts = useMemo(() => {
    const now = new Date();
    const made: { key: string; title: string; from: number }[] = [];
    if (order === 'name') return made;
    for (const [from, entry] of shown.entries()) {
      const group = timeGroup(momentOf(entry, order), now);
      const key = groupKey(group);
      if (made.at(-1)?.key === key) continue;
      const title =
        typeof group === 'string' ? t(GROUP_LABEL[group]) : monthTitle(group.month, now, language);
      made.push({ key, title, from });
    }
    return made;
  }, [shown, order, today, t, language]);
  const early = firstScreen();
  // A press is answered with what is in sight; the hundreds below it follow in the next frames.
  const view = [order, kind, query].join('\n');
  const drawn = useDeferredValue(view) === view ? shown : shown.slice(0, early * 2);
  const partAt = new Map(parts.map(part => [part.from, part]));
  // On a phone the kinds scroll: the one that is on is brought into sight.
  useLayoutEffect(() => {
    const row = root.current?.querySelector('.studio-kinds');
    const on = row?.querySelector<HTMLElement>('.is-selected');
    if (row && on) row.scrollLeft = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
  }, [kind, kinds.length]);
  // Selecting many, the way launches are selected. A landing has nothing that is done to it here,
  // so it is not selected. Only what is on screen counts: a search lets go of what it hides.
  const [picked, setPicked] = useState(NOTHING);
  const [asking, setAsking] = useState<readonly StudioProjectSummary[] | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [makingTask, setMakingTask] = useState(false);
  const bulkAnchor = useRef<HTMLDivElement>(null);
  const batch = useProjectBatch(acts);
  const rows = useMemo(
    () =>
      current === 'projects' ? shown.flatMap(entry => (entry.project ? [entry.project] : [])) : [],
    [current, shown]
  );
  const ids = useMemo(() => rows.map(project => project.id), [rows]);
  const chosen = rows.filter(project => picked.has(project.id));
  const selected = new Set(chosen.map(project => project.id));
  const selecting = chosen.length > 0;
  const busy = batch.run !== null || makingTask;
  const ask = () => !busy && chosen.length && setAsking(chosen);
  const { select } = useCardListSelection({
    ids,
    selected,
    setSelected: setPicked,
    enabled: current === 'projects',
    anchor: root,
    onDelete: ask
  });
  const { onPointerDown } = useCardMarqueeSelection(
    rows,
    selected,
    setPicked,
    'data-project-id',
    current === 'projects'
  );
  useEffect(() => {
    panelPress.current = onPointerDown;
    return () => {
      panelPress.current = null;
    };
  }, [panelPress, onPointerDown]);

  /**
   * What was copied is selected next, as pasted launches are, and what failed stays selected. What
   * was deleted leaves the selection with the list, so one made meanwhile is kept.
   */
  const run = async (kind: 'copy' | 'remove', projects: readonly StudioProjectSummary[]) => {
    const result = await batch.start(kind, projects);
    if (result && kind === 'copy')
      setPicked(new Set(result.failed.length ? result.failed : result.copies));
  };
  const makeTask = async () => {
    if (busy || !onCreateTaskFor) return;
    setMakingTask(true);
    const made = await onCreateTaskFor(chosen);
    setMakingTask(false);
    if (made) setPicked(NOTHING);
  };
  const taskItem: MenuEntry[] = onCreateTaskFor
    ? [
        {
          id: 'create-task',
          label: t('launchesCreateTask'),
          icon: <ListTodo {...ICON} />,
          disabled: busy,
          onSelect: () => void makeTask()
        }
      ]
    : [];
  const bulkItems: MenuEntry[] = [
    {
      id: 'copy',
      label: t('studioCopyMany'),
      icon: <Copy {...ICON} />,
      disabled: busy,
      onSelect: () => void run('copy', chosen)
    },
    ...taskItem,
    {
      id: 'remove',
      label: t('remove'),
      icon: <Trash2 {...ICON} />,
      disabled: busy,
      onSelect: ask
    }
  ];
  const latest = useRef<CardActs>(null!);
  latest.current = {
    rename: onRename,
    duplicate: onDuplicate,
    createTask: project => onCreateTask?.(project),
    remove: setRemoving,
    select,
    bulkItems: () => bulkItems
  };
  const [cardActs] = useState<CardActs>(() => ({
    rename: (project, name) => latest.current.rename(project, name),
    duplicate: project => latest.current.duplicate(project),
    createTask: project => latest.current.createTask(project),
    remove: project => latest.current.remove(project),
    select: (id, checked, shift) => latest.current.select(id, checked, shift),
    bulkItems: () => latest.current.bulkItems()
  }));
  // The bar stays while the work goes on, though what is deleted leaves the selection.
  const barCount = batch.run?.total ?? chosen.length;

  const shownCount = current === 'ready' ? shownReady.length : shown.length;
  const total = current === 'ready' ? ready.length : entries.length;

  // What can be started here: a montage in one of the tools, or a landing.
  const starts = [
    ...tools.map(tool => ({
      id: tool.id,
      label: t(tool.title),
      icon: tool.icon,
      run: () => askToUnlock('studio', () => onCreate(tool))
    })),
    ...(landings
      ? [{ id: 'landing', label: t('studioLanding'), icon: PenLine, run: landings.onCreate }]
      : [])
  ];
  const single = starts.length === 1 ? starts[0] : null;
  const startLabel = t(landings ? 'studioCreate' : 'studioNew');
  const newButton = single ? (
    <Button
      variant="primary"
      leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={single.run}
    >
      {startLabel}
    </Button>
  ) : (
    <div ref={toolsAnchor} className="studio-home-new">
      <Button
        variant="primary"
        leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        aria-haspopup="menu"
        aria-expanded={toolsOpen}
        onClick={() => setToolsOpen(open => !open)}
      >
        {startLabel}
      </Button>
      <DropdownMenu
        open={toolsOpen}
        onClose={() => setToolsOpen(false)}
        anchor={toolsAnchor}
        label={startLabel}
        items={starts.map(start => ({
          id: start.id,
          label: start.label,
          icon: <start.icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
          onSelect: start.run
        }))}
      />
    </div>
  );

  if (failed && !projects)
    return (
      <div className="studio-home">
        <div className="team-panel-heading studio-home-heading">
          <h2>{t('studioTitle')}</h2>
          <div className="studio-home-tools">{newButton}</div>
        </div>
        <ErrorState message={t('studioListFailed')} onRetry={onRetry} retryLabel={t('retry')} />
      </div>
    );

  if (projects && entries.length === 0)
    return (
      <EmptyState
        icon={<Film size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        title={t(tools.length ? 'studioHomeEmpty' : 'studioLandingEmpty')}
        action={newButton}
      />
    );

  const toolOf = (project: StudioProjectSummary) =>
    tools.find(tool => tool.id === project.tool) ?? tools[0];

  return (
    <div className="studio-home" ref={root}>
      <BeforeChange
        of={[order, ...shown.map(entry => entry.id)].join()}
        run={() => rememberPlaces(grid.current, MOVERS)}
      />
      <div className={`team-board-controls${barCount > 0 ? ' is-selecting' : ''}`}>
        <div className="team-panel-heading studio-home-heading" inert={barCount > 0}>
          <div className="studio-home-lead">
            <h2>{t('studioTitle')}</h2>
            {ready.length > 0 && (
              <SegmentedControl
                size="sm"
                label={t('studioTitle')}
                value={current}
                options={[
                  // With landings beside them it is not a shelf of montages alone.
                  {
                    value: 'projects',
                    label: t(recent.length ? 'studioShelfWork' : 'studioShelfProjects')
                  },
                  { value: 'ready', label: t('studioShelfReady') }
                ]}
                onChange={next => {
                  setQuery('');
                  setPicked(NOTHING);
                  onShelf(next);
                }}
              />
            )}
          </div>
          {/* A new one needs nothing of the list, so it is there while the list is on its way. */}
          <div className="studio-home-tools">
            {/* A search that is on stays, however few cards are left to look through. */}
            {(total >= SEARCH_FROM || query !== '') && (
              <SearchField
                size="sm"
                className="studio-home-search"
                value={query}
                onChange={setQuery}
                placeholder={t('studioFind')}
                aria-label={t('studioFind')}
                clearLabel={t('teamSearchClear')}
              />
            )}
            {current === 'projects' && entries.length > 1 && (
              <OrderMenu order={order} onChange={setOrder} />
            )}
            {newButton}
          </div>
        </div>
        <SelectionBar
          className="team-board-selection-bar"
          count={barCount}
          label={
            batch.run
              ? t(batch.run.kind === 'copy' ? 'studioCopying' : 'studioRemoving', {
                  done: batch.run.done,
                  total: batch.run.total
                })
              : t('teamTaskSelectedCount', { count: chosen.length })
          }
          clearLabel={t('teamTaskClearSelection', { count: barCount })}
          onClear={() => setPicked(NOTHING)}
          actions={
            <div ref={bulkAnchor} className="team-task-bulk">
              <SelectionAct
                label={t('studioCopyMany')}
                icon={Copy}
                color="neutral"
                disabled={busy}
                onClick={() => void run('copy', chosen)}
              />
              <SelectionAct
                label={t('remove')}
                icon={Trash2}
                color="error"
                disabled={busy}
                onClick={ask}
              />
              {(taskItem.length > 0 || chosen.length < rows.length) && (
                <IconButton
                  size="sm"
                  label={t('teamTaskBulkActions')}
                  title=""
                  aria-haspopup="menu"
                  aria-expanded={bulkOpen}
                  disabled={busy}
                  onClick={() => setBulkOpen(open => !open)}
                >
                  <MoreHorizontal {...ICON} />
                </IconButton>
              )}
              <DropdownMenu
                open={bulkOpen}
                onClose={() => setBulkOpen(false)}
                anchor={bulkAnchor}
                label={t('teamTaskBulkActions')}
                items={[
                  ...(chosen.length < rows.length
                    ? [
                        {
                          id: 'select-all',
                          label: t('studioSelectAll'),
                          icon: <ListChecks {...ICON} />,
                          onSelect: () => setPicked(new Set(ids))
                        }
                      ]
                    : []),
                  ...taskItem
                ]}
              />
            </div>
          }
        />
      </div>
      {current === 'projects' && kinds.length > 1 && (
        // The cards travel themselves: no copy of all of them is laid over the page.
        <div className="studio-kinds" data-crossfade="off">
          <SegmentedControl
            size="sm"
            label={t('studioKinds')}
            value={kind}
            options={[{ id: EVERY_KIND, title: 'historyAreaAll' as const }, ...kinds].map(one => ({
              value: one.id,
              label: (
                <>
                  <span>{t(one.title)}</span>
                  <span className="studio-kind-count">{countOf(one.id)}</span>
                </>
              )
            }))}
            onChange={next => {
              // What the new view does not show is not kept selected behind it.
              setPicked(NOTHING);
              setKind(next);
            }}
          />
        </div>
      )}
      {!projects ? (
        <Skeleton
          className="studio-projects studio-projects-loading"
          shape="tile"
          count={6}
          label={t('loading')}
        />
      ) : shownCount === 0 ? (
        <p className="studio-home-none">{t('studioResultEmpty')}</p>
      ) : current === 'ready' ? (
        <ul className="studio-projects">
          {shownReady.map(video => (
            <ReadyCard
              key={video.id}
              video={video}
              media={media}
              teamId={teamId}
              onOpen={() => setPreviewing(video)}
              montageHref={routeFor(video.project.tool, video.project.id)}
              stitching={
                stitches.some(asked => asked.source.id === video.id)
                  ? (percents.get(video.project.id) ?? 0)
                  : null
              }
              onStitch={
                video.stitched
                  ? null
                  : () =>
                      askStitch(video.project.id, video.project.tool, {
                        id: video.id,
                        name: video.name
                      })
              }
            />
          ))}
        </ul>
      ) : (
        <div className="studio-shelf">
          {parts.length > 0 && <StudioGroupLine grid={grid} parts={parts} />}
          <ul ref={grid} className="studio-projects" data-selecting={selecting || undefined}>
            {drawn.map((entry, index) => {
              const part = partAt.get(index);
              const card = entry.landing ? (
                <RecentLandingCard
                  key={entry.id}
                  landing={entry.landing}
                  at={momentOf(entry, order)}
                  href={landings!.href(entry.id)}
                  early={index < early}
                  arrived={opened}
                />
              ) : (
                <ProjectCard
                  key={entry.id}
                  project={entry.project!}
                  tool={toolOf(entry.project!)}
                  media={media}
                  working={work.get(entry.id) ?? ''}
                  percent={percents.get(entry.id) ?? null}
                  href={routeFor(entry.kind, entry.id)}
                  at={momentOf(entry, order)}
                  acts={cardActs}
                  canCreateTask={Boolean(onCreateTask)}
                  early={index < early}
                  arrived={opened}
                  selected={selected.has(entry.id)}
                  selecting={selecting}
                  bulk={chosen.length > 1 && selected.has(entry.id)}
                />
              );
              return part
                ? [
                    <li key={`part:${part.key}`} className="studio-group">
                      <h3>{part.title}</h3>
                    </li>,
                    card
                  ]
                : card;
            })}
          </ul>
        </div>
      )}
      {previewing && (
        <Viewer
          teamId={teamId}
          material={{ id: previewing.id, name: previewing.name, category: 'video' }}
          onClose={() => setPreviewing(null)}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        title={t('studioDeleteTitle', { name: removing?.name ?? '' })}
        body={t('studioDeleteBody')}
        confirmLabel={t('remove')}
        cancelLabel={t('cancel')}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) onRemove(removing);
          setRemoving(null);
        }}
      />
      <ConfirmDialog
        open={asking !== null}
        title={
          asking?.length === 1
            ? t('studioDeleteTitle', { name: asking[0]?.name ?? '' })
            : t(studioRemoveTitleKey(language, asking?.length ?? 0), { count: asking?.length ?? 0 })
        }
        body={t('studioDeleteBody')}
        confirmLabel={t('remove')}
        cancelLabel={t('cancel')}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (asking) void run('remove', asking);
          setAsking(null);
        }}
      />
    </div>
  );
}

/** The order of the cards: the Explorer's control, with one question in it. */
function OrderMenu({
  order,
  onChange
}: {
  order: HomeOrder;
  onChange: (order: HomeOrder) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div className="studio-home-order" data-crossfade="off">
      <Button
        ref={trigger}
        variant="outline"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        leading={<ArrowDownWideNarrow {...ICON} />}
        trailing={<ChevronDown {...ICON} />}
        aria-label={`${t('teamExplorerSortBy')}: ${t(ORDER_LABEL[order])}`}
        onClick={() => setOpen(value => !value)}
      >
        <span className="studio-home-order-name">{t(ORDER_LABEL[order])}</span>
      </Button>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={trigger}
        label={t('teamExplorerSortBy')}
        items={HOME_ORDERS.map(one => ({
          id: one,
          label: t(ORDER_LABEL[one]),
          checked: one === order,
          onSelect: () => onChange(one)
        }))}
      />
    </div>
  );
}
