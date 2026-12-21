import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode, RefObject } from 'react';
import {
  ArrowLeft,
  Bell,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleHelp,
  Folder,
  HardDrive,
  History,
  PanelLeft,
  PanelLeftClose,
  Search,
  Settings,
  Trash2,
  Users,
  Wrench
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Badge, IconButton, Popover, Tooltip } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import {
  followInApp,
  isSettingsPage,
  ME,
  CELLS,
  MY_SETTINGS_LABEL,
  SPACE_SETTINGS_LABEL,
  TOOL_GROUPS,
  UNREAD_COUNT,
  useProtoNav,
  visibleTools
} from '../model';
import type { PlaceId, ProtoNav, SettingsPageId, Tool } from '../model';
import {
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
import { FOLDERS } from '../shared/mock-content';
import './shell-a.css';

const COLLAPSED_KEY = 'soty.nav-proto.a.collapsed';
const FOLDERS_KEY = 'soty.nav-proto.a.folders';
const NARROW_QUERY = '(max-width: 1024px)';

type PanelId = 'space' | 'notifications' | 'help' | 'status' | 'profile';

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function useNarrow(): boolean {
  const subscribe = useCallback((listener: () => void) => {
    const query = window.matchMedia(NARROW_QUERY);
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
  }, []);
  return useSyncExternalStore(subscribe, () => window.matchMedia(NARROW_QUERY).matches);
}

function Glyph({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />;
}

function join(...parts: Array<string | false | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** A navigation target: a real link that a plain click keeps inside the prototype. */
function Link({
  nav,
  place,
  sub,
  active,
  within,
  label,
  icon,
  rail,
  trailing,
  onFollow
}: {
  nav: ProtoNav;
  place: PlaceId;
  sub?: string | null;
  active: boolean;
  /** The current place is inside this one: the row is lit, the mark is on the child. */
  within?: boolean;
  label: string;
  icon: LucideIcon;
  rail: boolean;
  trailing?: ReactNode;
  onFollow: () => void;
}) {
  const link = (
    <a
      className={join(
        rail ? 'np-a-rail-item' : 'np-a-item',
        active && 'is-active',
        within && 'is-within'
      )}
      href={nav.href(place, sub ?? null)}
      aria-current={active ? 'page' : undefined}
      aria-label={rail ? label : undefined}
      onClick={event =>
        followInApp(event, () => {
          nav.go(place, sub ?? null);
          onFollow();
        })
      }
    >
      <Glyph icon={icon} />
      {!rail && <span className="np-a-item-label">{label}</span>}
      {trailing}
    </a>
  );
  return rail ? (
    <Tooltip label={label} asChild placement="bottom">
      {link}
    </Tooltip>
  ) : (
    link
  );
}

function ToolLink({
  nav,
  tool,
  rail,
  onFollow
}: {
  nav: ProtoNav;
  tool: Tool;
  rail: boolean;
  onFollow: () => void;
}) {
  return (
    <Link
      nav={nav}
      place={tool.id}
      active={nav.place === tool.id}
      label={tool.label}
      icon={tool.icon}
      rail={rail}
      onFollow={onFollow}
      trailing={
        rail ? (
          <span className="np-a-rail-mark">
            <ToolMark tool={tool.id} compact />
          </span>
        ) : (
          <ToolMark tool={tool.id} />
        )
      }
    />
  );
}

function readFolders(): boolean | null {
  try {
    const stored = window.localStorage.getItem(FOLDERS_KEY);
    return stored === null ? null : stored === 'open';
  } catch {
    return null;
  }
}

/**
 * «Провідник» with its folders under it. The explorer then has one left column, not two,
 * and one mark of where you are: on a 1440 px screen that is a fifth tile in the row.
 */
function ExplorerBranch({
  nav,
  tool,
  onFollow
}: {
  nav: ProtoNav;
  tool: Tool;
  onFollow: () => void;
}) {
  const [choice, setChoice] = useState(readFolders);
  const here = nav.place === 'explorer' || nav.place === 'trash';
  const atRoot = nav.place === 'explorer' && !nav.sub;
  // With the grown tool list the folders start folded, so every tool stays on screen.
  const open = here && (choice ?? !nav.more);
  const toggle = () => {
    const next = !open;
    setChoice(next);
    try {
      window.localStorage.setItem(FOLDERS_KEY, next ? 'open' : 'closed');
    } catch {
      // A private window keeps the choice for this visit only.
    }
  };
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="np-a-branch">
      <div className="np-a-branch-head">
        <Link
          nav={nav}
          place={tool.id}
          active={atRoot}
          within={here && !atRoot}
          label={tool.label}
          icon={tool.icon}
          rail={false}
          onFollow={onFollow}
        />
        {here && (
          <button
            type="button"
            className="np-a-branch-toggle"
            aria-expanded={open}
            aria-label={open ? 'Згорнути теки' : 'Розгорнути теки'}
            onClick={toggle}
          >
            <Chevron size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </button>
        )}
      </div>
      {open && (
        <div className="np-a-subtree" role="group" aria-label="Теки">
          {FOLDERS.map(folder => {
            const active = nav.place === 'explorer' && nav.sub === folder.name;
            return (
              <a
                key={folder.name}
                className={join('np-a-sub', active && 'is-active')}
                href={nav.href('explorer', folder.name)}
                aria-current={active ? 'page' : undefined}
                onClick={event =>
                  followInApp(event, () => {
                    nav.go('explorer', folder.name);
                    onFollow();
                  })
                }
              >
                <Glyph icon={Folder} />
                <span className="np-a-item-label">{folder.name}</span>
                <span className="np-a-sub-count">{folder.count}</span>
              </a>
            );
          })}
          <a
            className={join('np-a-sub', nav.place === 'trash' && 'is-active')}
            href={nav.href('trash')}
            aria-current={nav.place === 'trash' ? 'page' : undefined}
            onClick={event =>
              followInApp(event, () => {
                nav.go('trash');
                onFollow();
              })
            }
          >
            <Glyph icon={Trash2} />
            <span className="np-a-item-label">Кошик</span>
          </a>
        </div>
      )}
    </div>
  );
}

/** A button row of the lower block: opens a popover, or a rail icon that does. */
function PanelButton({
  anchor,
  open,
  rail,
  label,
  icon,
  leading,
  trailing,
  onPress
}: {
  anchor: RefObject<HTMLButtonElement | null>;
  open: boolean;
  rail: boolean;
  label: string;
  icon?: LucideIcon;
  leading?: ReactNode;
  trailing?: ReactNode;
  onPress: () => void;
}) {
  const button = (
    <button
      ref={anchor}
      type="button"
      className={join(rail ? 'np-a-rail-item' : 'np-a-item', open && 'is-open')}
      aria-label={rail ? label : undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onPress}
    >
      {leading ?? (icon && <Glyph icon={icon} />)}
      {!rail && <span className="np-a-item-label">{label}</span>}
      {trailing}
    </button>
  );
  return rail ? (
    <Tooltip label={label} asChild placement="bottom">
      {button}
    </Tooltip>
  ) : (
    button
  );
}

function SpacePanel({ nav, onClose }: { nav: ProtoNav; onClose: () => void }) {
  const go = (place: PlaceId, sub: string) => () => {
    nav.go(place, sub);
    onClose();
  };
  return (
    <SpaceSwitcherPanel onClose={onClose}>
      <MenuRow
        icon={Settings}
        label={SPACE_SETTINGS_LABEL}
        onPress={go('settings', 'space-general')}
      />
      <MenuRow
        icon={Users}
        label="Учасники"
        hint={String(nav.space.members)}
        onPress={go('settings', 'space-members')}
      />
      <MenuRow
        icon={HardDrive}
        label="Сховище і тариф"
        hint={`${formatGb(nav.space.usedGb)} з ${nav.space.limitGb} ГБ`}
        onPress={go('settings', 'space-storage')}
      />
      <MenuRow icon={History} label="Історія" onPress={go('settings', 'space-history')} />
    </SpaceSwitcherPanel>
  );
}

function formatGb(value: number): string {
  return value.toLocaleString('uk-UA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function Sidebar({
  nav,
  rail,
  overlay,
  onToggle,
  onPalette,
  onFollow
}: {
  nav: ProtoNav;
  rail: boolean;
  overlay: boolean;
  onToggle: () => void;
  onPalette: () => void;
  onFollow: () => void;
}) {
  const [panel, setPanel] = useState<PanelId | null>(null);
  const spaceRef = useRef<HTMLButtonElement>(null);
  const notificationsRef = useRef<HTMLButtonElement>(null);
  const helpRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLButtonElement>(null);
  const profileRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setPanel(null), []);
  const toggle = (id: PanelId) => () => setPanel(current => (current === id ? null : id));
  const tools = visibleTools(nav.more);
  const groups = TOOL_GROUPS.map(group => ({
    ...group,
    tools: tools.filter(tool => tool.group === group.id)
  })).filter(group => group.tools.length > 0);
  const toggleLabel = rail ? 'Розгорнути панель' : 'Згорнути панель';

  const toggleButton = (
    <IconButton label={toggleLabel} size="sm" onClick={onToggle}>
      {rail ? <Glyph icon={PanelLeft} /> : <Glyph icon={PanelLeftClose} />}
    </IconButton>
  );

  const tail = (
    <>
      <Link
        nav={nav}
        place="tools"
        active={nav.place === 'tools'}
        label="Інструменти"
        icon={Wrench}
        rail={rail}
        onFollow={onFollow}
      />
      <PanelButton
        anchor={notificationsRef}
        open={panel === 'notifications'}
        rail={rail}
        label="Сповіщення"
        icon={Bell}
        onPress={toggle('notifications')}
        trailing={
          UNREAD_COUNT > 0 &&
          (rail ? (
            <span className="np-a-rail-mark">
              <span className="np-dot np-dot-primary" aria-hidden="true" />
            </span>
          ) : (
            <Badge color="secondary" variant="soft" size="xs">
              {UNREAD_COUNT}
            </Badge>
          ))
        }
      />
      <PanelButton
        anchor={helpRef}
        open={panel === 'help'}
        rail={rail}
        label="Довідка"
        icon={CircleHelp}
        onPress={toggle('help')}
      />
      <PanelButton
        anchor={statusRef}
        open={panel === 'status'}
        rail={rail}
        label="Soty"
        leading={
          <span className="np-a-status">
            <StatusDot withWork />
          </span>
        }
        onPress={toggle('status')}
      />
    </>
  );

  return (
    <aside
      className={join(
        'np-a-side',
        rail ? 'is-rail' : 'is-full',
        overlay && 'is-overlay',
        nav.more && 'is-dense'
      )}
      aria-label="Панель простору"
    >
      <div className="np-a-head">
        <button
          ref={spaceRef}
          type="button"
          className="np-a-space"
          aria-label={rail ? nav.space.name : undefined}
          aria-haspopup="dialog"
          aria-expanded={panel === 'space'}
          onClick={toggle('space')}
        >
          <SpaceTile space={nav.space} size="md" />
          {!rail && (
            <>
              <span className="np-a-space-name">{nav.space.name}</span>
              <ChevronsUpDown
                className="np-a-muted"
                size={ICON_SIZE}
                strokeWidth={ICON_STROKE}
                aria-hidden="true"
              />
            </>
          )}
        </button>
        {!rail && (
          <IconButton
            label={SPACE_SETTINGS_LABEL}
            onClick={() => {
              nav.go('settings', 'space-general');
              onFollow();
            }}
          >
            <Glyph icon={Settings} />
          </IconButton>
        )}
      </div>

      {rail ? (
        <div className="np-a-rail-stack">
          {toggleButton}
          <Tooltip label="Пошук" asChild placement="bottom">
            <button type="button" className="np-a-rail-item" aria-label="Пошук" onClick={onPalette}>
              <Glyph icon={Search} />
            </button>
          </Tooltip>
        </div>
      ) : (
        <div className="np-a-searchrow">
          <button type="button" className="np-a-search" onClick={onPalette}>
            <Glyph icon={Search} />
            <span className="np-a-item-label">Пошук</span>
            <kbd className="np-a-kbd">⌘K</kbd>
          </button>
          {toggleButton}
        </div>
      )}

      <div className="np-a-scroll">
        <nav aria-label="Інструменти простору" className="np-a-tools">
          {groups.map(group => (
            <div key={group.id} className="np-a-group" role="group" aria-label={group.label}>
              {nav.more && !rail && <div className="np-a-group-label">{group.label}</div>}
              {group.tools.map(tool =>
                tool.id === 'explorer' && !rail && !overlay ? (
                  <ExplorerBranch key={tool.id} nav={nav} tool={tool} onFollow={onFollow} />
                ) : (
                  <ToolLink key={tool.id} nav={nav} tool={tool} rail={rail} onFollow={onFollow} />
                )
              )}
            </div>
          ))}
        </nav>
      </div>

      <div className="np-a-foot">
        <div className="np-a-tail">{tail}</div>
        <div className="np-a-person-wrap">
          <button
            ref={profileRef}
            type="button"
            className={join('np-a-person', panel === 'profile' && 'is-open')}
            aria-label={rail ? ME.name : undefined}
            aria-haspopup="dialog"
            aria-expanded={panel === 'profile'}
            onClick={toggle('profile')}
          >
            <PersonAvatar person={ME} size="md" />
            {!rail && (
              <>
                <span className="np-a-person-text">
                  <span className="np-a-person-name">{ME.name}</span>
                  <span className="np-a-person-sub">{CELLS} чарунки</span>
                </span>
                <ChevronsUpDown
                  className="np-a-muted"
                  size={ICON_SIZE}
                  strokeWidth={ICON_STROKE}
                  aria-hidden="true"
                />
              </>
            )}
          </button>
        </div>
      </div>

      <Popover
        open={panel === 'space'}
        onClose={close}
        anchor={spaceRef}
        placement="bottom-start"
        frequent
        label="Простори"
      >
        <SpacePanel nav={nav} onClose={close} />
      </Popover>
      <Popover
        open={panel === 'notifications'}
        onClose={close}
        anchor={notificationsRef}
        placement="top-start"
        frequent
        label="Сповіщення"
      >
        <NotificationsPanel onClose={close} />
      </Popover>
      <Popover
        open={panel === 'help'}
        onClose={close}
        anchor={helpRef}
        placement="top-start"
        frequent
        label="Довідка"
      >
        <HelpPanel onClose={close} />
      </Popover>
      <Popover
        open={panel === 'status'}
        onClose={close}
        anchor={statusRef}
        placement="top-start"
        frequent
        label="Стан Soty"
      >
        <StatusPanel onClose={close} />
      </Popover>
      <Popover
        open={panel === 'profile'}
        onClose={close}
        anchor={profileRef}
        placement="top-start"
        frequent
        label="Профіль"
      >
        <ProfilePanel onClose={close} />
      </Popover>
    </aside>
  );
}

/** Settings take the whole screen: the panel is replaced by one column of both owners. */
function SettingsScreen({ nav }: { nav: ProtoNav }) {
  const page: SettingsPageId = isSettingsPage(nav.sub) ? nav.sub : 'space-general';
  const back = () => {
    if (window.history.length > 1) nav.back();
    else nav.go('explorer');
  };
  return (
    <div className="np-a np-a-settings">
      <aside className="np-a-side np-a-side-settings" aria-label="Налаштування">
        <a
          className="np-a-item np-a-back"
          href={nav.href('explorer')}
          onClick={event => followInApp(event, back)}
        >
          <Glyph icon={ArrowLeft} />
          <span className="np-a-item-label">Назад</span>
        </a>
        <div className="np-a-scroll">
          <SettingsNav
            current={page}
            hrefFor={id => nav.href('settings', id)}
            onPick={id => nav.swap(id)}
          />
        </div>
      </aside>
      <main className="np-a-main np-a-settings-main">
        <div
          className="np-a-settings-pane"
          aria-label={`${SPACE_SETTINGS_LABEL}, ${MY_SETTINGS_LABEL}`}
        >
          <SettingsPane page={page} />
        </div>
      </main>
    </div>
  );
}

export default function ShellA() {
  const nav = useProtoNav();
  const narrow = useNarrow();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [expanded, setExpanded] = useState(false);
  const [palette, setPalette] = useState(false);
  const side = useRef<HTMLDivElement>(null);

  const rail = narrow ? !expanded : collapsed;
  const overlay = narrow && expanded;

  const toggle = useCallback(() => {
    if (narrow) {
      setExpanded(current => !current);
      return;
    }
    setCollapsed(current => {
      const next = !current;
      try {
        window.localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        // Storage can be blocked; the panel still works for this visit.
      }
      return next;
    });
  }, [narrow]);

  useProtoKeys({ onPalette: () => setPalette(true) });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === '\\' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        toggle();
      } else if (event.key === 'Escape') {
        setExpanded(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  useEffect(() => {
    if (!overlay) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (side.current?.contains(target) || target.closest('[role="dialog"]')) return;
      setExpanded(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [overlay]);

  const collapseOverlay = useCallback(() => setExpanded(false), []);

  if (nav.place === 'settings') {
    return (
      <>
        <SettingsScreen nav={nav} />
        <CommandPalette open={palette} onClose={() => setPalette(false)} />
      </>
    );
  }

  const place: PlaceId = nav.place === 'hub' ? 'explorer' : nav.place;
  return (
    <div className="np-a">
      <div ref={side} className={join('np-a-slot', narrow && 'is-narrow')}>
        <Sidebar
          nav={nav}
          rail={rail}
          overlay={overlay}
          onToggle={toggle}
          onPalette={() => setPalette(true)}
          onFollow={collapseOverlay}
        />
      </div>
      <main className="np-a-main">
        <PlaceView
          place={place}
          sub={place === nav.place ? nav.sub : null}
          folders={rail || narrow}
        />
      </main>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
}
