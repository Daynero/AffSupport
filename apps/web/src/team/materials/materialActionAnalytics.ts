import { analytics } from '../../analytics/service';
import { spaceOnR2 } from '../storage/spaceSignals';
import { MATERIAL_ACTION_IDS, type ActionHost } from './actions';

/*
 * Which action over a file or a folder was chosen, and where from (090, FR-017–FR-019).
 *
 * One `team_material_action` event per choice. It carries four closed words and nothing a person
 * wrote: no name, no path, no id, no text. The analytics sanitizer drops anything outside the
 * sets below, and a word that is not in them never reaches it.
 *
 * The database guard has no slot called "action over a file", and a new key would need a
 * migration on the production database (FR-019). So the four words ride in keys the guard already
 * lets through as free tokens — it only checks the key list, the length and the absence of a path
 * or a credential:
 *
 *   action_identifier  which action (`MATERIAL_ACTION_WORDS`)
 *   screen_identifier  where it was chosen (`MATERIAL_ACTION_SURFACES`)
 *   input_method       how many things it took, in a bucket (`SELECTION_BUCKETS`)
 *   source_kind        where the files live: `r2` or `drive`
 *   outcome            `blocked` only when the press opened an explanation instead of acting
 *
 * Telemetry never decides what the person sees: it is sent after the choice is made, and a
 * failure to send is swallowed here.
 */

/** The choices that are not in the registry: a folder's own acts, a drag, a drop. */
export const MATERIAL_ACTIONS_OUTSIDE_REGISTRY = [
  'new_folder',
  'upload_files',
  'upload_folder',
  'paste',
  'select_all',
  'move_drag',
  'upload_drop',
  'upload_original',
  'upload_trim'
] as const;

export const MATERIAL_ACTION_WORDS: readonly string[] = [
  ...MATERIAL_ACTION_IDS,
  ...MATERIAL_ACTIONS_OUTSIDE_REGISTRY
];

export const MATERIAL_ACTION_SURFACES = [
  'row_menu',
  'context_menu',
  'inline',
  'selection_bar',
  'selection_menu',
  'detail_pane',
  'preview',
  'keyboard',
  'drag',
  'background_menu',
  'search_result',
  'task_attachment',
  'updater_row',
  'toolbar'
] as const;
export type MaterialActionSurface = (typeof MATERIAL_ACTION_SURFACES)[number];

/** How many things an action took: one, a few, a screenful, a lot. */
export const SELECTION_BUCKETS = ['1', '2_5', '6_20', '21_plus'] as const;
export type SelectionBucket = (typeof SELECTION_BUCKETS)[number];

export function selectionBucket(count: number): SelectionBucket {
  if (!Number.isFinite(count) || count <= 1) return '1';
  if (count <= 5) return '2_5';
  if (count <= 20) return '6_20';
  return '21_plus';
}

/** How a list of one host was opened: its «…» menu, a right-click, or one of its icons. */
export type MaterialActionHow = 'menu' | 'context' | 'inline';

/**
 * The surface of a choice made from a material's own list. Only a row or a tile in the explorer
 * has all three ways in; every other host is one surface however it is opened.
 */
export function surfaceOfHost(
  host: ActionHost | undefined,
  how: MaterialActionHow
): MaterialActionSurface | null {
  switch (host) {
    case 'explorer-row':
    case 'explorer-tile':
      return how === 'inline' ? 'inline' : how === 'context' ? 'context_menu' : 'row_menu';
    case 'explorer-detail':
      return 'detail_pane';
    case 'preview':
      return 'preview';
    case 'search-result':
      return 'search_result';
    case 'task-attachment':
      return 'task_attachment';
    case 'updater-row':
      return 'updater_row';
    case 'selection':
      return how === 'context' ? 'selection_menu' : 'selection_bar';
    default:
      return null;
  }
}

export interface MaterialActionChoice {
  action: string;
  surface: string;
  /** How many things the action takes; one when it is about one file or folder. */
  count?: number;
  /** The space the files are in: only to tell R2 from Drive, never sent. */
  teamId?: string | null;
  /** Where the surface already knows the files live; wins over what the space is known to be. */
  storage?: 'r2' | 'drive';
  /** The press only opened the explanation of a lock; nothing was done. */
  blocked?: boolean;
}

/**
 * Sends the event. A word outside its set sends nothing at all rather than a half-event: a
 * surface somebody forgot to name is a gap the test below the registry shows, not a guess here.
 */
export function trackMaterialAction(choice: MaterialActionChoice): void {
  try {
    if (!MATERIAL_ACTION_WORDS.includes(choice.action)) return;
    if (!(MATERIAL_ACTION_SURFACES as readonly string[]).includes(choice.surface)) return;
    analytics.track('team_material_action', {
      action_identifier: choice.action,
      screen_identifier: choice.surface,
      input_method: selectionBucket(choice.count ?? 1),
      ...(choice.storage || choice.teamId
        ? { source_kind: choice.storage ?? (spaceOnR2(choice.teamId) ? 'r2' : 'drive') }
        : {}),
      ...(choice.blocked ? { outcome: 'blocked' as const } : {})
    });
  } catch {
    /* Telemetry is never what stops an action. */
  }
}
