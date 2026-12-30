import {
  Copy,
  Film,
  FolderOpen,
  ListTodo,
  MoreHorizontal,
  Pencil,
  PenLine,
  Replace,
  Rocket,
  Trash2
} from 'lucide-react';
import {
  memo,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject
} from 'react';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import {
  Checkbox,
  ContextMenu,
  DropdownMenu,
  FileName,
  IconButton,
  Input,
  Link,
  Progress,
  type MenuEntry
} from '../components/ui/index';
import { formatMoment } from '../format';
import { useI18n } from '../i18n';
import { askToUnlock, isLocked } from '../lib/feature-flags';
import { internalLink, navigateTo, plainClick } from '../lib/navigation';
import { useLongPress } from '../lib/use-long-press';
import { buildTeamRoute } from '../team/routes';
import { useTeam } from '../team/TeamContext';
import type { LandingCard } from './landings';
import { useFacts, useTile } from './media/hooks';
import type { MediaLibrary } from './montage/types';
import type { ReadyEntry } from './project/store';
import type { StudioProjectSummary } from './project/types';
import { formatTimelineMs } from './time';
import type { StudioTool } from './tools';
import { useNear } from './use-near';

/**
 * The cards of the Studio's home: a project, a landing, a finished video. A card far from the
 * window is a frame and a name; its picture and its buttons are there while it is near
 * (use-near.ts).
 * They are memoized, and what they do is one object that stays the same: a rectangle drawn over
 * hundreds of them redraws only those it touches.
 */
export interface CardActs {
  rename: (project: StudioProjectSummary, name: string) => void;
  duplicate: (project: StudioProjectSummary) => void;
  createTask: (project: StudioProjectSummary) => void;
  remove: (project: StudioProjectSummary) => void;
  select: (id: string, checked: boolean, shift: boolean) => void;
  /** What the right button offers on one of several selected. */
  bulkItems: () => MenuEntry[];
}

/** Where a card stands among the others. */
interface Place {
  /** Among the first ones: drawn whole from the start. */
  early: boolean;
  /** The home was drawn already when this card came. */
  arrived: RefObject<boolean>;
}

/**
 * Hundreds of cards are this most of the time: as tall as a card, drawn by one element and its
 * name, for every change of the home is worked out over all of them.
 */
function FarCard({
  node,
  id,
  name
}: {
  node: RefObject<HTMLLIElement | null>;
  id?: string;
  name: string;
}) {
  return (
    <li ref={node} className="studio-project" data-far="" data-project-id={id}>
      <span className="studio-name">{name}</span>
    </li>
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
  node,
  arrived
}: {
  node?: RefObject<HTMLLIElement | null>;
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
  bulkItems?: (() => MenuEntry[]) | undefined;
  bulkLabel?: string;
  /** Absent where nothing is done to several at once. */
  selection?: CardSelection;
  selectLabel?: string;
}) {
  // Said once, as it is first drawn: a card that is here does not arrive again.
  const [came] = useState(arrived);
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
      ref={node}
      className="studio-project"
      data-kind={kind}
      data-arrived={came || undefined}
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
            items={(menuAt && bulkItems?.()) || items}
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
export const RecentLandingCard = memo(function RecentLandingCard({
  landing,
  at,
  href,
  early,
  arrived
}: {
  landing: LandingCard;
  /** The moment the card stands by. */
  at: number;
  href: string;
} & Place) {
  const { t, language } = useI18n();
  const node = useRef<HTMLLIElement>(null);
  const near = useNear(node, early);
  if (!near) return <FarCard node={node} name={landing.name} />;
  return (
    <Card
      kind="landing"
      node={node}
      arrived={early && arrived.current}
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
      meta={`${t('studioLanding')} · ${formatMoment(at, language)}`}
    />
  );
});

interface ProjectCardProps {
  /** The moment the card stands by. */
  at: number;
  acts: CardActs;
  canCreateTask: boolean;
  selected: boolean;
  /** Something is selected on the shelf. */
  selecting: boolean;
  /** One of several selected: the right button acts on all of them. */
  bulk: boolean;
  project: StudioProjectSummary;
  tool: StudioTool | undefined;
  media: MediaLibrary;
  working: string;
  /** How far an export of it is; null when nothing that can say is running. */
  percent: number | null;
  href: string;
}

export const ProjectCard = memo(function ProjectCard({
  early,
  arrived,
  ...card
}: ProjectCardProps & Place) {
  const node = useRef<HTMLLIElement>(null);
  const { id, name } = card.project;
  return useNear(node, early) ? (
    <WholeProjectCard {...card} node={node} arrived={early && arrived.current} />
  ) : (
    <FarCard node={node} id={id} name={name} />
  );
});

const WholeProjectCard = memo(function WholeProjectCard({
  node,
  project,
  tool,
  media,
  working,
  percent,
  href,
  at,
  acts,
  canCreateTask,
  arrived,
  selected,
  selecting,
  bulk
}: ProjectCardProps & { node: RefObject<HTMLLIElement | null>; arrived: boolean }) {
  const { t, language } = useI18n();
  const picture = useTile(media, project.cover);
  const [renaming, setRenaming] = useState(false);
  const Icon = tool?.icon ?? Film;
  const label = t('studioProjectMenu', { name: project.name });

  return (
    <Card
      node={node}
      arrived={arrived}
      selection={{
        id: project.id,
        selected,
        selecting,
        onSelect: (checked, shift) => acts.select(project.id, checked, shift)
      }}
      selectLabel={t('teamTaskSelectCard', { name: project.name })}
      bulkItems={bulk ? acts.bulkItems : undefined}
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
              if (name !== null) acts.rename(project, name);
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
          working || formatMoment(at, language)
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
          onSelect: () => acts.duplicate(project)
        },
        ...(canCreateTask
          ? [
              {
                id: 'create-task',
                label: t('launchesCreateTask'),
                icon: <ListTodo size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                onSelect: () => acts.createTask(project)
              }
            ]
          : []),
        {
          id: 'remove',
          label: t('remove'),
          icon: <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
          onSelect: () => acts.remove(project)
        }
      ]}
    />
  );
});

/** A finished video: the same card, and a press opens the file where it is. */
export function ReadyCard({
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
