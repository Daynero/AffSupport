import { useMemo, useRef, useState } from 'react';
import { ChevronDown, MoreHorizontal } from 'lucide-react';
import {
  Button,
  ContextMenu,
  DropdownMenu,
  IconButton,
  SelectionBar
} from '../../components/ui/index';
import type { MenuItem } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n, type TranslationKey } from '../../i18n';
import {
  useSelectionActions,
  type SelectedMaterial,
  type SelectionAction,
  type SelectionActionList,
  type SelectionActs
} from './useSelectionActions';
import { useKnowledgeAnchor } from '../../knowledge/useKnowledgePlace';

export type { SelectedMaterial, SelectionActs };

/**
 * What to do with a selection (070, FR-012; 090, FR-010): the inventory's `SelectionBar`, drawn in
 * the strip above the list in place of what arranges the list — so it moves nothing when it
 * appears, and covers nothing.
 *
 * The acts come from `useSelectionActions`, the one list the right-click menu draws too. Where
 * the bar is too narrow it gives up its words, one at a time from the last, before it gives up a
 * button.
 */
export function ExplorerSelection<T extends SelectedMaterial>({
  items,
  shownIds,
  selectable,
  elsewhereKey,
  onClear,
  onSelectAll,
  acts,
  menuAt = null,
  onMenuClose
}: {
  /** The selection, wherever its things live. */
  items: readonly T[];
  /** What is on screen now; the rest of the selection is "elsewhere". */
  shownIds: ReadonlySet<string>;
  /** What select-all would take; offered while some of it is not checked yet. */
  selectable: readonly { id: string }[];
  /** How "elsewhere" is said here: other folders, or outside these results. */
  elsewhereKey: TranslationKey;
  onClear: () => void;
  onSelectAll: () => void;
  acts: SelectionActs<T>;
  /** Where a right-click on the selection asks for its menu (090, FR-008); null while closed. */
  menuAt?: { x: number; y: number } | null;
  onMenuClose?: () => void;
}) {
  const { t } = useI18n();
  const elsewhere = useMemo(
    () => items.filter(item => !shownIds.has(item.id)).length,
    [items, shownIds]
  );
  const list = useSelectionActions({ items, selectable, onSelectAll, acts });
  // 094 — the selection's acts in the knowledge guide: their pin stands by the count.
  const knowledgeAnchor = useKnowledgeAnchor('explorer-actions');
  if (items.length === 0) return null;

  return (
    <>
      <SelectionBar
        className="team-explorer-selection-bar"
        count={items.length}
        toolbarLabel={t('teamExplorerSelectionRegion')}
        label={
          <>
            <span ref={knowledgeAnchor}>{list.heading}</span>
            {/* The selection survives walking into another folder (and out of a search), which
              is what makes it useful and what makes the bin a surprise. */}
            {elsewhere > 0 && (
              <span className="team-explorer-selection-elsewhere">
                {t(elsewhereKey, { count: elsewhere })}
              </span>
            )}
          </>
        }
        actions={
          <>
            {list.actions.map(action => (
              <SelectionAct key={action.id} action={action} list={list} />
            ))}
            {list.more.length > 0 && (
              <SelectionMore label={t('teamTaskCardMore')} items={list.more} />
            )}
          </>
        }
        clearLabel={t('teamExplorerClearSelectionCount', { count: items.length })}
        onClear={onClear}
      />
      {menuAt && (
        <ContextMenu
          at={menuAt}
          onClose={() => onMenuClose?.()}
          label={t('teamExplorerSelectionRegion')}
          minWidth={224}
          items={list.menuEntries(menuAt)}
        />
      )}
      {/* What the acts open outlives the menu and the bar's buttons that opened them. */}
      {list.dialogs}
    </>
  );
}

/** One act on the selection: its icon and its word — the bar takes the word only where room runs out. */
function SelectionAct({ action, list }: { action: SelectionAction; list: SelectionActionList }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = action.taken ? `${action.label} · ${action.taken}` : action.label;
  const menu = action.submenu;
  const button = (
    <Button
      ref={trigger}
      size="sm"
      variant="ghost"
      color={action.destructive ? 'error' : 'neutral'}
      className="team-explorer-selection-act"
      aria-label={label}
      aria-haspopup={menu ? 'menu' : action.popup}
      aria-expanded={menu ? open : undefined}
      leading={action.icon}
      locked={action.locked}
      onClick={menu ? () => setOpen(value => !value) : action.run}
    >
      <span className="team-explorer-selection-act-label ui-selection-act-label">{label}</span>
      {menu && <ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
    </Button>
  );
  if (menu) {
    return (
      <>
        {button}
        <DropdownMenu
          open={open}
          onClose={() => setOpen(false)}
          anchor={trigger}
          label={label}
          items={menu}
        />
      </>
    );
  }
  if (action.id === 'tags') {
    return (
      /* Where the tag menu opens from; the menu itself is drawn beside the bar, so the bar's
         arrow keys never reach it. */
      <span ref={list.tagsAnchor}>{button}</span>
    );
  }
  return button;
}

/** The bar's "…": the acts a selection needs less often, named. */
function SelectionMore({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <IconButton
        ref={trigger}
        size="sm"
        variant="ghost"
        label={label}
        title=""
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={trigger}
        label={label}
        items={items}
      />
    </>
  );
}
