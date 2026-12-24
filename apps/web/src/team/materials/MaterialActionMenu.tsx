import {
  ArrowDownToLine,
  Clapperboard,
  ListPlus,
  MoreHorizontal,
  type LucideIcon
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  ContextMenu,
  DropdownMenu,
  IconButton,
  type MenuEntry,
  type MenuItem
} from '../../components/ui/index';
import { formatShortcut } from '../palette/shortcuts';
import { useI18n, type TranslationKey } from '../../i18n';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { materialUnavailableMessage } from '../errors';
import {
  isAgentLock,
  type ActionHost,
  type MaterialActionFold,
  type MaterialActionId
} from './actions';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { preloadDeleteWindow } from '../LazyDeleteItemsDialog';
import type { MaterialActionList, ResolvedAction } from './useMaterialActionList';
import {
  surfaceOfHost,
  trackMaterialAction,
  type MaterialActionHow
} from './materialActionAnalytics';

/**
 * Everything that can be done to a material, in one menu, everywhere.
 *
 * The explorer's row menu could carry eleven items for one video: stacked
 * full-width text buttons, no grouping, no icons, and "Move to trash" flush
 * against "Rename" with nothing between them. A reader could not tell at a
 * glance which of the eleven were safe.
 *
 * Here they are grouped by what the reader wants — open it, make something
 * from it, take it, file it, move it, remove it — with the destructive group last,
 * separated, and never the item the keyboard lands on first.
 */

/**
 * The key an action answers to in the explorer's own rows and tiles (090, FR-004).
 *
 * Only there: the keyboard acts on the folder the explorer is showing, so a task's attachment or
 * a search result that wore «⌘C» would promise something nothing listens for. Paste carries
 * none, because ⌘V pastes into the open folder and this row pastes into this one.
 */
const EXPLORER_KEYS: Partial<Record<MaterialActionId, string>> = {
  open: 'enter',
  copyToClipboard: 'mod+c',
  cutToClipboard: 'mod+x',
  trash: 'delete',
  rename: 'f2'
};

function shortcutFor(id: MaterialActionId, host: ActionHost | undefined): string | undefined {
  if (host !== 'explorer-row' && host !== 'explorer-tile') return undefined;
  const keys = EXPLORER_KEYS[id];
  return keys ? formatShortcut(keys) : undefined;
}

/**
 * One resolved action as a menu row, carrying its reason when it has one.
 *
 * What Soty on a computer does is a lock, not a refusal (077): the row stays choosable and
 * choosing it opens the explanation, where a disabled row could only say no. Everything
 * else that cannot run stays disabled — nothing behind this menu can change it.
 */
function toEntry(
  entry: ResolvedAction,
  t: (key: TranslationKey) => string,
  explain: (subject: string) => void,
  host: ActionHost | undefined,
  /** Says a choice was made (090, FR-017); the row's own action runs after it. */
  choose: (id: MaterialActionId, blocked: boolean) => void,
  /** The name the row wears: the submenu's rows use the short one. */
  labelKey: TranslationKey = entry.action.labelKey
): MenuItem {
  const { action, availability, run } = entry;
  const Icon = action.icon;
  const locked = isAgentLock(availability);
  return {
    id: action.id,
    label: t(labelKey),
    icon: <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
    destructive: action.destructive,
    disabled: !availability.ok && !locked,
    locked,
    note: availability.ok ? undefined : materialUnavailableMessage(availability.reason, t),
    shortcut: shortcutFor(action.id, host),
    onSelect: locked
      ? () => {
          choose(action.id, true);
          explain(t(labelKey));
        }
      : () => {
          choose(action.id, false);
          run();
        }
  };
}

/** What the folded row is called, and the glyph it wears (090, FR-003). */
const FOLD_ROW: Record<MaterialActionFold, { labelKey: TranslationKey; icon: LucideIcon }> = {
  download: { labelKey: 'materialActionDownload', icon: ArrowDownToLine },
  task: { labelKey: 'materialActionToTask', icon: ListPlus },
  studio: { labelKey: 'studioTitle', icon: Clapperboard }
};

/**
 * One block of actions as menu rows, with the actions that fold into one place gathered into a
 * single row that opens a submenu.
 *
 * The folded row stands where its first member stood. When only one member applies to this
 * material there is nothing to open: the row is that action, under its own full name.
 */
function blockEntries(
  actions: readonly ResolvedAction[],
  t: (key: TranslationKey) => string,
  explain: (subject: string) => void,
  host: ActionHost | undefined,
  choose: (id: MaterialActionId, blocked: boolean) => void
): MenuItem[] {
  const folds = new Map<MaterialActionFold, ResolvedAction[]>();
  for (const entry of actions) {
    const into = entry.action.fold?.into;
    if (into) folds.set(into, [...(folds.get(into) ?? []), entry]);
  }
  const rows: MenuItem[] = [];
  const placed = new Set<MaterialActionFold>();
  for (const entry of actions) {
    const into = entry.action.fold?.into;
    const members = into ? folds.get(into) : undefined;
    if (!into || !members || members.length < 2) {
      rows.push(toEntry(entry, t, explain, host, choose));
      continue;
    }
    if (placed.has(into)) continue;
    placed.add(into);
    const items = members.map(member =>
      toEntry(
        member,
        t,
        explain,
        host,
        choose,
        member.action.shortLabelKey ?? member.action.labelKey
      )
    );
    const stuck = items.every(item => item.disabled);
    const Icon = FOLD_ROW[into].icon;
    rows.push({
      id: `fold:${into}`,
      label: t(FOLD_ROW[into].labelKey),
      icon: <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
      // Nothing inside can run and nothing here can change that: say so on the row.
      disabled: stuck,
      note: stuck ? items[0]?.note : undefined,
      submenu: items
    });
  }
  return rows;
}

/**
 * The menu of one material: its blocks, told apart by a line and nothing else (090, FR-002).
 * A heading over a block of two earned its keep only as a name for the block, and the order
 * of the blocks is the same on every screen, so a name for it says nothing new.
 */
export function materialMenuEntries(
  list: MaterialActionList,
  t: (key: TranslationKey) => string,
  explain: (subject: string) => void,
  /** How this copy of the menu is opened: the «…» button or a right-click (090, FR-017). */
  how: MaterialActionHow = 'menu'
): MenuEntry[] {
  const surface = surfaceOfHost(list.host, how);
  const choose = (id: MaterialActionId, blocked: boolean) => {
    if (surface)
      trackMaterialAction({
        action: id,
        surface,
        teamId: list.teamId,
        storage: list.storage,
        blocked
      });
  };
  const entries: MenuEntry[] = [];
  for (const group of list.groups) {
    const rows = blockEntries(group.actions, t, explain, list.host, choose);
    if (rows.length === 0) continue;
    if (entries.length > 0) entries.push('separator');
    entries.push(...rows);
  }
  return entries;
}

export function MaterialActionMenu({
  list,
  label,
  size = 'sm',
  className,
  contextTarget,
  onOpenChange
}: {
  list: MaterialActionList;
  /** Names the menu — "Actions on <file>" — for assistive technology. */
  label: string;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  /**
   * A selector for the ancestor that should open this menu on a right-click
   * (024, FR-021) — a row, a tile.
   *
   * The same list, from the same registry, in the place a file manager has
   * taught everyone to look for it. The browser's own menu is suppressed only
   * over that element: a right-click on the page, on a link, on selected text
   * still belongs to the browser, and taking it everywhere is how a web page
   * starts feeling like it is holding you hostage.
   */
  contextTarget?: string;
  /** Told when either copy of the menu opens or closes — for what is read only on demand. */
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const agentLock = useAgentLock();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const shown = open || at !== null;
  useEffect(() => onOpenChange?.(shown), [onOpenChange, shown]);
  useEffect(() => {
    if (shown) void preloadDeleteWindow();
  }, [shown]);

  useEffect(() => {
    if (!contextTarget) return;
    const host = trigger.current?.closest(contextTarget);
    if (!host) return;
    const onContextMenu = (event: Event) => {
      const mouse = event as MouseEvent;
      event.preventDefault();
      setAt({ x: mouse.clientX, y: mouse.clientY });
    };
    host.addEventListener('contextmenu', onContextMenu);
    return () => host.removeEventListener('contextmenu', onContextMenu);
  }, [contextTarget, list.count]);

  if (list.count === 0) return null;
  const explain = (subject: string) => agentLock.explain({ subject });
  const entries = materialMenuEntries(list, t, explain);
  // The right-click copy is told apart from the «…» one only in what it says about itself.
  const contextEntries = contextTarget ? materialMenuEntries(list, t, explain, 'context') : entries;

  return (
    <>
      <IconButton
        title=""
        ref={trigger}
        label={label}
        size={size}
        variant="ghost"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(current => !current)}
      >
        <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={trigger}
        label={label}
        minWidth={224}
        placement="end-top"
        items={entries}
      />
      <ContextMenu
        at={at}
        onClose={() => setAt(null)}
        label={label}
        minWidth={224}
        placement="end-top"
        items={contextEntries}
      />
    </>
  );
}
