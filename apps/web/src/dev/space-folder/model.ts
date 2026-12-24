/**
 * The world of the «Відкрити як папку» mock (dev only): the folder on this computer, the files
 * in it, and what every press does to them. Pure: the page only draws it and asks for the next
 * step. The states the address can open are in `states.ts`.
 */
import {
  askAfterMany,
  leavingWith,
  moveFiles,
  startEntries,
  unsentOf,
  withInside,
  without,
  type Ask,
  type Entry
} from './finder-model';
import { andWaiting, countFiles, plural, STOPPED } from './words';

export const SPACE = 'Північ';
export const FOLDER = `Soty – ${SPACE}`;
/** Where files that did not make it wait for the reader, a folder of its own for every space. */
export const ASIDE = 'Soty – не надіслано';
const ASIDE_HERE = 'aside-here';
/** What this space holds when it is opened for the first time. */
export const TOTAL_FILES = 3_480;

export type Role = 'owner' | 'editor' | 'viewer';
export type Phase =
  'off' | 'connecting' | 'enable' | 'listing' | 'on' | 'leave' | 'waiting' | 'leaving';
export type Limit = 'auto' | '10' | '50' | '100' | '200';

export interface Folder {
  phase: Phase;
  /** 0–1 of a step that is only a moment long. */
  step: number;
  listed: number;
  /** Room taken by the files that are not drawn in the Finder window. */
  otherGb: number;
  otherKeptGb: number;
  spaceGb: number;
  /** Free on the disk with nothing of this space on it. */
  roomGb: number;
  limit: Limit;
  /** Gigabytes already here while the whole space is kept; null while it is not. */
  whole: number | null;
  /** Work in the background waits until the computer is plugged in. */
  power: boolean;
  /** Nothing goes up: there is no network, or the plan has run out. */
  stopped: keyof typeof STOPPED | null;
  /** The files have waited for the network for over an hour: it is time to say so. */
  waited: boolean;
  refused: boolean;
}

/** One thing that happened: a banner of the Mac, and a row in the folder's window. */
export interface Notice {
  id: string;
  text: string;
  detail?: string;
  action: {
    label: string;
    does: 'restore' | 'open-catalog' | 'swap' | 'show-folder' | 'show-aside';
    what?: string;
  };
  /** Its banner has gone; the row stays until something is done about it. */
  quiet?: boolean;
  /** The window says it in its own way, so there is no row. */
  bannerOnly?: boolean;
}

interface Deletion {
  id: string;
  from: 'entries' | 'aside';
  gone: readonly Entry[];
}

export interface World {
  role: Role;
  /** The space is open as a folder and the reader still has the right to it. */
  allowed: boolean;
  view: 'files' | 'catalog' | 'file' | 'storage' | 'signed-out';
  /** The catalogue or the file Soty was opened on. */
  opened: Pick<Entry, 'name' | 'kind'> | null;
  menu: boolean;
  account: boolean;
  dialog: boolean;
  /** Signing out with files on their way: asked about, or waiting for them. */
  signing: 'ask' | 'waiting' | null;
  /** The new file offered to its catalogue. */
  swap: string | null;
  /** Drawn beside the window or the sign-in page, in the middle of the page, or not at all. */
  finder: 'away' | 'beside' | 'alone';
  /** The program on this Mac is still signed in. */
  session: boolean;
  /** Whether macOS lets Soty send notifications; asked once, after the folder is enabled. */
  permission: 'unasked' | 'asking' | 'allowed' | 'denied';
  folder: Folder;
  entries: readonly Entry[];
  /** What did not reach a space that has left this computer. */
  aside: readonly Entry[];
  /** Finder stands in that folder, not in the space's. */
  leftover: boolean;
  inside: string | null;
  expanded: readonly string[];
  selected: readonly string[];
  /** The right-click menu of what is selected. */
  fileMenu: boolean;
  ask: Ask | null;
  /** What was deleted, last first out: one step brings one deletion back. */
  trash: readonly Deletion[];
  notices: readonly Notice[];
}

export const FOLDER_AT_REST: Folder = {
  phase: 'on',
  step: 0,
  listed: TOTAL_FILES,
  otherGb: 18.1,
  otherKeptGb: 6.2,
  spaceGb: 84,
  roomGb: 230.4,
  limit: 'auto',
  whole: null,
  power: false,
  stopped: null,
  waited: false,
  refused: false
};
export const OFF: Folder = {
  ...FOLDER_AT_REST,
  phase: 'off',
  listed: 0,
  otherGb: 0,
  otherKeptGb: 0
};
/** A folder opened for the first time: everything is seen, nothing has come down yet. */
export const fresh = startEntries().map((entry): Entry =>
  entry.kind === 'catalog' ? entry : { ...entry, place: 'cloud' }
);

export const mayDelete = (role: Role) => role === 'owner';

export const withFolder = (world: World, next: Partial<Folder>): World => ({
  ...world,
  folder: { ...world.folder, ...next }
});

/* ── On and off ──────────────────────────────────────────────────────────────────────── */

/** The menu's own row: the window opens on the first step, there is nothing to press before it. */
export const turnOn = (world: World): World => ({
  ...world,
  menu: false,
  dialog: true,
  finder: 'away',
  leftover: false,
  inside: null,
  selected: [],
  entries: fresh,
  trash: [],
  notices: [],
  folder: { ...OFF, phase: 'connecting' }
});

/** The one click macOS itself asks for; its second question, about notifications, follows. */
export const enable = (world: World): World =>
  world.folder.phase === 'enable'
    ? {
        ...withFolder(world, { phase: 'listing', listed: 0 }),
        permission: world.permission === 'unasked' ? 'asking' : world.permission
      }
    : world;

export const turnOff = (world: World): World =>
  withFolder(world, {
    phase: unsentOf(world.entries).length ? 'leave' : 'leaving',
    step: 0,
    refused: false
  });

const WHY: Entry = {
  id: 'why',
  name: 'Чому ці файли тут.txt',
  kind: 'text',
  parent: ASIDE_HERE,
  size: 0.002,
  changed: 'Сьогодні, 19:30',
  place: 'local'
};

/** The files themselves, without the folder around them and its note. */
export const asideFiles = (world: World) =>
  world.aside.filter(entry => entry.kind !== 'folder' && entry.id !== WHY.id);

/** The space leaves this computer; what did not go up stays, in a folder of its own. */
export function putAside(world: World): World {
  const files = unsentOf(world.entries).map((entry): Entry => ({
    ...entry,
    parent: ASIDE_HERE,
    place: 'local',
    fraction: undefined,
    keep: undefined,
    problem: undefined
  }));
  return {
    ...world,
    folder: OFF,
    entries: without(world.entries, files),
    aside: files.length
      ? [
          {
            ...WHY,
            id: ASIDE_HERE,
            name: `${SPACE}, 23 груд.`,
            kind: 'folder',
            parent: null
          },
          ...files,
          WHY
        ]
      : world.aside,
    signing: null,
    dialog: false,
    ask: null,
    trash: [],
    notices: [],
    ...showAside(files.length > 0)
  };
}

/** Finder comes forward on the files put aside, already inside this space's folder. */
export const showAside = (
  there = true
): Pick<World, 'finder' | 'leftover' | 'inside' | 'expanded' | 'selected'> => ({
  finder: there ? 'alone' : 'away',
  leftover: there,
  inside: there ? ASIDE_HERE : null,
  expanded: [],
  selected: []
});

export function signOut(world: World): World {
  const left = putAside(world);
  // Soty's own door stays in sight beside the files that are left here.
  return { ...left, view: 'signed-out', finder: left.finder === 'away' ? 'away' : 'beside' };
}

/** «Вийти»: at once, or a question while something has not gone up. */
export const askToSignOut = (world: World): World =>
  unsentOf(world.entries).length && world.folder.phase !== 'off'
    ? { ...world, account: false, signing: 'ask' }
    : { ...signOut(world), account: false };

/* ── Room on this computer ───────────────────────────────────────────────────────────── */

export function setLimit(world: World, limit: Limit): World {
  const { otherGb, otherKeptGb } = world.folder;
  // The files opened longest ago make room at once; what is kept stays whatever the limit is.
  const room = limit === 'auto' ? otherGb : Math.max(otherKeptGb, Number(limit) * 0.9);
  return withFolder(world, { limit, otherGb: Math.min(otherGb, room) });
}

export function keepWhole(world: World, on: boolean): World {
  const state = world.folder;
  const { used, free } = usage(world);
  if (!on) {
    const entries = world.entries.map((entry): Entry =>
      entry.whole ? { ...entry, place: 'local', whole: undefined } : entry
    );
    // What has come down stays until its room is needed; only the promise is gone.
    const off = withFolder({ ...world, entries }, { whole: null, refused: false, power: false });
    const drawn = usage(withFolder(off, { otherGb: 0 })).used;
    return withFolder(off, { otherGb: Math.max(state.otherGb, used - drawn) });
  }
  // Said before the first byte, never halfway through.
  if (free < state.spaceGb - used) return withFolder(world, { refused: true });
  return withFolder(world, { whole: used, refused: false });
}

/** While the whole space comes down, the drawn files arrive in step with it. */
function arrive(entries: readonly Entry[], share: number): readonly Entry[] {
  const waiting = entries.filter(entry => entry.kind !== 'folder' && entry.kind !== 'catalog');
  const here = new Set(waiting.slice(0, Math.floor(share * waiting.length)).map(entry => entry.id));
  return entries.map((entry): Entry =>
    here.has(entry.id) && (entry.place === 'cloud' || entry.place === 'local')
      ? { ...entry, place: 'kept', whole: true }
      : entry
  );
}

/** Room taken here, how much of it is kept for good, and what the disk has left. */
export function usage({ folder: state, entries }: World) {
  if (state.whole !== null)
    return { used: state.whole, kept: state.whole, free: state.roomGb - state.whole };
  let used = state.otherGb;
  let keptGb = state.otherKeptGb;
  for (const entry of entries) {
    if (entry.place !== 'local' && entry.place !== 'kept') continue;
    used += entry.size / 1024;
    if (entry.place === 'kept') keptGb += entry.size / 1024;
  }
  return { used, kept: keptGb, free: state.roomGb - used };
}

/* ── Files that go, and what is said about it ────────────────────────────────────────── */

const quoted = (name: string) => `„${name}“`;
const RESTORE = { label: 'Повернути', does: 'restore' } as const;

export const heldNotice = (catalog: string): Notice => ({
  id: `held-${catalog}`,
  text: `Відео потрібне каталогу ${quoted(catalog)}`,
  action: { label: 'Відкрити', does: 'open-catalog', what: catalog }
});
/** Both facts at once: the catalogue still plays the old video, and here is the new one. */
export const versionNotice = (entry: Entry, catalog: string): Notice => ({
  id: `version-${entry.id}`,
  text: `Каталог ${quoted(catalog)} лишився на старому відео. Нове поруч:`,
  detail: entry.name,
  action: { label: 'Підмінити в каталозі', does: 'swap', what: entry.id }
});
export const unsentNotice = (count: number): Notice => ({
  id: 'unsent',
  text: `${countFiles(count)} не надіслано`,
  action: { label: 'Показати', does: 'show-folder' },
  bannerOnly: true
});
/** An hour without the network is an ordinary hour; a plan that ran out is said at once. */
export const stoppedNotice = (why: keyof typeof STOPPED, count: number): Notice => ({
  id: `stopped-${why}`,
  text: andWaiting(STOPPED[why], count),
  action: { label: 'Показати', does: 'show-folder' },
  bannerOnly: true
});
/** The count beside «Простір»: files that wait for the reader, not just for their turn. */
export function stuckFiles({ folder, entries }: World): number {
  const unsent = unsentOf(entries);
  const all = folder.stopped === 'plan' || (folder.stopped === 'offline' && folder.waited);
  return all ? unsent.length : unsent.filter(entry => entry.problem).length;
}
export const asideText = (count: number) => `${countFiles(count)} не надіслано, вони на цьому Mac`;
export const asideNotice = (count: number): Notice => ({
  id: 'aside',
  text: asideText(count),
  action: { label: 'Показати', does: 'show-aside' },
  bannerOnly: true
});

/** Deletes what may go and says it afterwards where the step back is not only ⌘Z. */
export function trash(world: World, ids: readonly string[]): World {
  const from = world.leftover ? 'aside' : 'entries';
  const gone = world.leftover ? withInside(world.aside, ids) : leavingWith(world.entries, ids);
  if (!gone.length) return { ...world, ask: null };
  const id = `trash-${world.trash.length}`;
  const files = gone.filter(entry => entry.kind !== 'folder');
  const launch = files.length === 1 ? files[0]?.launch : undefined;
  const taken = files.filter(entry => entry.launch).length;
  const launches = taken
    ? `, ${taken} ${plural(taken, 'був у запуску', 'були в запусках', 'були в запусках')}`
    : '';
  const notice: Notice | null = world.leftover
    ? null
    : launch
      ? { id, text: `Файл був у запуску ${quoted(launch)}`, action: RESTORE }
      : withInside(world.entries, ids).length > 1
        ? { id, text: `${countFiles(files.length)} у кошику${launches}`, action: RESTORE }
        : null;
  const names = new Set(gone.map(entry => entry.id));
  // A new version that is gone has nothing left to offer its catalogue.
  const live = world.notices.filter(item => !names.has(item.action.what ?? ''));
  return {
    ...world,
    ask: null,
    [from]: without(world[from], gone),
    selected: [],
    trash: [...world.trash, { id, from, gone }],
    notices: notice ? [...live, notice] : live
  };
}

/** The last deletion comes back whole, or the one a notification speaks of. */
export function restore(world: World, id?: string): World {
  const last = id ? world.trash.find(item => item.id === id) : world.trash.at(-1);
  if (!last) return world;
  return {
    ...world,
    [last.from]: [...world[last.from], ...last.gone],
    trash: world.trash.filter(item => item !== last),
    notices: world.notices.filter(notice => notice.id !== last.id)
  };
}

/** Many files at once: they are out of the folder, and the space waits for the answer. */
export const vanish = (world: World, ids: readonly string[]): World => ({
  ...trash(world, ids),
  notices: world.notices,
  ask: askAfterMany(world.entries, ids, SPACE)
});

/** Another try for a file that did not go up. */
export const again = (world: World, id: string): World => ({
  ...world,
  entries: world.entries.map((entry): Entry =>
    entry.id === id ? { ...entry, problem: undefined, place: 'unsent', fraction: 0 } : entry
  )
});

/** The new video and the one its catalogue stands on now. */
export function swapOf(world: World): { next: Entry; was: Entry } | null {
  const next = world.entries.find(entry => entry.id === world.swap);
  const was = world.entries.find(entry => entry.id === next?.versionOf);
  return next && was ? { next, was } : null;
}

/**
 * The two change names as well: the catalogue goes on under the name it had, so the next export
 * over that name meets a held video again, and the old one keeps the date.
 */
export function swapVideo(world: World): World {
  const pair = swapOf(world);
  if (!pair) return { ...world, swap: null };
  const { next, was } = pair;
  return {
    ...world,
    swap: null,
    entries: world.entries.map((entry): Entry =>
      entry.id === was.id
        ? { ...entry, name: next.name, heldBy: undefined }
        : entry.id === next.id
          ? { ...entry, name: was.name, heldBy: was.heldBy, versionOf: undefined }
          : entry
    ),
    notices: world.notices.filter(notice => notice.action.what !== next.id)
  };
}

/* ── What goes on by itself ──────────────────────────────────────────────────────────── */

/** One moment of the work that goes on by itself. */
export function tick(world: World, wide: boolean): World {
  const state = world.folder;
  switch (state.phase) {
    case 'connecting': {
      const step = Math.min(1, state.step + 0.18);
      if (step < 1) return withFolder(world, { step });
      // Finder comes forward by itself, where there is room for it beside the window.
      const next = withFolder(world, { step: 0, phase: 'enable' });
      return wide ? { ...next, finder: 'beside' } : next;
    }
    case 'listing': {
      const listed = Math.min(TOTAL_FILES, state.listed + 290);
      return withFolder(
        world,
        listed < TOTAL_FILES ? { listed } : { listed, phase: 'on', otherGb: 0, otherKeptGb: 0 }
      );
    }
    case 'leaving': {
      const step = state.step + 0.2;
      if (step < 1) return withFolder(world, { step });
      return { ...world, finder: 'away', notices: [], folder: OFF };
    }
    case 'on':
    case 'leave':
    case 'waiting':
      return work(world);
    default:
      return world;
  }
}

function work(world: World): World {
  const state = world.folder;
  const down = world.session && state.stopped !== 'offline';
  const whole =
    state.whole === null || state.power || !down
      ? state.whole
      : Math.min(state.spaceGb, state.whole + 0.8);
  const moved = moveFiles(world.entries, { up: world.session && !state.stopped, down });
  const entries =
    whole !== null && whole !== state.whole ? arrive(moved, whole / state.spaceGb) : moved;
  if (!entries.some(entry => entry.place === 'unsent')) {
    // A file that cannot go up at all is not waited for: it is asked about again.
    const stuck = unsentOf(entries).length > 0;
    if (world.signing && !stuck) return signOut({ ...world, entries });
    if (world.signing === 'waiting') return { ...world, entries, signing: 'ask' };
    const asked = state.phase === 'leave' || state.phase === 'waiting';
    if (asked && !stuck) return { ...withFolder(world, { phase: 'leaving', step: 0 }), entries };
    if (state.phase === 'waiting') return { ...withFolder(world, { phase: 'leave' }), entries };
  }
  if (entries === world.entries && whole === state.whole) return world;
  return { ...withFolder(world, { whole }), entries };
}
