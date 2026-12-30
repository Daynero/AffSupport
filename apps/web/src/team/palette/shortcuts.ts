import type { TranslationKey } from '../../i18n';
import {
  PALETTE_KEYS,
  SECTION_LETTERS,
  SHEET_KEYS,
  SURFACE_LETTERS,
  formatShortcut,
  isApple
} from './keys';

export { formatShortcut, isApple, matches } from './keys';

/**
 * Every keystroke the space answers, in one table (024, FR-054; 092, FR-008).
 *
 * The product had eight of them, bound in four files, and no screen that said
 * so — which makes a shortcut a thing you either already knew or never found.
 * Worse, the one place that *listed* any of them was a tooltip written by
 * hand, so the sheet and the binding could disagree and nobody would know
 * which one was lying.
 *
 * This is the table the sheet, the palette and the space's menu read. The
 * bindings themselves stay where they act — the Explorer's, the boards'
 * selection, the Studio's timeline — and this lists them, grouped by the part of
 * the space that answers; the sections' own lists are held to their code by
 * `tests/workspace-palette.test.tsx`. The table loads with the palette's chunk:
 * the shell reads its three keys from `keys.ts`.
 *
 * ## Writing a chord
 *
 * `mod` is ⌘ on a Mac and Ctrl everywhere else, which is the only difference
 * the product cares about. A space separates the keys of a sequence (`g e`).
 * `formatShortcut` turns a chord into what a person reads, on the platform they
 * are reading it on.
 */

export type ShortcutScope = 'workspace' | 'explorer' | 'task' | 'launch' | 'studio';

export interface Shortcut {
  id: string;
  /** The chord, lowercase, with `mod` for ⌘/Ctrl: "mod+k", "/", "delete", "g e". */
  keys: string;
  labelKey: TranslationKey;
  /** Which part of the space listens for it. */
  scope: ShortcutScope;
}

/** The sheet's groups, in the order it draws them. */
export const SHORTCUT_SCOPES: readonly ShortcutScope[] = [
  'workspace',
  'explorer',
  'task',
  'launch',
  'studio'
];

const SECTION_LABEL = {
  explorer: 'teamSectionExplorer',
  tasks: 'teamSectionTasks',
  launches: 'launchesTitle',
  studio: 'studioTitle',
  uploads: 'uploadsTitle',
  accounts: 'teamSectionAccounts',
  members: 'teamSectionMembers'
} as const satisfies Record<keyof typeof SECTION_LETTERS, TranslationKey>;

export const WORKSPACE_SHORTCUTS: readonly Shortcut[] = [
  { id: 'palette', keys: PALETTE_KEYS, labelKey: 'shortcutPalette', scope: 'workspace' },
  { id: 'shortcuts', keys: SHEET_KEYS, labelKey: 'shortcutSheet', scope: 'workspace' },
  ...(Object.keys(SECTION_LETTERS) as Array<keyof typeof SECTION_LETTERS>).map(section => ({
    id: `go-${section}`,
    keys: `g ${SECTION_LETTERS[section]}`,
    labelKey: SECTION_LABEL[section],
    scope: 'workspace' as const
  })),
  {
    id: 'go-landing-editor',
    keys: `g ${SURFACE_LETTERS['landing-editor']}`,
    labelKey: 'landingEditor',
    scope: 'workspace'
  },
  {
    id: 'go-catalogs',
    keys: `g ${SURFACE_LETTERS.catalogs}`,
    labelKey: 'catalogUpdaterEntry',
    scope: 'workspace'
  },
  {
    id: 'go-settings',
    keys: `g ${SURFACE_LETTERS.settings}`,
    labelKey: 'teamSpaceSettings',
    scope: 'workspace'
  },
  // team/explorer/useExplorerKeyboard.ts
  { id: 'search', keys: '/', labelKey: 'shortcutSearch', scope: 'explorer' },
  { id: 'copy', keys: 'mod+c', labelKey: 'shortcutCopy', scope: 'explorer' },
  { id: 'cut', keys: 'mod+x', labelKey: 'shortcutCut', scope: 'explorer' },
  { id: 'paste', keys: 'mod+v', labelKey: 'shortcutPaste', scope: 'explorer' },
  { id: 'open', keys: 'enter', labelKey: 'shortcutOpen', scope: 'explorer' },
  { id: 'select', keys: 'space', labelKey: 'shortcutSelect', scope: 'explorer' },
  { id: 'selectAll', keys: 'mod+a', labelKey: 'shortcutSelectAll', scope: 'explorer' },
  { id: 'rename', keys: 'f2', labelKey: 'shortcutRename', scope: 'explorer' },
  { id: 'trash', keys: 'delete', labelKey: 'shortcutTrash', scope: 'explorer' },
  { id: 'clear', keys: 'escape', labelKey: 'shortcutClearSelection', scope: 'explorer' },
  { id: 'move', keys: 'arrows', labelKey: 'shortcutMove', scope: 'explorer' },
  { id: 'extend', keys: 'shift+arrows', labelKey: 'shortcutExtend', scope: 'explorer' },
  { id: 'first', keys: 'home', labelKey: 'shortcutFirst', scope: 'explorer' },
  { id: 'last', keys: 'end', labelKey: 'shortcutLast', scope: 'explorer' },
  { id: 'toggleClick', keys: 'mod+click', labelKey: 'shortcutToggleClick', scope: 'explorer' },
  { id: 'rangeClick', keys: 'shift+click', labelKey: 'shortcutRangeClick', scope: 'explorer' },
  // team/useCardListSelection.ts
  { id: 'task-select-all', keys: 'mod+a', labelKey: 'shortcutSelectAll', scope: 'task' },
  { id: 'task-clear', keys: 'escape', labelKey: 'shortcutClearSelection', scope: 'task' },
  { id: 'task-delete', keys: 'delete', labelKey: 'shortcutDeleteSelected', scope: 'task' },
  // team/launches/useLaunchListSelection.ts, useGenerateShortcut.ts
  { id: 'launch-select-all', keys: 'mod+a', labelKey: 'shortcutSelectAll', scope: 'launch' },
  { id: 'launch-copy', keys: 'mod+c', labelKey: 'shortcutCopyLaunches', scope: 'launch' },
  { id: 'launch-paste', keys: 'mod+v', labelKey: 'shortcutPasteLaunches', scope: 'launch' },
  { id: 'launch-clear', keys: 'escape', labelKey: 'shortcutClearSelection', scope: 'launch' },
  { id: 'launch-delete', keys: 'delete', labelKey: 'shortcutDeleteSelected', scope: 'launch' },
  { id: 'generate', keys: 'mod+enter', labelKey: 'shortcutGenerateLaunch', scope: 'launch' },
  // team/useCardListSelection.ts on the Studio's home
  { id: 'studio-select-all', keys: 'mod+a', labelKey: 'shortcutSelectAll', scope: 'studio' },
  // studio/timeline/keys.ts — the montage editor's timeline
  { id: 'studio-play', keys: 'space', labelKey: 'shortcutStudioPlay', scope: 'studio' },
  { id: 'studio-step', keys: 'leftright', labelKey: 'shortcutStudioStep', scope: 'studio' },
  {
    id: 'studio-step-second',
    keys: 'shift+leftright',
    labelKey: 'shortcutStudioStepSecond',
    scope: 'studio'
  },
  { id: 'studio-end', keys: 'alt+leftright', labelKey: 'shortcutStudioEdge', scope: 'studio' },
  { id: 'studio-join', keys: 'updown', labelKey: 'shortcutStudioJoin', scope: 'studio' },
  { id: 'studio-seek', keys: 'home end', labelKey: 'shortcutStudioSeek', scope: 'studio' },
  { id: 'studio-split', keys: 's', labelKey: 'montageSplit', scope: 'studio' },
  { id: 'studio-duplicate', keys: 'mod+d', labelKey: 'shortcutStudioDuplicate', scope: 'studio' },
  { id: 'studio-reroll', keys: 'r', labelKey: 'shortcutStudioReroll', scope: 'studio' },
  { id: 'studio-remove', keys: 'delete', labelKey: 'shortcutStudioRemove', scope: 'studio' },
  { id: 'studio-mute', keys: 'm', labelKey: 'shortcutStudioMute', scope: 'studio' },
  { id: 'studio-undo', keys: 'mod+z', labelKey: 'shortcutUndo', scope: 'studio' },
  { id: 'studio-redo', keys: 'mod+shift+z', labelKey: 'shortcutRedo', scope: 'studio' },
  { id: 'studio-zoom-in', keys: '=', labelKey: 'montageZoomIn', scope: 'studio' },
  { id: 'studio-zoom-out', keys: '-', labelKey: 'montageZoomOut', scope: 'studio' },
  { id: 'studio-fit', keys: '0', labelKey: 'montageFit', scope: 'studio' },
  { id: 'studio-deselect', keys: 'escape', labelKey: 'shortcutClearSelection', scope: 'studio' }
];

const BY_ID = new Map(WORKSPACE_SHORTCUTS.map(shortcut => [shortcut.id, shortcut]));

export function shortcutOf(id: string): Shortcut | null {
  return BY_ID.get(id) ?? null;
}

/** Keys drawn as more than one cap: a pair of arrows is two keys either of which works. */
const CAPS: Record<string, string[]> = {
  arrows: ['↑', '↓', '←', '→'],
  leftright: ['←', '→'],
  updown: ['↑', '↓']
};

/**
 * The chord as separate keys, for drawing one keycap each (024, benchmarked on
 * Linear's shortcut sheet) — "⌘" and "K" are two keys a hand presses, and one
 * pill reading "⌘K" was read as a symbol. A sequence is its keys in order.
 */
export function shortcutKeys(keys: string, apple = isApple()): string[] {
  return keys
    .split(' ')
    .flatMap(chord =>
      chord.split('+').flatMap(part => CAPS[part] ?? [formatShortcut(part, apple)])
    );
}
