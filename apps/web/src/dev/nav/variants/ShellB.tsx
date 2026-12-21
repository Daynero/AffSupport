/* Navigation prototype B (dev only): one 48 px bar — the space on the left, me on the right. */
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode, RefObject } from 'react';
import { ArrowLeft, Bell, ChevronDown, CircleHelp, Search } from 'lucide-react';
import { IconButton, Popover } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import {
  followInApp,
  isSettingsPage,
  ME,
  SETTINGS_PAGES,
  UNREAD_COUNT,
  useProtoNav,
  visibleTools
} from '../model';
import type { PlaceId, SettingsPageId, Tool, ToolId } from '../model';
import {
  CommandPalette,
  HelpPanel,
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
  useProtoKeys
} from '../shared/index';
import { ToolStrip } from './b-tabs';

/** The tools in the order people know them; next year's follow by how often they are used. */
const FAMILIAR: ReadonlyArray<ToolId> = [
  'explorer',
  'tasks',
  'launches',
  'studio',
  'accounts',
  'catalogs'
];

function orderedTools(more: boolean): Tool[] {
  const shown = visibleTools(more);
  const familiar = FAMILIAR.flatMap(id => shown.filter(tool => tool.id === id));
  const rest = shown.filter(tool => !FAMILIAR.includes(tool.id)).sort((a, b) => a.rank - b.rank);
  return [...familiar, ...rest];
}

const NARROW_QUERY = '(max-width: 1024px)';
/** Up to a laptop screen the search is an icon: the words of the tabs need the room more. */
const COMPACT_QUERY = '(max-width: 1480px)';

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    listener => {
      const list = window.matchMedia(query);
      list.addEventListener('change', listener);
      return () => list.removeEventListener('change', listener);
    },
    () => window.matchMedia(query).matches,
    () => false
  );
}

type Panel = 'space' | 'status' | 'bell' | 'help' | 'me';

const SPACE_PLACES: ReadonlyArray<PlaceId> = ['members', 'storage', 'history'];

export default function ShellB() {
  const nav = useProtoNav();
  const narrow = useMedia(NARROW_QUERY);
  const compactSearch = useMedia(COMPACT_QUERY);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const spaceRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLButtonElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);
  const helpRef = useRef<HTMLButtonElement>(null);
  const meRef = useRef<HTMLButtonElement>(null);
  useProtoKeys({ onPalette: () => setPaletteOpen(true) });

  const closePanel = useCallback(() => setPanel(null), []);
  const toggle = (next: Panel) => setPanel(current => (current === next ? null : next));

  const tools = useMemo(() => orderedTools(nav.more), [nav.more]);
  const place: PlaceId = nav.place === 'hub' ? 'explorer' : nav.place;
  const page: SettingsPageId = isSettingsPage(nav.sub) ? nav.sub : 'space-general';
  const owner = SETTINGS_PAGES.find(item => item.id === page)?.owner ?? 'space';
  const personal = place === 'settings' && owner !== 'space';
  const spaceSettings = place === 'settings' && !personal;
  const activeTool = tools.find(tool => tool.id === place)?.id ?? null;
  const spaceActive = spaceSettings || SPACE_PLACES.includes(place);

  const search = compactSearch ? (
    <IconButton label="Пошук (⌘K)" onClick={() => setPaletteOpen(true)}>
      <Search size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
    </IconButton>
  ) : (
    <button
      type="button"
      className="np-b-search"
      aria-label="Пошук (⌘K)"
      onClick={() => setPaletteOpen(true)}
    >
      <Search size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      <span className="np-b-search-label">Пошук</span>
      <kbd className="np-b-kbd">⌘K</kbd>
    </button>
  );

  const profile = (
    <>
      <button
        type="button"
        ref={meRef}
        className="np-b-me"
        aria-label={`Профіль: ${ME.name}`}
        aria-haspopup="dialog"
        aria-expanded={panel === 'me'}
        onClick={() => toggle('me')}
      >
        <PersonAvatar person={ME} size="md" />
      </button>
      <PanelPopover open={panel === 'me'} onClose={closePanel} anchor={meRef} label="Профіль">
        <ProfilePanel onClose={closePanel} />
      </PanelPopover>
    </>
  );

  const bar = personal ? (
    <header className="np-b-bar np-b-bar-personal">
      <a
        className="np-b-back"
        href={nav.href('explorer')}
        aria-label={`Повернутися до простору «${nav.space.name}»`}
        onClick={event => followInApp(event, () => nav.go('explorer'))}
      >
        <ArrowLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        <SpaceTile space={nav.space} size="sm" />
        <span className="np-b-space-name">{nav.space.name}</span>
      </a>
      <div className="np-b-right">{profile}</div>
    </header>
  ) : (
    <header className={narrow ? 'np-b-bar is-narrow' : 'np-b-bar'}>
      <div className="np-b-left">
        <button
          type="button"
          ref={spaceRef}
          className="np-b-space"
          aria-label={`Простір «${nav.space.name}»`}
          aria-haspopup="dialog"
          aria-expanded={panel === 'space'}
          onClick={() => toggle('space')}
        >
          <SpaceTile space={nav.space} size="sm" />
          <span className="np-b-space-name">{nav.space.name}</span>
          <ChevronDown
            className="np-b-chevron"
            size={ICON_SIZE}
            strokeWidth={ICON_STROKE}
            aria-hidden="true"
          />
        </button>
        <PanelPopover
          open={panel === 'space'}
          onClose={closePanel}
          anchor={spaceRef}
          label="Простори"
          start
        >
          <SpaceSwitcherPanel onClose={closePanel} />
        </PanelPopover>
        <span className="np-b-sep" aria-hidden="true" />
        <ToolStrip
          nav={nav}
          tools={tools}
          active={activeTool}
          spaceActive={spaceActive}
          narrow={narrow}
        />
      </div>
      <div className="np-b-right">
        <span className="np-b-sep" aria-hidden="true" />
        {search}
        <IconButton ref={statusRef} label="Стан Soty" onClick={() => toggle('status')}>
          <StatusDot withWork />
        </IconButton>
        <PanelPopover
          open={panel === 'status'}
          onClose={closePanel}
          anchor={statusRef}
          label="Стан Soty"
        >
          <StatusPanel onClose={closePanel} />
        </PanelPopover>
        <span className="np-b-bell">
          <IconButton
            ref={bellRef}
            label={UNREAD_COUNT > 0 ? `Сповіщення: нових ${UNREAD_COUNT}` : 'Сповіщення'}
            onClick={() => toggle('bell')}
          >
            <Bell size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
          {UNREAD_COUNT > 0 && (
            <span className="np-b-bell-count" aria-hidden="true">
              {UNREAD_COUNT}
            </span>
          )}
        </span>
        <PanelPopover
          open={panel === 'bell'}
          onClose={closePanel}
          anchor={bellRef}
          label="Сповіщення"
        >
          <NotificationsPanel onClose={closePanel} />
        </PanelPopover>
        <IconButton ref={helpRef} label="Довідка" onClick={() => toggle('help')}>
          <CircleHelp size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        <PanelPopover open={panel === 'help'} onClose={closePanel} anchor={helpRef} label="Довідка">
          <HelpPanel onClose={closePanel} />
        </PanelPopover>
        {profile}
      </div>
    </header>
  );

  let body: ReactNode;
  if (place === 'settings') {
    body = (
      <div className="np-b-settings">
        <aside className="np-b-settings-side">
          <SettingsNav
            current={page}
            owners={personal ? ['me', 'computer'] : ['space']}
            hrefFor={id => nav.href('settings', id)}
            onPick={id => nav.swap(id)}
          />
        </aside>
        <main className="np-b-settings-main">
          <div className="np-b-settings-pane">
            <SettingsPane page={page} />
          </div>
        </main>
      </div>
    );
  } else {
    body = (
      <main className="np-b-main">
        <PlaceView place={place} sub={nav.sub} />
      </main>
    );
  }

  return (
    <div className="np-b-shell">
      {bar}
      {body}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}

function PanelPopover({
  open,
  onClose,
  anchor,
  label,
  start = false,
  children
}: {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  label: string;
  /** Opens toward the right from the anchor's left edge; the default hangs from its right edge. */
  start?: boolean;
  children: ReactNode;
}) {
  return (
    <Popover
      open={open}
      onClose={onClose}
      anchor={anchor}
      label={label}
      placement={start ? 'bottom-start' : 'bottom-end'}
      frequent
    >
      {children}
    </Popover>
  );
}
