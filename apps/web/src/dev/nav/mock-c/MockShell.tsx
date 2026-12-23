import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronRight, Search, Settings as SettingsIcon } from 'lucide-react';
import { Button, EmptyState, IconButton } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { useHolidayWanted } from '../../../lib/holiday-gate';
import {
  followInApp,
  isSettingsPage,
  ME,
  MY_SETTINGS_LABEL,
  placeLabel,
  routeMove,
  SETTINGS_PAGES,
  SPACE_SETTINGS_LABEL,
  TOOLS,
  useProtoNav
} from '../model';
import type { ProtoNav, SettingsOwner, SettingsPageId } from '../model';
import { AvatarStack, PersonAvatar } from '../shared/index';
import { rememberPlace, usePins } from '../variants/c-pins';
import { readFileSub } from './files';
import { enterSpace, NEW } from './nav';
import { KeysModal, Palette, useKeys } from './palette';
import { Rail } from './Rail';
import { ScreenTransition } from './ScreenTransition';
import type { Move } from './ScreenTransition';
import { Accounts } from './screens/Accounts';
import { Catalogs } from './screens/Catalogs';
import { Explorer } from './screens/Explorer';
import { Hub } from './screens/Hub';
import { Launches } from './screens/Launches';
import { Settings } from './screens/Settings';
import { HistoryPlace, Members, Spaces, Storage, Trash } from './screens/Space';
import { Studio } from './screens/Studio';
import { Tasks } from './screens/Tasks';
import { change, memberPerson, rememberRecent, spaceData, tick, useMock } from './store';
import type { SpaceData } from './store';
import { Toast } from './toast';

const HolidayLayer = lazy(() =>
  import('../../../holiday/HolidayLayer').catch(() => ({ default: () => null }))
);

const TICK_MS = 400;

/** What the open thing is called, for the trail and for «Недавнє». */
function thingName(nav: ProtoNav, data: SpaceData): string | null {
  const { sub } = nav;
  if (!sub || sub === NEW || sub.startsWith(`${NEW}:`)) return null;
  const find = (list: ReadonlyArray<{ id: string; name: string }>) =>
    list.find(item => item.id === sub)?.name ?? null;
  switch (nav.place) {
    case 'explorer': {
      const { folder, fileId } = readFileSub(sub);
      const file = fileId ? data.files.find(item => item.id === fileId) : undefined;
      return file?.name ?? (folder && data.folders.includes(folder) ? folder : null);
    }
    case 'tasks':
      return data.tasks.find(task => task.id === sub)?.title ?? null;
    case 'launches':
      return find(data.launches);
    case 'catalogs':
      return find(data.catalogs);
    case 'studio':
      return find(data.montages);
    case 'accounts':
      return find(data.accounts);
    default:
      return null;
  }
}

interface Crumb {
  id: string;
  label: string;
  sub?: string | null;
}

function crumbsFor(
  nav: ProtoNav,
  data: SpaceData,
  page: SettingsPageId,
  owner: SettingsOwner
): Crumb[] {
  if (nav.place === 'settings') {
    return [
      {
        id: 'owner',
        label: owner === 'space' ? 'Налаштування' : MY_SETTINGS_LABEL,
        sub: owner === 'space' ? 'space-general' : 'me-profile'
      },
      { id: 'page', label: SETTINGS_PAGES.find(item => item.id === page)?.label ?? '' }
    ];
  }
  const place: Crumb = { id: 'place', label: placeLabel(nav.place), sub: null };
  if (nav.place === 'explorer') {
    const { folder } = readFileSub(nav.sub);
    return folder && data.folders.includes(folder)
      ? [place, { id: 'sub', label: folder }]
      : [place];
  }
  // A task stands over its board, so the trail still ends at the board.
  const name = nav.place === 'tasks' ? null : thingName(nav, data);
  return name ? [place, { id: 'sub', label: name }] : [place];
}

function Where({
  nav,
  data,
  page,
  owner,
  inSpace
}: {
  nav: ProtoNav;
  data: SpaceData;
  page: SettingsPageId;
  owner: SettingsOwner;
  inSpace: boolean;
}) {
  const items = crumbsFor(nav, data, page, owner);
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
              pressed={nav.place === 'settings'}
              onClick={() => nav.go('settings', 'space-general')}
            >
              <SettingsIcon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
          </li>
        )}
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <li key={item.id} className={last ? 'is-current' : undefined}>
              {(index > 0 || inSpace) && (
                <ChevronRight
                  className="np-c-crumb-sep"
                  size={ICON_SIZE}
                  strokeWidth={ICON_STROKE}
                  aria-hidden="true"
                />
              )}
              {last ? (
                <span aria-current="page">{item.label}</span>
              ) : (
                <a
                  href={nav.href(nav.place, item.sub)}
                  onClick={event => followInApp(event, () => nav.go(nav.place, item.sub))}
                >
                  {item.label}
                </a>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/* ── What stands on the screen ──────────────────────────────────────────── */

interface Spot {
  spaceId: string;
  /** The whole screen under the bar. */
  screen: string;
  /** The part that changes inside a screen that stays: a folder, a page of settings. */
  inner: string;
  /** How far from the overview it is; it decides which side a screen comes from. */
  depth: number;
}

function spotOf(nav: ProtoNav, data: SpaceData, owner: SettingsOwner, page: string): Spot {
  const { spaceId, place } = nav;
  if (place === 'settings') {
    return { spaceId, screen: `settings-${owner}`, inner: page, depth: 1 };
  }
  if (place === 'explorer') {
    const { folder } = readFileSub(nav.sub);
    return { spaceId, screen: place, inner: folder ?? '', depth: folder ? 2 : 1 };
  }
  const opened = place !== 'tasks' && thingName(nav, data) !== null;
  return {
    spaceId,
    screen: opened ? `${place}/${nav.sub}` : place,
    inner: '',
    depth: place === 'hub' ? 0 : opened ? 2 : 1
  };
}

/** The way from the last spot to this one, kept until the spot changes again. */
function useMove(spot: Spot): Move {
  const last = useRef<{ spot: Spot; move: Move }>({ spot, move: 'level' });
  const before = last.current.spot;
  if (
    before.spaceId !== spot.spaceId ||
    before.screen !== spot.screen ||
    before.inner !== spot.inner
  ) {
    const back = routeMove() === 'back';
    let move: Move = 'level';
    if (before.spaceId === spot.spaceId && before.depth !== spot.depth) {
      move = spot.depth > before.depth ? 'deeper' : 'back';
    } else if (back) {
      move = 'back';
    }
    last.current = { spot, move };
  }
  return last.current.move;
}

/* ── Signed out ─────────────────────────────────────────────────────────── */

function SignIn({ nav }: { nav: ProtoNav }) {
  const { me } = useMock();
  return (
    <main className="np-c-signin">
      <div className="np-c-signin-card">
        <PersonAvatar person={ME} size="lg" />
        <h1 className="np-c-h1">{me.name}</h1>
        <span className="np-row-hint">{ME.email}</span>
        <Button
          color="primary"
          onClick={() => {
            change(data => ({ ...data, signedOut: false }));
            enterSpace(nav, nav.spaceId);
          }}
        >
          Увійти
        </Button>
      </div>
    </main>
  );
}

/* ── The shell ──────────────────────────────────────────────────────────── */

export default function MockShell() {
  const nav = useProtoNav();
  const mock = useMock();
  const { visit } = usePins();
  const holiday = useHolidayWanted();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const openKeys = useCallback(() => setKeysOpen(true), []);
  useKeys({ on: !mock.signedOut, nav, onPalette: openPalette, onKeys: openKeys });

  const data = spaceData(mock, nav.spaceId);
  const page: SettingsPageId = isSettingsPage(nav.sub) ? nav.sub : 'space-general';
  const owner = SETTINGS_PAGES.find(item => item.id === page)?.owner ?? 'space';
  const inSettings = nav.place === 'settings';
  const inSpace = nav.place !== 'spaces' && !(inSettings && owner !== 'space');
  const spot = spotOf(nav, data, inSettings ? owner : 'space', page);
  const move = useMove(spot);

  const { place, spaceId, sub } = nav;
  const tool = TOOLS.find(item => item.id === place);
  const title = thingName(nav, data);
  useEffect(() => {
    if (tool) visit(tool.id);
    if (tool || place === 'hub') rememberPlace(spaceId, place);
  }, [tool, place, spaceId, visit]);
  useEffect(() => {
    if (sub && title) rememberRecent(spaceId, { place, sub, title });
  }, [spaceId, place, sub, title]);
  useEffect(() => {
    const timer = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  if (mock.signedOut) return <SignIn nav={nav} />;

  let content: ReactNode;
  switch (place) {
    case 'hub':
      content = <Hub nav={nav} />;
      break;
    case 'explorer':
      content = <Explorer nav={nav} move={move} />;
      break;
    case 'tasks':
      content = <Tasks nav={nav} />;
      break;
    case 'launches':
      content = <Launches nav={nav} />;
      break;
    case 'catalogs':
      content = <Catalogs nav={nav} />;
      break;
    case 'studio':
      content = <Studio nav={nav} />;
      break;
    case 'accounts':
      content = <Accounts nav={nav} />;
      break;
    case 'members':
      content = <Members nav={nav} />;
      break;
    case 'storage':
      content = <Storage nav={nav} />;
      break;
    case 'trash':
      content = <Trash nav={nav} />;
      break;
    case 'history':
      content = <HistoryPlace nav={nav} />;
      break;
    case 'spaces':
      content = <Spaces nav={nav} />;
      break;
    case 'settings':
      content = <Settings nav={nav} page={page} owner={owner} move={move} />;
      break;
    default:
      content = (
        <div className="np-c-center">
          <EmptyState
            size="lg"
            titleAs="h1"
            title="Такої сторінки немає"
            action={
              <Button color="primary" onClick={() => nav.go('hub')}>
                Огляд
              </Button>
            }
          />
        </div>
      );
  }

  const airy = place === 'hub' || inSettings;
  const people = data.members.filter(member => !member.email).map(memberPerson);
  return (
    <div className="np-c-shell" data-airy={airy ? 'true' : undefined}>
      {holiday && (
        <Suspense fallback={null}>
          <HolidayLayer holiday="winter" />
        </Suspense>
      )}
      <Rail nav={nav} owner={owner} gone={false} onKeys={openKeys} />
      <div className="np-c-main">
        <header className="np-c-topbar">
          <Where nav={nav} data={data} page={page} owner={owner} inSpace={inSpace} />
          <button
            type="button"
            className="np-c-cmd"
            aria-label="Пошук і команди"
            onClick={openPalette}
          >
            <Search size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <span className="np-c-cmd-text">Пошук</span>
            <kbd className="np-c-cmd-key">⌘K</kbd>
          </button>
          <div className="np-c-topbar-end">
            {inSpace && people.length > 1 && (
              <AvatarStack
                people={people}
                max={2}
                label="Учасники"
                href={nav.href('members')}
                onPress={() => nav.go('members')}
              />
            )}
          </div>
        </header>
        <main className="np-c-content np-c-content-still">
          <ScreenTransition screenKey={`${spaceId}|${spot.screen}`} scope="main" move={move}>
            {content}
          </ScreenTransition>
        </main>
        <Toast />
      </div>
      <Palette
        nav={nav}
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onKeys={openKeys}
      />
      <KeysModal open={keysOpen} onClose={() => setKeysOpen(false)} />
    </div>
  );
}
