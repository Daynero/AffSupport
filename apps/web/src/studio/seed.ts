import { navigateTo } from '../lib/navigation';
import { buildTeamRoute } from '../team/routes';

/**
 * A video chosen outside the Studio that a tool of the Studio should open with (088): the
 * Explorer's «Replace inserts» on a finished video. The project store lives only inside the
 * Studio, so the Explorer cannot make the project itself; it leaves the video here and opens
 * the tool, and the Studio makes the project from it.
 *
 * The video travels in this tab's session storage under a short key and the address carries
 * only the key, like a launch's selection (team/launches/launchSeed.ts). It is read once: the
 * key is erased by the read, so a reload or a second render never makes a second project.
 */
export interface StudioSeed {
  tool: string;
  video: { id: string; name: string };
}

const PREFIX = 'soty.studio-seed.';
const KEY_PATTERN = /^[A-Za-z0-9-]{8,64}$/u;

/** Keeps the video for the Studio and returns the key the address carries; null if it cannot. */
export function stashStudioSeed(teamId: string, seed: StudioSeed): string | null {
  const key = crypto.randomUUID();
  try {
    sessionStorage.setItem(PREFIX + key, JSON.stringify({ teamId, ...seed }));
  } catch {
    return null;
  }
  return key;
}

/** The video kept under `key` for this space, erased by the read; null when none is to be trusted. */
export function takeStudioSeed(teamId: string, key: string | null | undefined): StudioSeed | null {
  if (!key || !KEY_PATTERN.test(key)) return null;
  let value: unknown;
  try {
    value = JSON.parse(sessionStorage.getItem(PREFIX + key) ?? 'null');
    sessionStorage.removeItem(PREFIX + key);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const stored = value as Record<string, unknown>;
  if (stored.teamId !== teamId || typeof stored.tool !== 'string' || !stored.tool) return null;
  const video = stored.video as Record<string, unknown> | null | undefined;
  if (!video || typeof video.id !== 'string' || !video.id || typeof video.name !== 'string')
    return null;
  return { tool: stored.tool, video: { id: video.id, name: video.name } };
}

/** Opens the tool with this video: the Studio makes the project and moves the address onto it. */
export function startStudioWith(teamId: string, seed: StudioSeed): void {
  const key = stashStudioSeed(teamId, seed);
  navigateTo(
    buildTeamRoute({
      spaceId: teamId,
      section: 'studio',
      query: { studioTool: seed.tool, studioSeed: key }
    })
  );
}
