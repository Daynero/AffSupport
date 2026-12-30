/**
 * Stitching a finished video of the Studio with the space's own re-stitch: its pictures, its
 * lengths, its «Restitched» folder and its name. There is no second stitch here. The clean video
 * stays where it was saved, so a stitch that failed is made again without the render.
 */

import {
  localStitchSupported,
  RESTITCH_BUILTIN_SCREENS,
  type HealthResponse,
  type RestitchScreen,
  type TeamRestitchDefaults
} from '@video-compressor/shared';
import { request, startTeamAgentProcess } from '../../api/client';
import { teamApi } from '../../api/team';
import type { FinalDuration } from '../../components/ui/index';
import { teamErrorCodeOf } from '../../team/errors';
import { prepareCatalogRestitch } from '../../team/product-catalog/catalog-orchestration';
import { ensureRestitchImages } from '../../team/restitch/images';
import {
  prepareRestitchScreens,
  restitchScreensDeps,
  restitchScreensFor
} from '../../team/restitch/screens';
import { durationOf, formOf } from '../../team/workspace/restitch/restitch-form';

/** A video that is stitched: a file of the space, or one an export made on this computer. */
export interface StitchSource {
  /** The file's id in the space, or the number of the export that made it here. */
  id: string;
  name: string;
  /** Absent: the space, as in everything written down before this computer could stitch. */
  target?: 'space' | 'local';
}

/** What is asked for: minutes of the last picture, or null for what the space has set. */
export interface StitchAsk {
  duration: FinalDuration | null;
}

/** The pictures the videos made one after another have had: each of them gets its own. */
export type DrawnPictures = Record<RestitchScreen['slot'], Set<string>>;
export const noPictures = (): DrawnPictures => ({ start: new Set(), end: new Set() });

const isPoolEmpty = (error: unknown) => teamErrorCodeOf(error) === 'RESTITCH_POOL_EMPTY';

type Draw = ReturnType<typeof restitchScreensFor>['draw'];

/**
 * Draws pictures no earlier video had. When a slot has no new one left it begins again, and the
 * other slot still does not repeat: a space with one first frame and thirty last pictures gives
 * thirty different videos.
 */
export function drawUnused(draw: Draw, had: DrawnPictures): Draw {
  return async (teamId, options) => {
    const refused = options?.exclude ?? [];
    const tries = [[...had.start, ...had.end], [...had.end], [...had.start], []];
    for (const [at, used] of tries.entries()) {
      try {
        const exclude = [...new Set([...refused, ...used])];
        return await draw(teamId, exclude.length ? { ...options, exclude } : options);
      } catch (error) {
        if (at === tries.length - 1 || !isPoolEmpty(error)) throw error;
      }
    }
    throw new Error('RESTITCH_POOL_EMPTY');
  };
}

/**
 * The pictures of one video, and the settings they go with. A space may end its videos with a
 * video (086), but only a job the server gives out carries one: what a page starts ends with a
 * picture, as a re-stitch from the Explorer does — the space's own, or else Soty's standard one.
 */
async function drawFor(teamId: string, settings: TeamRestitchDefaults, had: DrawnPictures) {
  const videoEnd = settings.endKind === 'video';
  const deps = videoEnd ? restitchScreensFor('image') : restitchScreensDeps;
  const screens = await prepareRestitchScreens(teamId, settings, {
    ...deps,
    draw: drawUnused(deps.draw, had)
  });
  if (screens.kind === 'ready')
    for (const { slot, materialId } of screens.screens) {
      // A slot that had to begin again counts from here.
      if (had[slot].has(materialId)) had[slot].clear();
      had[slot].add(materialId);
    }
  if (!videoEnd) return { defaults: settings, screens };
  const rest: TeamRestitchDefaults = { ...settings };
  delete rest.endKind;
  const wanted = formOf(settings).endEnabled;
  const own = screens.kind === 'ready' && screens.screens.some(screen => screen.slot === 'end');
  return {
    defaults: {
      ...rest,
      endEnabled: wanted && own,
      builtin: {
        version: RESTITCH_BUILTIN_SCREENS.version,
        start: rest.builtin?.start === true,
        end: wanted && !own
      }
    } satisfies TeamRestitchDefaults,
    screens
  };
}

/** The settings are off in this space: both the first frame and the last picture. */
export const STITCH_OFF = 'RESTITCH_NOT_CONFIGURED';

/** A video of the Studio is whole: Soty does not look for an old screen in its last seconds. */
const FRESH = { fresh: true } as const;

/** What one video is stitched with: the space's settings as they are now, and its pictures. */
async function planFor(teamId: string, ask: StitchAsk, had: DrawnPictures, signal: AbortSignal) {
  const settings: TeamRestitchDefaults | null = await teamApi.getRestitchDefaults(teamId);
  if (!settings) throw new Error(STITCH_OFF);
  const { defaults, screens } = await drawFor(teamId, settings, had);
  signal.throwIfAborted();
  return { defaults, screens, minutes: ask.duration ?? durationOf(formOf(defaults)) };
}

/**
 * What Soty is told to stitch a video of this computer with. Drawn anew each time it is sent: the
 * permits of the pictures do not outlive a long break in the link.
 */
export async function stitchOptions({
  teamId,
  ask,
  had,
  signal
}: Pick<StitchRequest, 'teamId' | 'ask' | 'had' | 'signal'>): Promise<object> {
  // Asked of the app that is there now, and before a picture is spent on it.
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET', signal);
  if (!localStitchSupported(health.toolContracts ?? {})) throw new Error('AGENT_UPDATE_REQUIRED');
  const { defaults, screens, minutes } = await planFor(teamId, ask, had, signal);
  if (screens.kind === 'too-old') throw new Error('AGENT_UPDATE_REQUIRED');
  if (screens.kind === 'legacy') await ensureRestitchImages(teamId, defaults);
  const [low, high] = [minutes.low * 60, minutes.high * 60];
  return {
    defaults: {
      ...defaults,
      operation: 'restitch',
      finalDurationMode: 'custom',
      customFinalDurationSeconds: low + Math.floor(Math.random() * (high - low + 1))
    },
    prepared: null,
    ...FRESH,
    ...(screens.kind === 'ready' ? { screens: screens.screens, teamId } : {})
  };
}

export interface StitchRequest {
  teamId: string;
  source: StitchSource;
  ask: StitchAsk;
  /** The idempotency key: one press is one operation, however often it is sent. */
  key: string;
  had: DrawnPictures;
  /** The space has the operation: from here its end is told by the operation itself. */
  started(operationId: string, folderId: string | null): void;
  signal: AbortSignal;
}

/**
 * Hands a video of the space to Soty and waits for the end. Rejects with what went wrong; an operation that
 * was started is then closed, but only after the caller was told why (`failed`).
 */
export async function stitchVideo(
  { teamId, source, ask, key, had, started, signal }: StitchRequest,
  failed: (error: unknown) => void
): Promise<void> {
  let operation: string | null = null;
  let folder: string | null = null;
  try {
    const { defaults, screens, minutes } = await planFor(teamId, ask, had, signal);
    const exact = minutes.low === minutes.high;
    await prepareCatalogRestitch({
      teamId,
      video: source,
      defaults,
      durationMode: exact ? 'custom' : 'random-centered',
      customSeconds: Math.round((minutes.low + minutes.high) / 2) * 60,
      ...(exact ? {} : { durationRangeSeconds: [minutes.low * 60, minutes.high * 60] as const }),
      catalogKey: key,
      processKey: key,
      onOperationStarted: id => {
        operation = id;
        // Stopped while the pictures were being drawn: nothing is handed over.
        signal.throwIfAborted();
        started(id, folder);
      },
      client: {
        prepareRestitchScreens: () => Promise.resolve(screens),
        ensureRestitchedFolder: async team => {
          const found = await teamApi.ensureRestitchedFolder(team);
          folder = found.materialId;
          return found;
        },
        runAgentProcess: input =>
          startTeamAgentProcess({ ...input, options: { ...(input.options as object), ...FRESH } }),
        // Closed below, once the caller knows the reason: the space only knows «canceled».
        cancelOperation: () => Promise.resolve() as never
      }
    });
  } catch (error) {
    failed(error);
    if (operation) await teamApi.cancelOperation(teamId, operation).catch(() => undefined);
  }
}
