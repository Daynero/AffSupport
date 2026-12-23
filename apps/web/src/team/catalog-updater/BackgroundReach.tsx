import { useEffect, useRef } from 'react';
import { spaceStorageAgentSupported } from '@video-compressor/shared';
import { useOptionalAgent } from '../../AgentContext.js';
import { useOptionalAuth } from '../../auth/AuthContext.js';
import { useBrowserRoute } from '../../lib/navigation.js';
import { privateCacheActorEpoch, usePrivateCacheEpoch } from '../private-cache-scope.js';
import { spaceOnR2 } from '../storage/spaceSignals.js';
import { useOptionalTeam } from '../TeamContext.js';
import { reachBackgroundSpaces, type ReachPauses } from './walkBackgroundSpaces.js';
import { observeBackgroundSetup } from './backgroundSetupAnalytics.js';

/** The open space goes first, and the page finishes opening. */
export const REACH_START_MS = 10_000;
/** The pace the open space looks at its own permission. */
export const REACH_EVERY_MS = 5 * 60_000;

/** Draws nothing: keeps background work alive in every space of the person (walkBackgroundSpaces.ts). */
export default function BackgroundReach() {
  const agent = useOptionalAgent();
  const auth = useOptionalAuth();
  const team = useOptionalTeam();
  usePrivateCacheEpoch();
  const session = privateCacheActorEpoch();
  const actorId = auth?.status === 'authenticated' ? (auth.user?.id ?? null) : null;
  const ready =
    agent?.connection === 'connected' &&
    agent.capabilities?.includes('team-background-recovery-actor-bound') === true;
  const manySpaces = agent?.capabilities?.includes('team-background-recovery-many-spaces') === true;
  // A Soty older than the space's storage is refused there on its first claim.
  const worksOnR2 = spaceStorageAgentSupported(agent?.toolContracts ?? {});
  const spaces = (team?.teams ?? [])
    .filter(space => space.permissions.process && (worksOnR2 || !spaceOnR2(space.id, space)))
    .map(space => space.id)
    .join(' ');
  const openSpace = useRef<string | null>(null);
  // Behind a tool the last space is still the active one, and nothing there looks after it.
  openSpace.current = useBrowserRoute().startsWith('/team') ? (team?.activeTeamId ?? null) : null;
  const instanceId = agent?.lastKnownAgent?.instanceId;

  useEffect(() => {
    if (!actorId || !ready || !spaces) return;
    const controller = new AbortController();
    const pauses: ReachPauses = new Map();
    let timer = window.setTimeout(function walk() {
      void reachBackgroundSpaces(
        {
          actorId,
          spaceIds: spaces.split(' '),
          openSpaceId: () => openSpace.current,
          isCurrent: () => !controller.signal.aborted,
          signal: controller.signal,
          manySpaces,
          onSetupStage: observeBackgroundSetup
        },
        pauses
      ).finally(() => {
        if (!controller.signal.aborted) timer = window.setTimeout(walk, REACH_EVERY_MS);
      });
    }, REACH_START_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [actorId, session, ready, instanceId, manySpaces, spaces]);
  return null;
}
