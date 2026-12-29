import { studioAvailable } from '../../studio/availability';
import { spaceOnR2 } from '../storage/spaceSignals';
import { closableLinksOf } from './openLinks';
import { browserDownloadVerdict, type DownloadMetadata } from './download-material';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowDownToLine,
  Clapperboard,
  ClipboardPaste,
  ClipboardType,
  Copy,
  Eye,
  FileDown,
  FilePenLine,
  FileText,
  Film,
  FolderInput,
  FolderOpen,
  GitBranch,
  Info,
  Layers,
  Link2,
  Link2Off,
  ListChecks,
  PencilLine,
  RefreshCw,
  Replace,
  Rocket,
  Scissors,
  Share2,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  SquarePlus,
  StickyNote,
  Tags,
  Trash2,
  Undo2,
  Unlink,
  Upload
} from 'lucide-react';
import { isMetadataBearingFileName, shareLinkRefusal } from '@video-compressor/shared';
import type { MaterialKind, TeamPermissionFlag, TeamPermissions } from '@video-compressor/shared';
import { publicFileLinks } from '../../lib/feature-flags';
import type { Availability as LinkAvailability } from '../../AgentContext';
import type { TranslationKey } from '../../i18n';

/**
 * What can be done to a material — said once, for every surface that shows one.
 *
 * Before this, each surface carried its own answer. A video in a folder offered
 * eleven things; the same video in a search result offered five and a different
 * five; the same video attached to a task offered six unlabelled icons and could
 * not be catalogued, transcribed, compressed, renamed, moved or tagged at all.
 * The owner's own example is the shape of it: making a catalog out of a video
 * attached to a task meant closing the task, finding the file in the explorer,
 * doing it there, and coming back — losing the task's unsaved edits on the way.
 *
 * None of that was a decision. It is what happens when the answer to "what can I
 * do with this?" is written once per screen.
 *
 * ## The three states, and why there are three
 *
 * `applies` asks whether the object can *ever* take this action. A folder can
 * never have a product catalog, so the item is **absent** — not greyed out.
 * `available` asks whether it can take it *now*. A video whose Drive is
 * disconnected can be catalogued tomorrow, so the item is **present with one
 * line saying why not today**.
 *
 * The product had only two states, and used the wrong one for both: a dimmed
 * control that explains nothing, wherever either was meant.
 */

/** Every action, named once. The union is closed so a surface cannot invent one. */
export const MATERIAL_ACTION_IDS = [
  // open
  'open',
  'detail',
  'showInFolder',
  'provenance',
  'studioInserts',
  'reinsert',
  'teamInserts',
  // get
  'copyLink',
  'share',
  'closeLink',
  'download',
  'downloadWithMetadata',
  'downloadRestitched',
  'copyText',
  // make
  'launchQuick',
  'launchFull',
  'transcribe',
  'process',
  'processInside',
  'regeneratePreview',
  'editText',
  'createTask',
  'addToTask',
  // organise
  'rename',
  'move',
  'tags',
  'editMetadata',
  'note',
  'uploadInto',
  'copyToClipboard',
  'cutToClipboard',
  'pasteInto',
  // remove
  'detach',
  'trash',
  'restore'
] as const;
export type MaterialActionId = (typeof MATERIAL_ACTION_IDS)[number];

/**
 * The six blocks, in the order they are always drawn (090, FR-002).
 *
 * The menu carries no headings: a block is told from the next by one line, and by what is
 * in it. The order is the order of a person's day with a file — look at it, make something
 * of it, take it away, file it, move it around, throw it out.
 *
 * The rule that keeps a block readable is about the menu, not the registry: for one material
 * in one host, a block shows **no more than seven rows**. `tests/material-action-registry`
 * checks it across the kinds of material, the hosts and both storages.
 */
export const MATERIAL_ACTION_GROUPS = [
  'open',
  'make',
  'get',
  'organise',
  'place',
  'remove'
] as const;
export type MaterialActionGroup = (typeof MATERIAL_ACTION_GROUPS)[number];

/** Where the offer is being made. Not a licence to offer a different list. */
export type ActionHost =
  | 'explorer-row'
  | 'explorer-tile'
  | 'explorer-detail'
  /** The file viewer's header: the explorer's own list, minus «Open» — the file is open (090). */
  | 'preview'
  | 'search-result'
  | 'task-attachment'
  | 'updater-row'
  | 'selection';

/**
 * The little that identifies a material anywhere.
 *
 * Deliberately narrower than any of the four row shapes that satisfy it, so no
 * surface has to widen its query to offer an action. This is the same
 * discipline `RowMaterial` already follows, and the reason file actions escaped
 * the search results once before.
 */
export interface MaterialRef {
  id: string;
  teamId: string;
  name: string;
  kind: MaterialKind;
  category?: string | null;
  parentFolderId?: string | null;
  /**
   * Carried because the file operations need it, not because anything is drawn
   * from it: the download picks the browser or the agent by size, and the
   * analytics bucket is computed from it. A surface that leaves it out makes a
   * large file try the browser path first and reports its size as unknown.
   */
  sizeBytes?: number | null;
  fileExtension?: string | null;
  trashed?: boolean;
  availability?: 'ready' | 'pending' | 'trashed' | 'missing' | 'unavailable';
  transcriptReady?: boolean;
  /** This file came from another, or others came from it, or it is a version. */
  hasLineage?: boolean;
  /** A draft attachment exists only in the open task until it is saved. */
  draft?: boolean;
  /**
   * Links of this file, or of what the folder holds, that this member may close. Left out by
   * every surface: the registry reads what the server said. Present so a test can say it.
   */
  closableLinks?: number;
  companions?: MaterialCompanions;
}

/** What lives beside a material, shown on it wherever it appears. */
export interface MaterialCompanions {
  /** The newest catalog's link and count, and how many variations there are (024, US15). */
  productCatalog?: { link: string | null; productCount: number | null; count?: number } | null;
  transcript?: { ready: boolean } | null;
  restitchedPreparedFor?: string | null;
}

export interface ActionContext {
  host: ActionHost;
  permissions: TeamPermissions | null;
  isOwner: boolean;
  currentFolderId?: string | null;
  /** Whether the local app is there for the work, and if not, why (032 FR-013). */
  agentAvailability: LinkAvailability;
  /**
   * Where the space keeps its files. Left out by every surface: the registry reads it from
   * the space itself. Present so a test can say which it is asking about.
   */
  storageBackend?: 'drive' | 'r2';
  storageConnected: boolean;
  restitchConfigured: boolean;
  catalogSettingsReady: boolean;
  /** 1 unless the host is the selection bar. */
  selectionSize?: number;
  /**
   * The surface copies a catalog's own address instead of a link to the file (091). That address
   * is the public feed, or the sheet its owner shares, so it asks for no «Скачувати».
   */
  copiesCatalogAddress?: boolean;
  /** The folder is given to the Studio as inserts, and the reader keeps them (100). */
  insertsFolder?: boolean;
}

/**
 * Why an action that applies cannot run right now.
 *
 * Machine codes, mapped to sentences by the one mapper in `team/errors.ts`.
 * Nothing here is a sentence, for the same reason nothing on the wire is.
 */
export const UNAVAILABLE_REASONS = [
  'NO_PERMISSION',
  'AGENT_REQUIRED',
  'AGENT_UPDATE_REQUIRED',
  /** The browser's path does not take a file this large; Soty's does (077). */
  'AGENT_REQUIRED_FOR_SIZE',
  /** The browser cannot make the clean copy of this file; Soty can (077). */
  'AGENT_REQUIRED_TO_CLEAN',
  'STORAGE_DISCONNECTED',
  'CATALOG_SETTINGS_MISSING',
  'RESTITCH_UNCONFIGURED',
  /** The file's public address gives it without metadata, and this file cannot be cleaned there. */
  'NO_LINK_FOR_FORMAT',
  'NO_LINK_FOR_SIZE',
  'NOT_READY',
  'TRASHED',
  'MISSING'
] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

export type Availability = { ok: true } | { ok: false; reason: UnavailableReason };

/**
 * The reasons that are a lock rather than a refusal (077).
 *
 * Every other reason is something this screen cannot change — no permission, a file in the
 * bin. These four are the same thing said four ways: Soty on a computer does this, and it
 * is not here (or is too old). A surface draws them as a lock, keeps the control pressable,
 * and the press opens the one explanation with the way to get Soty.
 */
const AGENT_LOCKS: ReadonlySet<UnavailableReason> = new Set<UnavailableReason>([
  'AGENT_REQUIRED',
  'AGENT_UPDATE_REQUIRED',
  'AGENT_REQUIRED_FOR_SIZE',
  'AGENT_REQUIRED_TO_CLEAN'
]);

export function isAgentLock(availability: Availability): boolean {
  return !availability.ok && AGENT_LOCKS.has(availability.reason);
}

const OK: Availability = { ok: true };
const no = (reason: UnavailableReason): Availability => ({ ok: false, reason });

export type MaterialActionFold = 'download' | 'task' | 'studio';

export interface MaterialAction {
  id: MaterialActionId;
  group: MaterialActionGroup;
  /** Position within the group. Stable, so the list reads the same everywhere. */
  order: number;
  labelKey: TranslationKey;
  /** What a folder's row says, where the act is about what lies in it. */
  folderLabelKey?: TranslationKey;
  icon: LucideIcon;
  destructive?: boolean;
  /**
   * How eagerly this wants to be visible without opening a menu. The three
   * highest that apply and are available go inline; the rest stay behind one
   * overflow. `null` means menu only.
   */
  inlinePriority: number | null;
  /**
   * In a menu, actions that fold into the same place share one row with a submenu (090,
   * FR-003): «Скачати ▸» holds the three downloads, «До завдання ▸» the two ways to a task.
   * Inline buttons and the details card still take the action by its own name.
   */
  fold?: { into: MaterialActionFold };
  /** The name inside the submenu, where the parent row already says the rest. */
  shortLabelKey?: TranslationKey;
  applies: (material: MaterialRef, context: ActionContext) => boolean;
  available: (material: MaterialRef, context: ActionContext) => Availability;
}

// ── the predicates the table is written in ──────────────────────────────────

const isFolder = (m: MaterialRef) => m.kind === 'folder';
const isFile = (m: MaterialRef) => m.kind !== 'folder';
const isVideo = (m: MaterialRef) => m.category === 'video';
const isLanding = (m: MaterialRef) => m.category === 'landing';
/** What a launch can carry as a creative. */
const isCreative = (m: MaterialRef) => m.category === 'video' || m.category === 'image';
/** A picture or a video: what "Download" cleans and "Download with metadata" does not (073). */
const carriesMetadata = (m: MaterialRef) =>
  isFile(m) &&
  (m.category === 'video' || m.category === 'image' || isMetadataBearingFileName(m.name));
const isText = (m: MaterialRef) => m.category === 'transcript' || m.category === 'text';
/** The explorer's own surfaces: the folder it is showing is already on screen. */
const inExplorer = (c: ActionContext) =>
  c.host === 'explorer-row' ||
  c.host === 'explorer-tile' ||
  c.host === 'explorer-detail' ||
  c.host === 'preview';

function may(context: ActionContext, flag: TeamPermissionFlag): Availability {
  return context.permissions?.[flag] ? OK : no('NO_PERMISSION');
}

/** The first failing condition wins, so the reason shown is the nearest one. */
function all(...checks: Availability[]): Availability {
  for (const check of checks) if (!check.ok) return check;
  return OK;
}

function ready(material: MaterialRef): Availability {
  if (material.trashed || material.availability === 'trashed') return no('TRASHED');
  if (material.availability === 'missing') return no('MISSING');
  if (material.availability === 'pending' || material.draft) return no('NOT_READY');
  return OK;
}

/** The nearest true reason (032 FR-013): an agent that is too old is not "not running". */
const needsAgent = (context: ActionContext): Availability =>
  context.agentAvailability === 'ready'
    ? OK
    : context.agentAvailability === 'too_old'
      ? no('AGENT_UPDATE_REQUIRED')
      : no('AGENT_REQUIRED');

/**
 * A download the browser can finish on its own is nobody's business but the browser's;
 * one it cannot is Soty's, and is locked while Soty is away (077). A folder is always
 * Soty's: the browser's path saves files one at a time.
 */
const browserOrAgent = (
  material: MaterialRef,
  context: ActionContext,
  metadata: DownloadMetadata
): Availability => {
  if (context.agentAvailability === 'ready') return OK;
  if (material.kind === 'folder') return needsAgent(context);
  const verdict = browserDownloadVerdict({
    backend: context.storageBackend ?? (spaceOnR2(material.teamId) ? 'r2' : 'drive'),
    sizeBytes: material.sizeBytes,
    fileName: material.name,
    metadata
  });
  if (verdict.ok) return OK;
  if (context.agentAvailability === 'too_old') return no('AGENT_UPDATE_REQUIRED');
  return no(verdict.why === 'size' ? 'AGENT_REQUIRED_FOR_SIZE' : 'AGENT_REQUIRED_TO_CLEAN');
};

/**
 * A link to a file is Drive's own sharing, and a space on Soty storage has none yet: «Скопіювати
 * посилання» and «Поділитися» sat in the menu of every file there and both ended in «ця дія поки
 * недоступна» (click test, 2026-12-05). An action that cannot work anywhere in the space is not
 * offered in it.
 */
const spaceHasFileLinks = (material: MaterialRef, context: ActionContext): boolean =>
  (context.storageBackend ?? (spaceOnR2(material.teamId) ? 'r2' : 'drive')) !== 'r2';

/** Whether the material's space keeps its files on Soty's storage (the rules that differ from Drive). */
const onR2 = (material: MaterialRef, context: ActionContext): boolean =>
  (context.storageBackend ?? (spaceOnR2(material.teamId) ? 'r2' : 'drive')) === 'r2';

/**
 * Whether the link hands over the contents to anyone holding it, and so asks for «Скачувати». The
 * address of a folder on Soty's storage opens for members only, and so does a file's in a build
 * without public links.
 */
const linkIsTheFile = (material: MaterialRef, context: ActionContext): boolean =>
  !onR2(material, context) || (isFile(material) && publicFileLinks());

/** Whether the files host can give this file by a public address (`space-share-clean.ts`). */
const linkCanServe = (material: MaterialRef, context: ActionContext): Availability => {
  if (!isFile(material) || !onR2(material, context)) return OK;
  const refusal = shareLinkRefusal(material.name, material.sizeBytes);
  if (refusal === null) return OK;
  return no(refusal === 'size' ? 'NO_LINK_FOR_SIZE' : 'NO_LINK_FOR_FORMAT');
};

/**
 * The registry.
 *
 * Order within a group is the order on screen, everywhere. A surface renders
 * this; it does not get to re-sort it, because two screens that order the same
 * six things differently is the thing this replaces.
 *
 * One icon names one action: no two actions that can stand in one menu share a glyph
 * (`tests/material-action-registry.test.ts` walks the menus to prove it).
 */
export const MATERIAL_ACTIONS: readonly MaterialAction[] = [
  // ── Open: look at it, start something with it ─────────────────────────────
  {
    id: 'open',
    group: 'open',
    order: 1,
    labelKey: 'materialActionOpen',
    icon: Eye,
    inlinePriority: 100,
    applies: (_material, context) => context.host !== 'preview',
    available: material => ready(material)
  },
  {
    id: 'uploadInto',
    group: 'open',
    order: 2,
    labelKey: 'materialActionUploadInto',
    icon: Upload,
    inlinePriority: null,
    applies: isFolder,
    available: (material, context) => all(ready(material), may(context, 'upload'))
  },
  {
    id: 'detail',
    group: 'open',
    order: 3,
    labelKey: 'materialActionDetails',
    icon: Info,
    inlinePriority: null,
    // Everywhere but the card itself (070, T025): the updater's row and a task's
    // attachment open the same card the explorer's pane is, over themselves.
    applies: (_material, context) =>
      context.host !== 'explorer-detail' && context.host !== 'preview',
    available: () => OK
  },
  {
    id: 'showInFolder',
    group: 'open',
    order: 4,
    labelKey: 'materialActionShowInFolder',
    icon: FolderOpen,
    // Above the download: on a task or in a search result, "where does this
    // live" is asked far more often than "give me the bytes", and it is the
    // action the owner asked for by name.
    inlinePriority: 68,
    // Pointless where you already are; everywhere else it is the way back to
    // the file's home — and it no longer closes the surface asking for it.
    applies: (material, context) => !inExplorer(context) && !material.draft,
    available: material => ready(material)
  },
  {
    id: 'launchQuick',
    group: 'open',
    order: 5,
    labelKey: 'materialActionLaunchQuick',
    icon: Rocket,
    // Where «Каталог товарів» stood on the tile (owner, 2026-12-05: «в провіднику прибери
    // каталог, зроби швидкий запуск чи детальний»): a catalog is made by a launch, named by the
    // space's template, never by a window of its own.
    inlinePriority: 80,
    applies: (material, context) => isCreative(material) && context.host !== 'selection',
    available: (material, context) => all(ready(material), may(context, 'upload'))
  },
  {
    id: 'launchFull',
    group: 'open',
    order: 6,
    labelKey: 'materialActionLaunchFull',
    icon: SlidersHorizontal,
    inlinePriority: null,
    applies: (material, context) => isCreative(material) && context.host !== 'selection',
    available: (material, context) => all(ready(material), may(context, 'edit'))
  },
  {
    // A video opened in the Studio's «Auto inserts» as the montage's main video, the one with
    // the voice (087). The same terms as «Replace inserts» below: where the Studio tab is, for
    // one video — the Studio has no tool for a picture yet, and for anything else its editor
    // says «this is gone».
    id: 'studioInserts',
    group: 'open',
    order: 6.5,
    labelKey: 'insertsPageTitle',
    icon: Film,
    inlinePriority: null,
    // The Studio's tools share one row in a menu (090): «Студія ▸» holds this and the re-stitch.
    fold: { into: 'studio' },
    applies: (material, context) =>
      isVideo(material) &&
      !material.draft &&
      (context.selectionSize ?? 1) <= 1 &&
      studioAvailable(
        context.storageBackend ?? (spaceOnR2(material.teamId) ? 'r2' : 'drive'),
        context.permissions
      ),
    available: (material, context) =>
      all(ready(material), may(context, 'process'), needsAgent(context))
  },
  {
    // A finished video opened in the Studio's «Replace inserts» as a project of its own (088).
    // Offered where the Studio tab is (Soty storage, the right to run tools), for one video.
    // It stands with the launches: it starts work with this video in another tool of the app.
    id: 'reinsert',
    group: 'open',
    order: 7,
    labelKey: 'materialActionReinsert',
    icon: Replace,
    inlinePriority: null,
    fold: { into: 'studio' },
    applies: (material, context) =>
      isVideo(material) &&
      !material.draft &&
      (context.selectionSize ?? 1) <= 1 &&
      studioAvailable(
        context.storageBackend ?? (spaceOnR2(material.teamId) ? 'r2' : 'drive'),
        context.permissions
      ),
    available: (material, context) =>
      all(ready(material), may(context, 'process'), needsAgent(context))
  },
  {
    // Where a file came from and what came from it. Lived only in the search
    // results, which is where the lineage happened to be loaded — not where a
    // person happens to want it.
    id: 'provenance',
    group: 'open',
    order: 8,
    labelKey: 'materialActionProvenance',
    icon: GitBranch,
    inlinePriority: null,
    applies: material => Boolean(material.hasLineage),
    available: material => ready(material)
  },
  {
    id: 'teamInserts',
    group: 'open',
    order: 9,
    labelKey: 'teamInsertsTitle',
    icon: Clapperboard,
    inlinePriority: null,
    applies: (material, context) => isFolder(material) && context.insertsFolder === true,
    available: material => ready(material)
  },

  // ── Make: something new out of it ─────────────────────────────────────────
  {
    id: 'transcribe',
    group: 'make',
    order: 1,
    labelKey: 'materialActionTranscribe',
    icon: FileText,
    inlinePriority: null,
    applies: isVideo,
    available: (material, context) =>
      all(ready(material), may(context, 'process'), needsAgent(context))
  },
  {
    id: 'process',
    group: 'make',
    order: 2,
    labelKey: 'materialActionProcess',
    icon: Sparkles,
    inlinePriority: null,
    applies: material => isVideo(material) || isLanding(material),
    available: (material, context) =>
      all(ready(material), may(context, 'process'), needsAgent(context))
  },
  {
    id: 'processInside',
    group: 'make',
    order: 3,
    labelKey: 'materialActionProcessInside',
    icon: Sparkles,
    inlinePriority: null,
    applies: isFolder,
    available: (material, context) =>
      all(ready(material), may(context, 'process'), needsAgent(context))
  },
  {
    id: 'regeneratePreview',
    group: 'make',
    order: 4,
    labelKey: 'materialActionRegeneratePreview',
    icon: RefreshCw,
    inlinePriority: null,
    applies: isLanding,
    // The picture of a landing is rendered by Soty and by nothing else (077): it was offered
    // as if anyone could, and failed after the press.
    available: (material, context) =>
      all(ready(material), may(context, 'edit'), needsAgent(context))
  },
  {
    id: 'editText',
    group: 'make',
    order: 5,
    labelKey: 'materialActionEditText',
    icon: FilePenLine,
    inlinePriority: null,
    applies: isText,
    available: (material, context) =>
      all(
        ready(material),
        may(context, 'edit'),
        material.transcriptReady === false ? no('NOT_READY') : OK
      )
  },

  // ── Get: take it away, or hand its address on ─────────────────────────────
  {
    id: 'download',
    group: 'get',
    order: 1,
    labelKey: 'materialActionDownload',
    shortLabelKey: 'materialActionDownload',
    fold: { into: 'download' },
    icon: ArrowDownToLine,
    inlinePriority: 65,
    applies: (material, context) =>
      isFile(material) || (material.kind === 'folder' && context.host === 'explorer-row'),
    available: (material, context) =>
      all(ready(material), may(context, 'download'), browserOrAgent(material, context, 'clean'))
  },
  {
    // 073: the original, tags and all — kept one level down, in the menu only, because the
    // everyday download is the clean one.
    id: 'downloadWithMetadata',
    group: 'get',
    order: 2,
    labelKey: 'materialActionDownloadWithMetadata',
    shortLabelKey: 'materialActionDownloadWithMetadataShort',
    fold: { into: 'download' },
    icon: FileDown,
    inlinePriority: null,
    applies: material => carriesMetadata(material) && !material.draft,
    available: (material, context) =>
      all(ready(material), may(context, 'download'), browserOrAgent(material, context, 'original'))
  },
  {
    id: 'downloadRestitched',
    group: 'get',
    order: 3,
    labelKey: 'materialActionDownloadRestitched',
    shortLabelKey: 'materialActionDownloadRestitchedShort',
    fold: { into: 'download' },
    icon: Layers,
    inlinePriority: null,
    applies: material => isVideo(material) && !material.draft,
    available: (material, context) =>
      all(
        ready(material),
        may(context, 'download'),
        needsAgent(context),
        context.restitchConfigured ? OK : no('RESTITCH_UNCONFIGURED')
      )
  },
  {
    id: 'copyLink',
    group: 'get',
    order: 4,
    labelKey: 'materialActionCopyLink',
    icon: Link2,
    inlinePriority: 70,
    // In an R2 space it copies Soty's own address of the file (owner, 2026-12-05: «мені потрібне
    // посилання»): it opens for the space's members, on the file in its preview.
    applies: material => !material.draft,
    available: (material, context) =>
      linkIsTheFile(material, context) && !context.copiesCatalogAddress
        ? all(ready(material), may(context, 'download'), linkCanServe(material, context))
        : ready(material)
  },
  {
    id: 'share',
    group: 'get',
    order: 5,
    labelKey: 'materialActionShare',
    icon: Share2,
    inlinePriority: null,
    applies: (material, context) => !material.draft && spaceHasFileLinks(material, context),
    available: (material, context) => all(ready(material), may(context, 'download'))
  },
  {
    // Only where there is something to close; the server says whose links this member may close.
    id: 'closeLink',
    group: 'get',
    order: 6,
    labelKey: 'materialActionCloseLink',
    folderLabelKey: 'materialActionCloseFolderLinks',
    icon: Link2Off,
    inlinePriority: null,
    applies: (material, context) =>
      !material.draft &&
      onR2(material, context) &&
      (material.closableLinks ?? closableLinksOf(material.teamId, material.id)) > 0,
    available: () => OK
  },
  {
    id: 'copyText',
    group: 'get',
    order: 7,
    labelKey: 'materialActionCopyText',
    icon: ClipboardType,
    inlinePriority: null,
    applies: material => Boolean(material.companions?.transcript),
    available: material =>
      material.companions?.transcript?.ready ? ready(material) : no('NOT_READY')
  },

  // ── Organise: what it is called, where it lives, what it is for ───────────
  {
    id: 'rename',
    group: 'organise',
    order: 1,
    labelKey: 'materialActionRename',
    icon: PencilLine,
    inlinePriority: null,
    // A folder is renamed in a space on Soty storage only: the server takes a rename of any
    // row there, and Drive's folders are not ours to change (090, FR-006).
    applies: (material, context) =>
      context.host !== 'selection' &&
      (isFile(material) || (isFolder(material) && onR2(material, context))),
    available: (material, context) => all(ready(material), may(context, 'edit'))
  },
  {
    id: 'move',
    group: 'organise',
    order: 2,
    labelKey: 'materialActionMove',
    icon: FolderInput,
    inlinePriority: null,
    applies: (material, context) =>
      isFile(material) || (isFolder(material) && onR2(material, context)),
    available: (material, context) => all(ready(material), may(context, 'edit'))
  },
  {
    /* Files and folders alike (081); a selection has its own «Теги» in the bar. */
    id: 'tags',
    group: 'organise',
    order: 3,
    labelKey: 'materialActionTags',
    icon: Tags,
    inlinePriority: null,
    applies: (_material, context) => context.host !== 'selection',
    available: (material, context) => all(ready(material), may(context, 'edit'))
  },
  {
    // A few words for the next person (024). Anyone who sees the file reads it; writing it is
    // the same licence as the rest of its details.
    id: 'note',
    group: 'organise',
    order: 4,
    labelKey: 'materialActionNote',
    icon: StickyNote,
    inlinePriority: null,
    applies: material => isFile(material) && !material.draft,
    available: material => ready(material)
  },
  {
    id: 'editMetadata',
    group: 'organise',
    order: 5,
    labelKey: 'materialActionEditMetadata',
    icon: SquarePen,
    inlinePriority: null,
    applies: material => isFile(material) && !material.draft,
    available: (material, context) => all(ready(material), may(context, 'manage_metadata'))
  },
  {
    // Filing the work around a file, rather than making something from it:
    // "Make" is for the artefacts — a catalog, a transcript, a smaller copy.
    id: 'createTask',
    group: 'organise',
    order: 6,
    labelKey: 'materialActionCreateTask',
    shortLabelKey: 'materialActionCreateTaskShort',
    fold: { into: 'task' },
    icon: SquarePlus,
    inlinePriority: null,
    applies: (material, context) => context.host !== 'task-attachment' && !material.draft,
    available: material => ready(material)
  },
  {
    // Onto work that already exists (024, US11). Beside "create a task", because
    // the question is the same — which task is this file for — with two answers.
    id: 'addToTask',
    group: 'organise',
    order: 7,
    labelKey: 'materialActionAddToTask',
    shortLabelKey: 'materialActionAddToTaskShort',
    fold: { into: 'task' },
    icon: ListChecks,
    inlinePriority: null,
    applies: (material, context) => context.host !== 'task-attachment' && !material.draft,
    available: (material, context) => all(ready(material), may(context, 'edit'))
  },

  // ── Place: the clipboard ──────────────────────────────────────────────────
  /*
   * Copy, cut and paste as things you can see (024, FR-055).
   *
   * They existed only as ⌘C / ⌘X / ⌘V, which meant they existed only for
   * whoever had read the code. A file manager puts them in the menu, and the
   * menu is where a person goes when they do not already know the answer.
   *
   * Explorer-only on purpose: pasting is into *the folder you are looking at*,
   * and a task or a search result is not a place.
   */
  {
    id: 'copyToClipboard',
    group: 'place',
    order: 1,
    labelKey: 'materialActionCopy',
    icon: Copy,
    inlinePriority: null,
    applies: (material, context) => inExplorer(context) && !material.draft,
    available: (material, context) => all(ready(material), may(context, 'upload'))
  },
  {
    id: 'cutToClipboard',
    group: 'place',
    order: 2,
    labelKey: 'materialActionCut',
    icon: Scissors,
    inlinePriority: null,
    applies: (material, context) => inExplorer(context) && !material.draft,
    available: (material, context) => all(ready(material), may(context, 'edit'))
  },
  {
    id: 'pasteInto',
    group: 'place',
    order: 3,
    labelKey: 'materialActionPasteInto',
    icon: ClipboardPaste,
    inlinePriority: null,
    // On a folder, because that is the place it lands in. The host supplies
    // the handler only when there is something on the clipboard, and the
    // registry drops an action nothing can perform.
    applies: (material, context) => isFolder(material) && inExplorer(context),
    available: (material, context) => all(ready(material), may(context, 'upload'))
  },

  // ── Remove ────────────────────────────────────────────────────────────────
  {
    id: 'detach',
    group: 'remove',
    order: 1,
    // Never "delete": this takes the file off the task and leaves it on the
    // Drive, and the two were one press apart with nothing to tell them apart.
    labelKey: 'materialActionDetach',
    icon: Unlink,
    destructive: true,
    inlinePriority: 50,
    applies: (_material, context) => context.host === 'task-attachment',
    available: () => OK
  },
  {
    id: 'trash',
    group: 'remove',
    order: 2,
    labelKey: 'materialActionTrash',
    icon: Trash2,
    destructive: true,
    inlinePriority: null,
    applies: (material, context) => !material.trashed && context.host !== 'task-attachment',
    available: (material, context) => all(ready(material), may(context, 'delete'))
  },
  {
    id: 'restore',
    group: 'remove',
    order: 3,
    labelKey: 'materialActionRestore',
    icon: Undo2,
    inlinePriority: 90,
    applies: material => Boolean(material.trashed || material.availability === 'trashed'),
    available: (_material, context) => may(context, 'delete')
  }
];

/** By id, for a surface that needs to ask about one action by name. */
export const MATERIAL_ACTION_BY_ID = new Map<MaterialActionId, MaterialAction>(
  MATERIAL_ACTIONS.map(action => [action.id, action])
);

/**
 * The space a surface is acting inside, found by id rather than by what is
 * "active".
 *
 * A tile, a row and a search result are each about one space, and they are
 * given its id. Reading the *active* space instead happens to be the same thing
 * in the product — there is only ever one open — and is not the same thing at
 * all in a test that renders the component on its own, where nothing has been
 * entered and the permissions come back null. A control that silently believes
 * it may do nothing is the hardest kind of bug to see.
 */
export function spaceOf<T extends { id: string }>(
  teams: readonly T[],
  activeTeam: T | null,
  teamId: string
): T | null {
  return teams.find(team => team.id === teamId) ?? activeTeam;
}
