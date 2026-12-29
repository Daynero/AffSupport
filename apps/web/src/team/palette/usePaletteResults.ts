import { useEffect, useRef, useState } from 'react';
import type { TeamTaskStatus } from '@video-compressor/shared';
import { convertKeyboardLayout, filterBySearchQuery } from '@video-compressor/shared';
import { spaceRead } from '../../api/space-reads';
import { teamApi } from '../../api/team';
import { launchApi } from '../../api/launches';
import { projectStore } from '../../studio/project/store';
import type { PaletteResult } from './WorkspacePalette';
import { folderPathLabel, indexFolders, type FolderPathNode } from '../explorer/folderPath';
import { translate, type Language } from '../../i18n';
import { formatDayValue } from '../../format';
import { privateCacheActor, registerPrivateCache } from '../private-cache-scope';
import {
  readRecent,
  readRecentQueries,
  rememberQuery,
  rememberRecent,
  type RecentEntry
} from './recent';
import { searchWithLayoutFallback } from '../../lib/layoutFallback';

/**
 * What the palette finds, and how it keeps out of the way (024, FR-098; 092, FR-007).
 *
 * Three kinds of answer, in the order they can be had:
 *
 * - **Commands** — the space's sections, its surfaces and its actions. The caller hands them in;
 *   they are filtered on every keystroke and are on screen in the first frame.
 * - **Things already read** — folders, tasks, launches, montages, accounts, members. Read through
 *   the space's shared cache (`spaceRead`, 30 s), and kept here between openings, so a palette
 *   opened again shows them in its first frame and a second opening within the cache's life asks
 *   the server nothing at all. A montage is read from this browser's own copy of the Studio's
 *   projects, never from the server.
 * - **Files** — there can be thousands, so those stay a search: a pause before asking, the
 *   request before it cancelled, and an answer to a query no longer in the field dropped.
 *
 * Each list appears as it arrives; the palette itself keeps what it already shows in place
 * (`WorkspacePalette`), so a late answer adds rows below and never moves one.
 */

const PAUSE_MS = 220;
const PER_GROUP = 6;
const RECENT_SHOWN = 5;
/** How many launches the palette knows by name: the newest, which is what people go back to. */
const LAUNCHES_KNOWN = 50;
/**
 * Rows asked of the server for the file group. More than are shown, because
 * the server's order is a relevance order over everything a file carries and
 * the palette re-ranks by name: the best name match is often seventh or ninth
 * (search rework, 2026-10).
 */
/* The server orders by its own measure, not by how a name begins: a page wide enough that the
   file named exactly so is in it, for the ranking here to put first. */
const REMOTE_PAGE = 40;
/**
 * How long the file search is waited for: the same ten seconds after which the space's shared
 * reads stop joining a request that has not answered (`JOIN_MAX_AGE_MS`, api/space-reads.ts).
 * Past it the group is answered "none" and the wait ends, rather than spinning for good.
 */
const REMOTE_WAIT_MS = 10_000;

/** A section, a surface or an action: what the space can do, said by its button's word. */
export interface PaletteCommand {
  id: string;
  kind: 'section' | 'surface' | 'action';
  name: string;
  /** Other words it answers to (an action's section, a tab's dialog). */
  keywords?: readonly string[];
  /** Drawn quietly on the right: the section or dialog it belongs to. */
  hint?: string;
  /** Its key in the shortcut registry's notation ("g e", "mod+/"). */
  shortcut?: string;
  icon?: PaletteResult['icon'];
  /** Offered on an empty field too (the sections; every action is too); the rest only when asked. */
  idle?: boolean;
  /** Warm-up for what `run` opens, called when the row is highlighted (a stable function). */
  onActive?: () => void;
  run: () => void;
}

export interface PaletteOpeners {
  material: (input: { id: string; name: string; parentFolderId: string | null }) => void;
  folder: (driveFileId: string) => void;
  task: (id: string) => void;
  account: (id: string) => void;
  launch: (id: string) => void;
  montage: (input: { id: string; tool: string }) => void;
  member: (id: string) => void;
}

export interface PaletteSources {
  teamId: string;
  /** For the root folder's name in a path. */
  language?: Language;
  commands?: readonly PaletteCommand[];
  /** What each thing does when it is chosen. */
  open: PaletteOpeners;
  /** The person sees the space's members (manages them). */
  members?: boolean;
  /** The person has the Studio in this space. */
  montages?: boolean;
  /** The launches and the accounts are the person's to see. */
  launches?: boolean;
}

interface Things {
  folders: Array<{
    id: string;
    driveFileId: string;
    parentFolderId: string | null;
    name: string;
    labels?: readonly string[];
  }>;
  tasks: Array<{ id: string; title: string; note: string | null; status: TeamTaskStatus }>;
  accounts: Array<{ id: string; name: string }>;
  launches: Array<{ id: string; name: string; words: string[]; date: string | null }>;
  montages: Array<{ id: string; tool: string; name: string }>;
  members: Array<{ id: string; name: string; email: string | null }>;
}

const NOTHING: Things = {
  folders: [],
  tasks: [],
  accounts: [],
  launches: [],
  montages: [],
  members: []
};

/*
 * The last lists read, per person and space, for the first frame of the next opening. The
 * palette's chunk stays loaded once it was, so this lives as long as the page; a change of person
 * or access drops it with every other private cache.
 */
const remembered = new Map<string, Things>();
registerPrivateCache(() => remembered.clear());
const memoryKey = (teamId: string) => `${privateCacheActor() ?? ''}|${teamId}`;

/**
 * A product catalog sheet, as its name says: `IN 40_v2_catalog`, or `clip catalog` from before
 * variations, with Drive's `(2)` when a name was taken. The search row carries no companion kind,
 * and the naming rule is ours (022, 024), so the name is a reliable enough witness for a label.
 */
export function isCatalogSheet(name: string, mimeType: string | null | undefined): boolean {
  return (
    mimeType === 'application/vnd.google-apps.spreadsheet' &&
    /(?:_v\d+_catalog| catalog)(?: \(\d+\))?$/iu.test(name)
  );
}

/**
 * Closest first, the way Raycast and Linear order a jump list: the name that *is* the query (its
 * extension aside), then names that start with it, then words that do, then the rest — shorter
 * before longer inside each. "Db3_2" listed `Db3_2_compressed_2.mp4` above `Db3_2.mp4`.
 */
export function rankByName<T>(items: readonly T[], term: string, nameOf: (item: T) => string): T[] {
  const score = (name: string) => {
    const lower = name.toLocaleLowerCase();
    const stem = lower.replace(/\.[^.]+$/u, '');
    if (lower === term || stem === term) return 0;
    if (lower.startsWith(term)) return 1;
    if (
      new RegExp(`(^|[\\s_\\-.])${term.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u').test(lower)
    ) {
      return 2;
    }
    return 3;
  };
  return items
    .map((item, index) => ({ item, index, name: nameOf(item) }))
    .sort(
      (a, b) => score(a.name) - score(b.name) || a.name.length - b.name.length || a.index - b.index
    )
    .map(entry => entry.item);
}

/**
 * The items that answer `term`: every word, any order — and the other keyboard layout's words
 * too, after them (owner, 2026-12-05): «ек» is in «Мексика», and «TR - Туреччина», which «ек»
 * meant, never came up.
 */
function find<T>(
  items: readonly T[],
  term: string,
  fields: (item: T) => ReadonlyArray<string | null | undefined>,
  nameOf: (item: T) => string,
  byOtherLayout?: Set<unknown>
): T[] {
  const hits = filterBySearchQuery(items, term, fields);
  const swapped = convertKeyboardLayout(term);
  const other = swapped && !hits.converted ? filterBySearchQuery(items, swapped, fields) : null;
  const others = other
    ? rankByName(other.items, other.query, nameOf).filter(item => !hits.items.includes(item))
    : [];
  // A group with no literal answer is answered by the shared filter in the other layout itself.
  for (const item of hits.converted ? [...hits.items, ...others] : others) byOtherLayout?.add(item);
  return [...rankByName(hits.items, hits.query, nameOf), ...others];
}

/** «Офер · Креатив», as the launch's card is headed. */
function launchName(launch: {
  offer: string;
  creativeAlias: string;
  creativeLabel?: string | null;
  creativeCount?: number;
  social: string;
}): string {
  const others = Math.max(0, (launch.creativeCount ?? 1) - 1);
  const creative =
    others > 0 && launch.creativeLabel
      ? launch.creativeLabel
      : launch.creativeAlias.trim()
        ? `${launch.creativeAlias.trim()}${others > 0 ? ` +${others}` : ''}`
        : '';
  return [launch.offer.trim(), creative].filter(Boolean).join(' · ') || launch.social;
}

/** Reads the lists the palette searches in memory, each through the space's shared cache. */
function useThings(
  teamId: string,
  wants: { members: boolean; montages: boolean; launches: boolean },
  folderIndex: { current: ReadonlyMap<string, FolderPathNode> }
): Things {
  const [things, setThings] = useState<Things>(() => remembered.get(memoryKey(teamId)) ?? NOTHING);
  const { members, montages, launches } = wants;
  useEffect(() => {
    let active = true;
    const key = memoryKey(teamId);
    const put = <K extends keyof Things>(part: K, value: Things[K]) => {
      if (!active) return;
      const next = { ...(remembered.get(key) ?? NOTHING), [part]: value };
      remembered.set(key, next);
      setThings(current => ({ ...current, [part]: value }));
    };
    void teamApi
      .listFolderTree(teamId)
      .then(folders => {
        folderIndex.current = indexFolders(
          folders.map(node => ({
            driveFileId: node.driveFileId,
            parentFolderId: node.parentFolderId,
            name: node.name
          }))
        );
        put(
          'folders',
          folders.map(node => ({
            id: node.id,
            driveFileId: node.driveFileId,
            parentFolderId: node.parentFolderId,
            name: node.name,
            labels: node.labels
          }))
        );
      })
      .catch(() => undefined);
    void spaceRead(teamId, 'palette_tasks', null, ['tasks'], () => teamApi.listTasks({ teamId }))
      .then(tasks =>
        put(
          'tasks',
          tasks.map(task => ({
            id: task.id,
            title: task.title,
            note: task.note,
            status: task.status
          }))
        )
      )
      .catch(() => undefined);
    if (launches) {
      // Its own read in the shared cache: the accounts' list also asks for their 2FA seeds each
      // time, and a palette needs only the names (a second opening asks nothing).
      void spaceRead(teamId, 'palette_accounts', null, ['accounts'], () =>
        teamApi.listAccounts(teamId)
      )
        .then(accounts =>
          put(
            'accounts',
            accounts.map(account => ({ id: account.id, name: account.name }))
          )
        )
        .catch(() => undefined);
      void spaceRead(teamId, 'palette_launches', null, ['launches'], () =>
        launchApi.list(teamId, {}, LAUNCHES_KNOWN)
      )
        .then(page =>
          put(
            'launches',
            page.items.map(launch => ({
              id: launch.id,
              name: launchName(launch),
              words: [
                launch.offer,
                launch.creativeAlias,
                launch.creativeLabel ?? '',
                launch.social
              ],
              date: launch.launchDate
            }))
          )
        )
        .catch(() => undefined);
    } else {
      put('accounts', []);
      put('launches', []);
    }
    if (members)
      void teamApi
        .listMembers(teamId)
        .then(list =>
          put(
            'members',
            list.map(member => ({
              id: member.userId,
              name: member.displayName || member.email || '',
              email: member.displayName ? member.email : null
            }))
          )
        )
        .catch(() => undefined);
    // The Studio's projects as this browser keeps them: no request, and none for a person who
    // never opened the Studio here.
    if (montages)
      void Promise.resolve()
        .then(() => projectStore(JSON.stringify([privateCacheActor(), teamId])).list())
        .then(list =>
          put(
            'montages',
            list.map(project => ({ id: project.id, tool: project.tool, name: project.name }))
          )
        )
        .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [teamId, members, montages, launches, folderIndex]);
  return things;
}

export function usePaletteResults(
  query: string,
  sources: PaletteSources
): { results: PaletteResult[]; loading: boolean; failed: boolean; retry: () => void } {
  const [remote, setRemote] = useState<{ term: string; items: PaletteResult[]; failed?: boolean }>({
    term: '',
    items: []
  });
  // «Try again» asks the server for the same words once more.
  const [attempt, setAttempt] = useState(0);
  const at = useRef(sources);
  at.current = sources;
  /* What is in the field when a result is chosen: that is the query worth keeping. */
  const queryRef = useRef(query);
  queryRef.current = query;
  const keepQuery = () =>
    rememberQuery(at.current.teamId, { query: queryRef.current, scope: 'space' });
  const foldersRef = useRef<ReadonlyMap<string, FolderPathNode>>(new Map());
  const language = sources.language ?? 'en';
  const rootLabel = translate(language, 'teamExplorerRootLabel');
  const { teamId } = sources;
  const things = useThings(
    teamId,
    {
      members: Boolean(sources.members),
      montages: Boolean(sources.montages),
      launches: sources.launches !== false
    },
    foldersRef
  );
  if (foldersRef.current.size === 0 && things.folders.length > 0)
    foldersRef.current = indexFolders(things.folders);

  const term = query.normalize('NFC').trim().toLocaleLowerCase();

  useEffect(() => {
    if (term.length < 2) return;
    const controller = new AbortController();
    let waitTimer: number | undefined;
    const timer = window.setTimeout(() => {
      // Ending by the clock is an answer ("none"), unlike ending because the field moved on.
      waitTimer = window.setTimeout(() => {
        setRemote({ term, items: [], failed: true });
        controller.abort();
      }, REMOTE_WAIT_MS);
      void searchWithLayoutFallback(term, asked =>
        teamApi.searchCatalog(
          at.current.teamId,
          { query: asked, page: 1, pageSize: REMOTE_PAGE },
          undefined,
          { signal: controller.signal }
        )
      )
        .then(found => {
          window.clearTimeout(waitTimer);
          // A late answer to a question nobody is asking any more.
          if (controller.signal.aborted) return;
          setRemote({
            term,
            items: rankByName(
              // A folder is answered by the folder list, by its own row and icon; the file
              // search names R2 folders too, and they came up as documents.
              found.items.filter(item => item.kind !== 'folder'),
              term,
              item => item.name
            )
              .slice(0, PER_GROUP)
              .map(item => ({
                id: `material:${item.id}`,
                kind: 'material' as const,
                name: item.name,
                tagged: { teamId: at.current.teamId, materialId: item.id, labels: item.labels },
                facts: {
                  // The folder first: it is what tells same-named files apart (024).
                  path: folderPathLabel(
                    item.parentFolderId,
                    foldersRef.current,
                    translate(at.current.language ?? 'en', 'teamExplorerRootLabel')
                  ),
                  category: item.category,
                  sizeBytes: item.sizeBytes,
                  catalog: isCatalogSheet(item.name, item.mimeType)
                },
                run: () => {
                  keepQuery();
                  rememberRecent(at.current.teamId, {
                    kind: 'material',
                    id: item.id,
                    name: item.name,
                    parentFolderId: item.parentFolderId ?? null
                  });
                  at.current.open.material({
                    id: item.id,
                    name: item.name,
                    parentFolderId: item.parentFolderId ?? null
                  });
                }
              }))
          });
        })
        .catch(() => {
          window.clearTimeout(waitTimer);
          if (!controller.signal.aborted) setRemote({ term, items: [], failed: true });
        });
    }, PAUSE_MS);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(waitTimer);
      controller.abort();
    };
  }, [term, attempt]);

  const commands = sources.commands ?? [];
  const commandRow = (command: PaletteCommand): PaletteResult => ({
    id: `${command.kind}:${command.id}`,
    kind: command.kind,
    name: command.name,
    hint: command.hint,
    shortcut: command.shortcut,
    icon: command.icon,
    onActive: command.onActive,
    run: () => {
      if (term) keepQuery();
      command.run();
    }
  });

  function recentRow(entry: RecentEntry): PaletteResult {
    const open = at.current.open;
    return {
      id: `recent:${entry.kind}:${entry.id}`,
      kind: entry.kind,
      recent: true,
      name: entry.name,
      ...(entry.kind === 'material' || entry.kind === 'folder'
        ? { tagged: { teamId, materialId: entry.id } }
        : {}),
      ...(entry.kind === 'material'
        ? { facts: { path: folderPathLabel(entry.parentFolderId, foldersRef.current, rootLabel) } }
        : {}),
      run: () => {
        rememberRecent(teamId, entry);
        if (entry.kind === 'task') open.task(entry.id);
        else if (entry.kind === 'account') open.account(entry.id);
        else if (entry.kind === 'folder') open.folder(entry.driveFileId ?? entry.id);
        else if (entry.kind === 'launch') open.launch(entry.id);
        else if (entry.kind === 'montage') open.montage({ id: entry.id, tool: entry.tool ?? '' });
        else if (entry.kind === 'member') open.member(entry.id);
        else
          open.material({
            id: entry.id,
            name: entry.name,
            parentFolderId: entry.parentFolderId ?? null
          });
      }
    };
  }

  if (term === '') {
    // An empty field is where you left off (024): the searches used lately, the last things
    // opened, most recent first, and the way to every section.
    // Up to five remembered, things before searches (092): the rest of the field is the way
    // to every section and every action.
    const lately = readRecent(teamId).slice(0, RECENT_SHOWN);
    const searches: PaletteResult[] = readRecentQueries(teamId)
      .slice(0, RECENT_SHOWN - lately.length)
      .map(entry => ({
        id: `query:${entry.query}`,
        kind: 'query' as const,
        recent: true,
        name: entry.query,
        fill: entry.query,
        run: () => undefined
      }));
    return {
      results: [
        ...searches,
        ...lately.map(entry => recentRow(entry)),
        // The sections and the actions (as far as the rights go); surfaces and things on asking.
        ...commands.filter(command => command.idle || command.kind === 'action').map(commandRow)
      ],
      loading: false,
      failed: false,
      retry: () => undefined
    };
  }

  const remember = (entry: RecentEntry) => {
    keepQuery();
    rememberRecent(teamId, entry);
  };
  const open = at.current.open;
  /* What answers only in the other keyboard layout («bc» → «ис»): after the literal answers in
     its group, and its group after the groups that answer literally (092). */
  const byOtherLayout = new Set<unknown>();
  const mark = (source: unknown, row: PaletteResult): PaletteResult =>
    byOtherLayout.has(source) ? { ...row, otherLayout: true } : row;
  const local: PaletteResult[] = [
    ...find(
      commands,
      term,
      command => [command.name, ...(command.keywords ?? [])],
      command => command.name,
      byOtherLayout
    ).map(command => mark(command, commandRow(command))),
    ...find(
      things.folders,
      term,
      folder => [folder.name],
      folder => folder.name,
      byOtherLayout
    )
      .slice(0, PER_GROUP)
      .map(folder =>
        mark(folder, {
          id: `folder:${folder.id}`,
          kind: 'folder' as const,
          name: folder.name,
          tagged: { teamId, materialId: folder.id, labels: folder.labels },
          // Where it is (owner, 2026-12-05): six «vid» folders read the same without their parents.
          hint: folderPathLabel(folder.parentFolderId, foldersRef.current, rootLabel),
          run: () => {
            remember({
              kind: 'folder',
              id: folder.id,
              name: folder.name,
              driveFileId: folder.driveFileId
            });
            open.folder(folder.driveFileId);
          }
        })
      ),
    ...find(
      things.tasks,
      term,
      task => [task.title, task.note],
      task => task.title,
      byOtherLayout
    )
      .slice(0, PER_GROUP)
      .map(task =>
        mark(task, {
          id: `task:${task.id}`,
          kind: 'task' as const,
          name: task.title,
          facts: { status: task.status },
          run: () => {
            remember({ kind: 'task', id: task.id, name: task.title });
            open.task(task.id);
          }
        })
      ),
    ...find(
      things.launches,
      term,
      launch => launch.words,
      launch => launch.name,
      byOtherLayout
    )
      .slice(0, PER_GROUP)
      .map(launch =>
        mark(launch, {
          id: `launch:${launch.id}`,
          kind: 'launch' as const,
          name: launch.name,
          // The day as the launches' cards say it (LaunchCard → formatTaskDate, short).
          hint: launch.date
            ? formatDayValue(launch.date, language === 'uk' ? 'uk-UA' : 'en-US')
            : undefined,
          run: () => {
            remember({ kind: 'launch', id: launch.id, name: launch.name });
            open.launch(launch.id);
          }
        })
      ),
    ...find(
      things.montages,
      term,
      montage => [montage.name],
      montage => montage.name,
      byOtherLayout
    )
      .slice(0, PER_GROUP)
      .map(montage =>
        mark(montage, {
          id: `montage:${montage.id}`,
          kind: 'montage' as const,
          name: montage.name,
          run: () => {
            remember({ kind: 'montage', id: montage.id, name: montage.name, tool: montage.tool });
            open.montage({ id: montage.id, tool: montage.tool });
          }
        })
      ),
    ...find(
      things.accounts,
      term,
      account => [account.name],
      account => account.name,
      byOtherLayout
    )
      .slice(0, PER_GROUP)
      .map(account =>
        mark(account, {
          id: `account:${account.id}`,
          kind: 'account' as const,
          name: account.name,
          run: () => {
            remember({ kind: 'account', id: account.id, name: account.name });
            open.account(account.id);
          }
        })
      ),
    ...find(
      things.members,
      term,
      member => [member.name, member.email],
      member => member.name,
      byOtherLayout
    )
      .slice(0, PER_GROUP)
      .map(member =>
        mark(member, {
          id: `member:${member.id}`,
          kind: 'member' as const,
          name: member.name,
          hint: member.email ?? undefined,
          run: () => {
            remember({ kind: 'member', id: member.id, name: member.name });
            open.member(member.id);
          }
        })
      )
  ];
  /* The files found for the words before these stay while they still answer them: typing one
     more letter narrows the list instead of emptying it until the server has spoken. */
  const files =
    remote.term === term
      ? remote.items
      : term.startsWith(remote.term) && remote.term !== ''
        ? remote.items.filter(
            item => filterBySearchQuery([item], term, row => [row.name]).items.length > 0
          )
        : [];
  const failed = term.length >= 2 && remote.term === term && remote.failed === true;
  return {
    results: [...local, ...files],
    loading: term.length >= 2 && remote.term !== term,
    failed,
    retry: () => {
      // The words stay; the answer to them is asked for again.
      setRemote({ term: '', items: [] });
      setAttempt(count => count + 1);
    }
  };
}
