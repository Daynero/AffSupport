import { currentRoute, navigateTo } from '../../lib/navigation';
import { buildTeamRoute, emptyTeamRouteQuery, parseTeamRoute } from '../routes';
import {
  CATALOG_VARIANT_COUNT_MAX,
  addCreatives,
  builtinLaunchCatalogConfig,
  creativesPatch,
  launchCreativeAlias,
  type LaunchCreativeKind,
  type LaunchDraft
} from '@video-compressor/shared';
import { withInitialCreative } from './launchDraftDefaults';

/**
 * «Створити запуск» on Explorer's selection (owner, 2026-12-04): the checked videos open the
 * Launches page already chosen as the launch's creatives, in the quick or the full form — the
 * same form the Launches page opens, with nothing to pick again.
 *
 * The selection travels in this tab's session storage under a short key, and the address
 * carries only the key: forty file names do not fit in a link, and a reload of the same tab
 * still finds them.
 */
export type LaunchSeedMode = 'quick' | 'full';
export interface LaunchSeedMaterial {
  id: string;
  name: string;
}
export interface LaunchSeed {
  mode: LaunchSeedMode;
  kind: LaunchCreativeKind;
  materials: LaunchSeedMaterial[];
  /**
   * The address a quick launch was started from (this space's Explorer, or a task opened
   * over Tasks); closing the form unsent returns there. Absent when it was started from
   * anywhere else.
   */
  returnTo?: string;
  /** The task whose file started this (089): what comes out is written against it. */
  taskId?: string;
}
/** What a new launch starts with: a selection, or the preview's one file of unknown kind. */
export type LaunchSeedCreatives = Pick<LaunchSeed, 'materials'> & { kind?: LaunchCreativeKind };

const PREFIX = 'soty.launch-seed.';
const KEY_PATTERN = /^[A-Za-z0-9-]{8,64}$/u;
const TASK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The task that stands open at this address of the space, if one does. */
export function launchOriginTask(teamId: string, route: string): string | null {
  const parsed = parseTeamRoute(route);
  const taskId =
    parsed?.kind === 'space' && parsed.spaceId === teamId && parsed.section === 'tasks'
      ? parsed.query.taskId
      : null;
  return taskId && TASK_ID_PATTERN.test(taskId) ? taskId : null;
}

/** Keeps the selection for the Launches page and returns the key its address carries. */
export function stashLaunchSeed(teamId: string, seed: LaunchSeed): string | null {
  const key = crypto.randomUUID();
  const materials = seed.materials.slice(0, CATALOG_VARIANT_COUNT_MAX);
  try {
    sessionStorage.setItem(
      PREFIX + key,
      JSON.stringify({
        teamId,
        mode: seed.mode,
        kind: seed.kind,
        materials,
        ...(seed.returnTo ? { returnTo: seed.returnTo } : {}),
        ...(seed.taskId ? { taskId: seed.taskId } : {})
      })
    );
  } catch {
    return null;
  }
  return key;
}

/** The selection kept under `key` for this space, or null when there is none to trust. */
export function readLaunchSeed(teamId: string, key: string | null | undefined): LaunchSeed | null {
  if (!key || !KEY_PATTERN.test(key)) return null;
  let value: unknown;
  try {
    value = JSON.parse(sessionStorage.getItem(PREFIX + key) ?? 'null');
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const stored = value as Record<string, unknown>;
  if (stored.teamId !== teamId) return null;
  if (stored.mode !== 'quick' && stored.mode !== 'full') return null;
  if (stored.kind !== 'video' && stored.kind !== 'image') return null;
  if (!Array.isArray(stored.materials)) return null;
  const seen = new Set<string>();
  const materials: LaunchSeedMaterial[] = [];
  for (const item of stored.materials as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const { id, name } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !id || typeof name !== 'string' || seen.has(id)) continue;
    seen.add(id);
    materials.push({ id, name });
    if (materials.length === CATALOG_VARIANT_COUNT_MAX) break;
  }
  if (!materials.length) return null;
  const returnTo = launchReturnTarget(teamId, stored.returnTo);
  const taskId =
    typeof stored.taskId === 'string' && TASK_ID_PATTERN.test(stored.taskId) ? stored.taskId : null;
  return {
    mode: stored.mode,
    kind: stored.kind,
    materials,
    ...(returnTo ? { returnTo } : {}),
    ...(taskId ? { taskId } : {})
  };
}

/**
 * An address of this space's Explorer or Tasks, where a quick launch may have been started
 * (a file's action, or a task's attachment), or null: a stored address is never followed blindly.
 */
export function launchReturnTarget(teamId: string, value: unknown): string | null {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null;
  if (value.includes('\\')) return null;
  const parsed = parseTeamRoute(value);
  return parsed?.kind === 'space' &&
    parsed.spaceId === teamId &&
    (parsed.section === 'explorer' || parsed.section === 'tasks')
    ? value
    : null;
}

/**
 * The draft with the selection as its creatives, written the way the picker writes them: in a
 * catalog launch as its list of creatives, otherwise as the one creative the picker allows.
 * Several exist only in a catalog launch, so a space whose default is another method opens
 * this one as a catalog.
 */
export function withSeedCreatives(
  draft: LaunchDraft,
  materials: readonly LaunchSeedMaterial[] | null | undefined,
  /** Unknown for the preview's one file, which keeps the creative the picker's way. */
  kind?: LaunchCreativeKind
): LaunchDraft {
  if (!materials?.length) return draft;
  if (materials.length === 1 && (draft.method !== 'catalog' || !kind))
    return withInitialCreative(draft, materials[0]!.id, materials[0]!.name);
  const catalog = draft.catalog ?? builtinLaunchCatalogConfig();
  const base: LaunchDraft = { ...draft, method: 'catalog', catalog };
  const next = addCreatives(
    [],
    materials.map(item => ({ materialId: item.id, alias: launchCreativeAlias(item.name) })),
    catalog.productCount
  );
  return { ...base, ...creativesPatch(base, next.creatives, kind ?? 'video', next.productCount) };
}

/**
 * Who opens a quick launch over the screen it was asked from. The space puts itself here while it
 * is up (QuickLaunchLayer); without it the quick form opens on the Launches page.
 *
 * It used to always go there: the task closed, the Launches page came up behind, and only then
 * the form over it — three screens for one window (owner, 2026-12-22).
 */
let layer: { teamId: string; open: (seed: LaunchSeed) => void } | null = null;
export function hostQuickLaunch(teamId: string, open: (seed: LaunchSeed) => void): () => void {
  const mine = { teamId, open };
  layer = mine;
  return () => {
    if (layer === mine) layer = null;
  };
}

/**
 * Open a new launch on the Launches page with these files as its creatives, quick or full —
 * the selection bar's «Створити запуск» and a single file's «Швидкий/Детальний запуск».
 */
export function startLaunchWith(
  teamId: string,
  mode: LaunchSeedMode,
  kind: LaunchCreativeKind,
  materials: readonly LaunchSeedMaterial[]
): void {
  // A quick launch started in Explorer or from a task goes back there when closed unsent (1.8.2).
  const returnTo =
    mode === 'quick' ? (launchReturnTarget(teamId, currentRoute()) ?? undefined) : undefined;
  // Started from a file of an open task: the catalog or the launch is the task's result (089).
  const taskId = launchOriginTask(teamId, currentRoute());
  const seed: LaunchSeed = {
    mode,
    kind,
    materials: materials.slice(0, CATALOG_VARIANT_COUNT_MAX),
    ...(returnTo ? { returnTo } : {}),
    ...(taskId ? { taskId } : {})
  };
  // Asked from a file in Explorer or in a task: the form opens right over it.
  if (returnTo && layer?.teamId === teamId) {
    layer.open(seed);
    return;
  }
  const key = stashLaunchSeed(teamId, seed);
  navigateTo(
    buildTeamRoute({
      spaceId: teamId,
      section: 'launches',
      query: {
        ...emptyTeamRouteQuery(),
        ...(mode === 'full' ? { launchId: 'new', launchTab: 'settings' as const } : {}),
        launchSeed: key
      }
    })
  );
}
