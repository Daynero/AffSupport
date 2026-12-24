import { useRef, useState } from 'react';
import {
  ChevronDown,
  Compass,
  FolderOpen,
  HardDrive,
  History as HistoryIcon,
  Keyboard,
  MoreHorizontal,
  RefreshCw,
  Settings,
  Sparkles,
  Trash2
} from 'lucide-react';
import type { TeamContextSnapshot } from '../../api/team';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, DropdownMenu, IconButton, type MenuEntry } from '../../components/ui/index';
import { fileCountKey, useI18n } from '../../i18n';
import { NARROW_SM_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { CatalogUpdaterChip } from '../catalog-updater/CatalogUpdaterChip';
import { PALETTE_KEYS, SHEET_KEYS, formatShortcut } from '../palette/keys';
import { SpaceFolderCount } from '../space-folder/SpaceFolderCount';
import type { SpaceFolderMenu } from '../space-folder/useSpaceFolderEntry';
import { SpaceHealth, type SpaceHealthProps } from './SpaceHealth';
import { SpaceSwitcher } from './SpaceSwitcher';

export interface SpaceHeaderMenu {
  onSettings: () => void;
  /** Present only when the server says this person may have the space as a folder. */
  folder?: SpaceFolderMenu;
  onUpdater: () => void;
  /** Present when the reader may process and the space can be browsed. */
  onProcessSpace?: () => void;
  /** Present for owners and admins. */
  onHistory?: () => void;
  onTrash: () => void;
  onShortcuts: () => void;
}

/**
 * The space's header row (070, US5): where you are, how the space is, and two ways on.
 *
 * Name and switcher on the left; on the right the space's health (one quiet indicator, or the
 * chips that need a person), «Перейти до… ⌘K» and the space's menu. Both are the inventory's
 * buttons now (T029) — they were raw `<button>`s dressed as chips. «Перейти до…» wears a
 * compass, not a magnifier: on a phone its icon sits right above the explorer's file search,
 * and two identical magnifiers one row apart read as one thing twice. On a phone both shrink to
 * their icons and the row stays one row (T078): the name gives way, never the menu.
 *
 * The catalog manager keeps its own door here, always on screen (070, phase 9д): «Менеджер
 * каталогів» while nothing is scheduled, «За розкладом N · Наступне через …» when something is.
 * Phase 5 folded it into the health panel and the space's menu, and the owner, who opens it
 * several times a day, could no longer find it. The health indicator no longer repeats it.
 * The manager's link, «Перейти до…» and «Простір» are one set of equal pills, the manager first,
 * as in the owner's header; «Простір» had lost its frame and read as loose text.
 */
export function SpaceHeader({
  activeTeam,
  teams,
  health,
  onFind,
  menu,
  settingsOpen = false
}: {
  activeTeam: TeamContextSnapshot | null;
  teams: TeamContextSnapshot[];
  health: SpaceHealthProps | null;
  onFind: () => void;
  menu: SpaceHeaderMenu;
  /** The space's settings are open (the route says so); the switcher stays shut meanwhile. */
  settingsOpen?: boolean;
}) {
  const { t, language } = useI18n();
  const narrow = useMediaQuery(NARROW_SM_QUERY);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const chord = formatShortcut(PALETTE_KEYS);
  const icon = (Icon: typeof Settings) => (
    <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
  );

  const { folder } = menu;
  const stuck = folder?.stuck ?? 0;
  /** A name with the number beside it said aloud. */
  const counted = (name: string) =>
    stuck
      ? t('teamSpaceFolderStuck', {
          name,
          files: t(fileCountKey(language, stuck), { count: stuck })
        })
      : name;

  const items: MenuEntry[] = [
    {
      id: 'settings',
      label: t('teamSpaceSettings'),
      icon: icon(Settings),
      onSelect: menu.onSettings
    },
    ...(folder
      ? [
          {
            id: 'folder',
            label: t('teamSpaceFolderOpen'),
            icon: icon(FolderOpen),
            onSelect: folder.onOpen
          } satisfies MenuEntry
        ]
      : []),
    ...(folder?.onStatus
      ? [
          {
            id: 'folder-status',
            label: t('teamSpaceFolderTitle'),
            ariaLabel: counted(t('teamSpaceFolderTitle')),
            icon: icon(HardDrive),
            trailing: stuck ? <SpaceFolderCount value={stuck} /> : undefined,
            onSelect: folder.onStatus
          } satisfies MenuEntry
        ]
      : []),
    /* Grouped by what they are about (024): the space itself, the work it runs, its record and
       its bin, then help. */
    'separator',
    {
      id: 'updater',
      label: t('catalogUpdaterEntry'),
      icon: icon(RefreshCw),
      onSelect: menu.onUpdater
    },
    /* The whole space at once, in the space's menu (024): a folder's own "Process" menu and a
       selection's "Process N" stay where the files are. */
    ...(menu.onProcessSpace
      ? [
          {
            id: 'process-space',
            label: t('teamProcessWholeSpace'),
            icon: icon(Sparkles),
            onSelect: menu.onProcessSpace
          } satisfies MenuEntry
        ]
      : []),
    'separator',
    ...(menu.onHistory
      ? [
          {
            id: 'history',
            label: t('teamAuditTitle'),
            icon: icon(HistoryIcon),
            onSelect: menu.onHistory
          } satisfies MenuEntry
        ]
      : []),
    { id: 'trash', label: t('teamTrashEntry'), icon: icon(Trash2), onSelect: menu.onTrash },
    'separator',
    {
      id: 'shortcuts',
      label: t('shortcutSheet'),
      icon: icon(Keyboard),
      // The menu's own place for a key (090): drawn quietly and announced as the item's shortcut.
      shortcut: formatShortcut(SHEET_KEYS),
      onSelect: menu.onShortcuts
    }
  ];

  return (
    <header className="team-space-shell-header">
      <div className="team-space-shell-identity">
        <SpaceSwitcher
          activeTeam={activeTeam}
          teams={teams}
          headingId="team-space-shell-title"
          settingsOpen={settingsOpen}
        />
        {/* The space's settings, at the name (092, W4): the same door as the menu's first row. */}
        <IconButton
          size="sm"
          variant="ghost"
          className="team-space-shell-settings"
          label={t('teamSpaceSettings')}
          onClick={menu.onSettings}
        >
          {icon(Settings)}
        </IconButton>
      </div>
      {health && <SpaceHealth {...health} />}
      <div className="team-space-shell-utilities">
        {health && (
          <span className="team-space-shell-updater">
            <CatalogUpdaterChip
              state={health.updater}
              offsetMs={health.updaterOffsetMs}
              href={health.updaterHref}
              onNavigate={health.onUpdaterNavigate}
            />
          </span>
        )}
        {/* One way in, said on screen (024, FR-094): the palette had only a chord. */}
        {narrow ? (
          <IconButton
            size="sm"
            variant="ghost"
            className="team-space-shell-find"
            label={`${t('teamSpaceFind')} (${chord})`}
            onClick={onFind}
          >
            <Compass size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        ) : (
          <Button
            size="sm"
            variant="outline"
            color="neutral"
            className="team-space-shell-find team-space-shell-pill"
            aria-label={`${t('teamSpaceFind')} (${chord})`}
            leading={<Compass size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
            trailing={<kbd>{chord}</kbd>}
            onClick={onFind}
          >
            {t('teamSpaceFind')}
          </Button>
        )}
        {/* The number lies over the corner: the button keeps its place with it and without. */}
        <span className="sf-counted">
          {narrow ? (
            <IconButton
              ref={menuTrigger}
              size="sm"
              variant="ghost"
              className="team-space-shell-menu"
              label={counted(t('teamSpaceMenu'))}
              title=""
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(true)}
            >
              <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
          ) : (
            <Button
              ref={menuTrigger}
              size="sm"
              variant="outline"
              color="neutral"
              className="team-space-shell-menu team-space-shell-pill"
              aria-label={stuck ? counted(t('teamSpaceMenu')) : undefined}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              trailing={<ChevronDown size={14} strokeWidth={ICON_STROKE} />}
              onClick={() => setMenuOpen(true)}
            >
              {t('teamSpaceMenu')}
            </Button>
          )}
          <SpaceFolderCount value={stuck} />
        </span>
        <DropdownMenu
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          anchor={menuTrigger}
          placement="bottom-end"
          label={t('teamSpaceMenu')}
          items={items}
        />
      </div>
    </header>
  );
}
