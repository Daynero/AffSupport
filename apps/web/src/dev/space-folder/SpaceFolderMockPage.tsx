import { useCallback, useEffect, useMemo, useState } from 'react';
import { SotyLogo } from '../../components/SotyLogo';
import { ToastProvider, useToasts } from '../../components/toast';
import { Alert, Button, Collapse } from '../../components/ui/index';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { EntryName } from './EntryName';
import {
  askBeforeTakeOut,
  askBeforeTrash,
  freeUp,
  rowsOf,
  setKept,
  shownName,
  tooMany,
  unsentOf,
  type Entry
} from './finder-model';
import { FinderWindow, KindIcon, type FinderActs } from './FinderWindow';
import { MacNotices } from './MacDialogs';
import { SignInStub, StubPage, VideoSwapStub } from './MockStubs';
import {
  again,
  asideFiles,
  asideText,
  askToSignOut,
  enable,
  FOLDER,
  keepWhole,
  mayDelete,
  putAside,
  restore,
  setLimit,
  showAside,
  signOut,
  SPACE,
  stuckFiles,
  swapOf,
  swapVideo,
  tick,
  TOTAL_FILES,
  trash,
  turnOff,
  turnOn,
  vanish,
  usage,
  withFolder,
  type Notice,
  type Role,
  type World
} from './model';
import { useLeaving, useLingering } from './motion';
import { AccountMenu, SignOutDialogView } from './SignOutView';
import { SpaceFolderDialogView, type SpaceFolderStatus } from './SpaceFolderDialogView';
import { SpaceMenuView } from './SpaceMenuView';
import { GROUPS, isState, open as openState, type StateId } from './states';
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
      // Files that stayed here are said by the Mac and by the row over the space's own files.
      if (next.aside.length) return;
      toast = push({
        tone: 'warning',
        text: `Доступ до папки „${SPACE}“ на цьому комп’ютері закрито`,
        sticky: true
      });
    };
    let timer = 0;
    if (address.still) revoke();
    else {
      setWorld({ ...openState(next.aside.length ? 'sending' : 'sent', 'owner') });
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

  /** Finder beside the window where there is room for both, in its place where there is not. */
  const inFront = (now: World): World => {
    const both = wide && now.dialog;
    return {
      ...now,
      dialog: both,
      finder: both ? 'beside' : 'alone',
      leftover: false,
      inside: now.leftover ? null : now.inside,
      selected: now.leftover ? [] : now.selected
    };
  };
  const showFinder = () => change(inFront);
  const showFile = (id: string) =>
    change(now => ({
      ...inFront(now),
      inside: now.entries.find(entry => entry.id === id)?.parent ?? null,
      selected: [id]
    }));
  const openDialog = () =>
    change(now => ({
      ...now,
      menu: false,
      dialog: true,
      finder: now.finder === 'away' || now.leftover || !wide ? 'away' : 'beside'
    }));
  const closeDialog = () =>
    change(now => ({
      ...withFolder(now, { refused: false }),
      dialog: false,
      finder: now.finder === 'beside' ? 'alone' : now.finder
    }));
  const openInSoty = (opened: Pick<Entry, 'name' | 'kind'>) =>
    change(now => ({
      ...now,
      ask: null,
      dialog: false,
      finder: 'away',
      view: opened.kind === 'catalog' ? 'catalog' : 'file',
      opened
    }));

  /** Signed in again from either window, and that window stays in front. */
  const signIn = (finder: World['finder']) =>
    change(now => ({ ...now, session: true, view: 'files', finder }));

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
        if (!now.leftover && mayDelete(now.role) && tooMany(now.entries, now.selected))
          return vanish(now, now.selected);
        // Files put aside are the reader's own: they go without a question.
        const ask = now.leftover
          ? null
          : askBeforeTrash(now.entries, now.selected, mayDelete(now.role));
        return ask ? { ...now, ask } : trash(now, now.selected);
      }),
    onTakeOut: () =>
      change(now =>
        now.leftover
          ? trash(now, now.selected)
          : mayDelete(now.role) && tooMany(now.entries, now.selected)
            ? vanish(now, now.selected)
            : { ...now, ask: askBeforeTakeOut(now.entries, now.selected, mayDelete(now.role)) }
      ),
    onUndo: () => change(now => restore(now)),
    onSoty: openInSoty,
    onSignIn: () => signIn('alone'),
    onMenuClosed: () => change(now => (now.fileMenu ? { ...now, fileMenu: false } : now)),
    onAnswer: answer => {
      const { ask } = world;
      if (!ask) return;
      if (ask.gone) change(now => ({ ...(answer === 'trash' ? now : restore(now)), ask: null }));
      else if (answer === 'trash') change(now => trash(now, ask.ids));
      // The file is on the desk now: nothing went to the bin of this Mac to tell about.
      else if (answer === 'take-out')
        change(now => ({ ...trash(now, ask.ids), notices: now.notices }));
      else change(now => ({ ...now, ask: null }));
    }
  };
  const onNotice = (notice: Notice) => {
    const { does, what = '' } = notice.action;
    if (does === 'restore') return change(now => restore(now, notice.id));
    // Offered until it is done: closing the window of the swap loses nothing.
    if (does === 'swap') {
      // The browser comes forward with its window; Finder stays only beside the folder's own.
      change(now => ({ ...now, swap: what, finder: now.dialog ? now.finder : 'away' }));
      return closeBanner(notice.id);
    }
    if (does === 'open-catalog') openInSoty({ name: `${what}.sotycatalog`, kind: 'catalog' });
    if (does === 'show-folder') openDialog();
    if (does === 'show-aside') change(now => ({ ...now, ...showAside() }));
    dropNotice(notice.id);
  };
  const dropNotice = (id: string) =>
    change(now => ({ ...now, notices: now.notices.filter(notice => notice.id !== id) }));
  /** The banner goes; what it said stays in the folder's window. */
  const closeBanner = (id: string) =>
    change(now => ({
      ...now,
      notices: now.notices.flatMap(notice =>
        notice.id !== id ? notice : notice.bannerOnly ? [] : { ...notice, quiet: true }
      )
    }));

  const on = world.folder.phase !== 'off';
  const out = world.view === 'signed-out';
  const allowed = world.allowed && world.role !== 'viewer' && !out;
  const { shown: left, leaving: sorted } = useLingering(
    asideFiles(world).length || null,
    '--motion-slow'
  );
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

      <main
        className="sf-page"
        onPointerDown={event => {
          // A press on the browser brings it in front of Finder, as it does on the Mac.
          if (event.currentTarget.contains(event.target as Node))
            change(now => (beside || now.finder === 'away' ? now : { ...now, finder: 'away' }));
        }}
      >
        <div className="sf-topbar">
          <SotyLogo name="Soty" />
          {!out && (
            <AccountMenu
              open={world.account}
              onOpen={() => change(now => ({ ...now, account: true }))}
              onClose={() => change(now => ({ ...now, account: false }))}
              onSignOut={() => change(askToSignOut)}
            />
          )}
        </div>
        {!out && (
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
                      ? () => change(now => inFront({ ...now, menu: false, dialog: false }))
                      : () => change(turnOn),
                    onStatus: on ? openDialog : undefined,
                    stuck: on ? stuckFiles(world) : 0
                  }
                : undefined
            }
          />
        )}
        {world.view === 'files' ? (
          <div className="sf-space team-panel">
            <Collapse open={!sorted}>
              <div className="sf-aside">
                <Alert
                  color="warning"
                  action={
                    <Button
                      size="sm"
                      variant="outline"
                      color="neutral"
                      onClick={() => change(now => ({ ...now, ...showAside() }))}
                    >
                      Показати
                    </Button>
                  }
                >
                  {asideText(left ?? 0)}
                </Alert>
              </div>
            </Collapse>
            <SpaceTiles world={world} onOpen={openInSoty} />
          </div>
        ) : out ? (
          <SignInStub aside={beside} onSignIn={() => signIn('away')} />
        ) : (
          <StubPage
            world={world}
            onBack={() => change(now => ({ ...now, view: 'files', opened: null }))}
          />
        )}
      </main>

      <FinderWindow world={world} {...finder} />
      <MacNotices
        permission={world.permission}
        onPermission={yes => change(now => ({ ...now, permission: yes ? 'allowed' : 'denied' }))}
        notices={world.notices}
        still={still}
        onAct={onNotice}
        onClose={closeBanner}
      />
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
        onSetAside={() => change(putAside)}
        onBack={() => change(now => withFolder(now, { phase: 'on' }))}
        onEvent={id => {
          const notice = world.notices.find(item => item.id === id);
          if (notice) onNotice(notice);
        }}
        onEventClose={dropNotice}
        mayFree={world.role === 'owner'}
        onAgain={id => change(now => again(now, id))}
        onShowFile={showFile}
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
      <SignOutDialogView
        open={world.signing !== null}
        waiting={world.signing === 'waiting'}
        files={status.unsent}
        stopped={status.stopped}
        onClose={() => change(now => ({ ...now, signing: null }))}
        onWait={() => change(now => ({ ...now, signing: 'waiting' }))}
        onLeave={() => change(signOut)}
      />
      <VideoSwapStub
        pair={swapOf(world)}
        nested={world.dialog && allowed}
        onClose={() => change(now => ({ ...now, swap: null }))}
        onSwap={() => {
          change(swapVideo);
          push({ tone: 'success', text: 'Замінено' });
        }}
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
    stopped: folder.stopped,
    events: world.notices.filter(notice => !notice.bannerOnly),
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
function SpaceTiles({
  world,
  onOpen
}: {
  world: World;
  onOpen: (opened: Pick<Entry, 'name' | 'kind'>) => void;
}) {
  const root = useMemo(
    () =>
      rowsOf(world.entries, null, [])
        .map(row => row.entry)
        .filter(entry => entry.place !== 'error'),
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
          onDoubleClick={() => entry.kind === 'catalog' && onOpen(entry)}
        >
          <span>
            <KindIcon kind={entry.kind} size={32} />
          </span>
          <EntryName name={shownName(entry)} wrap />
        </li>
      ))}
    </ul>
  );
}
