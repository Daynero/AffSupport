import { useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Button, DropdownMenu, Toolbar, type MenuEntry } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { useKnowledgeAnchor } from '../../knowledge/useKnowledgePlace';
import { useExplorerPane } from './detailsPane';
import { SelectionAct } from './SelectionAct';
import {
  useSelectionActions,
  type SelectedMaterial,
  type SelectionAction,
  type SelectionActs
} from './useSelectionActions';

/** The rows of a file's own menu that each button already stands for. */
const STANDS_FOR: Record<SelectionAction['id'], readonly string[]> = {
  launch: ['launchQuick', 'launchFull'],
  process: ['process'],
  task: ['createTask', 'addToTask'],
  tags: ['tags'],
  move: ['move'],
  download: ['download', 'downloadWithMetadata', 'downloadRestitched'],
  trash: ['trash']
};
/** The selection's «More» and the file's own menu name the same acts by these. */
const SAME_IN_FILE_MENU: Readonly<Record<string, string>> = {
  copy: 'copyToClipboard',
  cut: 'cutToClipboard',
  'close-links': 'closeLink'
};
const idsOf = (entries: readonly MenuEntry[]): string[] =>
  entries.flatMap(entry =>
    typeof entry === 'object' && 'id' in entry
      ? [entry.id, ...idsOf((entry.submenu ?? []) as readonly MenuEntry[])]
      : []
  );

/**
 * What to do with what the pane describes, under it: the same acts in the same places for one
 * file and for many, so the hand finds them where they were. The launch leads, and the bin
 * stands apart under a rule, with the menu of the rest.
 */
export function ExplorerPaneActs<T extends SelectedMaterial>({
  items,
  selectable,
  onSelectAll,
  acts
}: {
  items: readonly T[];
  /** What select-all would take. */
  selectable: readonly { id: string }[];
  onSelectAll: () => void;
  acts: SelectionActs<T>;
}) {
  const { t } = useI18n();
  const list = useSelectionActions({
    items,
    selectable,
    onSelectAll,
    acts,
    surface: 'detail_pane'
  });
  const fileMenu = useExplorerPane()?.menu;
  const knowledgeAnchor = useKnowledgeAnchor('explorer-actions');
  if (items.length === 0) return null;

  const lead = list.actions.find(action => action.id === 'launch');
  const bin = list.actions.find(action => action.id === 'trash');
  const others = list.actions.filter(action => action !== lead && action !== bin);
  const more = (): MenuEntry[] => {
    const own = items.length === 1 ? fileMenu?.current : null;
    if (!own) return list.more;
    const entries = own(new Set(list.actions.flatMap(action => STANDS_FOR[action.id])));
    const there = new Set(idsOf(entries));
    const rest = list.more.filter(item => !there.has(SAME_IN_FILE_MENU[item.id] ?? item.id));
    return [
      ...entries,
      ...(entries.length > 0 && rest.length > 0 ? ['separator' as const] : []),
      ...rest
    ];
  };

  return (
    <>
      <div ref={knowledgeAnchor}>
        <Toolbar className="team-explorer-pane-acts" label={t('teamExplorerSelectionRegion')}>
          {lead && <SelectionAct action={lead} list={list} look="lead" />}
          {others.map(action => (
            <SelectionAct key={action.id} action={action} list={list} look="pane" />
          ))}
          {/* One file has a menu of its own; several may have nothing left to put in it. */}
          {(items.length === 1 || list.more.length > 0) && (
            <PaneMore label={t('teamTaskCardMore')} entries={more} />
          )}
          {bin && (
            <div className="team-explorer-pane-last">
              <SelectionAct action={bin} list={list} look="pane" />
            </div>
          )}
        </Toolbar>
      </div>
      {list.dialogs}
    </>
  );
}

/** The rest of the acts, asked for when the menu opens: the file's card may have changed them. */
function PaneMore({ label, entries }: { label: string; entries: () => MenuEntry[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        size="md"
        variant="soft"
        color="neutral"
        className="team-explorer-pane-act"
        aria-haspopup="menu"
        aria-expanded={open}
        leading={<MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        onClick={() => setOpen(value => !value)}
      >
        {label}
      </Button>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={trigger}
        label={label}
        items={open ? entries() : []}
      />
    </>
  );
}
