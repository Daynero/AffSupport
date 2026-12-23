import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { SotyLogo, SotyMark } from '../../components/SotyLogo';
import { ToastProvider, useToasts } from '../../components/toast';
import { Button, FileName } from '../../components/ui/index';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { askBeforeTakeOut, askBeforeTrash, setKept, freeUp, stem, unsentOf } from './finder-model';
import { FinderWindow, KindIcon, type FinderActs } from './FinderWindow';
import { MacNotices } from './MacDialogs';
import {
  enable,
  FOLDER,
  GROUPS,
  isState,
  keepWhole,
  mayDelete,
  open as openState,
  rename,
  restore,
  setLimit,
  SPACE,
  tick,
  TOTAL_FILES,
  trash,
  turnOff,
  turnOn,
  usage,
  withFolder,
  type Notice,
  type Role,
  type StateId,
  type World
} from './model';
import { useLeaving } from './motion';
import { SpaceFolderDialogView, type SpaceFolderStatus } from './SpaceFolderDialogView';
import { SpaceMenuView } from './SpaceMenuView';
import './space-folder.lazy.css';
import './space-folder-scene.lazy.css';

/** One step of the work that goes on by itself. */
const STEP_MS = 240;
/** The window is seen for a moment before the right to it goes. */
const REVOKE_MS = 900;
/** Wide enough for the window and Finder to stand side by side, with the desk or without it. */
const wideQuery = (desk: boolean) => (desk ? '(min-width: 1400px)' : '(min-width: 1200px)');

const ROLES: ReadonlyArray<{ value: Role; label: string }> = [
  { value: 'owner', label: 'Власник' },
  { value: 'editor', label: 'Редактор' },
  { value: 'viewer', label: 'Глядач' }
];

/** `#state=problems&role=editor&desk=0&still=1` opens a state; `still` holds it in place. */
function fromAddress() {
  const query = new URLSearchParams(window.location.hash.slice(1));
  const state = query.get('state');
  const role = query.get('role');
  return {
    state: (isState(state) ? state : 'menu') as StateId,
    role: ROLES.find(item => item.value === role)?.value ?? null,
    desk: query.get('desk') !== '0',
    still: query.get('still') === '1'
  };
}

export default function SpaceFolderMockPage() {
  return (
    <ToastProvider>
      <SpaceFolderMock />
    </ToastProvider>
  );
}

function SpaceFolderMock() {
  const [address, setAddress] = useState(fromAddress);
  const [world, setWorld] = useState<World>(() => openState(address.state, address.role));
  const wide = useMediaQuery(wideQuery(address.desk));
  const { push, dismiss } = useToasts();
  const { still } = address;
  const change = useCallback((next: (world: World) => World) => setWorld(next), []);

  useEffect(() => {
    const read = () => setAddress(fromAddress());
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  // Every state named by the address starts from its own beginning.
  useEffect(() => {
    const next = openState(address.state, address.role);
    const narrow = !window.matchMedia(wideQuery(address.desk)).matches;
    if (narrow && next.dialog) next.finder = 'away';
    if (next.allowed) {
      setWorld(next);
      return;
    }
    let toast: number | null = null;
    const revoke = () => {
      setWorld(next);
      toast = push({
        tone: 'warning',
        text: `Доступ до папки „${SPACE}“ на цьому комп’ютері закрито`,
        sticky: true,
        action: next.leftover
          ? {
              label: 'Показати файли',
              run: () => setWorld(current => ({ ...current, finder: 'alone' }))
            }
          : undefined
      });
    };
    let timer = 0;
    if (address.still) revoke();
    else {
      setWorld({ ...openState(next.leftover ? 'sending' : 'saved', 'owner') });
      timer = window.setTimeout(revoke, REVOKE_MS);
    }
    return () => {
      window.clearTimeout(timer);
      if (toast !== null) dismiss(toast);
    };
  }, [address, dismiss, push]);

  // Files travel, lists are read and switches finish on their own, one step at a time.
  useEffect(() => {
    if (still) return;
    const next = tick(world, wide);
    if (next === world) return;
    const timer = window.setTimeout(
      () => setWorld(current => (current === world ? next : tick(current, wide))),
      STEP_MS
    );
    return () => window.clearTimeout(timer);
  }, [still, wide, world]);

  const go = (state: StateId, role: Role | null) => {
    const query = new URLSearchParams({ state });
    if (role) query.set('role', role);
    const hash = `#${query}`;
    // The same state again starts it over: the address does not change, so nothing else would.
    if (window.location.hash === hash) setAddress(fromAddress());
    else window.location.hash = hash;
  };

  const status = useMemo(() => statusOf(world), [world]);
  const beside = wide && world.finder === 'beside';

  const showFinder = () =>
    change(now =>
      wide ? { ...now, finder: 'beside' } : { ...now, dialog: false, finder: 'alone' }
    );
  const openDialog = () =>
    change(now => ({
      ...now,
      menu: false,
      dialog: true,
      finder: now.finder === 'away' || !wide ? 'away' : 'beside'
    }));
  const closeDialog = () =>
    change(now => ({
      ...withFolder(now, { refused: false }),
      dialog: false,
      finder: now.finder === 'beside' ? 'alone' : now.finder
    }));
  const openCatalog = (catalog: string) =>
    change(now => ({
      ...now,
      ask: null,
      dialog: false,
      finder: 'away',
      view: 'catalog',
      catalog
    }));

  const finder: FinderActs = {
    onSelect: selected => change(now => ({ ...now, selected })),
    onToggle: (id, open) =>
      change(now => ({
        ...now,
        expanded: open ? [...now.expanded, id] : now.expanded.filter(item => item !== id)
      })),
    onInside: inside => change(now => ({ ...now, inside, selected: [] })),
    onEnable: () =>
      change(now => ({ ...enable(now), dialog: true, finder: wide ? 'beside' : 'away' })),
    onKeep: on => change(now => ({ ...now, entries: setKept(now.entries, now.selected, on) })),
    onTrash: () =>
      change(now => {
        const ask = askBeforeTrash(now.entries, now.selected, mayDelete(now.role));
        return ask ? { ...now, ask } : trash(now, now.selected);
      }),
    onTakeOut: () =>
      change(now => ({
        ...now,
        ask: askBeforeTakeOut(now.entries, now.selected, mayDelete(now.role))
      })),
    onUndo: () => change(restore),
    onCatalog: entry => openCatalog(stem(entry)),
    onMenuClosed: () => change(now => (now.fileMenu ? { ...now, fileMenu: false } : now)),
    onAnswer: answer => {
      const { ask } = world;
      if (!ask) return;
      if (answer === 'open' && ask.catalog) openCatalog(ask.catalog);
      else if (answer === 'trash') change(now => trash(now, ask.ids));
      // The file is on the desk now: nothing went to the bin of this Mac to tell about.
      else if (answer === 'take-out')
        change(now => ({ ...trash(now, ask.ids), notices: now.notices }));
      else change(now => ({ ...now, ask: null }));
    }
  };
  const onNotice = (notice: Notice) => {
    const { action } = notice;
    if (action?.does === 'open-catalog' && action.what) openCatalog(action.what);
    if (action?.does === 'restore') change(restore);
    if (action?.does === 'show-version')
      change(now => ({ ...now, finder: 'alone', inside: null, selected: [action.what ?? ''] }));
    closeNotice(notice.id);
  };
  const closeNotice = (id: string) =>
    change(now => ({ ...now, notices: now.notices.filter(notice => notice.id !== id) }));

  const on = world.folder.phase !== 'off';
  const allowed = world.allowed && world.role !== 'viewer';
  return (
    <div className="sf-scene" data-desk={address.desk ? 'on' : 'off'} data-still={still}>
      {address.desk && (
        <aside className="sf-desk" aria-label="Пульт">
          <section>
            <h2>Роль</h2>
            {ROLES.map(role => (
              <DeskButton
                key={role.value}
                label={role.label}
                on={role.value === world.role}
                onClick={() => go(address.state, role.value)}
              />
            ))}
          </section>
          {GROUPS.map(group => (
            <section key={group.title}>
              <h2>{group.title}</h2>
              {group.states.map(state => (
                <DeskButton
                  key={state.id}
                  label={state.label}
                  on={state.id === address.state}
                  onClick={() => go(state.id, null)}
                />
              ))}
            </section>
          ))}
        </aside>
      )}

      <main className="sf-page">
        <div className="sf-topbar">
          <SotyLogo name="Soty" />
        </div>
        <SpaceMenuView
          space={SPACE}
          owner={world.role === 'owner'}
          open={world.menu}
          onOpen={() => change(now => ({ ...now, menu: true }))}
          onClose={() => change(now => ({ ...now, menu: false }))}
          folder={
            allowed
              ? {
                  onOpen: on
                    ? () => change(now => ({ ...now, menu: false, finder: 'alone' }))
                    : openDialog,
                  onStatus: on ? openDialog : undefined
                }
              : undefined
          }
        />
        {world.view === 'files' ? (
          <SpaceTiles world={world} onCatalog={openCatalog} />
        ) : (
          <section className="sf-stub" key={world.view}>
            <SotyMark size={56} />
            <h2>{world.view === 'catalog' ? `Каталог „${world.catalog}“` : 'Пам’ять простору'}</h2>
            <Button
              variant="outline"
              color="neutral"
              leading={<ArrowLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
              onClick={() => change(now => ({ ...now, view: 'files' }))}
            >
              Назад до файлів
            </Button>
          </section>
        )}
      </main>

      <FinderWindow world={world} {...finder} />
      <MacNotices notices={world.notices} still={still} onAct={onNotice} onClose={closeNotice} />
      <SpaceFolderDialogView
        open={world.dialog && allowed}
        onClose={closeDialog}
        space={SPACE}
        folder={FOLDER}
        status={status}
        aside={beside}
        onTurnOn={() => change(turnOn)}
        onShow={showFinder}
        onTurnOff={() => change(turnOff)}
        onWait={() => change(now => withFolder(now, { phase: 'waiting' }))}
        onSetAside={() => change(now => withFolder(now, { phase: 'leaving', step: 0 }))}
        onBack={() => change(now => withFolder(now, { phase: 'on' }))}
        onRename={(id, name) => change(now => rename(now, id, name))}
        onSpaceStorage={() =>
          change(now => ({ ...now, dialog: false, finder: 'away', view: 'storage' }))
        }
        onLimit={limit => change(now => setLimit(now, limit))}
        onKeepWhole={whole => change(now => keepWhole(now, whole))}
        onFreeUp={() =>
          change(now => ({
            ...withFolder(now, { otherGb: now.folder.otherKeptGb, refused: false }),
            entries: freeUp(now.entries)
          }))
        }
      />
    </div>
  );
}

function DeskButton({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return (
    <Button
      size="xs"
      block
      variant={on ? 'soft' : 'ghost'}
      color="neutral"
      aria-pressed={on}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

function statusOf(world: World): SpaceFolderStatus {
  const { folder, entries } = world;
  const room = usage(world);
  return {
    phase: folder.phase,
    step: folder.step,
    listed: folder.listed,
    total: TOTAL_FILES,
    unsent: unsentOf(entries),
    power: folder.power,
    storage: {
      ...room,
      space: folder.spaceGb,
      limit: folder.limit,
      whole: folder.whole !== null,
      refused: folder.refused
    }
  };
}

/** The same files in the browser: what the folder does is seen here too. */
function SpaceTiles({ world, onCatalog }: { world: World; onCatalog: (name: string) => void }) {
  const root = useMemo(
    () => world.entries.filter(entry => entry.parent === null && entry.place !== 'error'),
    [world.entries]
  );
  const { items, leaving } = useLeaving(root);
  return (
    <ul className="sf-tiles">
      {items.map(entry => (
        <li
          key={entry.id}
          data-kind={entry.kind}
          data-leaving={leaving.has(entry.id) || undefined}
          onDoubleClick={() => entry.kind === 'catalog' && onCatalog(stem(entry))}
        >
          <span>
            <KindIcon kind={entry.kind} size={32} />
          </span>
          <FileName name={entry.kind === 'catalog' ? stem(entry) : entry.name} />
        </li>
      ))}
    </ul>
  );
}
