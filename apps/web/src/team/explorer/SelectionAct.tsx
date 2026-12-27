import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button, DropdownMenu } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import type { SelectionAction, SelectionActionList } from './useSelectionActions';

/** One act on the selection: its icon and its word — the bar takes the word only where room runs out. */
export function SelectionAct({
  action,
  list,
  look = 'bar'
}: {
  action: SelectionAction;
  list: SelectionActionList;
  /** In the bar; in the pane; or the pane's one leading act. */
  look?: 'bar' | 'pane' | 'lead';
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = action.taken ? `${action.label} · ${action.taken}` : action.label;
  const menu = action.submenu;
  // One of the two task acts alone keeps its full name, longer than half of the pane.
  const wide = look === 'pane' && action.id === 'task' && !menu;
  const button = (
    <Button
      ref={trigger}
      size={look === 'bar' ? 'sm' : 'md'}
      variant={
        look === 'lead' ? 'solid' : look === 'pane' && !action.destructive ? 'soft' : 'ghost'
      }
      color={action.destructive ? 'error' : look === 'lead' ? 'primary' : 'neutral'}
      className={
        look === 'bar'
          ? 'team-explorer-selection-act'
          : `team-explorer-pane-act is-${wide ? 'wide' : look}`
      }
      aria-label={label}
      aria-haspopup={menu ? 'menu' : action.popup}
      aria-expanded={menu ? open : undefined}
      leading={action.icon}
      locked={action.locked}
      onClick={menu ? () => setOpen(value => !value) : action.run}
    >
      <span
        className={
          look === 'bar'
            ? 'team-explorer-selection-act-label ui-selection-act-label'
            : 'team-explorer-pane-act-label'
        }
      >
        {label}
      </span>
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
      <span
        ref={list.tagsAnchor}
        className={look === 'bar' ? undefined : 'team-explorer-pane-slot'}
      >
        {button}
      </span>
    );
  }
  return button;
}
