import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DropdownMenu, IconButton, type MenuEntry } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { materialUnavailableMessage } from '../errors';
import { isAgentLock } from './actions';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import type { MaterialActionGroup } from './actions';
import type { MaterialActionList, ResolvedAction } from './useMaterialActionList';

/**
 * Everything that can be done to a material, in one menu, everywhere.
 *
 * The explorer's row menu could carry eleven items for one video: stacked
 * full-width text buttons, no grouping, no icons, and "Move to trash" flush
 * against "Rename" with nothing between them. A reader could not tell at a
 * glance which of the eleven were safe.
 *
 * Here they are grouped by what the reader wants — open it, get it, make
 * something from it, tidy it, remove it — with the destructive group last,
 * separated, and never the item the keyboard lands on first.
 */

const GROUP_HEADINGS: Record<MaterialActionGroup, TranslationKey> = {
  open: 'materialGroupOpen',
  get: 'materialGroupGet',
  make: 'materialGroupMake',
  organise: 'materialGroupOrganise',
  place: 'materialGroupPlace',
  remove: 'materialGroupRemove'
};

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
  explain: (subject: string) => void
): MenuEntry {
  const { action, availability, run } = entry;
  const Icon = action.icon;
  const locked = isAgentLock(availability);
  return {
    id: action.id,
    label: t(action.labelKey),
    icon: <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
    destructive: action.destructive,
    disabled: !availability.ok && !locked,
    locked,
    note: availability.ok ? undefined : materialUnavailableMessage(availability.reason, t),
    onSelect: locked ? () => explain(t(action.labelKey)) : run
  };
}

export function materialMenuEntries(
  list: MaterialActionList,
  t: (key: TranslationKey) => string,
  explain: (subject: string) => void
): MenuEntry[] {
  const entries: MenuEntry[] = [];
  for (const group of list.groups) {
    if (entries.length > 0) entries.push('separator');
    // A heading on a group of one still earns its line: it is what makes the
    // list scannable rather than a column of words.
    entries.push({ heading: t(GROUP_HEADINGS[group.group]) });
    for (const action of group.actions) entries.push(toEntry(action, t, explain));
  }
  return entries;
}

export function MaterialActionMenu({
  list,
  label,
  size = 'sm',
  className,
  contextTarget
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
}) {
  const { t } = useI18n();
  const agentLock = useAgentLock();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  /* A zero-size anchor parked where the pointer was: the menu's placement
     already knows how to keep itself on screen from a rect, and a point is a
     rect with no width. */
  const point = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!contextTarget) return;
    const host = trigger.current?.closest(contextTarget);
    if (!host) return;
    const onContextMenu = (event: Event) => {
      const mouse = event as MouseEvent;
      event.preventDefault();
      setAt({ x: mouse.clientX, y: mouse.clientY });
      setOpen(true);
    };
    host.addEventListener('contextmenu', onContextMenu);
    return () => host.removeEventListener('contextmenu', onContextMenu);
  }, [contextTarget, list.count]);

  if (list.count === 0) return null;

  return (
    <>
      {/* In the page's own coordinates, under the body: the menu's placement measures its
          anchor from an offset parent, and a fixed point has none (the menu opened at the top
          of the window, far from the click); inside a transformed tile it would also move. */}
      {at &&
        createPortal(
          <span
            ref={point}
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: at.x + window.scrollX,
              top: at.y + window.scrollY,
              width: 0,
              height: 0
            }}
          />,
          document.body
        )}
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
        onClose={() => {
          setOpen(false);
          setAt(null);
        }}
        anchor={at ? point : trigger}
        placement={at ? 'bottom-start' : undefined}
        label={label}
        minWidth={224}
        items={materialMenuEntries(list, t, subject => agentLock.explain({ subject }))}
      />
    </>
  );
}
