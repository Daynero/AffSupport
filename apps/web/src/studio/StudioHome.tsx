import { filterBySearchQuery } from '@video-compressor/shared';
import {
  Copy,
  Film,
  FolderOpen,
  ListChecks,
  ListTodo,
  MoreHorizontal,
  Pencil,
  PenLine,
  Plus,
  Replace,
  Rocket,
  Trash2
} from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type ReactNode
} from 'react';
import { ICON, ICON_SIZE, ICON_STROKE } from '../components/icons';
import { SelectionAct } from '../team/SelectionAct';
import { useCardListSelection } from '../team/useCardListSelection';
import { useCardMarqueeSelection } from '../team/useCardMarqueeSelection';
import { useTeam } from '../team/TeamContext';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  ContextMenu,
  DropdownMenu,
  EmptyState,
  ErrorState,
  FileName,
  IconButton,
  Input,
  Link,
  Progress,
  SearchField,
  SegmentedControl,
  SelectionBar,
  Skeleton,
  type MenuEntry
} from '../components/ui/index';
import { formatMoment } from '../format';
import { studioRemoveTitleKey, useI18n } from '../i18n';
import { BeforeChange } from '../lib/before-change';
import { askToUnlock, isLocked } from '../lib/feature-flags';
import { moveFromPlaces, rememberPlaces } from '../lib/layout-move';
import { internalLink, navigateTo, plainClick } from '../lib/navigation';
import { useLongPress } from '../lib/use-long-press';
import { buildTeamRoute } from '../team/routes';
import { useStudioPercent } from './activity';
import type { LandingCard } from './landings';
import { useFacts, useFactsOf, useTile } from './media/hooks';
import type { MediaLibrary } from './montage/types';
import { readyShelf, type ReadyEntry } from './project/store';
import { askStitch, useStitchesAsked } from './stitch/asks';
import type { StudioProjectSummary } from './project/types';
import type { StudioTool } from './tools';
import { formatTimelineMs } from './time';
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
/** A press anywhere on the Studio's panel: a rectangle starts in its margins too. */
export type PanelPress = RefObject<((event: ReactPointerEvent<HTMLElement>) => void) | null>;

/**
 * The Studio's home: the person's projects as a quiet grid of frames, newest first, the way a
 * folder of work is drawn in Drive. A card is one link to its project; the menu on it carries
 * what is done to a project from outside (rename, copy, delete). Beside the montages there is a
 * second shelf, the finished videos they made, drawn with the same card; it appears with the
 * first one.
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

  // Soty answers after the montages are drawn: what it adds makes room by moving them there.
  const given = landings?.items ?? NO_LANDINGS;
  const [recent, setRecent] = useState(given);
  const grid = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (given === recent) return;
    rememberPlaces(grid.current, '.studio-project');
    setRecent(given);
  }, [given, recent]);
  useLayoutEffect(() => {
    moveFromPlaces(grid.current);
  });
  // The ones that were there when the home was opened do not arrive.
  const [known] = useState(() => new Set(given.map(one => one.id)));
  const [first, setFirst] = useState<ReadonlySet<string> | null>(null);
  if (projects && !first) setFirst(new Set(projects.map(project => project.id)));
  // What stays travels to its new place when one is deleted or a copy comes.
  const order = (projects ?? []).map(project => project.id).join();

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
  const shownProjects = useMemo(
    () => filterBySearchQuery(projects ?? [], query, item => [item.name]).items,
    [projects, query]
  );
  const shownLandings = useMemo(
    () => filterBySearchQuery(recent, query, item => [item.name]).items,
    [recent, query]
  );
  // Selecting many, the way launches are selected. A landing has nothing that is done to it here,
  // so it is not selected. Only what is on screen counts: a search lets go of what it hides.
  const root = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState(NOTHING);
  const [asking, setAsking] = useState<readonly StudioProjectSummary[] | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [makingTask, setMakingTask] = useState(false);
  const bulkAnchor = useRef<HTMLDivElement>(null);
  const batch = useProjectBatch(acts);
  const rows = useMemo(
    () =>
      current === 'projects'
        ? [...shownProjects].sort((one, other) => other.updatedAt - one.updatedAt)
        : [],
    [current, shownProjects]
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
  // The bar stays while the work goes on, though what is deleted leaves the selection.
  const barCount = batch.run?.total ?? chosen.length;

  const shownCount =
    current === 'ready' ? shownReady.length : shownProjects.length + shownLandings.length;
  const total = current === 'ready' ? ready.length : (projects?.length ?? 0) + recent.length;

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

  if (projects && projects.length === 0 && recent.length === 0 && given.length === 0)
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
      <BeforeChange of={order} run={() => rememberPlaces(grid.current, '.studio-project')} />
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
        <ul ref={grid} className="studio-projects" data-selecting={selecting || undefined}>
          {[
            ...shownProjects.map(project => ({
              at: project.updatedAt,
              card: (
                <ProjectCard
                  key={project.id}
                  project={project}
                  tool={toolOf(project)}
                  media={media}
                  working={work.get(project.id) ?? ''}
                  percent={percents.get(project.id) ?? null}
                  href={routeFor(project.tool, project.id)}
                  onRename={name => onRename(project, name)}
                  onDuplicate={() => onDuplicate(project)}
                  onCreateTask={onCreateTask && (() => onCreateTask(project))}
                  onRemove={() => setRemoving(project)}
                  arrived={!(first?.has(project.id) ?? true)}
                  selection={{
                    id: project.id,
                    selected: selected.has(project.id),
                    selecting,
                    onSelect: (checked, shift) => select(project.id, checked, shift)
                  }}
                  bulkItems={chosen.length > 1 && selected.has(project.id) ? bulkItems : undefined}
                />
              )
            })),
            ...shownLandings.map(landing => ({
              at: Date.parse(landing.openedAt) || 0,
              card: (
                <RecentLandingCard
                  key={landing.id}
                  landing={landing}
                  href={landings!.href(landing.id)}
                  arrived={!known.has(landing.id)}
                />
              )
            }))
          ]
            .sort((one, other) => other.at - one.at)
            .map(entry => entry.card)}
        </ul>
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

interface CardSelection {
  id: string;
  selected: boolean;
  /** Something is selected on the shelf. */
  selecting: boolean;
  onSelect: (checked: boolean, shift: boolean) => void;
}

/** What the two kinds of card have in common: the frame, the name, the date, the menu. */
function Card({
  picture,
  fallback,
  length,
  main,
  meta,
  menuLabel,
  items,
  bulkItems,
  bulkLabel,
  selection,
  selectLabel,
  kind,
  arrived
}: {
  /** A landing's picture is a page: it is shown from its top. */
  kind?: 'landing';
  /** It came after the home was drawn. */
  arrived?: boolean;
  picture: string | null;
  fallback: ReactNode;
  length: number | null;
  /** The name: the link that is the card, or the field it is being renamed in. */
  main: ReactNode;
  meta: ReactNode;
  menuLabel?: string;
  items?: MenuEntry[];
  /** The right button on one of several selected cards acts on all of them. */
  bulkItems?: MenuEntry[] | undefined;
  bulkLabel?: string;
  /** Absent where nothing is done to several at once. */
  selection?: CardSelection;
  selectLabel?: string;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const { byTouch, endsHold, onTouchMenu, ...hold } = useLongPress(
    () => selection?.onSelect(true, false),
    Boolean(selection)
  );
  // Over the link that is the card: ⌘/Ctrl and Shift select as they do on a launch, and so does a
  // tap once a long press has begun a selection.
  const selectInstead = (event: ReactMouseEvent) => {
    const onName =
      event.target instanceof Element && event.target.closest('.studio-project-link') !== null;
    if (!selection || !onName) return;
    const held = endsHold();
    const modified = event.metaKey || event.ctrlKey || event.shiftKey;
    if (!held && !modified && !(byTouch() && selection.selecting)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!held) selection.onSelect(!selection.selected, event.shiftKey);
  };
  return (
    <li
      className="studio-project"
      data-kind={kind}
      data-arrived={arrived || undefined}
      data-project-id={selection?.id}
      data-selected={selection?.selected || undefined}
      {...hold}
      onMouseDown={event => {
        // Shift extends the selection of cards, not of the text between them.
        if (selection && event.shiftKey && !(event.target instanceof HTMLInputElement))
          event.preventDefault();
      }}
      onClickCapture={selectInstead}
      onContextMenu={event => {
        // The field a name is typed in has the browser's own menu, with «Paste».
        if (!items || event.target instanceof HTMLInputElement) return;
        if (selection && byTouch()) return onTouchMenu(event);
        event.preventDefault();
        setMenuAt({ x: event.clientX, y: event.clientY });
      }}
    >
      <div className="studio-project-frame">
        {picture ? <img src={picture} alt="" draggable={false} /> : fallback}
        {length !== null && <span className="montage-tile-length">{formatTimelineMs(length)}</span>}
      </div>
      {selection && (
        <Checkbox
          className="studio-project-select team-task-card-select"
          checked={selection.selected}
          aria-label={selectLabel}
          onChange={(checked, { shiftKey }) => selection.onSelect(checked, shiftKey)}
        />
      )}
      <div className="studio-project-caption">
        {main}
        <span className="studio-project-meta">{meta}</span>
      </div>
      {items && menuLabel && (
        <div ref={anchor} className="studio-project-actions">
          <IconButton
            size="sm"
            variant="ghost"
            label={menuLabel}
            title=""
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(open => !open)}
          >
            <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
          <DropdownMenu
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            anchor={anchor}
            label={menuLabel}
            items={items}
          />
          <ContextMenu
            at={menuAt}
            onClose={() => setMenuAt(null)}
            label={(bulkItems && bulkLabel) || menuLabel}
            items={bulkItems ?? items}
          />
        </div>
      )}
    </li>
  );
}

/** The name drawn as the card's link: two lines, and the end of it always in view. */
const cardName = (name: string) => <FileName name={name} lines={2} className="studio-name" />;

/** A name being edited in place: Enter and leaving keep it, Escape does not. */
function RenameField({
  value,
  label,
  onDone
}: {
  value: string;
  label: string;
  onDone: (name: string | null) => void;
}) {
  const [text, setText] = useState(value);
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  // The menu that was used to get here gives focus back to its button as it closes; this waits
  // for that, then takes it.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <Input
      ref={field}
      size="sm"
      value={text}
      aria-label={label}
      onChange={event => setText(event.target.value)}
      onBlur={() => finish(text)}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          finish(text);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          finish(null);
        }
      }}
    />
  );
}

/** A landing opened here before: its page and its name. Soty keeps it; nothing is done to it here. */
function RecentLandingCard({
  landing,
  href,
  arrived
}: {
  landing: LandingCard;
  href: string;
  arrived: boolean;
}) {
  const { t, language } = useI18n();
  return (
    <Card
      kind="landing"
      arrived={arrived}
      picture={landing.picture}
      fallback={<PenLine size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      length={null}
      main={
        <Link
          className="studio-project-link"
          aria-label={landing.name}
          href={href}
          onClick={event => internalLink(event, href)}
        >
          {cardName(landing.name)}
        </Link>
      }
      meta={`${t('studioLanding')} · ${formatMoment(Date.parse(landing.openedAt) || 0, language)}`}
    />
  );
}

function ProjectCard({
  project,
  tool,
  media,
  working,
  percent,
  href,
  onRename,
  onDuplicate,
  onCreateTask,
  onRemove,
  arrived,
  selection,
  bulkItems
}: {
  arrived: boolean;
  selection: CardSelection;
  bulkItems: MenuEntry[] | undefined;
  project: StudioProjectSummary;
  tool: StudioTool | undefined;
  media: MediaLibrary;
  working: string;
  /** How far an export of it is; null when nothing that can say is running. */
  percent: number | null;
  href: string;
  onRename: (name: string) => void;
  onDuplicate: () => void;
  onCreateTask: (() => void) | undefined;
  onRemove: () => void;
}) {
  const { t, language } = useI18n();
  const picture = useTile(media, project.cover);
  const [renaming, setRenaming] = useState(false);
  const Icon = tool?.icon ?? Film;
  const label = t('studioProjectMenu', { name: project.name });

  return (
    <Card
      arrived={arrived}
      selection={selection}
      selectLabel={t('teamTaskSelectCard', { name: project.name })}
      bulkItems={bulkItems}
      bulkLabel={t('teamTaskBulkActions')}
      picture={picture}
      fallback={<Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      length={project.durationMs}
      main={
        renaming ? (
          <RenameField
            value={project.name}
            label={t('studioRename')}
            onDone={name => {
              setRenaming(false);
              if (name !== null) onRename(name);
            }}
          />
        ) : (
          <Link
            className="studio-project-link"
            aria-label={project.name}
            href={href}
            onClick={event => {
              if (!isLocked('studio') || !plainClick(event)) return internalLink(event, href);
              event.preventDefault();
              askToUnlock('studio', () => navigateTo(href));
            }}
          >
            {cardName(project.name)}
          </Link>
        )
      }
      meta={
        percent === null ? (
          working || formatMoment(project.updatedAt, language)
        ) : (
          <span className="studio-project-progress">
            <Progress value={percent} size="xs" color="primary" decorative flowing />
            <span>{Math.round(percent)}%</span>
          </span>
        )
      }
      menuLabel={label}
      items={[
        {
          id: 'rename',
          label: t('studioRename'),
          icon: <Pencil size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
          onSelect: () => setRenaming(true)
        },
        {
          id: 'duplicate',
          label: t('quickCatalogDuplicate'),
          icon: <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
          onSelect: onDuplicate
        },
        ...(onCreateTask
          ? [
              {
                id: 'create-task',
                label: t('launchesCreateTask'),
                icon: <ListTodo size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                onSelect: onCreateTask
              }
            ]
          : []),
        {
          id: 'remove',
          label: t('remove'),
          icon: <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
          onSelect: onRemove
        }
      ]}
    />
  );
}

/** A finished video: the same card, and a press opens the file where it is. */
function ReadyCard({
  video,
  media,
  teamId,
  montageHref,
  stitching,
  onStitch,
  onOpen
}: {
  video: ReadyEntry;
  media: MediaLibrary;
  teamId: string;
  montageHref: string;
  /** How far its stitch is; null while there is none. */
  stitching: number | null;
  /** Null for a video that is stitched already. */
  onStitch: (() => void) | null;
  onOpen: () => void;
}) {
  const { t, language } = useI18n();
  const { can } = useTeam();
  const picture = useTile(media, video.id);
  const length = useFacts(media, video.id)?.durationMs || null;
  const inFolder = (open: boolean) =>
    buildTeamRoute({
      spaceId: teamId,
      section: 'explorer',
      query: { folderId: video.folderId ?? null, itemId: video.id, open }
    });

  return (
    <Card
      picture={picture}
      fallback={<Film size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      length={length}
      main={
        // Played right here; in a new tab, over its folder.
        <Link
          className="studio-project-link"
          aria-label={video.name}
          href={inFolder(true)}
          onClick={event => {
            if (!plainClick(event)) return;
            event.preventDefault();
            onOpen();
          }}
        >
          {cardName(video.name)}
        </Link>
      }
      meta={
        stitching === null ? (
          formatMoment(video.at, language)
        ) : (
          <span className="studio-project-progress">
            <Progress value={stitching} size="xs" color="primary" decorative flowing />
            <span>{Math.round(stitching)}%</span>
          </span>
        )
      }
      menuLabel={t('studioReadyMenu', { name: video.name })}
      items={[
        {
          id: 'folder',
          label: t('studioFolder'),
          icon: <FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
          onSelect: () => navigateTo(inFolder(false))
        },
        ...(onStitch
          ? [
              {
                id: 'stitch',
                label: t('stitcherOpStitch'),
                icon: <Replace size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                disabled: stitching !== null,
                onSelect: onStitch
              } satisfies MenuEntry
            ]
          : []),
        ...(can('edit')
          ? [
              {
                id: 'launch',
                label: t('studioLaunch'),
                icon: <Rocket size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                onSelect: () =>
                  void import('../team/launches/launchSeed').then(launches =>
                    launches.startLaunchWith(teamId, 'full', 'video', [
                      { id: video.id, name: video.name }
                    ])
                  )
              } satisfies MenuEntry
            ]
          : []),
        {
          id: 'montage',
          label: t('studioOpenMontage'),
          icon: <Film size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
          onSelect: () => navigateTo(montageHref)
        }
      ]}
    />
  );
}
