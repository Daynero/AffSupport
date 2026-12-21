import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react';
import type { DragEvent, KeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import {
  Bell,
  ChevronRight,
  CircleHelp,
  Ellipsis,
  LayoutGrid,
  Pin,
  RotateCcw,
  Search,
  Settings,
  WifiOff
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  ContextMenu,
  EmptyState,
  IconButton,
  Popover,
  Skeleton
} from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { useHolidayWanted } from '../../../lib/holiday-gate';
import {
  canManage,
  COMPUTER_LABEL,
  followInApp,
  INVITATIONS,
  isSettingsPage,
  ME,
  MY_SETTINGS_LABEL,
  PEOPLE,
  placeLabel,
  SETTINGS_PAGES,
  SPACE_SETTINGS_LABEL,
  SPACES,
  TOOL_GROUPS,
  TOOLS,
  UNREAD_COUNT,
  useProtoNav,
  visibleTools
} from '../model';
import type { PlaceId, ProtoNav, SettingsOwner, SettingsPageId, Tool, ToolId } from '../model';
import {
  AvatarStack,
  CommandPalette,
  HelpPanel,
  MenuGroup,
  MenuRow,
  NotificationsPanel,
  PersonAvatar,
  PlaceView,
  ProfilePanel,
  SettingsNav,
  SettingsPane,
  SpaceSwitcherPanel,
  SpaceTile,
  StatusDot,
  StatusPanel,
  ToolMark,
  useProtoKeys
} from '../shared/index';
import { GuidePin } from './c-guide';
import { SpaceHub } from './c-hub';
import { lastPlace, rememberPlace, usePins } from './c-pins';
import './shell-c.css';

/**
 * Variant C, the owner's choice (2026-12-21): a rail of the person's own tools and an
 * overview of the space.
 *
 * - The rail, top to bottom: the space (its switcher), «Огляд» (the space's home), the
 *   pinned tools in the person's order, the last tool opened that is not pinned, «Ще»
 *   with the rest; at the foot what is not the space's: notifications, help, the local
 *   program, the person.
 * - The top bar says where: the space's name, the gear of its settings right beside it,
 *   then the place, and the knowledge guide's pin after the place's name.
 * - Whatever belongs to the space is on «Огляд»: its state, where the person stopped,
 *   every tool with its pin, and its settings by name with their current values.
 */
const HolidayLayer = lazy(() =>
  // Decoration only: a chunk that does not arrive leaves the page as it is.
  import('../../../holiday/HolidayLayer').catch(() => ({ default: () => null }))
);

/** Rail labels that would not fit one line in a 76 px cell. */
const SHORT_LABELS: Partial<Record<ToolId, string>> = {
  'ad-library': 'Бібліотека',
  stats: 'Статистика'
};

const OFF_SPACE: ReadonlyArray<PlaceId> = ['tools', 'almanac', 'spaces', 'admin', 'notifications'];
const SPACE_UTILITY: ReadonlyArray<PlaceId> = ['members', 'storage', 'trash', 'history'];

/** What a tool says while the space holds nothing of its kind. */
const FRESH: Partial<Record<PlaceId, { title: string; action: string }>> = {
  explorer: { title: 'Файлів ще немає', action: 'Завантажити' },
  launches: { title: 'Запусків ще немає', action: 'Новий запуск' },
  tasks: { title: 'Завдань ще немає', action: 'Нове завдання' },
  studio: { title: 'Монтажів ще немає', action: 'Новий монтаж' },
  catalogs: { title: 'Каталогів ще немає', action: 'Новий каталог' },
  accounts: { title: 'Акаунтів ще немає', action: 'Додати акаунт' },
  trash: { title: 'Кошик порожній', action: 'До файлів' }
};

/* ── The rail's room ────────────────────────────────────────────────────── */

const CELL = 60;
/** The space's tile above the tools and the four controls under them. */
const RAIL_FIXED = 64 + 216;

function subscribeResize(listener: () => void): () => void {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

/** With more cells than the window's height holds, the rail drops its words before it scrolls. */
function useDenseRail(cells: number): boolean {
  const height = useSyncExternalStore(subscribeResize, () => window.innerHeight);
  return cells * CELL + 24 > height - RAIL_FIXED;
}

/* ── Pieces of the rail ─────────────────────────────────────────────────── */

/** A pop-over that opens to the right of the rail, whatever button it grows from. */
function RailMenu({
  label,
  placement,
  trigger,
  children
}: {
  label: string;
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
    <div className="np-c-pop" ref={wrap}>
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
  href,
  onGo,
  icon: Icon,
  label,
  active,
  mark,
  quiet = false,
  drag
}: {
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

/** «Ще»: every tool that is not on the rail, each with its pin. */
function MoreTools({
  tools,
  nav,
  grouped,
  onClose
}: {
  tools: ReadonlyArray<Tool>;
  nav: ProtoNav;
  grouped: boolean;
  onClose: () => void;
}) {
  const { toggle, isNew, reset } = usePins();
  const row = (tool: Tool) => {
    const Icon = tool.icon;
    return (
      <li className="np-c-more-row" key={tool.id}>
        <a
          className="np-row"
          href={nav.href(tool.id)}
          onClick={event =>
            followInApp(event, () => {
              nav.go(tool.id);
              onClose();
            })
          }
        >
          <span className="np-row-lead">
            <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </span>
          <span className="np-row-label">{tool.label}</span>
          {isNew(tool.id) && (
            <Badge color="primary" variant="soft" size="xs">
              Нове
            </Badge>
          )}
        </a>
        <IconButton label="Закріпити на рейці" size="sm" onClick={() => toggle(tool.id)}>
          <Pin size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </li>
    );
  };
  return (
    <div className="np-panel">
      {grouped ? (
        TOOL_GROUPS.map(group => {
          const inGroup = tools.filter(tool => tool.group === group.id);
          if (inGroup.length === 0) return null;
          return (
            <MenuGroup key={group.id} label={group.label}>
              <ul className="np-c-more-list">{inGroup.map(row)}</ul>
            </MenuGroup>
          );
        })
      ) : (
        <MenuGroup>
          <ul className="np-c-more-list">{tools.map(row)}</ul>
        </MenuGroup>
      )}
      <MenuGroup>
        <MenuRow
          icon={LayoutGrid}
          label="Усі інструменти"
          href={nav.href('hub')}
          onPress={() => {
            nav.go('hub');
            onClose();
          }}
        />
        <MenuRow icon={RotateCcw} label="Типова рейка" onPress={reset} />
      </MenuGroup>
    </div>
  );
}

function Rail({ nav, owner, gone }: { nav: ProtoNav; owner: SettingsOwner; gone: boolean }) {
  const { pins, recent, isPinned, isNew, toggle, move, nudge } = usePins();
  const shown = visibleTools(nav.more);
  const pinned = pins
    .map(id => shown.find(tool => tool.id === id))
    .filter((tool): tool is Tool => tool !== undefined);
  const recentTool = recent ? shown.find(tool => tool.id === recent) : undefined;
  const rest = shown.filter(tool => !isPinned(tool.id));
  const dense = useDenseRail(1 + pinned.length + (recentTool ? 1 : 0) + (rest.length ? 1 : 0));

  const inSettings = nav.place === 'settings';
  const overviewActive =
    nav.place === 'hub' || SPACE_UTILITY.includes(nav.place) || (inSettings && owner === 'space');
  const needsLook =
    INVITATIONS.length > 0 || SPACES.some(space => space.id !== nav.space.id && space.attention);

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
      const box = event.currentTarget.getBoundingClientRect();
      const after = event.clientY > box.top + box.height / 2;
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
          {close => (
            <SpaceSwitcherPanel
              onClose={close}
              onPick={id =>
                nav.to({
                  spaceId: id,
                  place: lastPlace(id),
                  state: nav.state === 'gone' ? 'ok' : nav.state
                })
              }
            >
              <MenuRow
                icon={LayoutGrid}
                label="Огляд простору"
                href={nav.href('hub')}
                onPress={() => {
                  nav.go('hub');
                  close();
                }}
              />
              <MenuRow
                icon={Settings}
                label={SPACE_SETTINGS_LABEL}
                href={nav.href('settings', 'space-general')}
                onPress={() => {
                  nav.go('settings', 'space-general');
                  close();
                }}
              />
            </SpaceSwitcherPanel>
          )}
        </RailMenu>
      </div>

      <nav className="np-c-tools" aria-label="Інструменти простору">
        {!gone && (
          <>
            <RailLink
              href={nav.href('hub')}
              onGo={() => nav.go('hub')}
              icon={LayoutGrid}
              label="Огляд"
              active={overviewActive}
              mark={
                nav.space.trouble ? (
                  <span className="np-dot np-dot-warning" role="img" aria-label="Потрібна увага" />
                ) : undefined
              }
            />
            <hr className="np-c-sep" />
            {pinned.map(tool => (
              <RailLink
                key={tool.id}
                href={nav.href(tool.id)}
                onGo={() => nav.go(tool.id)}
                icon={tool.icon}
                label={SHORT_LABELS[tool.id] ?? tool.label}
                active={nav.place === tool.id}
                mark={<ToolMark tool={tool.id} compact />}
                drag={dragFor(tool)}
              />
            ))}
            {recentTool && (
              <>
                <hr className="np-c-sep" />
                <RailLink
                  href={nav.href(recentTool.id)}
                  onGo={() => nav.go(recentTool.id)}
                  icon={recentTool.icon}
                  label={SHORT_LABELS[recentTool.id] ?? recentTool.label}
                  active={nav.place === recentTool.id}
                  quiet
                  mark={<ToolMark tool={recentTool.id} compact />}
                  drag={dragFor(recentTool)}
                />
              </>
            )}
            {rest.length > 0 && (
              <RailMenu
                label="Ще інструменти"
                placement="bottom-start"
                trigger={({ open, toggle: toggleMenu }) => (
                  <button
                    type="button"
                    className="np-c-item"
                    aria-label={`Ще інструменти: ${rest.length}`}
                    aria-haspopup="dialog"
                    aria-expanded={open}
                    title="Ще інструменти"
                    onClick={toggleMenu}
                  >
                    <span className="np-c-glyph">
                      <Ellipsis size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      {rest.some(tool => isNew(tool.id)) && (
                        <span className="np-c-mark">
                          <span className="np-dot np-dot-primary" aria-hidden="true" />
                        </span>
                      )}
                    </span>
                    <span className="np-c-item-label">Ще</span>
                  </button>
                )}
              >
                {close => (
                  <MoreTools tools={rest} nav={nav} grouped={rest.length > 4} onClose={close} />
                )}
              </RailMenu>
            )}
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
              size="lg"
              pressed={open}
              aria-haspopup="dialog"
              onClick={toggleMenu}
            >
              <Bell size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {UNREAD_COUNT > 0 && <span className="np-c-bell-dot" aria-hidden="true" />}
            </IconButton>
          )}
        >
          {close => <NotificationsPanel onClose={close} />}
        </RailMenu>
        <RailMenu
          label="Довідка"
          placement="top-start"
          trigger={({ open, toggle: toggleMenu }) => (
            <IconButton
              label="Довідка"
              size="lg"
              pressed={open}
              aria-haspopup="dialog"
              onClick={toggleMenu}
            >
              <CircleHelp size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
          )}
        >
          {close => <HelpPanel onClose={close} />}
        </RailMenu>
        <RailMenu
          label="Програма Soty"
          placement="top-start"
          trigger={({ open, toggle: toggleMenu }) => (
            <IconButton
              label="Програма Soty"
              size="lg"
              pressed={open}
              aria-haspopup="dialog"
              onClick={toggleMenu}
            >
              <StatusDot withWork off={nav.state === 'agent-off'} />
            </IconButton>
          )}
        >
          {close => <StatusPanel onClose={close} />}
        </RailMenu>
        <RailMenu
          label="Профіль"
          placement="top-start"
          trigger={({ open, toggle: toggleMenu }) => (
            <IconButton
              label={`Профіль: ${ME.name}`}
              size="lg"
              aria-haspopup="dialog"
              aria-expanded={open}
              title={ME.name}
              onClick={toggleMenu}
            >
              <PersonAvatar person={ME} size="md" />
            </IconButton>
          )}
        >
          {close => <ProfilePanel onClose={close} />}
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

/* ── Where you are ──────────────────────────────────────────────────────── */

interface Crumb {
  id: string;
  label: string;
  href?: string;
  onGo?: () => void;
}

function crumbsFor(nav: ProtoNav, page: SettingsPageId, owner: SettingsOwner): Crumb[] {
  if (nav.place === 'settings') {
    const label = SETTINGS_PAGES.find(item => item.id === page)?.label ?? '';
    if (owner === 'space') {
      return [
        {
          id: 'owner',
          label: 'Налаштування',
          href: nav.href('settings', 'space-general'),
          onGo: () => nav.go('settings', 'space-general')
        },
        { id: 'page', label }
      ];
    }
    const first: SettingsPageId = owner === 'me' ? 'me-profile' : 'computer-app';
    return [
      {
        id: 'owner',
        label: owner === 'me' ? MY_SETTINGS_LABEL : COMPUTER_LABEL,
        href: nav.href('settings', first),
        onGo: () => nav.go('settings', first)
      },
      { id: 'page', label }
    ];
  }
  const place: Crumb = { id: 'place', label: placeLabel(nav.place) };
  if (!nav.sub) return [place];
  return [
    { ...place, href: nav.href(nav.place), onGo: () => nav.go(nav.place) },
    { id: 'sub', label: nav.sub }
  ];
}

function Where({
  nav,
  page,
  owner,
  inSpace,
  gone
}: {
  nav: ProtoNav;
  page: SettingsPageId;
  owner: SettingsOwner;
  /** The place belongs to the open space: its name and its gear lead the trail. */
  inSpace: boolean;
  gone: boolean;
}) {
  if (gone) {
    return (
      <nav className="np-c-crumbs" aria-label="Де ви">
        <ol>
          <li>
            <span aria-current="page">Простір недоступний</span>
          </li>
        </ol>
      </nav>
    );
  }
  const items = crumbsFor(nav, page, owner);
  const inSpaceSettings = nav.place === 'settings' && owner === 'space';
  const last = items[items.length - 1];
  return (
    <nav className="np-c-crumbs" aria-label="Де ви">
      <ol>
        {inSpace && (
          <li className="np-c-crumb-space">
            <a href={nav.href('hub')} onClick={event => followInApp(event, () => nav.go('hub'))}>
              {nav.space.name}
            </a>
            <IconButton
              label={SPACE_SETTINGS_LABEL}
              size="sm"
              pressed={inSpaceSettings}
              onClick={() => nav.go('settings', 'space-general')}
            >
              <Settings size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
          </li>
        )}
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          const { href, onGo } = item;
          return (
            <li key={item.id} className={isLast ? 'is-current' : undefined}>
              {(index > 0 || inSpace) && (
                <ChevronRight
                  className="np-c-crumb-sep"
                  size={ICON_SIZE}
                  strokeWidth={ICON_STROKE}
                  aria-hidden="true"
                />
              )}
              {href && onGo && !isLast ? (
                <a href={href} onClick={event => followInApp(event, onGo)}>
                  {item.label}
                </a>
              ) : (
                <span aria-current={isLast ? 'page' : undefined}>{item.label}</span>
              )}
            </li>
          );
        })}
        {inSpace && last && (
          <li className="np-c-crumb-guide">
            <GuidePin
              place={nav.place}
              placeLabel={nav.place === 'settings' ? SPACE_SETTINGS_LABEL : placeLabel(nav.place)}
              onAtlas={() => nav.go('almanac')}
            />
          </li>
        )}
      </ol>
    </nav>
  );
}

/* ── The shell ──────────────────────────────────────────────────────────── */

export default function ShellC() {
  const nav = useProtoNav();
  const { visit } = usePins();
  const holiday = useHolidayWanted();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  useProtoKeys({ onPalette: openPalette });

  const page: SettingsPageId = isSettingsPage(nav.sub) ? nav.sub : 'space-general';
  const owner = SETTINGS_PAGES.find(item => item.id === page)?.owner ?? 'space';
  const inSettings = nav.place === 'settings';
  const inSpace = !OFF_SPACE.includes(nav.place) && !(inSettings && owner !== 'space');
  const gone = nav.state === 'gone' && inSpace;
  const loading = nav.state === 'loading' && inSpace;
  const manage = canManage(nav.space);
  const tool = TOOLS.find(item => item.id === nav.place);

  const { place, space } = nav;
  useEffect(() => {
    if (tool) visit(tool.id);
    if (tool || place === 'hub') rememberPlace(space.id, place);
  }, [tool, place, space.id, visit]);

  let content: ReactNode;
  if (gone) {
    content = (
      <div className="np-c-center">
        <EmptyState
          size="lg"
          titleAs="h1"
          title="Цього простору більше немає"
          description="Його видалили, або вас вилучили з учасників."
          action={
            <Button color="primary" onClick={() => nav.to({ place: 'spaces', state: 'ok' })}>
              Усі простори
            </Button>
          }
        />
      </div>
    );
  } else if (nav.place === 'hub') {
    content = <SpaceHub nav={nav} />;
  } else if (loading) {
    content = (
      <div className="np-c-loading" aria-busy="true">
        <Skeleton shape="row" count={8} label="Завантажуємо" />
      </div>
    );
  } else if (inSettings) {
    content = (
      <div className="np-c-settings-layout">
        <div className="np-c-settings-nav">
          <SettingsNav
            current={page}
            owners={owner === 'space' ? ['space'] : ['me', 'computer']}
            hrefFor={id => nav.href('settings', id)}
            onPick={id => nav.swap(id)}
          />
          <div className="np-c-settings-cross">
            {owner === 'space' ? (
              <MenuRow
                leading={<PersonAvatar person={ME} size="sm" />}
                label={MY_SETTINGS_LABEL}
                href={nav.href('settings', 'me-profile')}
                onPress={() => nav.go('settings', 'me-profile')}
              />
            ) : (
              <MenuRow
                leading={<SpaceTile space={nav.space} size="sm" />}
                label={SPACE_SETTINGS_LABEL}
                hint={nav.space.name}
                href={nav.href('settings', 'space-general')}
                onPress={() => nav.go('settings', 'space-general')}
              />
            )}
          </div>
        </div>
        <div className="np-c-settings-pane">
          {owner === 'space' && !manage && (
            <Alert
              color="neutral"
              variant="subtle"
              live="none"
              title="Змінює власник або адміністратор простору"
            />
          )}
          <SettingsPane page={page} />
        </div>
      </div>
    );
  } else if (nav.space.fresh && FRESH[nav.place]) {
    const empty = FRESH[nav.place]!;
    const Icon = tool?.icon ?? LayoutGrid;
    content = (
      <div className="np-c-center">
        <EmptyState
          size="lg"
          titleAs="h1"
          icon={<Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          title={empty.title}
          action={
            <Button
              color="primary"
              onClick={() => (nav.place === 'trash' ? nav.go('explorer') : undefined)}
            >
              {empty.action}
            </Button>
          }
        />
      </div>
    );
  } else {
    content = <PlaceView place={nav.place} sub={nav.sub} />;
  }

  const airy = nav.place === 'hub' || inSettings || gone;
  return (
    <div className="np-c-shell" data-airy={airy ? 'true' : undefined}>
      {holiday && (
        <Suspense fallback={null}>
          <HolidayLayer holiday="winter" />
        </Suspense>
      )}
      <Rail nav={nav} owner={owner} gone={gone} />
      <div className="np-c-main">
        <header className="np-c-topbar">
          <Where nav={nav} page={page} owner={owner} inSpace={inSpace} gone={gone} />
          <button
            type="button"
            className="np-c-cmd"
            aria-label="Пошук і команди"
            onClick={openPalette}
          >
            <Search size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <span className="np-c-cmd-text">Пошук і команди</span>
            <kbd className="np-c-cmd-key">⌘K</kbd>
          </button>
          <div className="np-c-topbar-end">
            {inSpace && !gone && nav.space.members > 1 && (
              <AvatarStack
                people={PEOPLE}
                max={2}
                label="Учасники"
                href={nav.href('settings', 'space-members')}
                onPress={() => nav.go('settings', 'space-members')}
              />
            )}
          </div>
        </header>
        {nav.state === 'offline' && (
          <Alert
            className="np-c-strip"
            color="warning"
            variant="subtle"
            live="status"
            icon={<WifiOff size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            title="Немає зв’язку. Показуємо збережене, зміни надішлемо, коли зв’язок повернеться."
            action={
              <Button size="sm" variant="outline" onClick={() => nav.setState('ok')}>
                Повторити
              </Button>
            }
          />
        )}
        {nav.state === 'agent-off' && nav.place === 'studio' && (
          <Alert
            className="np-c-strip"
            color="warning"
            variant="subtle"
            live="status"
            title="Програму Soty не підключено: монтаж і стискання стоять."
            action={
              <Button size="sm" variant="outline" onClick={() => nav.setState('ok')}>
                Підключити
              </Button>
            }
          />
        )}
        <main className="np-c-content">{content}</main>
      </div>
      <CommandPalette open={paletteOpen} onClose={closePalette} />
    </div>
  );
}
