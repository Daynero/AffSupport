import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Clapperboard,
  FolderOpen,
  FolderPlus,
  HardDrive,
  History as HistoryIcon,
  ListChecks,
  Plus,
  RefreshCw,
  Rocket,
  Settings,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  UserRound,
  Users,
  PenLine
} from 'lucide-react';
import { currentRoute, navigateTo } from '../../lib/navigation';
import { motionBetween } from '../../lib/motion-registry';
import { askToUnlock, isInBuild, isLocked } from '../../lib/feature-flags';
import { useI18n, type TranslationKey } from '../../i18n';
import { analytics } from '../../analytics/service';
import { Button } from '../../components/ui/index';
import { useOptionalTeam } from '../TeamContext';
import { useOptionalAuth } from '../../auth/AuthContext';
import { STUDIO_TOOLS } from '../../studio/tools';
import { studioAvailable } from '../../studio/availability';
import { begunId } from '../../studio/project/begun';
import {
  LANDING_TOOL,
  TEAM_SECTIONS,
  TEAM_SETTINGS_TABS,
  buildTeamRoute,
  type TeamRouteQuery,
  type TeamSection,
  type TeamSettingsTab
} from '../routes';
import { preloadCatalogUpdater } from '../catalog-updater/LazyCatalogUpdaterDialog';
import { WorkspacePalette, type PaletteResult } from './WorkspacePalette';
import { runExplorerCommand } from '../explorer/explorerCommands';
import { useGivenInserts } from '../inserts/givenStore';
import { usePaletteResults, type PaletteCommand } from './usePaletteResults';
import { SECTION_LETTERS, SHEET_KEYS, SURFACE_LETTERS, formatShortcut } from './keys';
import { KNOWLEDGE_UI_ENABLED } from '../../lib/knowledge-flag';

export { ShortcutSheet } from './ShortcutSheet';

/**
 * The palette, wired to the space's own addresses (024, US6; 092, US6).
 *
 * Every result changes the address, or presses the button that does: a file opens in its
 * folder with the file selected, a task opens its editor, a section opens as its tab would, a
 * surface (the settings, the catalogs, the history, the trash, the storage) opens over the
 * section it was asked from. An action does what its button in its section does — the same
 * route where the button is a route, and the button itself where it is not, pressed once its
 * section is on screen — so there is one way each thing is done, not a second copy here.
 *
 * The result takes the palette's own entry in the history (092, FR-005): ⌘K is a layer,
 * so Back from where it led goes to where it was opened, not into the palette again.
 *
 * This module is the palette's lazy chunk: the shell loads it in idle time and holds only the
 * keys that open it (`keys.ts`).
 */

/** How the palette came to be open, for `team_palette_opened`. */
export type PaletteOpenedBy = 'key' | 'button' | 'address';

/** What the shell knows that the palette cannot read for itself. */
export interface PaletteSpace {
  /** The section's address as its tab would build it (the folder, the open task, kept). */
  sectionHref: (section: TeamSection) => string;
  /** A surface opened over the section on screen (`settings`, `updater`, `history`, `trash`). */
  surfaceHref: (patch: Partial<TeamRouteQuery>) => string;
  /** The landing editor: the landing open in it, else its start. */
  landingHref?: () => string;
  /** The address on screen with one part opened over it (`process`, `storage`). */
  hereHref: (patch: Partial<TeamRouteQuery>) => string;
  /** The space's files can be shown (indexed at least once). */
  browsable: boolean;
  /** The storage needs a person: nothing can be written to the files. */
  readOnly: boolean;
  /** The storage chip is there to open. */
  storage: boolean;
  /** The «Uploads» tab is there (087: an owner's pilot); the palette offers it only then. */
  uploads?: boolean;
}

const SECTION_LABEL: Record<TeamSection, TranslationKey> = {
  explorer: 'teamSectionExplorer',
  tasks: 'teamSectionTasks',
  launches: 'launchesTitle',
  studio: 'studioTitle',
  uploads: 'uploadsTitle',
  accounts: 'teamSectionAccounts',
  members: 'teamSectionMembers'
};

const SECTION_ICON = {
  explorer: FolderOpen,
  tasks: ListChecks,
  launches: Rocket,
  studio: Clapperboard,
  uploads: Upload,
  accounts: UserRound,
  members: Users
} satisfies Record<TeamSection, PaletteResult['icon']>;

const SETTINGS_TAB_LABEL: Record<TeamSettingsTab, TranslationKey> = {
  general: 'teamSettingsTabGeneral',
  tags: 'teamSettingsTabTags',
  restitch: 'teamSettingsTabRestitch',
  'product-catalog': 'teamSettingsTabProductCatalog',
  inserts: 'teamSettingsTabTeam'
};

/** The words `team_palette_chosen` reports for each kind of row. */
const CHOSEN_KIND: Record<PaletteResult['kind'], string> = {
  section: 'section',
  surface: 'surface',
  action: 'action',
  material: 'file',
  folder: 'folder',
  task: 'task',
  launch: 'launch',
  montage: 'montage',
  account: 'account',
  member: 'member',
  query: 'query'
};

const WAIT_MS = 2_500;
const WAIT_STEP_MS = 50;

/**
 * Once `section` is the one on screen and has read what it shows, hands `act` the element
 * `find` names in it. Gives up quietly after a few seconds: the person is in the section, where
 * the button is, and nothing has been done that they did not ask for.
 */
function whenShown(
  section: TeamSection,
  find: (panel: HTMLElement) => HTMLElement | null,
  act: (target: HTMLElement) => void
): void {
  const started = Date.now();
  const look = () => {
    const panel = document.querySelector<HTMLElement>(
      `[data-section-panel="${section}"]:not([hidden])`
    );
    const target = panel && !panel.querySelector('[aria-busy="true"]') ? find(panel) : null;
    if (target) act(target);
    else if (Date.now() - started < WAIT_MS) window.setTimeout(look, WAIT_STEP_MS);
  };
  window.setTimeout(look, 0);
}

/** The button a section draws with this word on it, or this name for a screen reader. */
function buttonNamed(root: ParentNode | null, label: string): HTMLElement | null {
  if (!root) return null;
  return (
    [...root.querySelectorAll<HTMLElement>('button,[role="menuitem"]')].find(
      node => node.getAttribute('aria-label') === label || node.textContent?.trim() === label
    ) ?? null
  );
}

export function PaletteHost({
  teamId,
  onClose,
  onShortcuts,
  openedBy = 'address',
  space,
  onSheet
}: {
  teamId: string;
  onClose: () => void;
  /** The way from here to the list of everything the keyboard can do: closes the palette too. */
  onShortcuts: () => void;
  /** Opens the shortcut sheet once the palette has closed by itself (a chosen row). */
  onSheet?: () => void;
  openedBy?: PaletteOpenedBy;
  /** The shell's own addresses and the space's state; a palette drawn alone builds plain ones. */
  space?: PaletteSpace;
}) {
  const { t, language } = useI18n();
  const team = useOptionalTeam();
  const signedIn = Boolean(useOptionalAuth()?.user);
  const [query, setQuery] = useState('');
  const can = (flag: Parameters<NonNullable<typeof team>['can']>[0]) => team?.can(flag) ?? false;
  const activeTeam = team?.activeTeam ?? null;
  const given = useGivenInserts(teamId);
  // Launches and accounts are not a content manager's (100), nor the settings but the inserts.
  const content = given?.content === true;
  const keepsInserts = given?.team === true && given.manage;
  const manager = activeTeam?.role === 'owner' || activeTeam?.role === 'admin';
  const withStudio = studioAvailable(activeTeam?.storageBackend, activeTeam?.permissions);

  useEffect(() => {
    try {
      analytics.track('team_palette_opened', { source_kind: openedBy });
    } catch {
      /* Telemetry is never what opens the palette. */
    }
    // Once per opening: the palette is mounted for as long as it is open.
  }, []);

  const go = (path: string) =>
    navigateTo(path, { replace: true, motion: motionBetween(currentRoute(), path) });
  const route = (section: TeamSection, query?: Partial<TeamRouteQuery>) =>
    buildTeamRoute({ spaceId: teamId, section, query });
  const sectionHref = space?.sectionHref ?? ((section: TeamSection) => route(section));
  const surfaceHref =
    space?.surfaceHref ?? ((patch: Partial<TeamRouteQuery>) => route('explorer', patch));
  const hereHref = space?.hereHref ?? surfaceHref;
  /** While the Studio is closed, it asks first until this browser has said it knows. */
  const toStudio = (path: string) => {
    if (!isLocked('studio')) return go(path);
    onClose();
    askToUnlock('studio', () => go(path));
  };
  const commands = useMemo<PaletteCommand[]>(() => {
    const filesWritable = can('upload') && (space?.browsable ?? true) && !space?.readOnly;
    const list: PaletteCommand[] = TEAM_SECTIONS.filter(
      section =>
        (section !== 'uploads' || space?.uploads) &&
        !(content && (section === 'launches' || section === 'accounts'))
    ).map(section => ({
      id: section,
      kind: 'section' as const,
      name: t(SECTION_LABEL[section]),
      icon: SECTION_ICON[section],
      shortcut: `g ${SECTION_LETTERS[section]}`,
      idle: true,
      // With the editor in it the Studio is open to all; its montages ask for themselves.
      run: () =>
        section === 'studio' && !isInBuild('landingEditor')
          ? toStudio(sectionHref(section))
          : go(sectionHref(section))
    }));
    if (isInBuild('landingEditor'))
      list.push({
        id: 'landing-editor',
        kind: 'surface',
        name: t('landingEditor'),
        keywords: [t('studioTitle'), t('studioLanding')],
        icon: PenLine,
        shortcut: `g ${SURFACE_LETTERS['landing-editor']}`,
        run: () => go(space?.landingHref?.() ?? route('studio', { studioTool: LANDING_TOOL }))
      });
    list.push({
      id: 'settings',
      kind: 'surface',
      name: t('teamSpaceSettings'),
      icon: Settings,
      shortcut: `g ${SURFACE_LETTERS.settings}`,
      run: () => go(surfaceHref({ settings: true }))
    });
    if (!content)
      list.push({
        id: 'updater',
        kind: 'surface',
        name: t('catalogUpdaterEntry'),
        // «Каталоги» is what people call the window («Менеджер каталогів» on its button).
        keywords: [t('productCatalogListTitle')],
        icon: RefreshCw,
        shortcut: `g ${SURFACE_LETTERS.catalogs}`,
        onActive: preloadCatalogUpdater,
        run: () => go(surfaceHref({ updater: true }))
      });
    for (const tab of TEAM_SETTINGS_TABS) {
      if (tab === 'inserts' ? !keepsInserts : content && keepsInserts) continue;
      list.push({
        id: `settings-${tab}`,
        kind: 'surface',
        name: t(SETTINGS_TAB_LABEL[tab]),
        hint: t('teamSpaceSettings'),
        // What stands in the tab is what people look for by name.
        keywords:
          tab === 'inserts'
            ? [t('teamSpaceSettings'), t('crewTitle'), t('crewAddPerson'), t('teamInsertsTitle')]
            : [t('teamSpaceSettings')],
        icon: Settings,
        run: () => go(surfaceHref({ settings: true, settingsTab: tab }))
      });
    }
    if (manager)
      list.push({
        id: 'history',
        kind: 'surface',
        name: t('teamAuditTitle'),
        icon: HistoryIcon,
        run: () => go(surfaceHref({ history: true }))
      });
    list.push({
      id: 'trash',
      kind: 'surface',
      name: t('teamTrashEntry'),
      icon: Trash2,
      run: () => go(surfaceHref({ trash: true }))
    });
    if (space?.storage)
      list.push({
        id: 'storage',
        kind: 'surface',
        name: t('teamStorageDetailTitle'),
        icon: HardDrive,
        run: () => go(hereHref({ storage: true }))
      });
    // 094 — the atlas of the product's places, over the section where the person is.
    if (KNOWLEDGE_UI_ENABLED)
      list.push({
        id: 'knowledge',
        kind: 'surface',
        name: t('knowledgeAtlas'),
        keywords: [t('knowledgeAtlasKeywords')],
        icon: BookOpen,
        run: () => go(hereHref({ knowledge: '1' }))
      });
    list.push({
      id: 'shortcuts',
      kind: 'surface',
      name: t('shortcutSheetTitle'),
      shortcut: SHEET_KEYS,
      run: onSheet
        ? () => {
            go(hereHref({}));
            onSheet();
          }
        : onShortcuts
    });

    if (can('edit'))
      list.push({
        id: 'new-task',
        kind: 'action',
        name: t('materialActionCreateTaskShort'),
        keywords: [t('teamSectionTasks')],
        icon: Plus,
        // The board's own way to make a task (024, FR-090): its field, ready for the name — or,
        // on an empty board, its «first task» button. Focused, not pressed: both make a task.
        run: () => {
          go(sectionHref('tasks'));
          whenShown(
            'tasks',
            panel =>
              panel.querySelector<HTMLElement>('.team-task-quick-add input') ??
              buttonNamed(panel, t('teamTasksEmptyAction')),
            target => target.focus()
          );
        }
      });
    if (can('edit') && !content)
      list.push({
        id: 'new-launch',
        kind: 'action',
        name: t('launchesNew'),
        keywords: [t('launchesTitle')],
        icon: Rocket,
        run: () => go(route('launches', { launchId: 'new', launchTab: 'settings' }))
      });
    if (can('upload') && signedIn && !content)
      list.push({
        id: 'quick-launch',
        kind: 'action',
        name: t('materialActionLaunchQuick'),
        keywords: [t('launchesTitle'), t('quickCatalogs')],
        icon: Rocket,
        run: () => go(route('launches', { quick: true }))
      });
    if (withStudio)
      for (const tool of STUDIO_TOOLS)
        list.push({
          id: `new-montage-${tool.id}`,
          kind: 'action',
          // The tool's own name tells the rows apart; «Новий монтаж» is what the row does, and
          // what people type for it (the Studio's home offers both tools from an empty project).
          name: t(tool.title),
          hint: t('studioNew'),
          keywords: [t('studioNew'), t('studioTitle')],
          icon: tool.icon,
          // What the Studio's «Новий монтаж» does: a project id given out here, not saved yet.
          run: () => toStudio(route('studio', { studioTool: tool.id, studioProject: begunId() }))
        });
    if (filesWritable) {
      list.push({
        id: 'upload',
        kind: 'action',
        name: t('teamExplorerUpload'),
        keywords: [t('teamSectionExplorer')],
        icon: Upload,
        // First, inside the gesture: a file picker opens only from the press itself. Refused
        // (no right, the trash is open, nothing mounted), the person is simply taken there.
        run: () => {
          runExplorerCommand('upload');
          go(sectionHref('explorer'));
        }
      });
      list.push({
        id: 'new-folder',
        kind: 'action',
        name: t('teamExplorerCreateFolder'),
        keywords: [t('teamSectionExplorer')],
        icon: FolderPlus,
        // First, inside the gesture: a file picker opens only from the press itself. Refused
        // (no right, the trash is open, nothing mounted), the person is simply taken there.
        run: () => {
          runExplorerCommand('new-folder');
          go(sectionHref('explorer'));
        }
      });
    }
    if (can('manage_members'))
      list.push({
        id: 'invite',
        kind: 'action',
        name: t('teamInviteTitle'),
        keywords: [t('teamSectionMembers')],
        icon: UserPlus,
        run: () => {
          go(sectionHref('members'));
          whenShown(
            'members',
            panel => panel.querySelector<HTMLElement>('.team-invite-form input'),
            field => field.focus()
          );
        }
      });
    if (can('process') && (space?.browsable ?? true))
      list.push({
        id: 'process-space',
        kind: 'action',
        name: t('teamProcessWholeSpace'),
        icon: Sparkles,
        run: () => go(hereHref({ process: true }))
      });
    return list;
    // The space's state and rights are read as they are when the palette renders.
  }, [
    t,
    team,
    space,
    signedIn,
    withStudio,
    manager,
    content,
    keepsInserts,
    teamId,
    onShortcuts,
    onSheet
  ]);

  const { results, loading, failed, retry } = usePaletteResults(query, {
    teamId,
    language,
    commands,
    members: can('manage_members'),
    montages: withStudio,
    launches: !content,
    open: {
      material: material =>
        go(route('explorer', { folderId: material.parentFolderId, itemId: material.id })),
      folder: driveFileId => go(route('explorer', { folderId: driveFileId })),
      task: taskId => go(route('tasks', { taskId })),
      account: accountId => go(route('accounts', { accountId })),
      launch: launchId => go(route('launches', { launchId })),
      montage: ({ id, tool }) => toStudio(route('studio', { studioTool: tool, studioProject: id })),
      member: () => go(route('members'))
    }
  });

  const onChoose = (item: PaletteResult, position: number) => {
    try {
      analytics.track('team_palette_chosen', {
        source_kind: CHOSEN_KIND[item.kind],
        result_position: Math.min(position, 100),
        input_method: query.trim() === '' ? 'empty' : 'typed'
      });
    } catch {
      /* Telemetry is never what stops a choice. */
    }
  };

  return (
    <WorkspacePalette
      query={query}
      onQueryChange={setQuery}
      results={results}
      loading={loading}
      failed={failed}
      onRetry={retry}
      onClose={onClose}
      // Every row leads somewhere by replacing the palette's own entry (FR-005): closing it
      // first would step Back, and the step would land after the row's move and undo it.
      closeOnChoose={false}
      onChoose={onChoose}
      footer={
        <Button
          size="sm"
          variant="ghost"
          block
          className="workspace-palette-footer"
          trailing={<kbd>{formatShortcut(SHEET_KEYS)}</kbd>}
          onClick={onShortcuts}
        >
          {t('shortcutSheetTitle')}
        </Button>
      }
    />
  );
}
