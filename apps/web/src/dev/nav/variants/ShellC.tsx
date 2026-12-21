import { useCallback, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Bell, ChevronRight, CircleHelp, LayoutGrid, Search, Settings } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { IconButton, Popover } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import {
  COMPUTER_LABEL,
  followInApp,
  isSettingsPage,
  ME,
  MY_SETTINGS_LABEL,
  PEOPLE,
  placeLabel,
  SETTINGS_PAGES,
  SPACE_SETTINGS_LABEL,
  TOOLS,
  UNREAD_COUNT,
  useProtoNav,
  visibleTools
} from '../model';
import type { PlaceId, ProtoNav, SettingsPageId, ToolId } from '../model';
import {
  AvatarStack,
  CommandPalette,
  HelpPanel,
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
import { SpaceHub } from './c-hub';
import { usePins } from './c-pins';
import './shell-c.css';

/** Rail labels that would not fit one line in a 64 px cell. */
const SHORT_LABELS: Partial<Record<ToolId, string>> = { 'ad-library': 'Бібліотека' };

type RailActive = ToolId | 'all' | null;

const GLOBAL_PLACES_OFF_SPACE: ReadonlyArray<PlaceId> = [
  'tools',
  'almanac',
  'spaces',
  'admin',
  'notifications'
];

function railActive(nav: ProtoNav, page: SettingsPageId): RailActive {
  const tool = TOOLS.find(item => item.id === nav.place);
  if (tool) return tool.id;
  if (nav.place === 'hub') return 'all';
  if (nav.place === 'settings') return page.startsWith('space-') ? 'all' : null;
  if (['members', 'storage', 'trash', 'history'].includes(nav.place)) return 'all';
  return null;
}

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

function RailLink({
  href,
  onGo,
  icon: Icon,
  label,
  active,
  mark
}: {
  href: string;
  onGo: () => void;
  icon: LucideIcon;
  label: string;
  active: boolean;
  mark?: ReactNode;
}) {
  return (
    <a
      className="np-c-item"
      href={href}
      aria-current={active ? 'page' : undefined}
      title={label}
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

function Rail({ nav, page }: { nav: ProtoNav; page: SettingsPageId }) {
  const { pins } = usePins();
  const active = railActive(nav, page);
  const shown = visibleTools(nav.more);
  const pinned = pins
    .map(id => shown.find(tool => tool.id === id))
    .filter((tool): tool is NonNullable<typeof tool> => tool !== undefined);
  const temporary =
    active && active !== 'all' && !pinned.some(tool => tool.id === active)
      ? shown.find(tool => tool.id === active)
      : undefined;

  return (
    <aside className="np-c-rail">
      <div className="np-c-rail-top">
        <RailMenu
          label="Простори"
          placement="bottom-start"
          trigger={({ open, toggle }) => (
            <button
              type="button"
              className="np-c-tilebtn"
              aria-label={`Простір «${nav.space.name}»`}
              aria-haspopup="dialog"
              aria-expanded={open}
              title={nav.space.name}
              onClick={toggle}
            >
              <SpaceTile space={nav.space} size="md" />
            </button>
          )}
        >
          {close => (
            <SpaceSwitcherPanel onClose={close}>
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

      <nav className="np-c-tools" aria-label="Закріплені інструменти">
        {pinned.map(tool => (
          <RailLink
            key={tool.id}
            href={nav.href(tool.id)}
            onGo={() => nav.go(tool.id)}
            icon={tool.icon}
            label={SHORT_LABELS[tool.id] ?? tool.label}
            active={active === tool.id}
            mark={<ToolMark tool={tool.id} compact />}
          />
        ))}
        {temporary && (
          <>
            <hr className="np-c-sep" />
            <RailLink
              href={nav.href(temporary.id)}
              onGo={() => nav.go(temporary.id)}
              icon={temporary.icon}
              label={SHORT_LABELS[temporary.id] ?? temporary.label}
              active
              mark={<ToolMark tool={temporary.id} compact />}
            />
          </>
        )}
        <hr className="np-c-sep" />
        <RailLink
          href={nav.href('hub')}
          onGo={() => nav.go('hub')}
          icon={LayoutGrid}
          label="Усі"
          active={active === 'all'}
        />
      </nav>

      <div className="np-c-rail-bottom">
        <RailMenu
          label="Сповіщення"
          placement="top-start"
          trigger={({ open, toggle }) => (
            <IconButton
              label="Сповіщення"
              size="lg"
              pressed={open}
              aria-haspopup="dialog"
              onClick={toggle}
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
          trigger={({ open, toggle }) => (
            <IconButton
              label="Довідка"
              size="lg"
              pressed={open}
              aria-haspopup="dialog"
              onClick={toggle}
            >
              <CircleHelp size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
          )}
        >
          {close => <HelpPanel onClose={close} />}
        </RailMenu>
        <RailMenu
          label="Стан"
          placement="top-start"
          trigger={({ open, toggle }) => (
            <IconButton
              label="Стан"
              size="lg"
              pressed={open}
              aria-haspopup="dialog"
              onClick={toggle}
            >
              <StatusDot withWork />
            </IconButton>
          )}
        >
          {close => <StatusPanel onClose={close} />}
        </RailMenu>
        <RailMenu
          label="Профіль"
          placement="top-start"
          trigger={({ open, toggle }) => (
            <button
              type="button"
              className="np-c-avatarbtn"
              aria-label={`Профіль: ${ME.name}`}
              aria-haspopup="dialog"
              aria-expanded={open}
              title={ME.name}
              onClick={toggle}
            >
              <PersonAvatar person={ME} size="md" />
            </button>
          )}
        >
          {close => <ProfilePanel onClose={close} />}
        </RailMenu>
      </div>
    </aside>
  );
}

interface Crumb {
  id: string;
  label: string;
  href?: string;
  onGo?: () => void;
}

function crumbsFor(nav: ProtoNav, page: SettingsPageId): Crumb[] {
  const home: Crumb = {
    id: 'space',
    label: nav.space.name,
    href: nav.href('hub'),
    onGo: () => nav.go('hub')
  };
  if (nav.place === 'settings') {
    const current = SETTINGS_PAGES.find(item => item.id === page);
    const label = current?.label ?? '';
    if (current?.owner === 'me') {
      return [
        {
          id: 'owner',
          label: MY_SETTINGS_LABEL,
          href: nav.href('settings', 'me-profile'),
          onGo: () => nav.go('settings', 'me-profile')
        },
        { id: 'page', label }
      ];
    }
    if (current?.owner === 'computer') {
      return [
        {
          id: 'owner',
          label: COMPUTER_LABEL,
          href: nav.href('settings', 'computer-app'),
          onGo: () => nav.go('settings', 'computer-app')
        },
        { id: 'page', label }
      ];
    }
    return [
      home,
      {
        id: 'owner',
        label: 'Налаштування',
        href: nav.href('settings', 'space-general'),
        onGo: () => nav.go('settings', 'space-general')
      },
      { id: 'page', label }
    ];
  }
  const trail: Crumb[] = [
    home,
    { id: 'place', label: placeLabel(nav.place), ...(nav.sub ? placeLink(nav) : {}) }
  ];
  if (nav.sub) trail.push({ id: 'sub', label: nav.sub });
  return trail;
}

function placeLink(nav: ProtoNav): Pick<Crumb, 'href' | 'onGo'> {
  return { href: nav.href(nav.place), onGo: () => nav.go(nav.place) };
}

function Crumbs({ nav, page }: { nav: ProtoNav; page: SettingsPageId }) {
  const items = crumbsFor(nav, page);
  return (
    <nav className="np-c-crumbs" aria-label="Де ви">
      <ol>
        {items.map((item, index) => {
          const last = index === items.length - 1;
          const { href, onGo } = item;
          return (
            <li key={item.id}>
              {index > 0 && (
                <ChevronRight
                  className="np-c-crumb-sep"
                  size={ICON_SIZE}
                  strokeWidth={ICON_STROKE}
                  aria-hidden="true"
                />
              )}
              {href && onGo && !last ? (
                <a href={href} onClick={event => followInApp(event, onGo)}>
                  {item.label}
                </a>
              ) : (
                <span aria-current={last ? 'page' : undefined}>{item.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export default function ShellC() {
  const nav = useProtoNav();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  useProtoKeys({ onPalette: openPalette });

  const page: SettingsPageId = isSettingsPage(nav.sub) ? nav.sub : 'space-general';
  const owner = SETTINGS_PAGES.find(item => item.id === page)?.owner ?? 'space';
  const inSettings = nav.place === 'settings';
  const showPeople =
    !GLOBAL_PLACES_OFF_SPACE.includes(nav.place) && !(inSettings && owner !== 'space');

  let content: ReactNode;
  if (nav.place === 'hub') {
    content = <SpaceHub nav={nav} />;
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
        </div>
        <div className="np-c-settings-pane">
          <SettingsPane page={page} />
        </div>
      </div>
    );
  } else {
    content = <PlaceView place={nav.place} sub={nav.sub} />;
  }

  return (
    <div className="np-c-shell">
      <Rail nav={nav} page={page} />
      <div className="np-c-main">
        <header className="np-c-topbar">
          <Crumbs nav={nav} page={page} />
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
            {showPeople && (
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
        <main className="np-c-content">{content}</main>
      </div>
      <CommandPalette open={paletteOpen} onClose={closePalette} />
    </div>
  );
}
