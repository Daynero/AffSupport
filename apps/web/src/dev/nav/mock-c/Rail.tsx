import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react';
import type { DragEvent, KeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import {
  Bell,
  Ellipsis,
  HardDrive,
  History,
  LayoutGrid,
  Pin,
  RotateCcw,
  Trash2,
  Users
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { ContextMenu, IconButton, Popover } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { followInApp, ME, visibleTools } from '../model';
import type { PlaceId, ProtoNav, SettingsOwner, Tool, ToolId } from '../model';
import { MenuGroup, MenuRow, PersonAvatar, ProgressRing, SpaceTile } from '../shared/index';
import { usePins } from '../variants/c-pins';
import { NotesPanel, ProfilePanel, ProgramPanel, SpacesPanel } from './panels';
import { myOpenTasks, spaceData, troubles, useMock, workOf } from './store';
import type { SpaceData } from './store';

const SPACE_UTILITY: ReadonlyArray<PlaceId> = ['members', 'storage', 'trash', 'history'];

const SPACE_PLACES: ReadonlyArray<{ id: PlaceId; label: string; icon: LucideIcon }> = [
  { id: 'members', label: 'Учасники', icon: Users },
  { id: 'storage', label: 'Сховище', icon: HardDrive },
  { id: 'trash', label: 'Кошик', icon: Trash2 },
  { id: 'history', label: 'Історія', icon: History }
];

/* ── The rail's room ────────────────────────────────────────────────────── */

const CELL = 58;
/** The space's tile above the tools, the three controls under them, the gaps between. */
const RAIL_FIXED = 64 + 144 + 28;

function subscribeResize(listener: () => void): () => void {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

/**
 * In a low window the rail drops its words. Reckoned from the most cells there can ever be —
 * «Огляд», every tool, «Ще» — so that one press on a pin never changes the look of them all.
 */
function useDenseRail(tools: number): boolean {
  const height = useSyncExternalStore(subscribeResize, () => window.innerHeight);
  return (tools + 2) * CELL > height - RAIL_FIXED;
}

function motion(name: '--motion-base' | '--motion-fast'): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
}

/**
 * The rail's own movement: one mark slides to the open cell, and cells that change places
 * slide there too. Everything is measured after the layout and moved by `transform`.
 */
function useRailMotion(active: string | null) {
  const box = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const tops = useRef<ReadonlyMap<string, number>>(new Map());

  const settle = useCallback(() => {
    if (!box.current || !mark.current) return;
    const easing = getComputedStyle(document.documentElement).getPropertyValue('--ease-out-curve');
    const next = new Map<string, number>();
    let at: HTMLElement | null = null;
    for (const cell of box.current.querySelectorAll<HTMLElement>('[data-cell]')) {
      const id = cell.dataset.cell ?? '';
      const top = cell.offsetTop;
      const before = tops.current.get(id);
      next.set(id, top);
      if (id === active) at = cell.querySelector<HTMLElement>('.np-c-glyph');
      if (tops.current.size === 0) continue;
      if (before === undefined) {
        cell.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motion('--motion-base') });
      } else if (before !== top) {
        cell.animate([{ transform: `translateY(${before - top}px)` }, { transform: 'none' }], {
          duration: motion('--motion-base'),
          easing
        });
      }
    }
    tops.current = next;
    const { style } = mark.current;
    if (!at) {
      style.opacity = '0';
      return;
    }
    // The first place, or a place after none, is taken without a slide from the top.
    const jump = style.opacity !== '1';
    if (jump) style.transitionProperty = 'opacity';
    style.opacity = '1';
    style.height = `${at.offsetHeight}px`;
    style.transform = `translateY(${at.offsetTop}px)`;
    if (jump) {
      void mark.current.offsetWidth;
      style.transitionProperty = '';
    }
  }, [active]);

  useLayoutEffect(settle);
  return { box, mark };
}

/* ── Pieces ─────────────────────────────────────────────────────────────── */

/** A pop-over that opens to the right of the rail, whatever button it grows from. */
function RailMenu({
  label,
  cell,
  placement,
  trigger,
  children
}: {
  label: string;
  cell?: string;
  placement: 'bottom-start' | 'top-start';
  trigger: (state: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const within = useMemo(() => [wrap], []);
  const close = useCallback(() => setOpen(false), []);
  const toggle = useCallback(() => setOpen(current => !current), []);
  return (
    <div className="np-c-pop" ref={wrap} data-cell={cell}>
      {trigger({ open, toggle })}
      <span className="np-c-pop-anchor" ref={anchor} aria-hidden="true" />
      <Popover
        open={open}
        onClose={close}
        anchor={anchor}
        within={within}
        placement={placement}
        label={label}
        frequent
        className="np-c-popover"
      >
        {children(close)}
      </Popover>
    </div>
  );
}

interface RailDrag {
  drop: 'before' | 'after' | null;
  onStart: (event: DragEvent<HTMLAnchorElement>) => void;
  onOver: (event: DragEvent<HTMLAnchorElement>) => void;
  onDrop: (event: DragEvent<HTMLAnchorElement>) => void;
  onEnd: () => void;
  onNudge: (by: -1 | 1) => void;
  onMenu: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
}

function RailLink({
  id,
  href,
  onGo,
  icon: Icon,
  label,
  active,
  mark,
  quiet = false,
  drag
}: {
  id: string;
  href: string;
  onGo: () => void;
  icon: LucideIcon;
  label: string;
  active: boolean;
  mark?: ReactNode;
  /** The cell of a tool that is here only because it was opened last. */
  quiet?: boolean;
  drag?: RailDrag;
}) {
  const onKey = (event: KeyboardEvent<HTMLAnchorElement>) => {
    if (!drag || !event.altKey) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    drag.onNudge(event.key === 'ArrowUp' ? -1 : 1);
  };
  return (
    <a
      className="np-c-item"
      data-cell={id}
      href={href}
      aria-current={active ? 'page' : undefined}
      title={label}
      data-quiet={quiet ? 'true' : undefined}
      data-drop={drag?.drop ?? undefined}
      draggable={drag ? true : undefined}
      onDragStart={drag?.onStart}
      onDragOver={drag?.onOver}
      onDrop={drag?.onDrop}
      onDragEnd={drag?.onEnd}
      onContextMenu={drag?.onMenu}
      onKeyDown={onKey}
      onClick={event => followInApp(event, onGo)}
    >
      <span className="np-c-glyph">
        <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        {mark && <span className="np-c-mark">{mark}</span>}
      </span>
      <span className="np-c-item-label">{label}</span>
    </a>
  );
}

/** What a tool says on the rail: tasks that wait for me, a montage under way. */
export function toolMark(tool: ToolId, data: SpaceData): ReactNode {
  if (tool === 'tasks') {
    const mine = myOpenTasks(data);
    return mine > 0 ? (
      <span className="np-dot np-dot-primary" role="img" aria-label={`Мої завдання: ${mine}`} />
    ) : null;
  }
  const place = tool === 'studio' || tool === 'catalogs' || tool === 'launches' ? tool : null;
  const work = place ? workOf(data).find(item => item.place === place) : undefined;
  return work ? <ProgressRing value={work.progress / 100} label="Триває" /> : null;
}

/** «Ще»: every tool with its pin, and the places of the space that are not tools. */
function MorePanel({ nav, onClose }: { nav: ProtoNav; onClose: () => void }) {
  const { isPinned, toggle, reset } = usePins();
  const tools = visibleTools(nav.more).sort((left, right) => left.rank - right.rank);
  const open = (place: PlaceId) => () => {
    nav.go(place);
    onClose();
  };
  return (
    <div className="np-panel">
      <MenuGroup label="Інструменти">
        <ul className="np-c-more-list">
          {tools.map(tool => {
            const pinned = isPinned(tool.id);
            return (
              <li className="np-c-more-row" key={tool.id}>
                <MenuRow
                  icon={tool.icon}
                  label={tool.label}
                  href={nav.href(tool.id)}
                  onPress={open(tool.id)}
                />
                <IconButton
                  label={pinned ? `Відкріпити: ${tool.label}` : `Закріпити: ${tool.label}`}
                  title={pinned ? 'Відкріпити з рейки' : 'Закріпити на рейці'}
                  size="sm"
                  color={pinned ? 'secondary' : 'neutral'}
                  pressed={pinned}
                  onClick={() => toggle(tool.id)}
                >
                  <Pin size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              </li>
            );
          })}
        </ul>
        <MenuRow icon={RotateCcw} label="Типова рейка" onPress={reset} />
      </MenuGroup>
      <MenuGroup label={nav.space.name}>
        {SPACE_PLACES.map(item => (
          <MenuRow
            key={item.id}
            icon={item.icon}
            label={item.label}
            href={nav.href(item.id)}
            onPress={open(item.id)}
          />
        ))}
      </MenuGroup>
    </div>
  );
}

/* ── The rail ───────────────────────────────────────────────────────────── */

export function Rail({
  nav,
  owner,
  gone,
  onKeys
}: {
  nav: ProtoNav;
  owner: SettingsOwner;
  gone: boolean;
  onKeys: () => void;
}) {
  const mock = useMock();
  const data = spaceData(mock, nav.spaceId);
  const { pins, recent, isPinned, toggle, move, nudge } = usePins();
  const shown = visibleTools(nav.more);
  const pinned = pins
    .map(id => shown.find(tool => tool.id === id))
    .filter((tool): tool is Tool => tool !== undefined);
  const recentTool = recent ? shown.find(tool => tool.id === recent) : undefined;
  const dense = useDenseRail(shown.length);

  const inSettings = nav.place === 'settings';
  const overview =
    nav.place === 'hub' || SPACE_UTILITY.includes(nav.place) || (inSettings && owner === 'space');
  const active = gone ? null : overview ? 'hub' : nav.place;
  const { box, mark } = useRailMotion(active);

  const needsLook =
    mock.invitations.length > 0 ||
    mock.spaces.some(
      space => space.id !== nav.spaceId && troubles(spaceData(mock, space.id)).length > 0
    );
  const unread = mock.notes.some(note => note.unread);
  const working = workOf(data).length > 0;

  const [dragging, setDragging] = useState<ToolId | null>(null);
  const [over, setOver] = useState<{ id: ToolId; after: boolean } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; tool: ToolId } | null>(null);
  const endDrag = () => {
    setDragging(null);
    setOver(null);
  };

  const dragFor = (tool: Tool): RailDrag => ({
    drop: over?.id === tool.id && dragging !== tool.id ? (over.after ? 'after' : 'before') : null,
    onStart: event => {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', tool.label);
      setDragging(tool.id);
    },
    onOver: event => {
      if (!dragging) return;
      event.preventDefault();
      const cell = event.currentTarget.getBoundingClientRect();
      const after = event.clientY > cell.top + cell.height / 2;
      setOver(current =>
        current?.id === tool.id && current.after === after ? current : { id: tool.id, after }
      );
    },
    onDrop: event => {
      event.preventDefault();
      if (dragging && isPinned(tool.id)) {
        const at = pins.indexOf(tool.id);
        const before = over?.after ? (pins[at + 1] ?? null) : tool.id;
        if (before !== dragging) move(dragging, before);
      }
      endDrag();
    },
    onEnd: endDrag,
    onNudge: by => nudge(tool.id, by),
    onMenu: event => {
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY, tool: tool.id });
    }
  });

  const menuPinned = menu ? isPinned(menu.tool) : false;
  const menuAt = menu ? pins.indexOf(menu.tool) : -1;

  return (
    <aside className="np-c-rail" data-dense={dense ? 'true' : undefined}>
      <div className="np-c-rail-top">
        <RailMenu
          label="Простори"
          placement="bottom-start"
          trigger={({ open, toggle: toggleMenu }) => (
            <IconButton
              label={`Простір «${nav.space.name}»`}
              size="lg"
              aria-haspopup="dialog"
              aria-expanded={open}
              title={nav.space.name}
              onClick={toggleMenu}
            >
              <SpaceTile space={nav.space} size="md" />
              {needsLook && <span className="np-c-tile-dot" aria-hidden="true" />}
            </IconButton>
          )}
        >
          {close => <SpacesPanel nav={nav} onClose={close} />}
        </RailMenu>
      </div>

      <nav className="np-c-tools" aria-label="Інструменти простору" ref={box}>
        <span className="np-c-indicator" ref={mark} aria-hidden="true" />
        {!gone && (
          <>
            <RailLink
              id="hub"
              href={nav.href('hub')}
              onGo={() => nav.go('hub')}
              icon={LayoutGrid}
              label="Огляд"
              active={overview}
              mark={
                troubles(data).length > 0 ? (
                  <span className="np-dot np-dot-warning" role="img" aria-label="Потрібна увага" />
                ) : undefined
              }
            />
            <hr className="np-c-sep" />
            {pinned.map(tool => (
              <RailLink
                key={tool.id}
                id={tool.id}
                href={nav.href(tool.id)}
                onGo={() => nav.go(tool.id)}
                icon={tool.icon}
                label={tool.label}
                active={nav.place === tool.id}
                mark={toolMark(tool.id, data)}
                drag={dragFor(tool)}
              />
            ))}
            {recentTool && (
              <RailLink
                key={recentTool.id}
                id={recentTool.id}
                href={nav.href(recentTool.id)}
                onGo={() => nav.go(recentTool.id)}
                icon={recentTool.icon}
                label={recentTool.label}
                active={nav.place === recentTool.id}
                quiet
                mark={toolMark(recentTool.id, data)}
                drag={dragFor(recentTool)}
              />
            )}
            <RailMenu
              label="Ще"
              cell="more"
              placement="bottom-start"
              trigger={({ open, toggle: toggleMenu }) => (
                <button
                  type="button"
                  className="np-c-item"
                  aria-label="Ще: усі інструменти й місця простору"
                  aria-haspopup="dialog"
                  aria-expanded={open}
                  onClick={toggleMenu}
                >
                  <span className="np-c-glyph">
                    <Ellipsis size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </span>
                  <span className="np-c-item-label">Ще</span>
                </button>
              )}
            >
              {close => <MorePanel nav={nav} onClose={close} />}
            </RailMenu>
          </>
        )}
      </nav>

      <div className="np-c-rail-bottom">
        <RailMenu
          label="Сповіщення"
          placement="top-start"
          trigger={({ open, toggle: toggleMenu }) => (
            <IconButton
              label="Сповіщення"
              size="md"
              pressed={open}
              aria-haspopup="dialog"
              onClick={toggleMenu}
            >
              <Bell size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <span
                className="np-c-bell-dot"
                data-on={unread ? 'true' : undefined}
                aria-hidden="true"
              />
            </IconButton>
          )}
        >
          {close => <NotesPanel nav={nav} onClose={close} />}
        </RailMenu>
        <RailMenu
          label="Програма Soty"
          placement="top-start"
          trigger={({ open, toggle: toggleMenu }) => (
            <IconButton
              label="Програма Soty"
              size="md"
              pressed={open}
              aria-haspopup="dialog"
              onClick={toggleMenu}
            >
              <span className={`np-status${working ? ' is-working' : ''}`} aria-hidden="true">
                <span className="np-status-dot" />
              </span>
            </IconButton>
          )}
        >
          {close => <ProgramPanel nav={nav} onClose={close} />}
        </RailMenu>
        <RailMenu
          label="Профіль"
          placement="top-start"
          trigger={({ open, toggle: toggleMenu }) => (
            <IconButton
              label={`Профіль: ${mock.me.name}`}
              size="md"
              aria-haspopup="dialog"
              aria-expanded={open}
              title={mock.me.name}
              onClick={toggleMenu}
            >
              <PersonAvatar person={ME} size="md" />
            </IconButton>
          )}
        >
          {close => <ProfilePanel nav={nav} onClose={close} onKeys={onKeys} />}
        </RailMenu>
      </div>

      <ContextMenu
        at={menu ? { x: menu.x, y: menu.y } : null}
        onClose={() => setMenu(null)}
        label="Рейка"
        items={
          menu
            ? menuPinned
              ? [
                  {
                    id: 'up',
                    label: 'Вище',
                    trailing: '⌥↑',
                    disabled: menuAt <= 0,
                    onSelect: () => nudge(menu.tool, -1)
                  },
                  {
                    id: 'down',
                    label: 'Нижче',
                    trailing: '⌥↓',
                    disabled: menuAt === pins.length - 1,
                    onSelect: () => nudge(menu.tool, 1)
                  },
                  'separator',
                  { id: 'unpin', label: 'Відкріпити з рейки', onSelect: () => toggle(menu.tool) }
                ]
              : [{ id: 'pin', label: 'Закріпити на рейці', onSelect: () => toggle(menu.tool) }]
            : []
        }
      />
    </aside>
  );
}
