import {
  CATALOG_FILTER_KEYS,
  TEAM_MATERIAL_ROW_KINDS,
  normalizeCatalogSearchRequest,
  type CatalogFilterKey,
  type CatalogSearchFilters,
  type TeamMaterialRowKind
} from '@video-compressor/shared';

/**
 * The destinations a space has (011, FR-029): the explorer, tasks, launches, the video
 * studio, the landing editor (097), accounts (017) and members. Everything the old Files, Landings, Creatives, Settings
 * and Trash screens did is a view or a dialog of the explorer now; their old
 * addresses still resolve, as aliases, so a pasted link keeps meaning what it
 * meant.
 */
export const TEAM_SECTIONS = [
  'explorer',
  'tasks',
  'launches',
  'studio',
  'uploads',
  'accounts',
  'members'
] as const;

/** The landing editor's place among the Studio's tools: `/team/<id>/studio/landing` (097). */
export const LANDING_TOOL = 'landing';
/** Its address before it moved into the Studio: a segment of a space, and `?to=`. */
const OLD_LANDING_SECTION = 'landing-editor';

/** The settings dialog's tabs, named in the address as they are in the dialog. */
export const TEAM_SETTINGS_TABS = [
  'general',
  'tags',
  'restitch',
  'product-catalog',
  'inserts'
] as const;
export type TeamSettingsTab = (typeof TEAM_SETTINGS_TABS)[number];
export type TeamSection = (typeof TEAM_SECTIONS)[number];

/** The explorer is canonical and carries no path suffix: `/team/<id>` *is* it. */
export const DEFAULT_SECTION: TeamSection = 'explorer';

/** A person's id as the address carries it; anything else is not a person and is dropped. */
const UUID_PARAM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ExplorerView = 'grid' | 'list';

/**
 * The query half of a team address. Every field is restorable on refresh, so
 * this is the whole of the view state the URL is responsible for.
 */
export interface TeamRouteQuery {
  /** Catalog search text; '' when absent. */
  q: string;
  filters: CatalogSearchFilters;
  /** Opens the task editor over the Tasks section. */
  taskId: string | null;
  launchId?: string | null;
  launchMaterialId?: string | null;
  /** The chosen creative's file name, so a launch from Explorer is named like one from the picker. */
  launchMaterialName?: string | null;
  /** Explorer's selection, kept in this tab for the launch it opens (launches/launchSeed.ts). */
  launchSeed?: string | null;
  /** The «Швидкий запуск» window is open over the launches (096): in the address, so «Назад»
   * closes it instead of leaving the space, and ⌘K can open it. */
  quick?: boolean;
  /** Tasks only: a person whose tasks the board is asked to show once (from Members), then it leaves the address. */
  assignee?: string;
  launchTab?: 'result' | 'settings' | null;
  revisionId?: string | null;
  /**
   * The studio's open tool, the path segment after `studio` (`/team/<id>/studio/inserts`);
   * absent or null is the studio's home, the list of its projects. Which ids exist is the
   * studio's business (studio/tools.ts): an unknown one opens the home.
   */
  studioTool?: string | null;
  /** The open project, the segment after the tool (`/team/<id>/studio/inserts/<project>`). */
  studioProject?: string | null;
  /** The home's shelf (`?shelf=ready`): the finished videos. Absent is the montages. */
  studioShelf?: 'ready' | null;
  /** A video waiting for the open tool, kept in this tab (studio/seed.ts); the Studio reads it once. */
  studioSeed?: string | null;
  /** Tasks tagged with one agent (017) — how the Accounts tab links into the list. */
  agentId: string | null;
  /** Tasks tagged with any agent of one account (017). */
  accountId: string | null;
  /** Explorer position: the open folder's provider id, null for the root. */
  folderId: string | null;
  /** Explorer kind filters; empty for all. */
  kinds: TeamMaterialRowKind[];
  /** Tiles or rows; null leaves it to the remembered choice. */
  view: ExplorerView | null;
  /**
   * Whether a search looks in the open folder or the whole space. `folder` is
   * also "no search open" when `q` is empty; `subtree` is the search opened on
   * the open folder and its subfolders, kept open with an empty field
   * (search rework, 2026-10).
   */
  scope: 'folder' | 'space' | 'subtree';
  /** The explorer shows the trash instead of a folder. */
  trash: boolean;
  /** The space settings dialog is open over the explorer. */
  settings: boolean;
  /**
   * Which room of that dialog. Carried in the address so an empty state
   * elsewhere ("this space has no tags yet") can hand someone straight to the
   * panel that fixes it, rather than to the dialog's front page.
   */
  settingsTab: TeamSettingsTab | null;
  /** The catalog updater's dialog is open over the explorer (023). */
  updater: boolean;
  /** The space's history panel is open (024). */
  history: boolean;
  /**
   * The ⌘K palette is open (024).
   *
   * In the address like the settings and the updater, so a link can open it —
   * and, more to the point, so Back closes it rather than leaving the
   * workspace behind a surface the history does not know about.
   */
  palette: boolean;
  /** The selected material, so a shared link opens on it. */
  itemId: string | null;
  /**
   * The selected material is open in its preview, not merely selected (024,
   * FR-050). A reload used to close the preview and drop you back on the list;
   * a link to "look at this" opened on a row you then had to find and open.
   * Meaningless without `itemId`, so it is written only beside it.
   */
  open: boolean;
  /**
   * The whole-space batch processing dialog is open (024, FR-050). A batch over
   * picked files stays component state: the pick itself is not in the address,
   * so an address for its dialog would restore a window about nothing.
   */
  process: boolean;
  /** The storage detail behind the Drive chip is open (024, FR-050). */
  storage: boolean;
  /**
   * The task Files was opened from, by "Show in folder" (024, FR-080). While
   * it is here Files offers the way back to that task; any other move in Files
   * drops it, because by then Files is where you are working.
   */
  back: string | null;
  /**
   * The atlas is open over the space (094): `'1'` on its first page, or the id of the place
   * whose article it shows. A surface like ⌘K: opening it is an entry, moving between
   * articles inside it replaces the address, closing it steps back.
   */
  knowledge?: string | null;
  /** «Папка на цьому комп’ютері» is open: the space as a folder of this Mac. */
  spaceFolder?: boolean;
}

export type TeamRoute =
  | {
      kind: 'resolver';
      driveReturn: string | null;
      /**
       * "Show me every space", asked for out loud. Without it `/team` is a
       * question the resolver answers by *entering* somewhere — one ready
       * space, or the remembered one — which is right for arriving at `/team`
       * and wrong for having just pressed "All spaces".
       */
      showAll: boolean;
      /**
       * "Make a new space", asked for out loud (024, FR-048). The wizard used
       * to live only behind the lobby, so from inside a space it was two hops
       * away — and a hop through a list of spaces you were not looking for.
       * Present only when asked, so every other resolver route reads as before.
       */
      create?: true;
      /**
       * `?to=landing-editor` (097, the editor's old address): the editor is opened in whichever
       * space is entered. The resolver still picks the space as it always does.
       */
      landing?: true;
    }
  | { kind: 'space'; spaceId: string; section: TeamSection; query: TeamRouteQuery };

/**
 * URL parameter names, kept short and readable because these end up in links
 * people paste to each other. `language`/`originalType` are the only two that
 * differ from their filter key.
 */
const FILTER_PARAM: Record<CatalogFilterKey, string> = {
  geo: 'geo',
  language: 'lang',
  offer: 'offer',
  category: 'category',
  originalType: 'type',
  kind: 'kind',
  unfilled: 'unfilled',
  marker: 'marker',
  label: 'tag'
};

/** Explorer kind chips use `k`; the catalog's older `kind` filter keeps `kind`. */
const KINDS_PARAM = 'k';

/**
 * Filters are repeated params (`?geo=US&geo=DE`) rather than a comma-joined
 * list because `offer` is free text and may legitimately contain a comma.
 */
function readFilters(params: URLSearchParams): CatalogSearchFilters {
  const raw: Record<string, string[]> = {};
  for (const key of CATALOG_FILTER_KEYS) {
    // The colour filter is gone (081): an old link must not narrow with nothing to show for it.
    if (key === 'marker') continue;
    const values = params.getAll(FILTER_PARAM[key]).filter(value => value.length > 0);
    if (values.length > 0) raw[key] = values;
  }
  // The shared normalizer is the single validator for filter values, so a
  // hand-edited URL cannot smuggle a value the search request would reject.
  // Anything it refuses degrades to "no filters" rather than to an error page.
  const normalized = normalizeCatalogSearchRequest({ filters: raw });
  return normalized?.filters ?? emptyFilters();
}

function emptyFilters(): CatalogSearchFilters {
  return {
    geo: [],
    language: [],
    offer: [],
    category: [],
    originalType: [],
    kind: [],
    unfilled: []
  };
}

export function emptyTeamRouteQuery(): TeamRouteQuery {
  return {
    q: '',
    filters: emptyFilters(),
    taskId: null,
    agentId: null,
    accountId: null,
    folderId: null,
    kinds: [],
    view: null,
    scope: 'folder',
    trash: false,
    settings: false,
    settingsTab: null,
    updater: false,
    history: false,
    palette: false,
    itemId: null,
    open: false,
    process: false,
    storage: false,
    back: null
  };
}

function isSection(value: string): value is TeamSection {
  return (TEAM_SECTIONS as readonly string[]).includes(value);
}

function isRowKind(value: string): value is TeamMaterialRowKind {
  return (TEAM_MATERIAL_ROW_KINDS as readonly string[]).includes(value);
}

function trimmedParam(params: URLSearchParams, name: string): string | null {
  const value = params.get(name)?.trim();
  return value ? value : null;
}

function readKinds(params: URLSearchParams): TeamMaterialRowKind[] {
  const seen = new Set<TeamMaterialRowKind>();
  for (const raw of params.getAll(KINDS_PARAM)) {
    for (const piece of raw.split(',')) {
      const kind = piece.trim();
      if (isRowKind(kind)) seen.add(kind);
    }
  }
  return [...seen];
}

/**
 * The old sections, kept as aliases (011). A link to `/landings` opens the
 * explorer filtered to landings; `/settings` opens the explorer with the
 * settings dialog; `/trash` the explorer's trash view; `/files` the explorer.
 */
function aliasSection(
  raw: string,
  query: TeamRouteQuery
): { section: TeamSection; query: TeamRouteQuery } {
  switch (raw) {
    case 'files':
      return { section: 'explorer', query };
    // Space-wide, not folder-scoped: these links used to open a gallery of
    // everything of that kind, so scoping them to whichever folder happens to
    // be current would make an old bookmark land on an empty screen.
    case 'landings':
      return {
        section: 'explorer',
        query: { ...query, kinds: ['landing'], scope: 'space', view: query.view ?? 'grid' }
      };
    case 'creatives':
      return {
        section: 'explorer',
        query: {
          ...query,
          kinds: ['image', 'video'],
          scope: 'space',
          view: query.view ?? 'grid'
        }
      };
    case 'settings':
      return { section: 'explorer', query: { ...query, settings: true } };
    case 'trash':
      return { section: 'explorer', query: { ...query, trash: true } };
    default:
      return { section: isSection(raw) ? raw : DEFAULT_SECTION, query };
  }
}

/**
 * Parse any in-app route into a team address.
 *
 * Total by construction: it never throws and never rejects. A path outside
 * `/team` returns `null`; anything inside it resolves to a route, because a
 * pasted link with a typo should land somewhere explainable rather than on an
 * error. An unrecognized section degrades to the explorer, and an unrecognized
 * space id is carried through verbatim so the resolver's own access check
 * renders the one neutral no-access screen (it must not distinguish "absent"
 * from "denied").
 */
export function parseTeamRoute(route: string): TeamRoute | null {
  const [pathAndQuery = ''] = route.split('#');
  const [pathname = '', search = ''] = splitOnce(pathAndQuery, '?');
  const segments = pathname.split('/').filter(segment => segment.length > 0);
  if (segments[0] !== 'team') return null;

  const params = new URLSearchParams(search);
  if (segments.length === 1) {
    return {
      ...(params.get('to') === OLD_LANDING_SECTION && import.meta.env.VITE_LANDING_EDITOR === 'on'
        ? { landing: true as const }
        : {}),
      kind: 'resolver',
      driveReturn: trimmedParam(params, 'drive'),
      showAll: params.get('all') === '1',
      ...(params.get('new') === '1' ? { create: true as const } : {})
    };
  }

  const spaceId = decodeURIComponent(segments[1] ?? '');
  const segment = decodeURIComponent(segments[2] ?? '');
  // A build without the editor has no such address: it shows the files, as any unknown one does.
  const oldLanding =
    segment === OLD_LANDING_SECTION && import.meta.env.VITE_LANDING_EDITOR === 'on';
  const rawSection = oldLanding ? 'studio' : segment;
  const rawTool =
    rawSection === 'studio'
      ? oldLanding
        ? LANDING_TOOL
        : decodeURIComponent(segments[3] ?? '')
      : '';
  const rawProject = rawTool ? decodeURIComponent(segments[4] ?? '') : '';
  const rawView = params.get('view');
  const base: TeamRouteQuery = {
    q: params.get('q')?.trim() ?? '',
    filters: readFilters(params),
    taskId: trimmedParam(params, 'task'),
    ...(params.has('launchMaterial')
      ? { launchMaterialId: trimmedParam(params, 'launchMaterial') }
      : {}),
    ...(params.has('launchMaterialName')
      ? { launchMaterialName: trimmedParam(params, 'launchMaterialName') }
      : {}),
    ...(params.has('launchSeed') ? { launchSeed: trimmedParam(params, 'launchSeed') } : {}),
    ...(params.has('launch') ? { launchId: trimmedParam(params, 'launch') } : {}),
    ...(params.get('quick') === '1' ? { quick: true } : {}),
    ...(rawSection === 'tasks' && UUID_PARAM.test(params.get('assignee') ?? '')
      ? { assignee: (params.get('assignee') as string).toLowerCase() }
      : {}),
    ...(params.get('launchTab') === 'result'
      ? { launchTab: 'result' as const }
      : params.get('launchTab') === 'settings'
        ? { launchTab: 'settings' as const }
        : {}),
    ...(params.has('revision') ? { revisionId: trimmedParam(params, 'revision') } : {}),
    ...(rawTool ? { studioTool: rawTool } : {}),
    ...(rawProject ? { studioProject: rawProject } : {}),
    ...(rawSection === 'studio' && rawTool && !rawProject && params.has('seed')
      ? { studioSeed: trimmedParam(params, 'seed') }
      : {}),
    ...(rawSection === 'studio' && !rawTool && params.get('shelf') === 'ready'
      ? { studioShelf: 'ready' as const }
      : {}),
    agentId: trimmedParam(params, 'agent'),
    accountId: trimmedParam(params, 'account'),
    folderId: trimmedParam(params, 'folder'),
    kinds: readKinds(params),
    view: rawView === 'grid' || rawView === 'list' ? rawView : null,
    scope:
      params.get('scope') === 'space'
        ? 'space'
        : params.get('scope') === 'subtree'
          ? 'subtree'
          : 'folder',
    trash: params.get('trash') === '1',
    settings: params.get('settings') === '1',
    settingsTab: readSettingsTab(params),
    updater: params.get('updater') === '1',
    // The history was a settings tab; a link to that tab opens the history (024).
    history:
      params.get('history') === '1' ||
      (params.get('settings') === '1' && params.get('tab')?.trim() === 'history'),
    palette: params.get('palette') === '1',
    itemId: trimmedParam(params, 'item'),
    open: params.get('open') === '1' && Boolean(trimmedParam(params, 'item')),
    process: params.get('process') === '1',
    storage: params.get('storage') === '1',
    back: trimmedParam(params, 'back'),
    ...readKnowledge(params),
    ...(params.get('spaceFolder') === '1' ? { spaceFolder: true } : {})
  };
  const { section, query } = aliasSection(rawSection, base);
  /*
   * Members exist once (024, FR-047). The settings dialog used to have a
   * "People" tab that was the Members section again, so links to it are out
   * there — in task filters, in bookmarks. They land on the survivor rather
   * than on the settings' first tab, which would look like the link was wrong.
   */
  if (query.settings && params.get('tab')?.trim() === 'members') {
    return {
      kind: 'space',
      spaceId,
      section: 'members',
      query: { ...query, settings: false, settingsTab: null }
    };
  }
  if (query.history && query.settings && params.get('tab')?.trim() === 'history') {
    return {
      kind: 'space',
      spaceId,
      section,
      query: { ...query, settings: false, settingsTab: null }
    };
  }
  return { kind: 'space', spaceId, section, query };
}

/** `?knowledge=1` or `?knowledge=<place id>` (094); anything else opens nothing. */
function readKnowledge(params: URLSearchParams): Pick<TeamRouteQuery, 'knowledge'> {
  const raw = params.get('knowledge')?.trim();
  if (!raw) return {};
  // The shape of a place id, not the list: the list of places (and its texts) stays in the
  // guide's lazy code, which checks the id itself (atlas-state.ts).
  if (raw === '1' || /^[a-z][a-z0-9-]{1,47}$/u.test(raw)) return { knowledge: raw };
  return {};
}

function readSettingsTab(params: URLSearchParams): TeamSettingsTab | null {
  const raw = params.get('tab')?.trim();
  return TEAM_SETTINGS_TABS.includes(raw as TeamSettingsTab) ? (raw as TeamSettingsTab) : null;
}

function splitOnce(value: string, separator: string): [string, string] {
  const index = value.indexOf(separator);
  if (index === -1) return [value, ''];
  return [value.slice(0, index), value.slice(index + 1)];
}

export interface TeamRouteInput {
  spaceId: string;
  section?: TeamSection;
  query?: Partial<TeamRouteQuery>;
}

/**
 * Build the canonical address for a space view.
 *
 * Query state is dropped where the section cannot act on it — a Tasks link does
 * not carry a catalog filter, an explorer link does not carry an open task — so
 * the same view always has one address and Back never walks through
 * near-duplicates.
 */
export function buildTeamRoute(input: TeamRouteInput): string {
  const section = input.section ?? DEFAULT_SECTION;
  const query = input.query ?? {};
  const tool =
    section === 'studio' && query.studioTool
      ? `/${encodeURIComponent(query.studioTool)}${
          query.studioProject ? `/${encodeURIComponent(query.studioProject)}` : ''
        }`
      : '';
  const path =
    section === DEFAULT_SECTION
      ? `/team/${input.spaceId}`
      : `/team/${input.spaceId}/${section}${tool}`;
  const params = new URLSearchParams();

  if (section === 'explorer') {
    const q = query.q?.trim();
    if (q) params.set('q', q);
    const filters = query.filters;
    if (filters) {
      for (const key of CATALOG_FILTER_KEYS) {
        for (const value of filters[key] ?? []) params.append(FILTER_PARAM[key], value);
      }
    }
    if (query.folderId) params.set('folder', query.folderId);
    if (query.kinds && query.kinds.length > 0) params.set(KINDS_PARAM, query.kinds.join(','));
    if (query.view) params.set('view', query.view);
    if (query.scope === 'space' || query.scope === 'subtree') params.set('scope', query.scope);
    if (query.itemId) params.set('item', query.itemId);
    if (query.itemId && query.open) params.set('open', '1');
    if (query.back) params.set('back', query.back);
  }
  /*
   * Four surfaces that belong to the space, not to a section (024, FR-045).
   *
   * The settings, the updater, the trash and the palette were written only on
   * an explorer address, so opening any of them from Tasks or Accounts threw
   * you into Files — and closing one left you there. They are the space's, so
   * they survive whatever section you were reading when you opened them, and
   * closing one puts you back where you were.
   */
  if (section === 'studio' && query.studioTool && !query.studioProject && query.studioSeed)
    params.set('seed', query.studioSeed);
  if (section === 'studio' && !query.studioTool && query.studioShelf === 'ready')
    params.set('shelf', 'ready');
  if (query.trash) params.set('trash', '1');
  if (query.settings) params.set('settings', '1');
  if (query.settings && query.settingsTab) params.set('tab', query.settingsTab);
  if (query.updater) params.set('updater', '1');
  if (query.history) params.set('history', '1');
  if (query.palette) params.set('palette', '1');
  if (query.process) params.set('process', '1');
  if (query.storage) params.set('storage', '1');
  if (query.spaceFolder) params.set('spaceFolder', '1');
  if (query.knowledge) params.set('knowledge', query.knowledge);
  if (section === 'launches') {
    if (query.launchId) params.set('launch', query.launchId);
    if (query.launchId === 'new' && query.launchMaterialId) {
      params.set('launchMaterial', query.launchMaterialId);
      if (query.launchMaterialName) params.set('launchMaterialName', query.launchMaterialName);
    }
    // A new full launch, or the quick form (no launch open), takes the selection it came with.
    if (query.launchSeed && (!query.launchId || query.launchId === 'new'))
      params.set('launchSeed', query.launchSeed);
    // One window at a time: a launch open over the list is the window.
    if (query.quick && !query.launchId) params.set('quick', '1');
    if (query.launchTab) params.set('launchTab', query.launchTab);
    if (query.revisionId) params.set('revision', query.revisionId);
  }
  // The agent a task's chip points at (070, T048): the accounts open on its row.
  if (section === 'accounts' && query.agentId) params.set('agent', query.agentId);
  if (section === 'tasks') {
    if (query.taskId) params.set('task', query.taskId);
    if (query.assignee && UUID_PARAM.test(query.assignee)) params.set('assignee', query.assignee);
    // One scope at a time: an agent is narrower than its account, so it wins.
    if (query.agentId) params.set('agent', query.agentId);
    else if (query.accountId) params.set('account', query.accountId);
  }

  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

/**
 * The address of one catalog in the catalog manager (091): the manager opens, the list shows
 * every catalog and the row of this one is scrolled to and focused. A catalog nobody knows leaves
 * the manager simply open. The manager takes `catalog` out of the address once it has shown it.
 */
export function catalogManagerRoute(spaceId: string, catalogId: string): string {
  const base = buildTeamRoute({ spaceId, query: { updater: true } });
  return `${base}${base.includes('?') ? '&' : '?'}catalog=${encodeURIComponent(catalogId)}`;
}

/**
 * The resolver address (`/team`), where entry decisions are made.
 *
 * `showAll` puts the intent in the address rather than in component state,
 * which is the same rule the rest of team mode follows: the URL is the truth
 * about what is open. It also means refreshing the lobby keeps you in the
 * lobby instead of dropping you back into a space.
 */
export function teamResolverRoute(options: { showAll?: boolean; create?: boolean } = {}): string {
  if (options.create) return '/team?new=1';
  return options.showAll ? '/team?all=1' : '/team';
}
